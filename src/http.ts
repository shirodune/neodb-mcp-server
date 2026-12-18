/** R1: stateless Streamable HTTP with per-request bearer token passthrough (SPEC §7.1). */

import type { Server } from "node:http";
import { createMcpExpressApp } from "@modelcontextprotocol/express";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { type AuthInfo, createMcpHandler, type McpServer } from "@modelcontextprotocol/server";
import type { Express, NextFunction, Request, Response } from "express";
import type { Config } from "./config.ts";

const LOCALHOST_NAMES = ["localhost", "127.0.0.1", "[::1]"];

/** Builds a server for one request, acting as the owner of `token`. */
export type TokenServerFactory = (token: string) => McpServer | Promise<McpServer>;

export function createHttpApp(
  config: Pick<Config, "host" | "allowedHosts">,
  makeServer: TokenServerFactory,
): Express {
  const handler = createMcpHandler(({ authInfo }) => {
    // requireBearer guarantees a token; the check keeps the factory honest.
    if (!authInfo?.token) throw new Error("Missing bearer token");
    return makeServer(authInfo.token);
  });
  const nodeHandler = toNodeHandler(handler, {
    onerror: (error) => console.error("[neodb-mcp-server] HTTP handler error:", error.message),
  });

  // Always validate Host and Origin (DNS-rebinding protection), whatever HOST is bound to:
  // the SDK skips the check for non-loopback binds unless hosts are listed explicitly.
  const hosts = [...LOCALHOST_NAMES, ...config.allowedHosts];
  const app = createMcpExpressApp({
    host: config.host,
    allowedHosts: hosts,
    allowedOrigins: hosts,
  });
  app.all("/mcp", requireBearer, (req, res) => void nodeHandler(req, res, req.body));
  return app;
}

/** Rejects requests without `Authorization: Bearer <token>`; passes the token on as authInfo. */
function requireBearer(req: Request, res: Response, next: NextFunction): void {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.authorization ?? "");
  if (!match?.[1]) {
    res.status(401).set("WWW-Authenticate", 'Bearer realm="neodb-mcp-server"').json({
      error: "unauthorized",
      message: "Send your NeoDB personal access token as 'Authorization: Bearer <token>'.",
    });
    return;
  }
  const auth: AuthInfo = { token: match[1], clientId: "neodb-mcp-server", scopes: [] };
  (req as Request & { auth?: AuthInfo }).auth = auth;
  next();
}

export function startHttp(
  config: Pick<Config, "host" | "port" | "allowedHosts">,
  makeServer: TokenServerFactory,
): Server {
  const app = createHttpApp(config, makeServer);
  const server = app.listen(config.port, config.host, () => {
    console.error(`neodb-mcp-server listening on http://${config.host}:${config.port}/mcp`);
  });
  server.on("error", (error: NodeJS.ErrnoException) => {
    const hint = error.code === "EADDRINUSE" ? " (port already in use; set PORT)" : "";
    console.error(
      `[neodb-mcp-server] cannot listen on ${config.host}:${config.port}${hint}: ${error.message}`,
    );
    process.exit(1);
  });
  return server;
}
