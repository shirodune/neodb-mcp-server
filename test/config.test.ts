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
});
