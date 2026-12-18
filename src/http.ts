/**
 * Stateless Streamable HTTP (SPEC §7.1): R1 takes the NeoDB token from each request's bearer
 * header; R2 (OAuth) accepts only access tokens this server issued (src/oauth.ts).
 */

import type { Server } from "node:http";
import { createMcpExpressApp, requireBearerAuth } from "@modelcontextprotocol/express";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { type AuthInfo, createMcpHandler, type McpServer } from "@modelcontextprotocol/server";
import type { Express, NextFunction, Request, Response } from "express";
import type { Config } from "./config.ts";
import type { OAuthServer } from "./oauth.ts";

const LOCALHOST_NAMES = ["localhost", "127.0.0.1", "[::1]"];

/** Builds a server for one request, acting as the owner of `token`. */
export type TokenServerFactory = (token: string) => McpServer | Promise<McpServer>;

export function createHttpApp(
  config: Pick<Config, "host" | "allowedHosts">,
  makeServer: TokenServerFactory,
  oauth?: OAuthServer,
): Express {
  const handler = createMcpHandler(({ authInfo }) => {
    // OAuth access tokens carry the NeoDB token inside; in R1 the bearer token is the NeoDB token.
    const neodbToken = oauth ? authInfo?.extra?.neodbToken : authInfo?.token;
    // The auth middleware guarantees a token; the check keeps the factory honest.
    if (typeof neodbToken !== "string" || !neodbToken) throw new Error("Missing NeoDB token");
    return makeServer(neodbToken);
  });
  const nodeHandler = toNodeHandler(handler, {
    onerror: (error) => console.error("[neodb-mcp-server] HTTP handler error:", error.message),
  });

  // Always validate Host and Origin (DNS-rebinding protection), whatever HOST is bound to:
  // the SDK skips the check for non-loopback binds unless hosts are listed explicitly.
  const hosts = [...LOCALHOST_NAMES, ...config.allowedHosts];
  if (oauth) hosts.push(oauth.resource.hostname);
  const app = createMcpExpressApp({
    host: config.host,
    allowedHosts: hosts,
    allowedOrigins: hosts,
  });
  const auth = oauth
    ? requireBearerAuth({
        verifier: oauth.verifier,
        expectedResource: oauth.resource,
        resourceMetadataUrl: oauth.resourceMetadataUrl,
      })
    : requireBearer;
  if (oauth) app.use(oauth.router);
  app.all("/mcp", auth, (req, res) => void nodeHandler(req, res, req.body));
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
  oauth?: OAuthServer,
): Server {
  const app = createHttpApp(config, makeServer, oauth);
  // Express 5 also calls this on a listen error, which the "error" handler below reports.
  const server = app.listen(config.port, config.host, (error?: Error) => {
    if (error) return;
    console.error(`neodb-mcp-server listening on http://${config.host}:${config.port}/mcp`);
    if (oauth) console.error(`OAuth sign-in on; clients connect to ${oauth.resource.href}`);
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
