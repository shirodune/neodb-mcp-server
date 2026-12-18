import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.ts";

describe("loadConfig", () => {
  it("applies defaults for stdio", () => {
    expect(loadConfig({ NEODB_TOKEN: "t" })).toEqual({
      baseUrl: "https://neodb.social",
      token: "t",
      readOnly: false,
      transport: "stdio",
      host: "127.0.0.1",
      port: 3000,
      allowedHosts: [],
      auth: "token",
      oauth: undefined,
    });
  });

  it("requires a token in stdio mode, with a hint where to get one", () => {
    expect(() => loadConfig({ NEODB_URL: "https://eggplant.place" })).toThrow(
      /NEODB_TOKEN is not set.*https:\/\/eggplant\.place\/account\/preferences\/apps\/create/,
    );
  });

  it("does not require a token in http mode", () => {
    const config = loadConfig({ MCP_TRANSPORT: "http", PORT: "8080", HOST: "0.0.0.0" });
    expect(config).toMatchObject({
      transport: "http",
      token: undefined,
      port: 8080,
      host: "0.0.0.0",
    });
  });

  it("normalizes NEODB_URL to its origin", () => {
    expect(loadConfig({ NEODB_TOKEN: "t", NEODB_URL: "https://neodb.social/" }).baseUrl).toBe(
      "https://neodb.social",
    );
  });

  it("parses ALLOWED_HOSTS and NEODB_READ_ONLY", () => {
    const config = loadConfig({
      NEODB_TOKEN: "t",
      ALLOWED_HOSTS: " box.tailnet.ts.net, mcp.example.com ,",
      NEODB_READ_ONLY: "true",
    });
    expect(config.allowedHosts).toEqual(["box.tailnet.ts.net", "mcp.example.com"]);
    expect(config.readOnly).toBe(true);
  });

  it.each([
    [{ MCP_TRANSPORT: "sse" }],
    [{ NEODB_URL: "not a url" }],
    [{ NEODB_URL: "ftp://neodb.social" }],
    [{ PORT: "70000" }],
    [{ NEODB_READ_ONLY: "yes" }],
  ])("rejects invalid values %o", (env) => {
    expect(() => loadConfig({ NEODB_TOKEN: "t", ...env })).toThrow(ConfigError);
  });

  describe("MCP_AUTH=oauth", () => {
    const env = {
      MCP_TRANSPORT: "http",
      MCP_AUTH: "oauth",
      PUBLIC_URL: "https://mcp.example.com/",
      OAUTH_SECRET: Buffer.alloc(32, 1).toString("base64"),
      NEODB_CLIENT_ID: "tk-1",
      NEODB_CLIENT_SECRET: "s",
      OAUTH_ALLOWED_USERS: "Alice, @bob",
    };

    it("parses the OAuth settings", () => {
      expect(loadConfig(env)).toMatchObject({
        auth: "oauth",
        oauth: {
          publicUrl: "https://mcp.example.com",
          neodbClientId: "tk-1",
          neodbClientSecret: "s",
          allowedUsers: ["alice", "bob"],
        },
      });
    });

    it("needs only PUBLIC_URL and OAUTH_ALLOWED_USERS, and implies HTTP (M12)", () => {
      const config = loadConfig({
        MCP_AUTH: "oauth",
        PUBLIC_URL: "https://mcp.example.com",
        OAUTH_ALLOWED_USERS: "alice",
        HOME: "/home/someone",
        XDG_CONFIG_HOME: "/cfg",
      });
      expect(config.transport).toBe("http");
      expect(config.oauth).toMatchObject({
        secret: undefined,
        neodbClientId: undefined,
        neodbClientSecret: undefined,
        stateDir: "/cfg/neodb-mcp-server",
      });
      expect(loadConfig({ ...env, STATE_DIR: "/srv/state" }).oauth?.stateDir).toBe("/srv/state");
    });

    it("refuses stdio, a missing PUBLIC_URL or allowlist, and one client variable alone", () => {
      expect(() => loadConfig({ ...env, MCP_TRANSPORT: "stdio", NEODB_TOKEN: "t" })).toThrow(
        /MCP_TRANSPORT=http/,
      );
      for (const name of ["PUBLIC_URL", "OAUTH_ALLOWED_USERS"]) {
        expect(() => loadConfig({ ...env, [name]: "" })).toThrow(new RegExp(name));
      }
      expect(() => loadConfig({ ...env, OAUTH_ALLOWED_USERS: " , @ " })).toThrow(/at least one/);
      expect(() => loadConfig({ ...env, NEODB_CLIENT_SECRET: "" })).toThrow(/both/);
    });

    it("rejects a short secret and a non-https or path-bearing PUBLIC_URL", () => {
      expect(() => loadConfig({ ...env, OAUTH_SECRET: "c2hvcnQ=" })).toThrow(/at least 32/);
      expect(() => loadConfig({ ...env, PUBLIC_URL: "http://mcp.example.com" })).toThrow(/https/);
      expect(() => loadConfig({ ...env, PUBLIC_URL: "https://mcp.example.com/neodb" })).toThrow(
        /without a path/,
      );
      expect(loadConfig({ ...env, PUBLIC_URL: "http://localhost:3000" }).oauth?.publicUrl).toBe(
        "http://localhost:3000",
      );
    });

    it("rejects an unknown MCP_AUTH", () => {
      expect(() => loadConfig({ ...env, MCP_AUTH: "basic" })).toThrow(ConfigError);
    });
  });
});
