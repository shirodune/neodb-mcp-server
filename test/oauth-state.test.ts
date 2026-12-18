import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FetchFn } from "../src/client.ts";
import type { OAuthSettings } from "../src/config.ts";
import { resolveOAuthConfig } from "../src/oauth-state.ts";

const NEODB = "https://neodb.test";
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "neodb-mcp-state-"));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

const settings = (extra: Partial<OAuthSettings> = {}): OAuthSettings => ({
  publicUrl: "https://mcp.example.com",
  allowedUsers: ["alice"],
  stateDir: join(dir, "state"),
  ...extra,
});

/** A NeoDB that registers apps; records the calls. */
function neodb(status = 200) {
  const calls: { url: string; body: string; redirect?: string }[] = [];
  const fetch: FetchFn = async (input, init) => {
    calls.push({ url: String(input), body: String(init?.body), redirect: init?.redirect });
    if (status !== 200) return Response.json({ error: "nope" }, { status });
    return Response.json({
      id: "1",
      client_id: `tk-${calls.length}`,
      client_secret: `s-${calls.length}`,
    });
  };
  return { fetch, calls };
}

describe("resolveOAuthConfig (SPEC §6 M12)", () => {
  it("generates the secret and registers the app once, then reuses both", async () => {
    const upstream = neodb();
    const first = await resolveOAuthConfig(settings(), NEODB, upstream.fetch);
    expect(first.secret.length).toBe(32);
    expect(first).toMatchObject({ neodbClientId: "tk-1", neodbClientSecret: "s-1" });
    expect(upstream.calls).toHaveLength(1);
    const body = new URLSearchParams(upstream.calls[0]?.body);
    expect(upstream.calls[0]?.url).toBe(`${NEODB}/api/v1/apps`);
    expect(body.get("redirect_uris")).toBe("https://mcp.example.com/oauth/callback");
    expect(body.get("client_name")).toBe("neodb-mcp-server");
    expect(upstream.calls[0]?.redirect).toBe("error");

    const file = join(dir, "state", "oauth.json");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(join(dir, "state"))).mode & 0o777).toBe(0o700);

    const second = await resolveOAuthConfig(settings(), NEODB, upstream.fetch);
    expect(upstream.calls).toHaveLength(1);
    expect(second.secret.equals(first.secret)).toBe(true);
    expect(second.neodbClientId).toBe("tk-1");
  });

  it("registers a new app for a new PUBLIC_URL, keeping the secret", async () => {
    const upstream = neodb();
    const first = await resolveOAuthConfig(settings(), NEODB, upstream.fetch);
    const moved = await resolveOAuthConfig(
      settings({ publicUrl: "https://new.example.com" }),
      NEODB,
      upstream.fetch,
    );
    expect(upstream.calls).toHaveLength(2);
    expect(moved.neodbClientId).toBe("tk-2");
    expect(moved.secret.equals(first.secret)).toBe(true);
  });

  it("uses values from the environment without touching NeoDB or the state file", async () => {
    const upstream = neodb();
    const secret = Buffer.alloc(32, 9);
    const config = await resolveOAuthConfig(
      settings({ secret, neodbClientId: "env-id", neodbClientSecret: "env-secret" }),
      NEODB,
      upstream.fetch,
    );
    expect(config).toMatchObject({ neodbClientId: "env-id", neodbClientSecret: "env-secret" });
    expect(config.secret.equals(secret)).toBe(true);
    expect(upstream.calls).toHaveLength(0);
    await expect(stat(join(dir, "state"))).rejects.toThrow();
  });

  it("stops with an actionable error when registration fails, and saves nothing", async () => {
    const error = await resolveOAuthConfig(settings(), NEODB, neodb(422).fetch).catch(
      (e: Error) => e.message,
    );
    expect(error).toMatch(/Could not register.*HTTP 422.*NEODB_CLIENT_ID/);
    await expect(stat(join(dir, "state", "oauth.json"))).rejects.toThrow();
  });

  it("names the state file when it is not valid JSON", async () => {
    await resolveOAuthConfig(settings(), NEODB, neodb().fetch);
    const file = join(dir, "state", "oauth.json");
    await writeFile(file, "{oops");
    await expect(resolveOAuthConfig(settings(), NEODB, neodb().fetch)).rejects.toThrow(file);
    expect(await readFile(file, "utf8")).toBe("{oops");
  });
});
