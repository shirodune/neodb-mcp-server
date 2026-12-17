/** Server configuration, read from environment variables (SPEC §5). */

export type Transport = "stdio" | "http";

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
  };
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
