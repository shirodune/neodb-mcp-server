#!/usr/bin/env node
/** Entry point: load config, then serve stdio (default) or Streamable HTTP. */

import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { NeoDBClient } from "./client.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { startHttp } from "./http.ts";
import { createServer } from "./server.ts";
import { probeLibrarySearch } from "./tools/shelf.ts";

async function main(): Promise<void> {
  const config = loadConfig();
  const options = { readOnly: config.readOnly };

  if (config.transport === "http") {
    if (config.token) {
      console.error(
        "[neodb-mcp-server] NEODB_TOKEN is ignored in HTTP mode; each request must send its own bearer token.",
      );
    }
    startHttp(config, async (token) => {
      const client = new NeoDBClient({ baseUrl: config.baseUrl, token });
      // Asks NeoDB only when the cached result is missing or older than an hour.
      await probeLibrarySearch(client);
      return createServer(client, options);
    });
    return;
  }

  // loadConfig guarantees a token in stdio mode.
  const client = new NeoDBClient({ baseUrl: config.baseUrl, token: config.token as string });
  // Before serving, so an unavailable library search is left out of the tool list.
  await probeLibrarySearch(client);
  serveStdio(() => createServer(client, options));
  console.error(`neodb-mcp-server running on stdio (instance: ${config.baseUrl})`);
}

main().catch((error: unknown) => {
  if (error instanceof ConfigError) {
    console.error(`[neodb-mcp-server] ${error.message}`);
    process.exit(1);
  }
  throw error;
});
