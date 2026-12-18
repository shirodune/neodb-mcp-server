import { describe, expect, it } from "vitest";
import me from "./fixtures/me.json" with { type: "json" };
import preference from "./fixtures/preference.json" with { type: "json" };
import { BASE_URL, connect, resultJson, stubFetch } from "./helpers.ts";

const meRoutes = {
  "GET /api/me": () => me,
  "GET /api/me/preference": () => preference,
};

describe("tools/list", () => {
  it("matches the snapshot (schema and description changes must be deliberate)", async () => {
    const client = await connect(stubFetch({}).fetch);
    const { tools } = await client.listTools();
    expect(tools).toMatchSnapshot();
  });
});

describe("instructions", () => {
  it("match the snapshot, with write rules only when write tools exist", async () => {
    const client = await connect(stubFetch({}).fetch);
    const instructions = client.getInstructions();
    expect(instructions).toMatchSnapshot();
    expect(instructions).toContain("add_tags");

    const readOnly = await connect(stubFetch({}).fetch, { readOnly: true });
    expect(readOnly.getInstructions()).toMatchSnapshot();
    expect(readOnly.getInstructions()).not.toContain("neodb_mark_item");
  });
});

describe("neodb_get_me", () => {
  it("returns the compact profile with preferences, without personal fields", async () => {
    const client = await connect(stubFetch(meRoutes).fetch);
    const result = await client.callTool({ name: "neodb_get_me", arguments: {} });
    expect(result.isError).toBeFalsy();
    expect(resultJson(result)).toEqual({
      username: "alice",
      display_name: "Alice",
      url: `${BASE_URL}/users/alice/`,
      instance: BASE_URL,
      preferences: { default_visibility: "public", default_crosspost: false },
    });
    expect(JSON.stringify(result)).not.toContain("alice@example.com");
  });

  it("returns an actionable tool error when the token is rejected", async () => {
    const client = await connect(
      stubFetch({
        "GET /api/me": () => Response.json({ detail: "Unauthorized" }, { status: 401 }),
        "GET /api/me/preference": () => Response.json({ detail: "Unauthorized" }, { status: 401 }),
      }).fetch,
    );
    const result = await client.callTool({ name: "neodb_get_me", arguments: {} });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/rejected the access token/);
  });

  it("rejects unknown arguments", async () => {
    const client = await connect(stubFetch(meRoutes).fetch);
    const result = await client.callTool({ name: "neodb_get_me", arguments: { foo: 1 } });
    expect(result.isError).toBe(true);
  });
});
