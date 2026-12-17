import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";
import { NeoDBClient } from "../src/client.ts";
import { createHttpApp } from "../src/http.ts";
import { createServer } from "../src/server.ts";
import me from "./fixtures/me.json" with { type: "json" };
import preference from "./fixtures/preference.json" with { type: "json" };
import { BASE_URL, resultJson, stubFetch } from "./helpers.ts";

let server: Server | undefined;
afterEach(() => server?.close());

/** Starts the real HTTP app on a random localhost port; NeoDB itself is stubbed. */
async function start(allowedHosts: string[] = [], host = "127.0.0.1") {
  const neodb = stubFetch({
    "GET /api/me": () => me,
    "GET /api/me/preference": () => preference,
  });
  const app = createHttpApp({ host, allowedHosts }, (token) =>
    createServer(new NeoDBClient({ baseUrl: BASE_URL, token, fetch: neodb.fetch }), {
      readOnly: false,
    }),
  );
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/mcp`, port, neodbCalls: neodb.calls };
}

const initialize = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "t", version: "0" },
  },
};

/** POSTs an initialize request with node:http, which (unlike fetch) sends a custom Host header. */
function post(url: string, headers: Record<string, string> = {}): Promise<{ status: number }> {
  const body = JSON.stringify(initialize);
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "Content-Length": Buffer.byteLength(body),
          ...headers,
        },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve({ status: res.statusCode ?? 0 }));
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

describe("HTTP transport", () => {
  it("rejects requests without a bearer token", async () => {
    const { url } = await start();
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toMatch(/^Bearer/);
  });

  it("uses each client's own bearer token for NeoDB calls", async () => {
    const { url, neodbCalls } = await start();
    const connectAs = async (token: string) => {
      const client = new Client(
        { name: "t", version: "0" },
        { versionNegotiation: { mode: "auto" } },
      );
      await client.connect(
        new StreamableHTTPClientTransport(new URL(url), {
          requestInit: { headers: { Authorization: `Bearer ${token}` } },
        }),
      );
      return client;
    };
    const a = await connectAs("user-token-A");
    const b = await connectAs("user-token-B");
    const resultA = await a.callTool({ name: "neodb_get_me", arguments: {} });
    const callsAfterA = neodbCalls.length;
    await b.callTool({ name: "neodb_get_me", arguments: {} });
    expect(resultJson(resultA)).toMatchObject({ username: "alice" });
    const auth = neodbCalls.map((c) => c.headers.get("authorization"));
    expect(new Set(auth.slice(0, callsAfterA))).toEqual(new Set(["Bearer user-token-A"]));
    expect(new Set(auth.slice(callsAfterA))).toEqual(new Set(["Bearer user-token-B"]));
    await a.close();
    await b.close();
  });

  it("rejects unknown Host headers (DNS rebinding protection)", async () => {
    const { url } = await start();
    const res = await post(url, { Authorization: "Bearer t", Host: "evil.example.com" });
    expect(res.status).toBe(403);
  });

  it("accepts hosts listed in ALLOWED_HOSTS, and still localhost", async () => {
    const { url } = await start(["box.tailnet.ts.net"]);
    const viaTailnet = await post(url, { Authorization: "Bearer t", Host: "box.tailnet.ts.net" });
    expect(viaTailnet.status).toBe(200);
    const viaLocalhost = await post(url, { Authorization: "Bearer t" });
    expect(viaLocalhost.status).toBe(200);
  });

  it("validates Host even when bound to all interfaces without ALLOWED_HOSTS", async () => {
    const { url } = await start([], "0.0.0.0");
    const res = await post(url, { Authorization: "Bearer t", Host: "evil.example.com" });
    expect(res.status).toBe(403);
    const local = await post(url, { Authorization: "Bearer t" });
    expect(local.status).toBe(200);
  });

  it("matches ALLOWED_HOSTS regardless of port (tailscale serve sends host:port)", async () => {
    const { url } = await start(["box.tailnet.ts.net"]);
    const res = await post(url, { Authorization: "Bearer t", Host: "box.tailnet.ts.net:8443" });
    expect(res.status).toBe(200);
  });
});
