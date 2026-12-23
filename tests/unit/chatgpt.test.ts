import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { assert, expect, it, vi } from "vitest";
import {
  ChatGPTAuth,
  isLocalState,
  issuer,
  verifyCallback,
  type LocalState,
  type Transport,
} from "../../src/ai/chatgpt-auth";
import { ChatGPTProvider, responseText } from "../../src/ai/chatgpt-provider";

const granted = "openid email offline_access resource.invoke chatgpt.tokens.use.direct";
const clientId = "oaiapp_mock";
const uri = "http://127.0.0.1:12345/auth/callback";
const tokens = {
  scope: granted,
  token_type: "Bearer",
  access_token: "mock-access",
  refresh_token: "mock-refresh",
  expires_in: 3600,
};
const sse = (...items: object[]) =>
  new Response(items.map((event) => `data: ${JSON.stringify(event)}\r\n\r\n`).join(""));

function session(initial?: LocalState) {
  let state = initial;
  return {
    read: async () => structuredClone(state),
    write: async (next: LocalState) => {
      state = structuredClone(next);
    },
    exclusive: async <T>(job: () => Promise<T>) => job(),
  };
}
const linked = () => ({
  host: "urn:uuid:mock",
  active: clientId,
  registrations: [
    {
      clientId,
      credentials: {
        access: "mock-access",
        refresh: "mock-refresh",
        expires: Date.now() + 3_600_000,
        scopes: granted.split(" "),
      },
    },
  ],
});

it("recognizes supported local sessions without trusting malformed nested credentials", () => {
  const state = { ...linked(), host: "urn:uuid:00000000-0000-4000-8000-000000000001" };
  const [{ credentials }] = state.registrations;
  expect(isLocalState(state)).toBe(true);
  expect(isLocalState({ ...state, registrations: [{ clientId }] })).toBe(true);
  for (const bad of [
    null,
    { ...credentials, scopes: granted },
    { ...credentials, access: [] },
    { ...credentials, expires: "never" },
  ]) {
    expect(isLocalState({ ...state, registrations: [{ clientId, credentials: bad }] })).toBe(false);
  }
});

it("checks loopback state and issued client identity and handles denied consent", () => {
  expect(
    verifyCallback(
      new URLSearchParams({ state: "pending", code: "mock", client_id: clientId }),
      "pending",
    ),
  ).toEqual({ code: "mock", clientId });
  expect(() =>
    verifyCallback(new URLSearchParams({ state: "other", code: "mock" }), "pending", clientId),
  ).toThrow("state");
  expect(() =>
    verifyCallback(
      new URLSearchParams({ state: "pending", code: "mock", client_id: "other" }),
      "pending",
      clientId,
    ),
  ).toThrow("registration");
  expect(() =>
    verifyCallback(new URLSearchParams({ state: "pending", error: "access_denied" }), "pending"),
  ).toThrow("declined");
});

it("exchanges PKCE authorization, verifies signed identity, and checks granted permission", async () => {
  const local = session();
  const pair = await generateKeyPair("RS256", { extractable: true });
  const key = { ...(await exportJWK(pair.publicKey)), kid: "local-key", alg: "RS256" };
  let authorize: URL;
  let scope = granted;
  let nonce = "";
  const transport: Transport = vi.fn(async (url, init) => {
    if (url.endsWith("jwks.json")) return Response.json({ keys: [key] });
    const params = new URLSearchParams(String(init?.body));
    expect(params.get("redirect_uri")).toBe(uri);
    expect(params.get("client_id")).toBe(clientId);
    const verifier = params.get("code_verifier");
    assert(verifier);
    const challenge = Buffer.from(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
    ).toString("base64url");
    expect(authorize.searchParams.get("code_challenge")).toBe(challenge);
    const identity = await new SignJWT({ nonce, email: "fixture@example.invalid" })
      .setIssuer(issuer)
      .setAudience(clientId)
      .setSubject("mock-subject")
      .setIssuedAt()
      .setExpirationTime("1h")
      .setProtectedHeader({ alg: "RS256", kid: key.kid })
      .sign(pair.privateKey);
    return Response.json({ ...tokens, scope, id_token: identity });
  });
  const auth = new ChatGPTAuth(
    local,
    transport,
    async () => ({
      uri,
      result: Promise.resolve({ code: "mock-code", clientId }),
      close() {},
    }),
    async (url) => {
      authorize = new URL(url);
      const received = authorize.searchParams.get("nonce");
      assert(received);
      nonce = received;
      expect(authorize.origin).toBe(issuer);
      expect(authorize.searchParams.get("ext_agent_host_id")).toMatch(/^urn:uuid:/);
    },
  );
  expect(await auth.signIn()).toBe(true);
  expect(await auth.status()).toMatchObject({
    active: clientId,
    connected: true,
    profiles: [{ account: "fixture@example.invalid", connected: true }],
  });
  expect(await auth.access()).toMatchObject({ token: tokens.access_token });
  scope = "openid email";
  expect(await auth.signIn(clientId)).toBe(false);
  expect((await auth.status()).profiles[0].connected).toBe(false);
  await expect(auth.access()).rejects.toThrow("allow plan usage");
});

it("rotates refresh tokens, retains a transient failure, and reconnects after invalid grant", async () => {
  const state = linked();
  state.registrations[0].credentials.expires = 0;
  const local = session(state);
  const transport = vi
    .fn<Transport>()
    .mockResolvedValueOnce(Response.json({ error: "unavailable" }, { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({
        ...tokens,
        access_token: "replacement-access",
        refresh_token: "replacement-refresh",
      }),
    )
    .mockResolvedValueOnce(Response.json({ error: "invalid_grant" }, { status: 401 }));
  const auth = new ChatGPTAuth(local, transport, vi.fn(), vi.fn());
  await expect(auth.access()).rejects.toThrow("authorize");
  expect((await local.read())?.registrations[0].credentials?.refresh).toBe("mock-refresh");
  expect((await auth.access()).token).toBe("replacement-access");
  const renewed = await local.read();
  assert(renewed?.registrations[0].credentials);
  expect(renewed.registrations[0].credentials.refresh).toBe("replacement-refresh");
  renewed.registrations[0].credentials.expires = 0;
  await local.write(renewed);
  await expect(auth.access()).rejects.toThrow("Reconnect");
  expect((await auth.status()).profiles[0].connected).toBe(false);
});

it("uses the official catalog and streaming endpoint and falls back only on unsupported format", async () => {
  const transport = vi
    .fn<Transport>()
    .mockResolvedValueOnce(
      Response.json({ models: [{ slug: "mock-model", display_name: "Mock", visibility: "list" }] }),
    )
    .mockResolvedValueOnce(
      Response.json(
        { error: { code: "unsupported_value", param: "text.format" } },
        { status: 400 },
      ),
    )
    .mockResolvedValueOnce(
      sse(
        { type: "response.output_text.delta", delta: "mock result" },
        { type: "response.completed" },
      ),
    );
  const auth = new ChatGPTAuth(session(linked()), transport, vi.fn(), vi.fn());
  const provider = new ChatGPTProvider(auth, transport);
  expect(await provider.generate("instructions", "mock input", undefined, { type: "object" })).toBe(
    "mock result",
  );
  const [, request] = transport.mock.calls[1];
  expect(request?.headers).toHaveProperty("authorization", "Bearer mock-access");
  expect(JSON.parse(String(request?.body))).toMatchObject({
    model: "mock-model",
    store: false,
    stream: true,
    text: { format: { type: "json_schema" } },
  });
  expect(transport.mock.calls.map(([url]) => url)).toEqual([
    "https://api.openai.com/v1/models",
    "https://api.openai.com/v1/responses",
    "https://api.openai.com/v1/responses",
  ]);
  expect(JSON.parse(String(transport.mock.calls[2][1]?.body))).not.toHaveProperty("text");
});

it("sends PDF and image data inline using the active account and Responses API", async () => {
  const transport = vi
    .fn<Transport>()
    .mockImplementation(async (url) =>
      url.endsWith("/models")
        ? Response.json({ models: [{ slug: "model", display_name: "Mock", visibility: "list" }] })
        : sse({ type: "response.output_text.delta", delta: "{}" }, { type: "response.completed" }),
    );
  const provider = new ChatGPTProvider(
    new ChatGPTAuth(session(linked()), transport, vi.fn(), vi.fn()),
    transport,
  );
  for (const mime of ["image/png", "image/jpeg", "application/pdf"] as const) {
    const dataUrl = `data:${mime};base64,AAAA`;
    await provider.generate("instructions", "options", undefined, {}, { mime, dataUrl });
    const last = transport.mock.calls.at(-1);
    assert(last);
    const [url, request] = last;
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect(JSON.parse(String(request?.body)).input[0].content).toEqual([
      { type: "input_text", text: "options" },
      mime === "application/pdf"
        ? { type: "input_file", filename: "source.pdf", file_data: dataUrl }
        : { type: "input_image", image_url: dataUrl, detail: "high" },
    ]);
  }
});

it("rejects truncated streams and reports plan usage failures without exposing provider payloads", async () => {
  const signal = new AbortController().signal;
  await expect(
    responseText(sse({ type: "response.output_text.delta", delta: "partial" }), signal),
  ).rejects.toThrow("before completion");
  await expect(
    responseText(
      sse({
        type: "response.failed",
        response: {
          error: {
            code: "subscription_sharing_usage_limit_exceeded",
            message: "private provider data",
          },
        },
      }),
      signal,
    ),
  ).rejects.toThrow("Manage usage");
});
