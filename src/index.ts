#!/usr/bin/env node
/** Entry point: load config, then serve stdio (default) or Streamable HTTP. */

import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { NeoDBClient } from "./client.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { startHttp } from "./http.ts";
import { createServer } from "./server.ts";

function main(): void {
  const config = loadConfig();
  const options = { readOnly: config.readOnly };

  if (config.transport === "http") {
    if (config.token) {
      console.error(
        "[neodb-mcp-server] NEODB_TOKEN is ignored in HTTP mode; each request must send its own bearer token.",
      );
    }
    startHttp(config, (token) =>
      createServer(new NeoDBClient({ baseUrl: config.baseUrl, token }), options),
    );
    return;
  }

  // loadConfig guarantees a token in stdio mode.
  const client = new NeoDBClient({ baseUrl: config.baseUrl, token: config.token as string });
  serveStdio(() => createServer(client, options));
  console.error(`neodb-mcp-server running on stdio (instance: ${config.baseUrl})`);
}

try {
  main();
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(`[neodb-mcp-server] ${error.message}`);
    process.exit(1);
  }
  throw error;
}
