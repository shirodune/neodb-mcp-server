import { describe, expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };
import server from "../server.json" with { type: "json" };

// server.json is what the MCP Registry lists; it must describe the npm package being released.
describe("server.json", () => {
  it("matches package.json", () => {
    expect(server.name).toBe(pkg.mcpName);
    expect(server.version).toBe(pkg.version);
    expect(server.packages).toHaveLength(1);
    expect(server.packages[0]).toMatchObject({
      registryType: "npm",
      identifier: pkg.name,
      version: pkg.version,
    });
    expect(server.description).toBe(pkg.description);
  });

  it("keeps the description within the registry limit", () => {
    expect(server.description.length).toBeLessThanOrEqual(100);
  });
});
