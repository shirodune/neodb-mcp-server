/** Server configuration, read from environment variables (SPEC §5). */

import { homedir } from "node:os";
import { join } from "node:path";

export type Transport = "stdio" | "http";

/** HTTP auth: the client sends a NeoDB token (R1), or signs in with OAuth (R2, SPEC §6 M8). */
export type AuthMode = "token" | "oauth";

/** OAuth settings from the environment; the secret and the NeoDB app may be missing (SPEC §6 M12). */
export interface OAuthSettings {
  /** The server's public base URL (origin, no trailing slash); the MCP endpoint is `/mcp` under it. */
  publicUrl: string;
  /** OAUTH_SECRET, if set. */
  secret?: Buffer;
  /** NEODB_CLIENT_ID / NEODB_CLIENT_SECRET, if set (both or neither). */
  neodbClientId?: string;
  neodbClientSecret?: string;
  /** NeoDB usernames allowed to sign in (lowercase, never empty). */
  allowedUsers: string[];
  /** Where the state file (generated secret, registered app) is kept. */
  stateDir: string;
}

/** Complete OAuth configuration, after the state file filled in what the environment left out. */
export interface OAuthConfig {
  publicUrl: string;
  /** Key material (≥ 32 bytes) for sealing codes and tokens. */
  secret: Buffer;
  /** This server's app on the NeoDB instance. */
  neodbClientId: string;
  neodbClientSecret: string;
  /** NeoDB usernames allowed to sign in (lowercase). */
  allowedUsers: string[];
}

export interface Config {
  /** NeoDB instance base URL, without trailing slash. */
  baseUrl: string;
  /** Personal access token; used in stdio mode only. */
  token: string | undefined;
  readOnly: boolean;
  transport: Transport;
  host: string;
  port: number;
  /** Extra hostnames accepted in the Host header (HTTP mode). */
  allowedHosts: string[];
  /** HTTP mode only. */
  auth: AuthMode;
  /** Set when auth is "oauth". */
  oauth?: OAuthSettings;
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

const DEFAULT_BASE_URL = "https://neodb.social";

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const auth = parseAuthMode(env.MCP_AUTH);
  // Sign-in only works over HTTP, so oauth implies it (SPEC §6 M12, D33).
  const transport = parseTransport(env.MCP_TRANSPORT, auth === "oauth" ? "http" : "stdio");
  if (auth === "oauth" && transport !== "http") {
    throw new ConfigError(
      "MCP_AUTH=oauth needs MCP_TRANSPORT=http (or leave MCP_TRANSPORT unset).",
    );
  }
  const baseUrl = parseBaseUrl(env.NEODB_URL);
  const token = env.NEODB_TOKEN?.trim() || undefined;

  if (transport === "stdio" && !token) {
    throw new ConfigError(
      `NEODB_TOKEN is not set. Create a personal token at ${baseUrl}/account/preferences/apps/create ` +
        "(Account > Authorized apps > Create personal token) and pass it in the NEODB_TOKEN environment variable.",
    );
  }

  return {
    baseUrl,
    token,
    readOnly: parseBoolean("NEODB_READ_ONLY", env.NEODB_READ_ONLY),
    transport,
    host: env.HOST?.trim() || "127.0.0.1",
    port: parsePort(env.PORT),
    allowedHosts: (env.ALLOWED_HOSTS ?? "")
      .split(",")
      .map((h) => h.trim())
      .filter(Boolean),
    auth,
    oauth: auth === "oauth" ? parseOAuth(env) : undefined,
  };
}

function parseAuthMode(value: string | undefined): AuthMode {
  const v = value?.trim().toLowerCase() || "token";
  if (v === "token" || v === "oauth") return v;
  throw new ConfigError(`MCP_AUTH must be "token" or "oauth", got "${value}".`);
}

function parseOAuth(env: NodeJS.ProcessEnv): OAuthSettings {
  const value = (name: string): string | undefined => env[name]?.trim() || undefined;
  const required = (name: string, why = ""): string => {
    const v = value(name);
    if (!v) {
      throw new ConfigError(
        `MCP_AUTH=oauth needs ${name}${why} (see the README, "Sign-in with OAuth").`,
      );
    }
    return v;
  };
  const publicUrl = parsePublicUrl(required("PUBLIC_URL"));
  // Required (D32): without it, anyone with an account on the instance could use the server.
  const allowedUsers = required("OAUTH_ALLOWED_USERS", ": the NeoDB usernames allowed to sign in")
    .split(",")
    .map((u) => u.trim().replace(/^@/, "").toLowerCase())
    .filter(Boolean);
  if (allowedUsers.length === 0) {
    throw new ConfigError("OAUTH_ALLOWED_USERS must list at least one NeoDB username.");
  }
  const rawSecret = value("OAUTH_SECRET");
  const secret = rawSecret === undefined ? undefined : parseSecret(rawSecret, "OAUTH_SECRET");
  const neodbClientId = value("NEODB_CLIENT_ID");
  const neodbClientSecret = value("NEODB_CLIENT_SECRET");
  if ((neodbClientId === undefined) !== (neodbClientSecret === undefined)) {
    throw new ConfigError(
      "Set both NEODB_CLIENT_ID and NEODB_CLIENT_SECRET, or neither (the server then registers its own app).",
    );
  }
  const stateDir =
    value("STATE_DIR") ??
    join(value("XDG_CONFIG_HOME") ?? join(homedir(), ".config"), "neodb-mcp-server");
  return { publicUrl, secret, neodbClientId, neodbClientSecret, allowedUsers, stateDir };
}

/** Decodes a base64 secret of at least 32 bytes. */
export function parseSecret(raw: string, source: string): Buffer {
  const secret = Buffer.from(raw, "base64");
  if (secret.length < 32) {
    throw new ConfigError(
      `${source} must be at least 32 random bytes, base64-encoded. Generate one with: openssl rand -base64 32`,
    );
  }
  return secret;
}

function parsePublicUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(
      `PUBLIC_URL is not a valid URL: "${raw}". Example: https://mcp.example.com`,
    );
  }
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new ConfigError(`PUBLIC_URL must use https (http only for localhost), got "${raw}".`);
  }
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new ConfigError(`PUBLIC_URL must be an origin without a path, got "${raw}".`);
  }
  return url.origin;
}

function parseTransport(value: string | undefined, fallback: Transport): Transport {
  const v = value?.trim().toLowerCase() || fallback;
  if (v === "stdio" || v === "http") return v;
  throw new ConfigError(`MCP_TRANSPORT must be "stdio" or "http", got "${value}".`);
}

function parseBaseUrl(value: string | undefined): string {
  const raw = value?.trim() || DEFAULT_BASE_URL;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(`NEODB_URL is not a valid URL: "${raw}". Example: https://neodb.social`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new ConfigError(`NEODB_URL must use http or https, got "${raw}".`);
  }
  return url.origin;
}

function parseBoolean(name: string, value: string | undefined): boolean {
  const v = value?.trim().toLowerCase();
  if (!v || v === "false" || v === "0") return false;
  if (v === "true" || v === "1") return true;
  throw new ConfigError(`${name} must be "true" or "false", got "${value}".`);
}

function parsePort(value: string | undefined): number {
  if (!value?.trim()) return 3000;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError(`PORT must be an integer between 1 and 65535, got "${value}".`);
  }
  return port;
}
