import { createRemoteJWKSet, customFetch, jwtVerify } from "jose";

export const issuer = "https://auth.openai.com";
export const resource = "https://api.openai.com/v1";
const planScopes = ["resource.invoke", "chatgpt.tokens.use.direct"];
const scopes = `openid profile email offline_access ${planScopes.join(" ")}`;
const dynamicClient = "dynamic_agent_client";
const terminalRefresh = new Set([
  "invalid_grant",
  "invalid_refresh_token",
  "token_expired",
  "refresh_token_expired",
  "refresh_token_invalidated",
  "refresh_token_reused",
]);

export class ChatGPTError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

export function aiMessage(error: unknown) {
  return error instanceof ChatGPTError
    ? error.message
    : "ChatGPT could not complete the request. Try again.";
}

export type Transport = (url: string, init?: RequestInit) => Promise<Response>;
type Credentials = { access: string; refresh?: string; expires: number; scopes: string[] };
type Registration = {
  clientId: string;
  subject?: string;
  account?: string;
  idToken?: string;
  model?: string;
  credentials?: Credentials;
};
export type LocalState = {
  host: string;
  active?: string;
  pending?: string;
  welcomed?: boolean;
  registrations: Registration[];
};
export type LocalStorage = {
  read(): Promise<LocalState | undefined>;
  write(state: LocalState): Promise<void>;
  exclusive<T>(job: () => Promise<T>): Promise<T>;
};
type Callback = { code: string; clientId: string };
export type BrowserAuthorization = (
  state: string,
  previousClient: string | undefined,
  signal: AbortSignal,
) => Promise<{ uri: string; result: Promise<Callback>; close(): void }>;

export const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const nonempty = (value: unknown): value is string => typeof value === "string" && !!value;
const permitted = (granted?: readonly string[]) =>
  !!granted && planScopes.every((scope) => granted.includes(scope));

// Verify the shape of the local file before exposing account information or
// using it to construct a request. Extra fields survive a read/write cycle.
export function isLocalState(value: unknown): value is LocalState {
  const optionalString = (v: unknown) => v === undefined || typeof v === "string";
  if (
    !object(value) ||
    !nonempty(value.host) ||
    !/^urn:uuid:[a-f0-9-]+$/.test(value.host) ||
    !optionalString(value.active) ||
    !optionalString(value.pending) ||
    (value.welcomed !== undefined && typeof value.welcomed !== "boolean") ||
    !Array.isArray(value.registrations)
  )
    return false;
  return value.registrations.every((entry: unknown) => {
    if (
      !object(entry) ||
      !nonempty(entry.clientId) ||
      ![entry.subject, entry.account, entry.idToken, entry.model].every(optionalString)
    )
      return false;
    const c = entry.credentials;
    return (
      c === undefined ||
      (object(c) &&
        nonempty(c.access) &&
        optionalString(c.refresh) &&
        typeof c.expires === "number" &&
        Number.isFinite(c.expires) &&
        Array.isArray(c.scopes) &&
        c.scopes.every(nonempty))
    );
  });
}
const encode = (buffer: Uint8Array) =>
  btoa(String.fromCharCode(...buffer))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
const random = () => encode(crypto.getRandomValues(new Uint8Array(32)));

export function verifyCallback(query: URLSearchParams, state: string, previous?: string): Callback {
  if (query.getAll("state").length !== 1 || query.get("state") !== state)
    throw new ChatGPTError("Unexpected sign-in state.", 400, "state_mismatch");
  if (query.has("error")) throw new ChatGPTError("ChatGPT sign-in was declined or interrupted.");
  const code = query.get("code");
  const received = query.get("client_id");
  const clientId = received ?? previous;
  if (
    !code ||
    query.getAll("code").length !== 1 ||
    query.getAll("client_id").length > 1 ||
    !clientId ||
    !/^[a-zA-Z0-9_-]{1,200}$/.test(clientId) ||
    clientId === dynamicClient ||
    (previous && clientId !== previous) ||
    (query.has("iss") && query.get("iss") !== issuer)
  )
    throw new ChatGPTError("ChatGPT did not complete app registration. Try signing in again.");
  return { code, clientId };
}

function credentials(
  data: Record<string, unknown>,
  previous?: Credentials,
): Credentials | undefined {
  const granted =
    typeof data.scope === "string" ? data.scope.split(/\s+/).filter(Boolean) : previous?.scopes;
  if (!granted) throw new ChatGPTError("ChatGPT did not confirm the requested permissions.");
  if (!permitted(granted)) return undefined;
  const { access_token, refresh_token, expires_in, token_type } = data;
  const refresh = refresh_token ?? previous?.refresh;
  const expires = typeof expires_in === "number" ? Date.now() + expires_in * 1000 : 0;
  if (
    !nonempty(access_token) ||
    !nonempty(token_type) ||
    token_type.toLowerCase() !== "bearer" ||
    !Number.isFinite(expires) ||
    expires <= Date.now() ||
    !nonempty(refresh)
  )
    throw new ChatGPTError(
      "ChatGPT returned incomplete credentials. Reconnect in Lexicon settings.",
    );
  return { access: access_token, refresh, expires, scopes: granted };
}

export class ChatGPTAuth {
  private lifetime = new AbortController();
  private signingIn?: AbortController;
  private keys = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`), {
    [customFetch]: (url, init) => this.transport(url, init),
  });

  constructor(
    private local: LocalStorage,
    private transport: Transport,
    private listen: BrowserAuthorization,
    private openBrowser: (url: string) => Promise<void>,
  ) {}

  dispose() {
    this.lifetime.abort();
  }
  cancelSignIn() {
    this.signingIn?.abort();
  }
  signal(timeout: number, signal?: AbortSignal) {
    return AbortSignal.any([
      this.lifetime.signal,
      AbortSignal.timeout(timeout),
      ...(signal ? [signal] : []),
    ]);
  }
  async status() {
    const state = await this.local.read();
    const profiles = (state?.registrations ?? []).map((entry) => ({
      id: entry.clientId,
      account: entry.account,
      model: entry.model,
      signedIn: !!entry.idToken,
      connected: permitted(entry.credentials?.scopes),
    }));
    return {
      active: state?.active,
      profiles,
      connected: profiles.some((profile) => profile.id === state?.active && profile.connected),
    };
  }
  async select(clientId: string) {
    await this.local.exclusive(async () => {
      const state = await this.local.read();
      if (!state?.registrations.some((entry) => entry.clientId === clientId)) return;
      state.active = clientId;
      await this.local.write(state);
    });
  }
  async setModel(clientId: string, model: string) {
    await this.local.exclusive(async () => {
      const state = await this.local.read();
      const entry = state?.registrations.find((profile) => profile.clientId === clientId);
      if (!state || !entry || state.active !== clientId) return;
      entry.model = model;
      await this.local.write(state);
    });
  }

  private async tokens(fields: Record<string, string>, signal: AbortSignal) {
    const response = await this.transport(`${issuer}/api/accounts/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...fields, resource }),
      signal,
    });
    const data: unknown = await response.json().catch(() => undefined);
    if (!response.ok || !object(data)) {
      const code = object(data) && typeof data.error === "string" ? data.error : undefined;
      throw new ChatGPTError(
        "ChatGPT could not authorize this connection. Try reconnecting in Lexicon settings.",
        response.status,
        code,
      );
    }
    return data;
  }

  async signIn(clientId?: string, fresh = false) {
    if (this.signingIn) throw new ChatGPTError("A ChatGPT sign-in is already in progress.");
    const attempt = new AbortController();
    this.signingIn = attempt;
    try {
      return await this.local.exclusive(async () => {
        const state: LocalState = (await this.local.read()) ?? {
          host: `urn:uuid:${crypto.randomUUID()}`,
          registrations: [],
        };
        const previous = state.registrations.find((entry) => entry.clientId === clientId);
        const registration = previous?.clientId ?? (fresh ? undefined : state.pending);
        await this.local.write(state);
        const signal = this.signal(180_000, attempt.signal);
        const verifier = random();
        const nonce = random();
        const csrf = random();
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
        const listener = await this.listen(csrf, registration, signal);
        try {
          const url = new URL(`${issuer}/api/accounts/authorize`);
          url.search = new URLSearchParams({
            client_id: registration ?? dynamicClient,
            response_type: "code",
            redirect_uri: listener.uri,
            scope: scopes,
            resource,
            ext_agent_host_id: state.host,
            state: csrf,
            nonce,
            code_challenge_method: "S256",
            code_challenge: encode(new Uint8Array(digest)),
            ...(!registration ? { agent_name_hint: "Lexicon" } : {}),
            ...(previous && !permitted(previous.credentials?.scopes) ? { prompt: "consent" } : {}),
          }).toString();
          signal.throwIfAborted();
          await this.openBrowser(url.href);
          const callback = await listener.result;
          if (!previous) {
            state.pending = callback.clientId;
            await this.local.write(state);
          }
          const data = await this.tokens(
            {
              grant_type: "authorization_code",
              client_id: callback.clientId,
              code: callback.code,
              code_verifier: verifier,
              redirect_uri: listener.uri,
            },
            this.signal(20_000, signal),
          );
          const idToken = data.id_token;
          if (!nonempty(idToken))
            throw new ChatGPTError("ChatGPT did not return a verifiable identity.");
          const identity = await jwtVerify(idToken, this.keys, {
            issuer,
            audience: callback.clientId,
            algorithms: ["RS256"],
            requiredClaims: ["sub", "exp", "iat", "nonce"],
          }).catch(() => {
            throw new ChatGPTError("ChatGPT identity could not be verified. Try signing in again.");
          });
          const { payload } = identity;
          if (
            !payload.sub ||
            payload.nonce !== nonce ||
            (payload.azp !== undefined && payload.azp !== callback.clientId) ||
            (Array.isArray(payload.aud) &&
              payload.aud.length > 1 &&
              payload.azp !== callback.clientId) ||
            (previous?.subject && previous.subject !== payload.sub)
          )
            throw new ChatGPTError(
              "ChatGPT returned a different account or an invalid sign-in. Try again.",
            );
          const entry: Registration = {
            ...previous,
            clientId: callback.clientId,
            subject: payload.sub,
            account: nonempty(payload.email)
              ? payload.email
              : nonempty(payload.name)
                ? payload.name
                : undefined,
            idToken,
            credentials: credentials(data),
          };
          signal.throwIfAborted();
          state.registrations = [
            ...state.registrations.filter((item) => item.clientId !== entry.clientId),
            entry,
          ];
          if (state.pending === entry.clientId) delete state.pending;
          state.active = entry.clientId;
          const firstPlanUse = !state.welcomed && permitted(entry.credentials?.scopes);
          if (firstPlanUse) state.welcomed = true;
          await this.local.write(state);
          return firstPlanUse;
        } finally {
          listener.close();
        }
      });
    } finally {
      this.signingIn = undefined;
    }
  }

  async access(): Promise<{ token: string; id: string; model?: string }> {
    return this.local.exclusive(async () => {
      const state = await this.local.read();
      const entry = state?.registrations.find((profile) => profile.clientId === state.active);
      if (!state || !entry?.credentials || !permitted(entry.credentials.scopes))
        throw new ChatGPTError(
          "Connect an eligible ChatGPT account and allow plan usage in Lexicon settings.",
        );
      const before = entry.credentials;
      if (before.expires <= Date.now() + 60_000) {
        try {
          if (!before.refresh) throw new ChatGPTError("", 401, "invalid_grant");
          const result = await this.tokens(
            {
              grant_type: "refresh_token",
              client_id: entry.clientId,
              refresh_token: before.refresh,
            },
            this.signal(20_000),
          );
          // A refresh does not change the already verified account identity.
          entry.credentials = credentials(result, before);
          await this.local.write(state);
        } catch (error) {
          if (!(error instanceof ChatGPTError) || !terminalRefresh.has(error.code ?? ""))
            throw error;
          delete entry.credentials;
          delete entry.idToken;
          await this.local.write(state);
        }
      }
      if (!entry.credentials)
        throw new ChatGPTError(
          "ChatGPT plan access expired or was removed. Reconnect in Lexicon settings.",
        );
      return { token: entry.credentials.access, id: entry.clientId, model: entry.model };
    });
  }

  async disconnect() {
    return this.local.exclusive(async () => {
      const state = await this.local.read();
      const entry = state?.registrations.find((profile) => profile.clientId === state.active);
      if (!state || !entry) return;
      const refresh = entry.credentials?.refresh;
      let revoked = !entry.credentials;
      if (refresh) {
        for (const attempt of [0, 1]) {
          try {
            const signal = this.signal(10_000);
            const discovery = await this.transport(`${issuer}/.well-known/openid-configuration`, {
              signal,
            });
            const data: unknown = await discovery.json();
            if (
              !object(data) ||
              !nonempty(data.revocation_endpoint) ||
              new URL(data.revocation_endpoint).origin !== issuer
            )
              break;
            const response = await this.transport(data.revocation_endpoint, {
              method: "POST",
              headers: { "content-type": "application/x-www-form-urlencoded" },
              body: new URLSearchParams({
                token: refresh,
                token_type_hint: "refresh_token",
                client_id: entry.clientId,
              }),
              signal,
            });
            await response.body?.cancel();
            revoked = response.status === 200;
            if (response.status < 500) break;
          } catch {
            // Retry a transient revocation failure before clearing the local credentials.
          }
          if (!attempt) await new Promise((resolve) => setTimeout(resolve, 300));
        }
      }
      delete entry.credentials;
      delete entry.idToken;
      await this.local.write(state);
      if (!revoked)
        throw new ChatGPTError(
          "Signed out locally. Remove Lexicon in ChatGPT settings to finish disconnecting.",
        );
    });
  }
}
