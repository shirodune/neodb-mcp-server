/**
 * OAuth state file (SPEC §6 M12): fills in what the environment leaves out. A generated sealing
 * secret and the NeoDB app this server registered are kept in `<STATE_DIR>/oauth.json` (mode 600),
 * so OAuth mode needs only PUBLIC_URL and OAUTH_ALLOWED_USERS.
 */

import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FetchFn } from "./client.ts";
import { ConfigError, type OAuthConfig, type OAuthSettings, parseSecret } from "./config.ts";

interface NeodbApp {
  client_id: string;
  client_secret: string;
}

interface StateFile {
  secret?: string;
  /** Keyed by "<NEODB_URL> <PUBLIC_URL>/oauth/callback". */
  apps?: Record<string, NeodbApp>;
}

const APP_NAME = "neodb-mcp-server";
const APP_WEBSITE = "https://github.com/shirodune/neodb-mcp-server";

/** Completes the OAuth configuration; may register an app on NeoDB and write the state file. */
export async function resolveOAuthConfig(
  settings: OAuthSettings,
  baseUrl: string,
  fetchFn: FetchFn = fetch,
): Promise<OAuthConfig> {
  const file = join(settings.stateDir, "oauth.json");
  const needsState = !settings.secret || !settings.neodbClientId;
  const state = needsState ? await readState(file) : {};
  let changed = false;
  const notes: string[] = [];

  let secret = settings.secret;
  if (!secret && state.secret) secret = parseSecret(state.secret, `"secret" in ${file}`);
  if (!secret) {
    secret = randomBytes(32);
    state.secret = secret.toString("base64");
    changed = true;
    notes.push("generated a sealing secret");
  }

  let app: NeodbApp | undefined =
    settings.neodbClientId && settings.neodbClientSecret
      ? { client_id: settings.neodbClientId, client_secret: settings.neodbClientSecret }
      : undefined;
  if (!app) {
    const callback = `${settings.publicUrl}/oauth/callback`;
    const key = `${baseUrl} ${callback}`;
    app = state.apps?.[key];
    if (!app) {
      app = await registerApp(baseUrl, callback, fetchFn);
      state.apps = { ...state.apps, [key]: app };
      changed = true;
      notes.push(`registered this server as an app on ${baseUrl}`);
    }
  }

  if (changed) {
    await writeState(settings.stateDir, file, state);
    // Logged only once saved, so a failed start does not claim anything was kept.
    console.error(`[neodb-mcp-server] OAuth: ${notes.join(" and ")}; kept in ${file}`);
  }
  return {
    publicUrl: settings.publicUrl,
    secret,
    neodbClientId: app.client_id,
    neodbClientSecret: app.client_secret,
    allowedUsers: settings.allowedUsers,
  };
}

async function readState(file: string): Promise<StateFile> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new ConfigError(`Cannot read ${file}: ${(error as Error).message}`);
  }
  try {
    const state = JSON.parse(text) as StateFile;
    if (state && typeof state === "object" && !Array.isArray(state)) return state;
  } catch {
    // fall through
  }
  throw new ConfigError(
    `${file} is not valid JSON. Fix it, or delete it to start over (everyone then signs in again).`,
  );
}

/** Writes the file atomically: directory 700, file 600. */
async function writeState(dir: string, file: string, state: StateFile): Promise<void> {
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    await chmod(tmp, 0o600);
    await rename(tmp, file);
  } catch (error) {
    throw new ConfigError(
      `Cannot write ${file}: ${(error as Error).message}. Set STATE_DIR to a writable directory.`,
    );
  }
}

/** Registers this server as an OAuth app on the NeoDB instance (Mastodon-style, no auth needed). */
async function registerApp(baseUrl: string, callback: string, fetchFn: FetchFn): Promise<NeodbApp> {
  const failed = (reason: string) =>
    new ConfigError(
      `Could not register this server as an app on ${baseUrl}: ${reason}. ` +
        "Check NEODB_URL, or register one yourself and set NEODB_CLIENT_ID and NEODB_CLIENT_SECRET.",
    );
  let response: Response;
  try {
    response = await fetchFn(new URL("/api/v1/apps", baseUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({
        client_name: APP_NAME,
        redirect_uris: callback,
        website: APP_WEBSITE,
      }),
      // The answer carries a client secret: never follow it to another host.
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw failed((error as Error).message);
  }
  const data = (await response.json().catch(() => ({}))) as Partial<NeodbApp>;
  if (
    !response.ok ||
    typeof data.client_id !== "string" ||
    typeof data.client_secret !== "string"
  ) {
    throw failed(`HTTP ${response.status}`);
  }
  return { client_id: data.client_id, client_secret: data.client_secret };
}
