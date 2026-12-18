/**
 * R2: OAuth sign-in (SPEC §6 M8). Toward MCP clients this server is an OAuth authorization
 * server (CIMD clients, PKCE S256); toward NeoDB it is a confidential OAuth client. Nothing is
 * stored: codes and tokens are sealed (AES-256-GCM) and carry the NeoDB token, which clients
 * never see.
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import {
  type AuthInfo,
  OAuthError,
  OAuthErrorCode,
  type OAuthTokenVerifier,
} from "@modelcontextprotocol/server";
import express, { type Request, type Response, type Router } from "express";
import { type FetchFn, NeoDBClient, NeoDBError } from "./client.ts";
import type { OAuthConfig } from "./config.ts";

const REQUEST_TTL = 10 * 60; // consent form and upstream state, seconds
const CODE_TTL = 60;
const ACCESS_TTL = 60 * 60;
const REFRESH_TTL = 90 * 24 * 60 * 60;
const CLIENT_DOC_MAX_BYTES = 64 * 1024;
const CLIENT_DOC_TIMEOUT_MS = 5_000;
const CSRF_COOKIE = "__Host-neodb-mcp-csrf";
const STATE_COOKIE = "__Host-neodb-mcp-state";
const PKCE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const PKCE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

export interface OAuthOptions {
  config: OAuthConfig;
  /** NeoDB instance base URL. */
  baseUrl: string;
  /** NEODB_READ_ONLY: ask NeoDB for read access only. */
  readOnly: boolean;
  /** Fetch for NeoDB and client metadata documents (tests). */
  fetch?: FetchFn;
  /** Resolves a hostname to its addresses (tests). */
  lookup?: (hostname: string) => Promise<string[]>;
  /** Current time in milliseconds (tests). */
  now?: () => number;
  /** Deadline for fetching a client metadata document, DNS included (tests). */
  clientDocTimeoutMs?: number;
}

export interface OAuthServer {
  /** Well-known metadata and the /oauth/* endpoints. */
  router: Router;
  /** Verifies access tokens for requireBearerAuth; the NeoDB token is in `extra.neodbToken`. */
  verifier: OAuthTokenVerifier;
  /** The canonical MCP endpoint: the audience of every access token. */
  resource: URL;
  resourceMetadataUrl: string;
}

interface AuthRequest {
  clientId: string;
  clientName: string;
  redirectUri: string;
  state?: string;
  codeChallenge: string;
}

interface Grant {
  neodbToken: string;
  clientId: string;
  aud: string;
}

export function createOAuthServer(options: OAuthOptions): OAuthServer {
  const { config, baseUrl } = options;
  const fetchFn = options.fetch ?? fetch;
  const lookup = options.lookup ?? defaultLookup;
  const now = options.now ?? Date.now;
  const issuer = config.publicUrl;
  const resource = `${issuer}/mcp`;
  const sealer = new Sealer(config.secret, resource, now);
  const clientDocTimeoutMs = options.clientDocTimeoutMs ?? CLIENT_DOC_TIMEOUT_MS;
  const resourceMetadataUrl = `${issuer}/.well-known/oauth-protected-resource/mcp`;
  const callbackUrl = `${issuer}/oauth/callback`;
  const neodbHost = new URL(baseUrl).host;
  const upstreamScope = options.readOnly ? "read" : "read write";

  const redirectToClient = (
    res: Response,
    redirectUri: string,
    params: Record<string, string | undefined>,
  ) => {
    const url = new URL(redirectUri);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) url.searchParams.set(key, value);
    }
    url.searchParams.set("iss", issuer);
    res.redirect(302, url.href);
  };

  const neodb = (token: string) => new NeoDBClient({ baseUrl, token, fetch: fetchFn });

  const issueTokens = (res: Response, grant: Grant) => {
    res.json({
      access_token: sealer.seal("access", grant, ACCESS_TTL),
      token_type: "Bearer",
      expires_in: ACCESS_TTL,
      refresh_token: sealer.seal("refresh", grant, REFRESH_TTL),
    });
  };

  const router = express.Router();

  const protectedResource = (_req: Request, res: Response) => {
    res.json({
      resource,
      authorization_servers: [issuer],
      bearer_methods_supported: ["header"],
      resource_name: `NeoDB (${neodbHost})`,
    });
  };
  router.get("/.well-known/oauth-protected-resource", protectedResource);
  router.get("/.well-known/oauth-protected-resource/mcp", protectedResource);

  router.get("/.well-known/oauth-authorization-server", (_req, res) => {
    res.json({
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
  });

  // Step 1: check the client (CIMD) and the request, then ask the user (our consent page).
  router.get("/oauth/authorize", async (req, res) => {
    const clientId = text(req.query.client_id);
    const redirectUri = text(req.query.redirect_uri);
    if (!clientId || !redirectUri) {
      return errorPage(res, 400, "The sign-in link is missing client_id or redirect_uri.");
    }
    let client: ClientMetadata;
    try {
      client = await loadClient(clientId, fetchFn, lookup, clientDocTimeoutMs);
    } catch (error) {
      return errorPage(res, 400, `The app could not be verified: ${(error as Error).message}`);
    }
    if (!redirectAllowed(redirectUri, client.redirectUris)) {
      return errorPage(res, 400, "redirect_uri is not one of the app's registered redirect URIs.");
    }
    // From here on, errors go back to the (verified) redirect URI.
    const state = text(req.query.state);
    const fail = (error: string, description: string) =>
      redirectToClient(res, redirectUri, { error, error_description: description, state });
    if (req.query.response_type !== "code") {
      return fail("unsupported_response_type", 'Only response_type "code" is supported.');
    }
    const codeChallenge = text(req.query.code_challenge);
    if (
      req.query.code_challenge_method !== "S256" ||
      !codeChallenge ||
      !PKCE_CHALLENGE.test(codeChallenge)
    ) {
      return fail("invalid_request", "PKCE with code_challenge_method S256 is required.");
    }
    if (req.query.resource !== undefined && !sameResource(text(req.query.resource), resource)) {
      return fail("invalid_target", `resource must be ${resource}.`);
    }

    const csrf = randomBytes(16).toString("base64url");
    setCookie(res, CSRF_COOKIE, csrf, REQUEST_TTL);
    const request: AuthRequest & { csrf: string } = {
      clientId,
      clientName: client.name,
      redirectUri,
      state,
      codeChallenge,
      csrf,
    };
    consentPage(res, {
      request: sealer.seal("request", request, REQUEST_TTL),
      clientName: client.name,
      clientHost: new URL(clientId).host,
      redirectUri,
      neodbHost,
      readOnly: options.readOnly,
    });
  });

  // Step 2: the user answered our consent page; on Allow, continue at NeoDB.
  router.post("/oauth/authorize", express.urlencoded({ extended: false }), (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const request = sealer.open<AuthRequest & { csrf: string }>("request", text(body.request));
    if (!request || !cookieMatches(req, CSRF_COOKIE, request.csrf)) {
      return errorPage(
        res,
        400,
        "This sign-in page has expired or was opened in another browser. Start again from your app.",
      );
    }
    clearCookie(res, CSRF_COOKIE);
    if (body.decision !== "allow") {
      return redirectToClient(res, request.redirectUri, {
        error: "access_denied",
        state: request.state,
      });
    }
    const nonce = randomBytes(16).toString("base64url");
    setCookie(res, STATE_COOKIE, nonce, REQUEST_TTL);
    const { csrf: _csrf, ...authRequest } = request;
    const upstream = new URL("/oauth/authorize", baseUrl);
    upstream.search = new URLSearchParams({
      response_type: "code",
      client_id: config.neodbClientId,
      redirect_uri: callbackUrl,
      scope: upstreamScope,
      state: sealer.seal("upstream", { ...authRequest, nonce }, REQUEST_TTL),
    }).toString();
    res.redirect(302, upstream.href);
  });

  // Step 3: NeoDB sends the user back; get the NeoDB token and hand the client our code.
  router.get("/oauth/callback", async (req, res) => {
    const request = sealer.open<AuthRequest & { nonce: string }>("upstream", text(req.query.state));
    if (!request || !cookieMatches(req, STATE_COOKIE, request.nonce)) {
      return errorPage(
        res,
        400,
        "This sign-in has expired or was started in another browser. Start again from your app.",
      );
    }
    clearCookie(res, STATE_COOKIE);
    const code = text(req.query.code);
    if (!code) {
      return redirectToClient(res, request.redirectUri, {
        error: "access_denied",
        state: request.state,
      });
    }

    let neodbToken: string;
    try {
      neodbToken = await exchangeUpstreamCode(code);
    } catch (error) {
      console.error(`[neodb-mcp-server] OAuth: ${(error as Error).message}`);
      return errorPage(res, 502, (error as Error).message);
    }

    if (config.allowedUsers.length > 0) {
      let username: string | undefined;
      try {
        username = (await neodb(neodbToken).get<{ username?: string }>("/api/me")).username;
      } catch (error) {
        return errorPage(
          res,
          502,
          `Could not read your NeoDB account: ${(error as Error).message}`,
        );
      }
      if (!username || !config.allowedUsers.includes(username.toLowerCase())) {
        await revokeUpstream(neodbToken);
        return redirectToClient(res, request.redirectUri, {
          error: "access_denied",
          error_description: "This NeoDB account may not use this server.",
          state: request.state,
        });
      }
    }

    const ourCode = sealer.seal(
      "code",
      {
        neodbToken,
        clientId: request.clientId,
        redirectUri: request.redirectUri,
        codeChallenge: request.codeChallenge,
      },
      CODE_TTL,
    );
    redirectToClient(res, request.redirectUri, { code: ourCode, state: request.state });
  });

  // Step 4: the client redeems our code (with its PKCE verifier) or a refresh token.
  router.post("/oauth/token", express.urlencoded({ extended: false }), async (req, res) => {
    res.set("Cache-Control", "no-store");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const tokenError = (status: number, error: string, description: string) =>
      res.status(status).json({ error, error_description: description });
    if (body.resource !== undefined && !sameResource(text(body.resource), resource)) {
      return tokenError(400, "invalid_target", `resource must be ${resource}.`);
    }

    if (body.grant_type === "authorization_code") {
      const code = sealer.open<{
        neodbToken: string;
        clientId: string;
        redirectUri: string;
        codeChallenge: string;
      }>("code", text(body.code));
      if (
        !code ||
        code.clientId !== body.client_id ||
        code.redirectUri !== body.redirect_uri ||
        !pkceMatches(text(body.code_verifier), code.codeChallenge)
      ) {
        return tokenError(
          400,
          "invalid_grant",
          "The code is invalid or expired, or client_id, redirect_uri or code_verifier does not match.",
        );
      }
      return issueTokens(res, {
        neodbToken: code.neodbToken,
        clientId: code.clientId,
        aud: resource,
      });
    }

    if (body.grant_type === "refresh_token") {
      const grant = sealer.open<Grant>("refresh", text(body.refresh_token));
      if (
        !grant ||
        grant.aud !== resource ||
        (body.client_id !== undefined && body.client_id !== grant.clientId)
      ) {
        return tokenError(
          400,
          "invalid_grant",
          "The refresh token is invalid or expired. Sign in again.",
        );
      }
      try {
        // NeoDB tokens never expire, but the user can revoke them: check before renewing.
        await neodb(grant.neodbToken).get("/api/me");
      } catch (error) {
        if (error instanceof NeoDBError && error.status === 401) {
          return tokenError(400, "invalid_grant", "Access was revoked on NeoDB. Sign in again.");
        }
        return tokenError(
          503,
          "temporarily_unavailable",
          "NeoDB could not be reached. Try again later.",
        );
      }
      return issueTokens(res, {
        neodbToken: grant.neodbToken,
        clientId: grant.clientId,
        aud: grant.aud,
      });
    }

    return tokenError(400, "unsupported_grant_type", "Use authorization_code or refresh_token.");
  });

  async function exchangeUpstreamCode(code: string): Promise<string> {
    const hint = `Check that this server's NeoDB app (NEODB_CLIENT_ID, or the one in the state file) is valid and has the redirect URI ${callbackUrl}.`;
    let response: globalThis.Response;
    try {
      response = await fetchFn(new URL("/oauth/token", baseUrl), {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          client_id: config.neodbClientId,
          client_secret: config.neodbClientSecret,
          redirect_uri: callbackUrl,
        }),
        // The body carries the client secret: never re-send it to another host (SPEC §6 M11).
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw new Error(`Could not reach NeoDB at ${baseUrl}: ${(error as Error).message}`);
    }
    const data = (await response.json().catch(() => ({}))) as {
      access_token?: unknown;
      error?: unknown;
    };
    if (!response.ok || typeof data.access_token !== "string") {
      const reason = typeof data.error === "string" ? ` (${data.error})` : "";
      throw new Error(`NeoDB did not issue a token: HTTP ${response.status}${reason}. ${hint}`);
    }
    return data.access_token;
  }

  async function revokeUpstream(neodbToken: string): Promise<void> {
    try {
      await fetchFn(new URL("/oauth/revoke", baseUrl), {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          token: neodbToken,
          client_id: config.neodbClientId,
          client_secret: config.neodbClientSecret,
        }),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      // Best effort: the user can still revoke it under Authorized apps.
    }
  }

  const verifier: OAuthTokenVerifier = {
    async verifyAccessToken(token: string): Promise<AuthInfo> {
      const grant = sealer.open<Grant>("access", token);
      if (!grant) {
        throw new OAuthError(
          OAuthErrorCode.InvalidToken,
          "The access token is invalid or expired.",
        );
      }
      return {
        token,
        clientId: grant.clientId,
        scopes: [],
        expiresAt: grant.exp,
        resource: new URL(grant.aud),
        extra: { neodbToken: grant.neodbToken },
      };
    },
  };

  return { router, verifier, resource: new URL(resource), resourceMetadataUrl };
}

/**
 * Encrypts and authenticates small JSON payloads. The kind and the audience are bound as
 * associated data, so a value sealed for another kind or deployment never opens (SPEC §6 M11).
 */
class Sealer {
  readonly #key: Buffer;
  readonly #audience: string;
  readonly #now: () => number;

  constructor(secret: Buffer, audience: string, now: () => number) {
    this.#key = Buffer.from(
      hkdfSync("sha256", secret, Buffer.alloc(0), "neodb-mcp-server oauth v1", 32),
    );
    this.#audience = audience;
    this.#now = now;
  }

  #aad(kind: string): Buffer {
    return Buffer.from(`${kind}\n${this.#audience}`);
  }

  seal(kind: string, payload: object, ttlSeconds: number): string {
    const exp = Math.floor(this.#now() / 1000) + ttlSeconds;
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, iv);
    cipher.setAAD(this.#aad(kind));
    const body = Buffer.concat([
      cipher.update(JSON.stringify({ ...payload, exp })),
      cipher.final(),
    ]);
    return Buffer.concat([iv, body, cipher.getAuthTag()]).toString("base64url");
  }

  /** The payload, or undefined if the value is not a sealed `kind` or has expired. */
  open<T>(kind: string, value: string | undefined): (T & { exp: number }) | undefined {
    if (!value) return undefined;
    try {
      const raw = Buffer.from(value, "base64url");
      if (raw.length < 12 + 16 + 2) return undefined;
      const decipher = createDecipheriv("aes-256-gcm", this.#key, raw.subarray(0, 12));
      decipher.setAAD(this.#aad(kind));
      decipher.setAuthTag(raw.subarray(raw.length - 16));
      const json = Buffer.concat([
        decipher.update(raw.subarray(12, raw.length - 16)),
        decipher.final(),
      ]);
      const payload = JSON.parse(json.toString("utf8")) as T & { exp: number };
      return payload.exp * 1000 > this.#now() ? payload : undefined;
    } catch {
      return undefined;
    }
  }
}

interface ClientMetadata {
  name: string;
  redirectUris: string[];
}

/** Fetches and checks a Client ID Metadata Document (CIMD); throws with a reason. */
async function loadClient(
  clientId: string,
  fetchFn: FetchFn,
  lookup: (hostname: string) => Promise<string[]>,
  timeoutMs: number,
): Promise<ClientMetadata> {
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    throw new Error("client_id must be the https URL of a client metadata document.");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    throw new Error("client_id must be the https URL of a client metadata document.");
  }
  // One deadline for DNS, connect and body (SPEC §6 M11).
  const deadline = AbortSignal.timeout(timeoutMs);
  // SSRF guard: only fetch from public addresses.
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = await untilAborted(lookup(hostname), deadline).catch(() => [] as string[]);
  if (deadline.aborted) throw new Error(`${url.host} did not answer in time.`);
  if (addresses.length === 0 || !addresses.every(isPublicAddress)) {
    throw new Error(`${url.host} does not resolve to a public address.`);
  }
  let response: globalThis.Response;
  let body: string;
  try {
    response = await fetchFn(url, {
      headers: { Accept: "application/json" },
      redirect: "error",
      signal: deadline,
    });
    body = response.ok ? await readLimited(response, CLIENT_DOC_MAX_BYTES) : "";
  } catch (error) {
    if (error instanceof TooLargeError) throw error;
    // The reason (refused, TLS, timeout) stays in the log: on the page it could map a private network.
    console.error(
      `[neodb-mcp-server] OAuth: fetching ${clientId} failed: ${(error as Error).message}`,
    );
    throw new Error(`could not fetch ${clientId}.`);
  }
  if (!response.ok) throw new Error(`${clientId} answered HTTP ${response.status}.`);
  let doc: Record<string, unknown>;
  try {
    doc = JSON.parse(body) as Record<string, unknown>;
  } catch {
    throw new Error("the client metadata document is not JSON.");
  }
  if (doc === null || typeof doc !== "object" || doc.client_id !== clientId) {
    throw new Error("the document's client_id does not match its URL.");
  }
  const redirectUris = doc.redirect_uris;
  if (
    !Array.isArray(redirectUris) ||
    redirectUris.length === 0 ||
    !redirectUris.every((u) => typeof u === "string")
  ) {
    throw new Error("the document has no redirect_uris.");
  }
  // MCP SEP-3149 (used by ChatGPT): the plural field lists every method the client can use and the
  // singular one is only a preference, so accept any client that can use "none".
  const methods = doc.token_endpoint_auth_methods_supported;
  const method = doc.token_endpoint_auth_method;
  const usesNone = Array.isArray(methods)
    ? methods.includes("none")
    : method === undefined || method === "none";
  if (!usesNone) {
    throw new Error(
      `the client cannot use token endpoint auth method "none" (got ${JSON.stringify(methods ?? method)}).`,
    );
  }
  const name =
    typeof doc.client_name === "string" && doc.client_name.trim()
      ? doc.client_name.trim()
      : url.host;
  return { name: name.slice(0, 100), redirectUris };
}

class TooLargeError extends Error {}

/** Reads a response body as UTF-8, stopping as soon as it exceeds maxBytes. */
async function readLimited(response: globalThis.Response, maxBytes: number): Promise<string> {
  const tooLarge = () => new TooLargeError("the client metadata document is too large.");
  if (Number(response.headers.get("content-length")) > maxBytes) throw tooLarge();
  if (!response.body) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Throwing inside the loop cancels the stream.
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > maxBytes) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Settles like `promise`, or rejects when `signal` aborts first. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    promise.then(resolve, reject);
  });
}

async function defaultLookup(hostname: string): Promise<string[]> {
  return (await dnsLookup(hostname, { all: true })).map((a) => a.address);
}

const NON_PUBLIC = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
] as const) {
  NON_PUBLIC.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 127],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  NON_PUBLIC.addSubnet(network, prefix, "ipv6");
}

/** False for loopback, private, link-local, CGNAT, multicast and reserved addresses. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  // IPv4-mapped IPv6 addresses are checked against the IPv4 rules by BlockList.
  return !NON_PUBLIC.check(address, family === 6 ? "ipv6" : "ipv4");
}

/**
 * Exact match, except that the port is ignored for http loopback redirects (RFC 8252).
 * A redirect URI with a fragment or user info is never allowed.
 */
export function redirectAllowed(requested: string, registered: string[]): boolean {
  let parsed: URL;
  try {
    parsed = new URL(requested);
  } catch {
    return false;
  }
  if (parsed.hash || requested.includes("#") || parsed.username || parsed.password) return false;
  if (registered.includes(requested)) return true;
  const loopback = (value: string): URL | undefined => {
    try {
      const url = new URL(value);
      return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
        ? url
        : undefined;
    } catch {
      return undefined;
    }
  };
  const want = loopback(requested);
  if (!want) return false;
  return registered.some((value) => {
    const have = loopback(value);
    return (
      have !== undefined &&
      have.hostname === want.hostname &&
      have.pathname === want.pathname &&
      have.search === want.search
    );
  });
}

function pkceMatches(verifier: string | undefined, challenge: string): boolean {
  if (!verifier || !PKCE_VERIFIER.test(verifier)) return false;
  return createHash("sha256").update(verifier).digest("base64url") === challenge;
}

function sameResource(value: string | undefined, resource: string): boolean {
  return value !== undefined && value.replace(/\/$/, "") === resource;
}

/** A single string query/body value, or undefined (missing, repeated or not a string). */
function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function setCookie(res: Response, name: string, value: string, maxAgeSeconds: number): void {
  res.append(
    "Set-Cookie",
    `${name}=${value}; Path=/; Max-Age=${maxAgeSeconds}; Secure; HttpOnly; SameSite=Lax`,
  );
}

function clearCookie(res: Response, name: string): void {
  setCookie(res, name, "", 0);
}

function cookieMatches(req: Request, name: string, expected: string): boolean {
  const value = (req.headers.cookie ?? "")
    .split(";")
    .map((part) => part.trim().split("="))
    .find(([key]) => key === name)?.[1];
  if (!value) return false;
  const a = Buffer.from(value);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  // Not no-referrer: browsers then send "Origin: null" with the consent form, which the Origin check refuses.
  "Referrer-Policy": "same-origin",
  "Cache-Control": "no-store",
};

const STYLE =
  "body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:3rem auto;padding:0 1rem;color:#222}" +
  "code{background:#f2f2f2;padding:0 .25rem;word-break:break-all}.warn{color:#a40}" +
  "button{font:inherit;padding:.5rem 1.25rem;margin-right:.5rem}.note{color:#666;font-size:.9rem}";

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
}

function errorPage(res: Response, status: number, message: string): void {
  res
    .status(status)
    .set(PAGE_HEADERS)
    .send(page("Sign-in failed", `<h1>Sign-in failed</h1><p>${escapeHtml(message)}</p>`));
}

function consentPage(
  res: Response,
  p: {
    request: string;
    clientName: string;
    clientHost: string;
    redirectUri: string;
    neodbHost: string;
    readOnly: boolean;
  },
): void {
  const name = escapeHtml(p.clientName);
  const access = p.readOnly ? "read your records" : "read and change your records";
  const loopback = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(p.redirectUri);
  const warning = loopback
    ? '<p class="warn">The access goes to a program on your own computer. Only allow this if you started it yourself, e.g. in Claude Code.</p>'
    : "";
  const body =
    `<h1>Allow ${name} to use your NeoDB account?</h1>` +
    `<p><strong>${name}</strong> (from <code>${escapeHtml(p.clientHost)}</code>) wants to ${access} on <strong>${escapeHtml(p.neodbHost)}</strong>.</p>` +
    `<p>If you allow it here and then on NeoDB, access is sent to:<br><code>${escapeHtml(p.redirectUri)}</code></p>` +
    warning +
    `<form method="post" action="/oauth/authorize"><input type="hidden" name="request" value="${escapeHtml(p.request)}">` +
    '<button type="submit" name="decision" value="allow">Allow</button>' +
    '<button type="submit" name="decision" value="deny">Deny</button></form>' +
    `<p class="note">Only allow this if you just connected NeoDB in ${name}. You can revoke access at any time on NeoDB under Account → Authorized apps.</p>`;
  res.status(200).set(PAGE_HEADERS).send(page("Connect to NeoDB", body));
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
