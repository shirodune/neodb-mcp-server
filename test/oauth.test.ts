import { createHash } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";
import { NeoDBClient } from "../src/client.ts";
import type { OAuthConfig } from "../src/config.ts";
import { createHttpApp } from "../src/http.ts";
import { createOAuthServer, isPublicAddress, redirectAllowed } from "../src/oauth.ts";
import { createServer } from "../src/server.ts";
import me from "./fixtures/me.json" with { type: "json" };
import preference from "./fixtures/preference.json" with { type: "json" };
import { BASE_URL } from "./helpers.ts";

const CLIENT_ID = "https://client.test/oauth/metadata.json";
const REDIRECT = "https://client.test/callback";
const VERIFIER = "v".repeat(50);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const NEODB_TOKEN = "neodb-token-from-oauth";
const SECRET = Buffer.alloc(32, 7);

let server: Server | undefined;
afterEach(() => server?.close());

interface Setup {
  clientDoc?: Record<string, unknown>;
  /** Replaces the client document response (e.g. a failure). */
  clientFetch?: () => Promise<Response>;
  addresses?: string[];
  lookup?: (hostname: string) => Promise<string[]>;
  clientDocTimeoutMs?: number;
  publicUrl?: string;
  allowedUsers?: string[];
  meStatus?: number;
  readOnly?: boolean;
  now?: () => number;
}

/** Starts the real HTTP app in OAuth mode on a random port; NeoDB and the client document are stubbed. */
async function start(setup: Setup = {}) {
  const neodbCalls: {
    method: string;
    path: string;
    auth: string | null;
    body: string;
    redirect?: string;
  }[] = [];
  const fakeFetch = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? "GET";
    if (url.href === CLIENT_ID) {
      if (setup.clientFetch) return setup.clientFetch();
      return Response.json(
        setup.clientDoc ?? {
          client_id: CLIENT_ID,
          client_name: "Test Client",
          redirect_uris: [REDIRECT],
        },
      );
    }
    neodbCalls.push({
      method,
      path: url.pathname,
      auth: new Headers(init?.headers).get("authorization"),
      body: init?.body ? String(init.body) : "",
      redirect: init?.redirect,
    });
    if (method === "POST" && url.pathname === "/oauth/token") {
      return Response.json({
        access_token: NEODB_TOKEN,
        token_type: "Bearer",
        scope: "read write",
      });
    }
    if (method === "POST" && url.pathname === "/oauth/revoke") return new Response("");
    if (url.pathname === "/api/me") {
      return setup.meStatus ? Response.json({}, { status: setup.meStatus }) : Response.json(me);
    }
    if (url.pathname === "/api/me/preference") return Response.json(preference);
    return Response.json({ detail: "Not Found" }, { status: 404 });
  };

  // The port is only known after listen, so the public URL is a fixed origin; it only shapes
  // the URLs in metadata, redirects and token audiences.
  const publicUrl = setup.publicUrl ?? "http://localhost";
  const config: OAuthConfig = {
    publicUrl,
    secret: SECRET,
    neodbClientId: "tk-app",
    neodbClientSecret: "app-secret",
    allowedUsers: setup.allowedUsers ?? [],
  };
  const oauth = createOAuthServer({
    config,
    baseUrl: BASE_URL,
    readOnly: setup.readOnly ?? false,
    fetch: fakeFetch,
    lookup: setup.lookup ?? (async () => setup.addresses ?? ["93.184.216.34"]),
    now: setup.now,
    clientDocTimeoutMs: setup.clientDocTimeoutMs,
  });
  const app = createHttpApp(
    { host: "127.0.0.1", allowedHosts: [] },
    (token) =>
      createServer(new NeoDBClient({ baseUrl: BASE_URL, token, fetch: fakeFetch }), {
        readOnly: false,
      }),
    oauth,
  );
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  const get = (path: string, cookie = "") =>
    fetch(base + path, { redirect: "manual", headers: { Cookie: cookie } });
  const post = (path: string, form: Record<string, string>, cookie = "") =>
    fetch(base + path, {
      method: "POST",
      redirect: "manual",
      // A browser submits our consent form with our own origin (checked by the Origin validation).
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: cookie,
        Origin: publicUrl,
      },
      body: new URLSearchParams(form),
    });
  return { base, get, post, neodbCalls, resource: `${publicUrl}/mcp` };
}

function authorizeQuery(overrides: Record<string, string> = {}): string {
  return new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT,
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    state: "client-state",
    resource: "http://localhost/mcp",
    ...overrides,
  }).toString();
}

function cookieFrom(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

/** Runs the browser part of the flow and returns the client redirect with our code. */
async function signIn(app: Awaited<ReturnType<typeof start>>, decision = "allow") {
  const consent = await app.get(`/oauth/authorize?${authorizeQuery({ resource: app.resource })}`);
  expect(consent.status).toBe(200);
  const html = await consent.text();
  const request = /name="request" value="([^"]+)"/.exec(html)?.[1] ?? "";
  const approved = await app.post("/oauth/authorize", { request, decision }, cookieFrom(consent));
  expect(approved.status).toBe(302);
  if (decision !== "allow") return new URL(approved.headers.get("location") ?? "");
  const toNeodb = new URL(approved.headers.get("location") ?? "");
  const callback = await app.get(
    `/oauth/callback?code=neodb-code&state=${encodeURIComponent(toNeodb.searchParams.get("state") ?? "")}`,
    cookieFrom(approved),
  );
  expect(callback.status).toBe(302);
  return new URL(callback.headers.get("location") ?? "");
}

async function redeem(app: Awaited<ReturnType<typeof start>>, code: string, verifier = VERIFIER) {
  const res = await app.post("/oauth/token", {
    grant_type: "authorization_code",
    code,
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT,
    code_verifier: verifier,
    resource: app.resource,
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe("OAuth metadata", () => {
  it("serves protected resource and authorization server metadata", async () => {
    const app = await start();
    const prm = await (await app.get("/.well-known/oauth-protected-resource/mcp")).json();
    expect(prm).toMatchObject({
      resource: "http://localhost/mcp",
      authorization_servers: ["http://localhost"],
    });
    const asm = await (await app.get("/.well-known/oauth-authorization-server")).json();
    expect(asm).toMatchObject({
      issuer: "http://localhost",
      authorization_endpoint: "http://localhost/oauth/authorize",
      token_endpoint: "http://localhost/oauth/token",
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
  });

  it("answers /mcp without a token with 401 and the metadata URL", async () => {
    const app = await start();
    const res = await fetch(`${app.base}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(
      'resource_metadata="http://localhost/.well-known/oauth-protected-resource/mcp"',
    );
  });
});

describe("OAuth sign-in", () => {
  it("runs consent → NeoDB → code → tokens → MCP calls with the NeoDB token", async () => {
    const app = await start();
    const consent = await app.get(`/oauth/authorize?${authorizeQuery()}`);
    const html = await consent.text();
    expect(html).toContain("Test Client");
    expect(html).toContain("client.test");
    expect(html).toContain(REDIRECT);
    expect(consent.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    // no-referrer would make browsers send "Origin: null" with the form, which is refused.
    expect(consent.headers.get("referrer-policy")).toBe("same-origin");
    expect(consent.headers.get("set-cookie")).toMatch(
      /^__Host-neodb-mcp-csrf=.+; Path=\/;.*Secure; HttpOnly; SameSite=Lax/,
    );

    const back = await signIn(app);
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get("state")).toBe("client-state");
    expect(back.searchParams.get("iss")).toBe("http://localhost");
    const upstream = app.neodbCalls.find((c) => c.path === "/oauth/token");
    expect(new URLSearchParams(upstream?.body)).toMatchObject(
      new URLSearchParams({
        grant_type: "authorization_code",
        code: "neodb-code",
        client_id: "tk-app",
        client_secret: "app-secret",
        redirect_uri: "http://localhost/oauth/callback",
      }),
    );

    const tokens = await redeem(app, back.searchParams.get("code") ?? "");
    expect(tokens.status).toBe(200);
    expect(tokens.body).toMatchObject({ token_type: "Bearer", expires_in: 3600 });
    expect(JSON.stringify(tokens.body)).not.toContain(NEODB_TOKEN);

    const transport = new StreamableHTTPClientTransport(new URL(`${app.base}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${tokens.body.access_token}` } },
    });
    const client = new Client(
      { name: "t", version: "0" },
      { versionNegotiation: { mode: "auto" } },
    );
    await client.connect(transport);
    await client.callTool({ name: "neodb_get_me", arguments: {} });
    await client.close();
    expect(app.neodbCalls.find((c) => c.path === "/api/me")?.auth).toBe(`Bearer ${NEODB_TOKEN}`);
  });

  it("asks NeoDB for read write, or read only in read-only mode", async () => {
    for (const [readOnly, scope] of [
      [false, "read write"],
      [true, "read"],
    ] as const) {
      const app = await start({ readOnly });
      const consent = await app.get(`/oauth/authorize?${authorizeQuery()}`);
      const request = /name="request" value="([^"]+)"/.exec(await consent.text())?.[1] ?? "";
      const approved = await app.post(
        "/oauth/authorize",
        { request, decision: "allow" },
        cookieFrom(consent),
      );
      const toNeodb = new URL(approved.headers.get("location") ?? "");
      expect(toNeodb.origin + toNeodb.pathname).toBe(`${BASE_URL}/oauth/authorize`);
      expect(toNeodb.searchParams.get("scope")).toBe(scope);
      expect(toNeodb.searchParams.get("redirect_uri")).toBe("http://localhost/oauth/callback");
      server?.close();
    }
  });

  it("sends access_denied back when the user denies", async () => {
    const app = await start();
    const back = await signIn(app, "deny");
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.get("state")).toBe("client-state");
    expect(app.neodbCalls).toHaveLength(0);
  });

  it("refuses the consent form without the browser's CSRF cookie", async () => {
    const app = await start();
    const consent = await app.get(`/oauth/authorize?${authorizeQuery()}`);
    const request = /name="request" value="([^"]+)"/.exec(await consent.text())?.[1] ?? "";
    const res = await app.post("/oauth/authorize", { request, decision: "allow" });
    expect(res.status).toBe(400);
  });

  it("refuses a callback without the state cookie", async () => {
    const app = await start();
    const consent = await app.get(`/oauth/authorize?${authorizeQuery()}`);
    const request = /name="request" value="([^"]+)"/.exec(await consent.text())?.[1] ?? "";
    const approved = await app.post(
      "/oauth/authorize",
      { request, decision: "allow" },
      cookieFrom(consent),
    );
    const state = new URL(approved.headers.get("location") ?? "").searchParams.get("state") ?? "";
    const res = await app.get(`/oauth/callback?code=x&state=${encodeURIComponent(state)}`);
    expect(res.status).toBe(400);
    expect(app.neodbCalls).toHaveLength(0);
  });

  it("rejects a wrong PKCE verifier, client or redirect at the token endpoint", async () => {
    const app = await start();
    const code = (await signIn(app)).searchParams.get("code") ?? "";
    expect((await redeem(app, code, "w".repeat(50))).body.error).toBe("invalid_grant");
    const wrongClient = await app.post("/oauth/token", {
      grant_type: "authorization_code",
      code,
      client_id: "https://other.test/doc.json",
      redirect_uri: REDIRECT,
      code_verifier: VERIFIER,
    });
    expect(wrongClient.status).toBe(400);
    const wrongRedirect = await app.post("/oauth/token", {
      grant_type: "authorization_code",
      code,
      client_id: CLIENT_ID,
      redirect_uri: "https://client.test/other",
      code_verifier: VERIFIER,
    });
    expect(((await wrongRedirect.json()) as { error: string }).error).toBe("invalid_grant");
    expect((await redeem(app, "not-a-code")).body.error).toBe("invalid_grant");
    // The code was not used up by the failed attempts.
    expect((await redeem(app, code)).status).toBe(200);
  });

  it("refreshes tokens, and refuses once NeoDB has revoked access", async () => {
    const app = await start();
    const code = (await signIn(app)).searchParams.get("code") ?? "";
    const { body } = await redeem(app, code);
    const refreshed = await app.post("/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: String(body.refresh_token),
      client_id: CLIENT_ID,
    });
    expect(refreshed.status).toBe(200);
    expect(await refreshed.json()).toMatchObject({ token_type: "Bearer" });

    const revoked = await start({ meStatus: 401 });
    const res = await revoked.post("/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: String(body.refresh_token),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_grant" });
  });

  it("does not accept a refresh token or a NeoDB token as an access token", async () => {
    const app = await start();
    const code = (await signIn(app)).searchParams.get("code") ?? "";
    const { body } = await redeem(app, code);
    for (const token of [String(body.refresh_token), NEODB_TOKEN, code]) {
      const res = await fetch(`${app.base}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: "{}",
      });
      expect(res.status).toBe(401);
    }
  });

  it("rejects expired codes and access tokens", async () => {
    let now = Date.now();
    const app = await start({ now: () => now });
    const code = (await signIn(app)).searchParams.get("code") ?? "";
    const { body } = await redeem(app, code);
    now += 61_000;
    expect((await redeem(app, code)).body.error).toBe("invalid_grant");
    now += 3600_000;
    const res = await fetch(`${app.base}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${body.access_token}` },
      body: "{}",
    });
    expect(res.status).toBe(401);
  });

  it("lets only OAUTH_ALLOWED_USERS sign in and revokes the NeoDB token of others", async () => {
    const allowed = await start({ allowedUsers: ["alice"] });
    expect((await signIn(allowed)).searchParams.get("code")).toBeTruthy();
    server?.close();

    const other = await start({ allowedUsers: ["bob"] });
    const back = await signIn(other);
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.get("code")).toBeNull();
    expect(other.neodbCalls.some((c) => c.path === "/oauth/revoke")).toBe(true);
  });
});

describe("OAuth client checks", () => {
  it("shows an error page (no redirect) for unverifiable clients", async () => {
    const cases: [Setup, Record<string, string>][] = [
      [{}, { client_id: "http://client.test/doc.json" }],
      [{ addresses: ["10.0.0.5"] }, {}],
      [{ clientDoc: { client_id: "https://evil.test/doc.json", redirect_uris: [REDIRECT] } }, {}],
      [{}, { redirect_uri: "https://evil.test/callback" }],
      [
        {
          clientDoc: {
            client_id: CLIENT_ID,
            redirect_uris: [REDIRECT],
            token_endpoint_auth_method: "client_secret_basic",
          },
        },
        {},
      ],
      [
        {
          clientDoc: {
            client_id: CLIENT_ID,
            redirect_uris: [REDIRECT],
            token_endpoint_auth_method: "none",
            token_endpoint_auth_methods_supported: ["private_key_jwt"],
          },
        },
        {},
      ],
    ];
    for (const [setup, query] of cases) {
      const app = await start(setup);
      const res = await app.get(`/oauth/authorize?${authorizeQuery(query)}`);
      expect(res.status).toBe(400);
      expect(res.headers.get("location")).toBeNull();
      server?.close();
    }
  });

  it("refuses a code or access token sealed by another deployment with the same secret", async () => {
    const other = await start({ publicUrl: "http://other.localhost" });
    const code = (await signIn(other)).searchParams.get("code") ?? "";
    const { body } = await redeem(other, code);
    expect(body.access_token).toBeTruthy();
    const code2 = (await signIn(other)).searchParams.get("code") ?? "";
    server?.close();

    const app = await start();
    expect((await redeem(app, code2)).body.error).toBe("invalid_grant");
    const res = await fetch(`${app.base}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${body.access_token}` },
      body: "{}",
    });
    expect(res.status).toBe(401);
  });

  it("never follows redirects on the NeoDB requests that carry the client secret", async () => {
    const app = await start({ allowedUsers: ["bob"] });
    await signIn(app);
    const secretCalls = app.neodbCalls.filter((c) => c.path.startsWith("/oauth/"));
    expect(secretCalls.map((c) => c.path)).toEqual(["/oauth/token", "/oauth/revoke"]);
    for (const call of secretCalls) expect(call.redirect).toBe("error");
  });

  it("limits the client document fetch: size, one deadline incl. DNS, no failure details", async () => {
    // An endless body: reading it all before checking the size would never finish.
    const chunk = new TextEncoder().encode("x".repeat(16_384));
    const big = await start({
      clientFetch: async () =>
        new Response(new ReadableStream({ pull: (controller) => controller.enqueue(chunk) })),
    });
    const tooBig = await big.get(`/oauth/authorize?${authorizeQuery()}`);
    expect(tooBig.status).toBe(400);
    expect(await tooBig.text()).toMatch(/too large/);
    server?.close();

    const slowDns = await start({
      lookup: () => new Promise(() => {}),
      clientDocTimeoutMs: 50,
    });
    const timedOut = await slowDns.get(`/oauth/authorize?${authorizeQuery()}`);
    expect(timedOut.status).toBe(400);
    expect(await timedOut.text()).toMatch(/did not answer in time/);
    server?.close();

    const refused = await start({
      clientFetch: async () => {
        throw new Error("connect ECONNREFUSED 10.1.2.3:443");
      },
    });
    const failed = await refused.get(`/oauth/authorize?${authorizeQuery()}`);
    const page = await failed.text();
    expect(failed.status).toBe(400);
    expect(page).toMatch(/could not fetch/);
    expect(page).not.toMatch(/ECONNREFUSED|10\.1\.2\.3/);
  });

  it("signs in a client that prefers private_key_jwt but supports none (ChatGPT, SEP-3149)", async () => {
    const app = await start({
      clientDoc: {
        client_id: CLIENT_ID,
        client_name: "ChatGPT",
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: "private_key_jwt",
        token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
      },
    });
    expect((await signIn(app)).searchParams.get("code")).toBeTruthy();
  });

  it("redirects request errors back to a verified client", async () => {
    const app = await start();
    for (const [query, error] of [
      [{ code_challenge_method: "plain" }, "invalid_request"],
      [{ response_type: "token" }, "unsupported_response_type"],
      [{ resource: "https://other.test/mcp" }, "invalid_target"],
    ] as const) {
      const res = await app.get(`/oauth/authorize?${authorizeQuery(query)}`);
      expect(res.status).toBe(302);
      expect(new URL(res.headers.get("location") ?? "").searchParams.get("error")).toBe(error);
    }
  });

  it("matches loopback redirects with any port, others exactly", () => {
    const registered = [
      "http://localhost/callback",
      "http://127.0.0.1/callback",
      "https://app.test/cb",
    ];
    expect(redirectAllowed("http://localhost:53682/callback", registered)).toBe(true);
    expect(redirectAllowed("http://[::1]:53682/callback", ["http://[::1]/callback"])).toBe(true);
    // Fragments and user info are never allowed (SPEC §6 M11).
    expect(redirectAllowed("http://localhost:53682/callback#x", registered)).toBe(false);
    expect(redirectAllowed("https://app.test/cb#", ["https://app.test/cb#"])).toBe(false);
    expect(redirectAllowed("http://u:p@localhost:53682/callback", registered)).toBe(false);
    expect(redirectAllowed("http://127.0.0.1:1234/callback", registered)).toBe(true);
    expect(redirectAllowed("http://localhost:53682/other", registered)).toBe(false);
    expect(redirectAllowed("https://app.test/cb", registered)).toBe(true);
    expect(redirectAllowed("https://app.test:444/cb", registered)).toBe(false);
  });

  it("treats only public addresses as public", () => {
    for (const a of ["93.184.216.34", "2606:4700::1111"]) expect(isPublicAddress(a)).toBe(true);
    for (const a of [
      "127.0.0.1",
      "10.1.2.3",
      "172.20.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "::1",
      "fd00::1",
      "fe80::1",
      "::ffff:127.0.0.1",
    ]) {
      expect(isPublicAddress(a)).toBe(false);
    }
  });
});
