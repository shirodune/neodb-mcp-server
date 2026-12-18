/** Minimal NeoDB API client. All upstream HTTP goes through here (SPEC §7). */

export type FetchFn = typeof fetch;

export interface NeoDBClientOptions {
  baseUrl: string;
  token: string;
  fetch?: FetchFn;
  timeoutMs?: number;
}

export interface RequestOptions {
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  signal?: AbortSignal;
}

/** An upstream failure with a message the model can act on. Never contains the token. */
export class NeoDBError extends Error {
  override name = "NeoDBError";
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const USER_AGENT = "neodb-mcp-server";

export class NeoDBClient {
  readonly baseUrl: string;
  readonly #token: string;
  readonly #fetch: FetchFn;
  readonly #timeoutMs: number;

  constructor(options: NeoDBClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.#token = options.token;
    this.#fetch = options.fetch ?? fetch;
    this.#timeoutMs = options.timeoutMs ?? 30_000;
  }

  get<T>(path: string, options: Omit<RequestOptions, "body"> = {}): Promise<T> {
    return this.request<T>("GET", path, options);
  }

  async request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
    return (await this.send<T>(method, path, options)).data;
  }

  /** Like request(), but also returns the HTTP status (e.g. to tell 202 Accepted from 200). */
  async send<T>(
    method: string,
    path: string,
    options: RequestOptions = {},
  ): Promise<{ status: number; data: T }> {
    const url = new URL(path, this.baseUrl);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.#token}`,
      Accept: "application/json",
      "User-Agent": USER_AGENT,
    };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";

    const timeout = AbortSignal.timeout(this.#timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;

    let response: Response;
    try {
      response = await this.#fetch(url, {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal,
      });
    } catch (error) {
      if (timeout.aborted) {
        throw new NeoDBError(
          0,
          `NeoDB (${this.baseUrl}) did not respond within ${this.#timeoutMs / 1000} seconds. Try again later.`,
        );
      }
      if (options.signal?.aborted) throw error;
      throw new NeoDBError(
        0,
        `Could not reach NeoDB at ${this.baseUrl}: ${this.#redact((error as Error).message)}. Check NEODB_URL and the network.`,
      );
    }

    if (!response.ok) {
      throw new NeoDBError(response.status, this.#redact(await this.#errorMessage(response)));
    }
    const text = response.status === 204 ? "" : await response.text();
    if (!text) return { status: response.status, data: undefined as T };
    try {
      return { status: response.status, data: JSON.parse(text) as T };
    } catch {
      throw new NeoDBError(
        response.status,
        `NeoDB returned a non-JSON response (HTTP ${response.status}). Check that NEODB_URL points to a NeoDB instance.`,
      );
    }
  }

  /** Replaces the token in text that may echo request headers (SPEC §6 M11). */
  #redact(text: string): string {
    return this.#token ? text.split(this.#token).join("***") : text;
  }

  async #errorMessage(response: Response): Promise<string> {
    const detail = await readDetail(response);
    const suffix = detail ? ` NeoDB said: ${detail}` : "";
    switch (response.status) {
      case 401:
        return (
          "NeoDB rejected the access token (HTTP 401): it is invalid or revoked, or it is read-only " +
          `and this is a write. Create a token at ${this.baseUrl}/account/preferences/apps/create (Account > Authorized apps > Create personal token), with full access for writes.${suffix}`
        );
      case 403:
        return `Permission denied (HTTP 403).${suffix}`;
      case 404:
        return `Not found (HTTP 404). Check the uuid or URL.${suffix}`;
      case 429:
        return `NeoDB rate limit reached (HTTP 429). Wait a minute and retry.${suffix}`;
      default:
        if (response.status >= 500) {
          return `NeoDB server error (HTTP ${response.status}). Try again later.${suffix}`;
        }
        return `NeoDB request failed (HTTP ${response.status}).${suffix}`;
    }
  }
}

/** Extracts a short human-readable message from an error body, if any. */
async function readDetail(response: Response): Promise<string | undefined> {
  let text: string;
  try {
    text = await response.text();
  } catch {
    return undefined;
  }
  if (!text) return undefined;
  try {
    const body = JSON.parse(text) as { message?: unknown; detail?: unknown };
    const msg = body.message ?? body.detail;
    if (typeof msg === "string") return msg.slice(0, 300);
  } catch {
    // not JSON
  }
  return undefined;
}
