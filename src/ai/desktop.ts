import { Platform } from "obsidian";
import {
  ChatGPTAuth,
  ChatGPTError,
  isLocalState,
  issuer,
  object,
  resource,
  verifyCallback,
  type BrowserAuthorization,
  type LocalStorage,
  type Transport,
} from "./chatgpt-auth";
import { ChatGPTProvider } from "./chatgpt-provider";

export function desktopChatGPT(): { provider?: ChatGPTProvider; reason?: string } {
  if (!Platform?.isDesktopApp)
    return {
      reason:
        "ChatGPT sign-in needs a desktop loopback listener. AI is unavailable on Obsidian mobile.",
    };
  if (!Platform.isMacOS && !Platform.isLinux)
    return {
      reason:
        "AI currently requires the protected local credential storage used on macOS and Linux.",
    };
  try {
    // Keep literal requires inside the platform gate. Static imports run on mobile.
    const http = require("node:http") as typeof import("node:http");
    const https = require("node:https") as typeof import("node:https");
    const fs = require("node:fs/promises") as typeof import("node:fs/promises");
    const os = require("node:os") as typeof import("node:os");
    const path = require("node:path") as typeof import("node:path");
    const { spawn } = require("node:child_process") as typeof import("node:child_process");
    const { getuid } = require("node:process") as typeof import("node:process");
    if (!getuid || !globalThis.crypto?.subtle || !AbortSignal.any)
      throw new Error("Missing desktop security APIs");
    const owner = getuid();
    const directory = path.join(os.homedir(), ".lexicon-chatgpt");
    const file = path.join(directory, "connection.json");
    const lock = path.join(directory, "connection.lock");
    const storageError = () =>
      new ChatGPTError(
        "Could not access protected ChatGPT storage. Check permissions on ~/.lexicon-chatgpt.",
      );
    async function checkDirectory() {
      const state = await fs.lstat(directory);
      if (!state.isDirectory() || state.uid !== owner || state.mode & 0o077) throw storageError();
    }

    const local: LocalStorage = {
      async read() {
        try {
          await checkDirectory();
          const entry = await fs.lstat(file);
          if (
            !entry.isFile() ||
            entry.uid !== owner ||
            entry.mode & 0o077 ||
            entry.size > 1_000_000
          )
            throw storageError();
          const data: unknown = JSON.parse(await fs.readFile(file, "utf8"));
          if (!isLocalState(data)) throw storageError();
          return data;
        } catch (error) {
          if (object(error) && error.code === "ENOENT") return undefined;
          throw storageError();
        }
      },
      async write(state) {
        const temporary = path.join(directory, `${crypto.randomUUID()}.tmp`);
        try {
          await checkDirectory();
          const handle = await fs.open(temporary, "wx", 0o600);
          try {
            await handle.writeFile(JSON.stringify(state));
            await handle.sync();
          } finally {
            await handle.close();
          }
          await fs.rename(temporary, file);
        } catch {
          await fs.unlink(temporary).catch(() => undefined);
          throw storageError();
        }
      },
      async exclusive(job) {
        try {
          await fs.mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "EEXIST") throw error;
          });
          await checkDirectory();
          await fs.mkdir(lock, { mode: 0o700 });
        } catch (error) {
          if (object(error) && error.code === "EEXIST")
            throw new ChatGPTError(
              "Another Obsidian window is updating the ChatGPT connection. Try again shortly.",
            );
          throw storageError();
        }
        try {
          return await job();
        } finally {
          await fs.rmdir(lock).catch(() => undefined);
        }
      },
    };

    const transport: Transport = (address, init = {}) =>
      new Promise((resolve, reject) => {
        const url = new URL(address);
        if (
          ![issuer, new URL(resource).origin].includes(url.origin) ||
          url.username ||
          url.password
        )
          throw new ChatGPTError(
            "ChatGPT request was blocked because its destination was unexpected.",
          );
        const request = https.request(
          url,
          {
            method: init.method ?? "GET",
            headers: Object.fromEntries(new Headers(init.headers).entries()),
            signal: init.signal ?? undefined,
          },
          (response) => {
            const headers = new Headers();
            for (const [key, value] of Object.entries(response.headers))
              if (value !== undefined)
                headers.set(key, Array.isArray(value) ? value.join(", ") : value);
            const status = response.statusCode ?? 502;
            const noBody = [204, 205, 304].includes(status);
            if (noBody) response.resume();
            const iterator = response[Symbol.asyncIterator]();
            const body = noBody
              ? null
              : new ReadableStream<Uint8Array>({
                  async pull(controller) {
                    try {
                      const chunk = await iterator.next();
                      if (chunk.done) controller.close();
                      else controller.enqueue(new Uint8Array(chunk.value));
                    } catch {
                      controller.error(
                        new ChatGPTError("The connection to ChatGPT was interrupted."),
                      );
                    }
                  },
                  cancel() {
                    response.destroy();
                  },
                });
            resolve(new Response(body, { status, headers }));
          },
        );
        request.on("error", () =>
          reject(new ChatGPTError("Could not reach ChatGPT. Check your connection and try again.")),
        );
        request.end(init.body?.toString());
      });

    const listen: BrowserAuthorization = async (state, previous, signal) => {
      signal.throwIfAborted();
      let uri = "";
      let settled = false;
      // The Promise executor synchronously installs both callbacks before
      // the listener starts. Older Obsidian runtimes lack Promise.withResolvers.
      let resolve!: (callback: ReturnType<typeof verifyCallback>) => void;
      let reject!: (error: unknown) => void;
      const result = new Promise<ReturnType<typeof verifyCallback>>((accept, fail) => {
        resolve = accept;
        reject = fail;
      });
      // The callback can time out before the system browser finishes opening.
      void result.catch(() => undefined);
      const server = http.createServer(
        { requestTimeout: 15_000, headersTimeout: 10_000 },
        (req, res) => {
          res.setHeader("Cache-Control", "no-store");
          res.setHeader("Referrer-Policy", "no-referrer");
          res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
          const base = new URL(uri);
          let url: URL;
          try {
            url = new URL(req.url ?? "/", base);
          } catch {
            res.writeHead(400).end();
            return;
          }
          if (
            settled ||
            req.method !== "GET" ||
            req.headers.host !== base.host ||
            url.origin !== base.origin ||
            url.pathname !== base.pathname
          ) {
            res.writeHead(404).end();
            return;
          }
          try {
            const callback = verifyCallback(url.searchParams, state, previous);
            settled = true;
            res.end("Return to Lexicon to finish connecting. You can close this tab.");
            resolve(callback);
          } catch (error) {
            res.writeHead(400).end("Sign-in did not finish. Return to Lexicon.");
            if (error instanceof ChatGPTError && error.code === "state_mismatch") return;
            settled = true;
            reject(error);
          }
        },
      );
      server.maxConnections = 12;
      const close = () => {
        signal.removeEventListener("abort", cancel);
        server.close();
        server.closeIdleConnections();
      };
      const cancel = () => {
        reject(new ChatGPTError("ChatGPT sign-in was cancelled or timed out."));
        close();
        server.closeAllConnections();
      };
      try {
        await new Promise<void>((ready, failed) => {
          server.once("error", failed);
          server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            if (!address || typeof address === "string") return failed();
            uri = `http://127.0.0.1:${address.port}/auth/callback`;
            ready();
          });
        });
        signal.addEventListener("abort", cancel, { once: true });
        signal.throwIfAborted();
        return { result, uri, close };
      } catch {
        cancel();
        throw new ChatGPTError(
          "Could not start the local ChatGPT sign-in listener. Try again on desktop.",
        );
      }
    };
    const browser = (url: string) =>
      new Promise<void>((resolve, reject) => {
        const failed = () => reject(new ChatGPTError("Your default browser could not be opened."));
        const child = spawn(Platform.isMacOS ? "/usr/bin/open" : "xdg-open", [url], {
          stdio: "ignore",
        });
        child.once("error", failed);
        child.once("exit", (code) => (code === 0 ? resolve() : failed()));
      });
    const auth = new ChatGPTAuth(local, transport, listen, browser);
    return { provider: new ChatGPTProvider(auth, transport) };
  } catch {
    return {
      reason: "This Obsidian runtime lacks the desktop APIs required for official ChatGPT sign-in.",
    };
  }
}
