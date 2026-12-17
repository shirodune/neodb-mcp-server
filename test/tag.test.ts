import { describe, expect, it } from "vitest";
import movie from "./fixtures/item_movie.json" with { type: "json" };
import { connect, type RecordedCall, resultJson, stubFetch } from "./helpers.ts";

const TAG = { uuid: "7tAgAbCdEfGhIjKlMnOpQr", title: "scifi", visibility: 0 };
const TAG_PATH = `/api/me/tag/${TAG.uuid}`;

/** The tag list endpoint: filtered by ?title= like NeoDB, or all tags. */
const tagList = (call: RecordedCall) => {
  const title = call.url.searchParams.get("title");
  const data = title === null || title === TAG.title ? [TAG] : [];
  return { data, pages: 1, count: data.length };
};

describe("neodb_list_tags", () => {
  it("lists tags, recently used first", async () => {
    const { fetch, calls } = stubFetch({ "GET /api/me/tag/": tagList });
    const client = await connect(fetch);
    const result = await client.callTool({ name: "neodb_list_tags", arguments: {} });
    expect(calls[0]?.url.searchParams.toString()).toBe("sort=recent&page=1&page_size=20");
    expect(resultJson(result)).toMatchObject({ items: [{ title: "scifi", visibility: "public" }] });
  });
});

describe("neodb_list_tag_items", () => {
  it("resolves the tag by title and lists its items", async () => {
    const { fetch } = stubFetch({
      "GET /api/me/tag/": tagList,
      [`GET ${TAG_PATH}/item/`]: () => ({ data: [{ item: movie }], pages: 1, count: 1 }),
    });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_list_tag_items",
      arguments: { tag: "scifi" },
    });
    expect(resultJson(result)).toMatchObject({ items: [{ title: "Arrival" }], total: 1 });
  });

  it("explains an unknown tag", async () => {
    const client = await connect(stubFetch({ "GET /api/me/tag/": tagList }).fetch);
    const result = await client.callTool({
      name: "neodb_list_tag_items",
      arguments: { tag: "nope" },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/no tag \\"nope\\".*neodb_list_tags/);
  });
});

describe("neodb_update_tag", () => {
  it("renames a tag and keeps its visibility", async () => {
    const { fetch, calls } = stubFetch({
      "GET /api/me/tag/": tagList,
      [`PUT ${TAG_PATH}`]: (call: RecordedCall) => ({ ...TAG, ...(call.body as object) }),
    });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_update_tag",
      arguments: { tag: "scifi", new_title: "sci-fi" },
    });
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ title: "sci-fi", visibility: 0 });
    expect(resultJson(result)).toEqual({ title: "sci-fi", visibility: "public" });
  });

  it("makes a tag private", async () => {
    const { fetch, calls } = stubFetch({
      "GET /api/me/tag/": tagList,
      [`PUT ${TAG_PATH}`]: (call: RecordedCall) => ({ ...TAG, ...(call.body as object) }),
    });
    const client = await connect(fetch);
    await client.callTool({
      name: "neodb_update_tag",
      arguments: { tag: "scifi", visibility: "private" },
    });
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ title: "scifi", visibility: 2 });
  });

  it("explains a title clash (409)", async () => {
    const { fetch } = stubFetch({
      "GET /api/me/tag/": tagList,
      [`PUT ${TAG_PATH}`]: () =>
        Response.json({ message: "Tag with same title exists" }, { status: 409 }),
    });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_update_tag",
      arguments: { tag: "scifi", new_title: "fantasy" },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/already has a tag/);
  });

  it("needs something to change", async () => {
    const client = await connect(stubFetch({}).fetch);
    const result = await client.callTool({ name: "neodb_update_tag", arguments: { tag: "scifi" } });
    expect(result.isError).toBe(true);
  });
});

describe("neodb_delete_tag", () => {
  it("deletes the tag found by title", async () => {
    const { fetch, calls } = stubFetch({
      "GET /api/me/tag/": tagList,
      [`DELETE ${TAG_PATH}`]: () => ({ message: "OK" }),
    });
    const client = await connect(fetch);
    const result = await client.callTool({ name: "neodb_delete_tag", arguments: { tag: "scifi" } });
    expect(resultJson(result)).toEqual({ tag: "scifi", deleted: true });
    expect(calls.some((c) => c.method === "DELETE")).toBe(true);
  });
});
