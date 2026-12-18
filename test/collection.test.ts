import { describe, expect, it } from "vitest";
import movie from "./fixtures/item_movie.json" with { type: "json" };
import preference from "./fixtures/preference.json" with { type: "json" };
import { connect, type RecordedCall, resultJson, stubFetch } from "./helpers.ts";

const ITEM = "2rFzXaThldylZrWVMG0TcS";
const C_UUID = "4cOlLaBcDeFgHiJkLmNoPq";
const C_PATH = `/api/me/collection/${C_UUID}`;

const collection = {
  id: `https://neodb.test/collection/${C_UUID}`,
  uuid: C_UUID,
  url: `/collection/${C_UUID}`,
  api_url: `/api/collection/${C_UUID}`,
  visibility: 1,
  post_id: null,
  created_time: "2026-01-02T03:04:05Z",
  title: "Best sci-fi",
  brief: "My **favourites**",
  description: "My **favourites**",
  cover_image_url: null,
  cover: "",
  html_content: "",
  is_dynamic: false,
  query: null,
  item_count_by_category: { movie: 2, book: 1 },
  owner: {},
};

const LIST = "GET /api/me/collection/";
const byUuid = { [`GET ${C_PATH}`]: () => collection };

const echo = (call: RecordedCall) => ({ ...collection, ...(call.body as object) });
const bodyOf = (calls: RecordedCall[], method: string) =>
  calls.find((c) => c.method === method)?.body;

describe("neodb_list_collections", () => {
  it("lists compact collections", async () => {
    const { fetch } = stubFetch({
      "GET /api/me/collection/": () => ({
        data: [collection, { ...collection, is_dynamic: true, item_count_by_category: {} }],
        pages: 1,
        count: 2,
      }),
    });
    const client = await connect(fetch);
    const result = await client.callTool({ name: "neodb_list_collections", arguments: {} });
    expect(resultJson(result)).toMatchObject({
      items: [
        {
          collection_uuid: C_UUID,
          title: "Best sci-fi",
          visibility: "followers_only",
          is_dynamic: false,
          item_count: 3,
          url: `https://neodb.test/collection/${C_UUID}`,
        },
        expect.not.objectContaining({ item_count: expect.anything() }),
      ],
    });
  });
});

describe("neodb_get_collection", () => {
  it("returns the collection with a page of items and notes", async () => {
    const { fetch } = stubFetch({
      [`GET ${C_PATH}`]: () => collection,
      [`GET ${C_PATH}/item/`]: () => ({
        data: [{ item: movie, note: "Must watch" }],
        pages: 1,
        count: 1,
      }),
    });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_get_collection",
      arguments: { collection: C_UUID },
    });
    expect(resultJson(result)).toMatchObject({
      title: "Best sci-fi",
      description: "My **favourites**",
      items: [{ item: { title: "Arrival" }, note: "Must watch" }],
      page: 1,
      total: 1,
      has_more: false,
    });
  });

  it("explains an unknown collection", async () => {
    const client = await connect(
      stubFetch({ [LIST]: () => ({ data: [collection], pages: 1, count: 1 }) }).fetch,
    );
    const result = await client.callTool({
      name: "neodb_get_collection",
      arguments: { collection: C_UUID },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/no collection called .*neodb_list_collections/);
  });

  it("finds a collection by its title, ignoring case", async () => {
    const other = { ...collection, uuid: "1aaaaaaaaaaaaaaaaaaaaa", title: "Other" };
    const { fetch, calls } = stubFetch({
      [LIST]: (call) =>
        call.url.searchParams.get("page") === "1"
          ? { data: [other], pages: 2, count: 2 }
          : { data: [collection], pages: 2, count: 2 },
      ...byUuid,
      [`GET ${C_PATH}/item/`]: () => ({ data: [], pages: 0, count: 0 }),
    });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_get_collection",
      arguments: { collection: "best SCI-FI" },
    });
    expect(resultJson(result)).toMatchObject({ collection_uuid: C_UUID, title: "Best sci-fi" });
    expect(calls.filter((c) => c.url.pathname === "/api/me/collection/")).toHaveLength(2);
  });

  it("asks for a uuid when several collections share the title", async () => {
    const twin = { ...collection, uuid: "1aaaaaaaaaaaaaaaaaaaaa" };
    const client = await connect(
      stubFetch({ [LIST]: () => ({ data: [collection, twin], pages: 1, count: 2 }) }).fetch,
    );
    const result = await client.callTool({
      name: "neodb_delete_collection",
      arguments: { collection: "Best sci-fi" },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/2 collections .*1aaaaaaaaaaaaaaaaaaaaa/);
  });
});

describe("neodb_save_collection", () => {
  it("creates a collection with the user's default visibility", async () => {
    const { fetch, calls } = stubFetch({
      "GET /api/me/preference": () => ({ ...preference, default_visibility: 2 }),
      "POST /api/me/collection/": echo,
    });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_save_collection",
      arguments: { title: "New list" },
    });
    expect(bodyOf(calls, "POST")).toEqual({
      title: "New list",
      description: "",
      visibility: 2,
      query: null,
    });
    expect(resultJson(result)).toMatchObject({ title: "New list", visibility: "private" });
  });

  it("requires a title for a new collection", async () => {
    const client = await connect(stubFetch({}).fetch);
    const result = await client.callTool({
      name: "neodb_save_collection",
      arguments: { description: "x" },
    });
    expect(result.isError).toBe(true);
  });

  it("edits only the given fields and keeps a dynamic collection's query", async () => {
    const dynamic = { ...collection, is_dynamic: true, query: "tag:scifi" };
    const { fetch, calls } = stubFetch({
      [`GET ${C_PATH}`]: () => dynamic,
      [`PUT ${C_PATH}`]: echo,
    });
    const client = await connect(fetch);
    await client.callTool({
      name: "neodb_save_collection",
      arguments: { collection: C_UUID, title: "Renamed" },
    });
    expect(bodyOf(calls, "PUT")).toEqual({
      title: "Renamed",
      description: "My **favourites**",
      visibility: 1,
      query: "tag:scifi",
    });
  });
});

describe("neodb_delete_collection", () => {
  it("deletes a collection", async () => {
    const { fetch } = stubFetch({ ...byUuid, [`DELETE ${C_PATH}`]: () => ({ message: "OK" }) });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_delete_collection",
      arguments: { collection: C_UUID },
    });
    expect(resultJson(result)).toEqual({
      collection_uuid: C_UUID,
      title: "Best sci-fi",
      deleted: true,
    });
  });
});

describe("collection by title", () => {
  it("asks for the uuid when there are more collections than title lookup reads", async () => {
    const { fetch, calls } = stubFetch({
      [LIST]: () => ({ data: [{ ...collection, title: "Other" }], pages: 25, count: 1250 }),
    });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_delete_collection",
      arguments: { collection: "Best sci-fi" },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/Pass its uuid/);
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });
});

describe("neodb_add_to_collection", () => {
  it("adds an item without a note in one call", async () => {
    const { fetch, calls } = stubFetch({
      ...byUuid,
      [`POST ${C_PATH}/item/`]: () => ({ message: "OK" }),
    });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_add_to_collection",
      arguments: { collection: C_UUID, item_uuid: ITEM },
    });
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST"]);
    expect(bodyOf(calls, "POST")).toEqual({ item_uuid: ITEM, note: "" });
    expect(resultJson(result)).toEqual({ collection_uuid: C_UUID, item_uuid: ITEM, added: true });
  });

  it("also sets the note, in case the item was already there", async () => {
    const { fetch, calls } = stubFetch({
      ...byUuid,
      [`POST ${C_PATH}/item/`]: () => ({ message: "OK" }),
      [`PUT ${C_PATH}/item/${ITEM}`]: () => ({ message: "OK", item: movie, note: "Why" }),
    });
    const client = await connect(fetch);
    await client.callTool({
      name: "neodb_add_to_collection",
      arguments: { collection: C_UUID, item_uuid: ITEM, note: "Why" },
    });
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST", "PUT"]);
    expect(bodyOf(calls, "PUT")).toEqual({ note: "Why" });
  });

  it("passes NeoDB's message for dynamic collections", async () => {
    const { fetch } = stubFetch({
      ...byUuid,
      [`POST ${C_PATH}/item/`]: () =>
        Response.json(
          { message: "Item list of dynamic collection cannot be updated" },
          { status: 403 },
        ),
    });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_add_to_collection",
      arguments: { collection: C_UUID, item_uuid: ITEM },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/dynamic collection cannot be updated/);
  });
});

describe("neodb_remove_from_collection", () => {
  it("removes an item", async () => {
    const { fetch, calls } = stubFetch({
      ...byUuid,
      [`DELETE ${C_PATH}/item/${ITEM}`]: () => ({ message: "OK" }),
    });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_remove_from_collection",
      arguments: { collection: C_UUID, item_uuid: ITEM },
    });
    expect(calls.map((c) => c.method)).toEqual(["GET", "DELETE"]);
    expect(resultJson(result)).toEqual({ collection_uuid: C_UUID, item_uuid: ITEM, removed: true });
  });
});
