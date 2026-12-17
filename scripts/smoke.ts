/**
 * Live smoke test against a real NeoDB instance (read-only calls only).
 * Usage: pnpm build && node --env-file=.env scripts/smoke.ts [stdio|http]
 */
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const mode = process.argv[2] ?? "stdio";
const token = process.env.NEODB_TOKEN ?? "";
const neodbUrl = process.env.NEODB_URL ?? "https://neodb.social";
assert.ok(token, "NEODB_TOKEN must be set (e.g. node --env-file=.env scripts/smoke.ts)");

const client = new Client(
  { name: "smoke", version: "0.0.0" },
  { versionNegotiation: { mode: "auto" } },
);
let child: ReturnType<typeof spawn> | undefined;

if (mode === "http") {
  const port = "3999";
  child = spawn("node", ["dist/index.js"], {
    env: { ...getDefaultEnvironment(), MCP_TRANSPORT: "http", PORT: port, NEODB_URL: neodbUrl },
    stdio: ["ignore", "inherit", "inherit"],
  });
  await sleep(1000);
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
} else {
  await client.connect(
    new StdioClientTransport({
      command: "node",
      args: ["dist/index.js"],
      env: { ...getDefaultEnvironment(), NEODB_TOKEN: token, NEODB_URL: neodbUrl },
    }),
  );
}

try {
  const { tools } = await client.listTools();
  console.error(`tools: ${tools.map((t) => t.name).join(", ")}`);
  const me = await client.callTool({ name: "neodb_get_me", arguments: {} });
  assert.ok(!me.isError, `neodb_get_me failed: ${JSON.stringify(me.content)}`);
  const text = (me.content as Array<{ text: string }>)[0]?.text ?? "";
  assert.ok(!text.includes(token), "token leaked into output");
  const data = JSON.parse(text) as { username: string; preferences: unknown };
  console.error(
    `neodb_get_me ok: user=${data.username} preferences=${JSON.stringify(data.preferences)}`,
  );
  console.error(`smoke (${mode}) passed`);
} finally {
  await client.close();
  child?.kill();
}
