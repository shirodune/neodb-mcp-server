import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { type FetchFn, NeoDBClient } from "../src/client.ts";
import { createServer, type ServerOptions } from "../src/server.ts";

export const BASE_URL = "https://neodb.test";
export const TOKEN = "test-token-123";

export interface RecordedCall {
  method: string;
  url: URL;
  headers: Headers;
  body: unknown;
}

type Route = (call: RecordedCall) => Response | unknown;

/** A fake fetch serving `routes` keyed by "METHOD /path" (query string ignored). */
export function stubFetch(routes: Record<string, Route>): {
  fetch: FetchFn;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const fetch: FetchFn = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? "GET";
    const call: RecordedCall = {
      method,
      url,
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const route = routes[`${method} ${url.pathname}`];
    if (!route) return Response.json({ detail: "Not Found" }, { status: 404 });
    const result = route(call);
    return result instanceof Response ? result : Response.json(result);
  };
  return { fetch, calls };
}

/** Connects a real MCP client to the server in-process (no network, no subprocess). */
export async function connect(
  fetch: FetchFn,
  options: ServerOptions = { readOnly: false },
): Promise<Client> {
  const neodb = new NeoDBClient({ baseUrl: BASE_URL, token: TOKEN, fetch });
  const handler = createMcpHandler(() => createServer(neodb, options));
  const transport = new StreamableHTTPClientTransport(new URL("http://mcp.test/mcp"), {
    fetch: (url, init) => handler.fetch(new Request(url, init)),
  });
  const client = new Client(
    { name: "test", version: "0.0.0" },
    { versionNegotiation: { mode: "auto" } },
  );
  await client.connect(transport);
  return client;
}

/** Parses the JSON text of a tool result. */
export function resultJson(result: { content?: unknown }): unknown {
  const [first] = result.content as Array<{ type: string; text: string }>;
  return JSON.parse(first?.text ?? "null");
}
