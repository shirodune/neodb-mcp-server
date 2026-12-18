import { describe, expect, it } from "vitest";
import { NeoDBClient, NeoDBError } from "../src/client.ts";
import { BASE_URL, stubFetch, TOKEN } from "./helpers.ts";

function client(routes: Parameters<typeof stubFetch>[0]) {
  const stub = stubFetch(routes);
  return {
    neodb: new NeoDBClient({ baseUrl: BASE_URL, token: TOKEN, fetch: stub.fetch }),
    ...stub,
  };
}

describe("NeoDBClient", () => {
  it("never puts the token in error messages (SPEC §6 M11)", async () => {
    const transport = new NeoDBClient({
      baseUrl: BASE_URL,
      token: TOKEN,
      fetch: async () => {
        throw new Error(`Headers.append: "Bearer ${TOKEN}" is an invalid header value.`);
      },
    });
    const sent = await transport.get("/api/me").catch((e: Error) => e.message);
    expect(sent).toContain("Bearer ***");
    expect(sent).not.toContain(TOKEN);

    const { neodb } = client({
      "GET /api/me": () => Response.json({ detail: `bad token ${TOKEN}` }, { status: 400 }),
    });
    const echoed = await neodb.get("/api/me").catch((e: Error) => e.message);
    expect(echoed).toContain("bad token ***");
    expect(echoed).not.toContain(TOKEN);
  });

  it("sends the bearer token and query parameters, skipping undefined ones", async () => {
    const { neodb, calls } = client({ "GET /api/catalog/search": () => ({ data: [] }) });
    await neodb.get("/api/catalog/search", {
      query: { query: "三体", page: 2, category: undefined },
    });
    const [call] = calls;
    expect(call?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(call?.url.searchParams.get("query")).toBe("三体");
    expect(call?.url.searchParams.get("page")).toBe("2");
    expect(call?.url.searchParams.has("category")).toBe(false);
  });

  it("sends JSON bodies", async () => {
    const { neodb, calls } = client({ "POST /api/me/shelf/item/abc": () => ({ message: "OK" }) });
    await neodb.request("POST", "/api/me/shelf/item/abc", { body: { shelf_type: "wishlist" } });
    expect(calls[0]?.headers.get("content-type")).toBe("application/json");
    expect(calls[0]?.body).toEqual({ shelf_type: "wishlist" });
  });

  it("returns undefined for empty responses", async () => {
    const { neodb } = client({
      "DELETE /api/me/shelf/item/abc": () => new Response(null, { status: 204 }),
    });
    await expect(neodb.request("DELETE", "/api/me/shelf/item/abc")).resolves.toBeUndefined();
  });

  it.each([
    [
      401,
      /invalid or revoked, or it is read-only.*https:\/\/neodb\.test\/account\/preferences\/apps\/create/,
    ],
    [403, /Permission denied/],
    [404, /Not found.*NeoDB said: Item not found/],
    [429, /rate limit/],
    [502, /server error/],
  ])("maps HTTP %i to an actionable message without the token", async (status, pattern) => {
    const { neodb } = client({
      "GET /api/x": () => Response.json({ message: "Item not found" }, { status }),
    });
    const error = await neodb.get("/api/x").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NeoDBError);
    expect((error as NeoDBError).status).toBe(status);
    expect((error as Error).message).toMatch(pattern);
    expect((error as Error).message).not.toContain(TOKEN);
  });

  it("turns non-JSON success bodies into a NeoDBError", async () => {
    const { neodb } = client({ "GET /api/me": () => new Response("<html>login</html>") });
    await expect(neodb.get("/api/me")).rejects.toThrow(/non-JSON response.*NEODB_URL/);
  });

  it("reports network failures with a hint", async () => {
    const neodb = new NeoDBClient({
      baseUrl: BASE_URL,
      token: TOKEN,
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    await expect(neodb.get("/api/me")).rejects.toThrow(/Could not reach NeoDB.*NEODB_URL/);
  });

  it("times out slow requests", async () => {
    const neodb = new NeoDBClient({
      baseUrl: BASE_URL,
      token: TOKEN,
      timeoutMs: 20,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    });
    await expect(neodb.get("/api/me")).rejects.toThrow(/did not respond within 0.02 seconds/);
  });
});
