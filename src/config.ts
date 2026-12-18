/** Server configuration, read from environment variables (SPEC §5). */

export type Transport = "stdio" | "http";

/** HTTP auth: the client sends a NeoDB token (R1), or signs in with OAuth (R2, SPEC §6 M8). */
export type AuthMode = "token" | "oauth";

export interface OAuthConfig {
  /** The server's public base URL (origin, no trailing slash); the MCP endpoint is `/mcp` under it. */
  publicUrl: string;
  /** Key material (≥ 32 bytes) for sealing codes and tokens. */
  secret: Buffer;
  /** This server's app on the NeoDB instance. */
  neodbClientId: string;
  neodbClientSecret: string;
  /** NeoDB usernames allowed to sign in (lowercase); empty = anyone on the instance. */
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
  oauth?: OAuthConfig;
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

const DEFAULT_BASE_URL = "https://neodb.social";

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const transport = parseTransport(env.MCP_TRANSPORT);
  const baseUrl = parseBaseUrl(env.NEODB_URL);
  const token = env.NEODB_TOKEN?.trim() || undefined;

  if (transport === "stdio" && !token) {
    throw new ConfigError(
      `NEODB_TOKEN is not set. Create a personal token at ${baseUrl}/account/preferences/apps/create ` +
        "(Account > Authorized apps > Create personal token) and pass it in the NEODB_TOKEN environment variable.",
    );
  }

  const auth = parseAuthMode(env.MCP_AUTH);
  if (auth === "oauth" && transport !== "http") {
    throw new ConfigError("MCP_AUTH=oauth needs MCP_TRANSPORT=http.");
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

function parseOAuth(env: NodeJS.ProcessEnv): OAuthConfig {
  const required = (name: string): string => {
    const value = env[name]?.trim();
    if (!value)
      throw new ConfigError(`MCP_AUTH=oauth needs ${name} (see the README, "Sign-in with OAuth").`);
    return value;
  };
  const publicUrl = parsePublicUrl(required("PUBLIC_URL"));
  const secret = Buffer.from(required("OAUTH_SECRET"), "base64");
  if (secret.length < 32) {
    throw new ConfigError(
      "OAUTH_SECRET must be at least 32 random bytes, base64-encoded. Generate one with: openssl rand -base64 32",
    );
  }
  return {
    publicUrl,
    secret,
    neodbClientId: required("NEODB_CLIENT_ID"),
    neodbClientSecret: required("NEODB_CLIENT_SECRET"),
    allowedUsers: (env.OAUTH_ALLOWED_USERS ?? "")
      .split(",")
      .map((u) => u.trim().replace(/^@/, "").toLowerCase())
      .filter(Boolean),
  };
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

function parseTransport(value: string | undefined): Transport {
  const v = value?.trim().toLowerCase() || "stdio";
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
