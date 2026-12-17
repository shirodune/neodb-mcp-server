import { describe, expect, it } from "vitest";
import movie from "./fixtures/item_movie.json" with { type: "json" };
import preference from "./fixtures/preference.json" with { type: "json" };
import { connect, type RecordedCall, resultJson, stubFetch } from "./helpers.ts";

const UUID = "2rFzXaThldylZrWVMG0TcS";
const MARK_PATH = `/api/me/shelf/item/${UUID}`;

const existingMark = {
  shelf_type: "complete",
  visibility: 2,
  post_id: 1,
  item: movie,
  owner: {},
  created_time: "2026-01-02T03:04:05Z",
  comment_text: "great",
  rating_grade: 8,
  tags: ["scifi"],
};

const notFound = () => Response.json({ detail: "Not Found" }, { status: 404 });

/** A fake NeoDB keeping one mark in memory; POST replaces it like the real API. */
function markStore(initial: typeof existingMark | undefined) {
  let mark = initial;
  return stubFetch({
    "GET /api/me/preference": () => ({ ...preference, default_visibility: 1 }),
    [`GET ${MARK_PATH}`]: () => mark ?? notFound(),
    [`POST ${MARK_PATH}`]: (call: RecordedCall) => {
      const body = call.body as Record<string, unknown>;
      mark = {
        ...existingMark,
        shelf_type: body.shelf_type as string,
        visibility: body.visibility as number,
        rating_grade: (body.rating_grade as number) || (null as unknown as number),
        comment_text: body.comment_text as string,
        tags: body.tags as string[],
        created_time: (body.created_time as string) ?? "2026-12-17T00:00:00Z",
      };
      return { message: "OK" };
    },
    [`DELETE ${MARK_PATH}`]: () => {
      if (!mark) return notFound();
      mark = undefined;
      return { message: "OK" };
    },
  });
}

const postBody = (calls: RecordedCall[]) => calls.find((c) => c.method === "POST")?.body;

describe("neodb_list_shelf", () => {
  it("lists compact marks with pagination", async () => {
    const { fetch, calls } = stubFetch({
      "GET /api/me/shelf/complete": () => ({ data: [existingMark], pages: 3, count: 41 }),
    });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_list_shelf",
      arguments: { shelf: "complete", category: "movie" },
    });
    expect(calls[0]?.url.searchParams.toString()).toBe("category=movie&page=1&page_size=20");
    expect(resultJson(result)).toEqual({
      items: [
        {
          item: expect.objectContaining({ uuid: UUID, title: "Arrival" }),
          shelf: "complete",
          rating: 8,
          comment: "great",
          tags: ["scifi"],
          visibility: "private",
          created_time: "2026-01-02T03:04:05Z",
        },
      ],
      page: 1,
      pages: 3,
      total: 41,
      has_more: true,
    });
  });
});

describe("neodb_get_mark", () => {
  it("returns marked: false for unmarked items", async () => {
    const client = await connect(markStore(undefined).fetch);
    const result = await client.callTool({
      name: "neodb_get_mark",
      arguments: { item_uuid: UUID },
    });
    expect(result.isError).toBeFalsy();
    expect(resultJson(result)).toEqual({ item_uuid: UUID, marked: false });
  });

  it("returns the mark", async () => {
    const client = await connect(markStore(existingMark).fetch);
    const result = await client.callTool({
      name: "neodb_get_mark",
      arguments: { item_uuid: UUID },
    });
    expect(resultJson(result)).toMatchObject({ marked: true, shelf: "complete", rating: 8 });
  });

  it("validates the uuid", async () => {
    const client = await connect(markStore(undefined).fetch);
    const result = await client.callTool({
      name: "neodb_get_mark",
      arguments: { item_uuid: "../x" },
    });
    expect(result.isError).toBe(true);
  });
});

describe("neodb_mark_item", () => {
  it("creates a mark with the user's default visibility and no crosspost", async () => {
    const { fetch, calls } = markStore(undefined);
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_mark_item",
      arguments: { item_uuid: UUID, shelf: "wishlist" },
    });
    expect(postBody(calls)).toEqual({
      shelf_type: "wishlist",
      visibility: 1,
      rating_grade: 0,
      comment_text: "",
      tags: [],
      post_to_fediverse: false,
    });
    expect(resultJson(result)).toMatchObject({ marked: true, shelf: "wishlist" });
  });

  it("falls back to private if the preference has no default visibility", async () => {
    const { fetch, calls } = stubFetch({
      "GET /api/me/preference": () => ({}),
      [`GET ${MARK_PATH}`]: notFound,
      [`POST ${MARK_PATH}`]: () => ({ message: "OK" }),
    });
    const client = await connect(fetch);
    await client.callTool({
      name: "neodb_mark_item",
      arguments: { item_uuid: UUID, shelf: "wishlist" },
    });
    expect(postBody(calls)).toMatchObject({ visibility: 2 });
  });

  it("requires a shelf for a new mark", async () => {
    const client = await connect(markStore(undefined).fetch);
    const result = await client.callTool({
      name: "neodb_mark_item",
      arguments: { item_uuid: UUID, rating: 8 },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/pass shelf/);
  });

  it("keeps unspecified fields and the original time when only the comment changes", async () => {
    const { fetch, calls } = markStore(existingMark);
    const client = await connect(fetch);
    await client.callTool({
      name: "neodb_mark_item",
      arguments: { item_uuid: UUID, comment: "even better on rewatch" },
    });
    expect(postBody(calls)).toEqual({
      shelf_type: "complete",
      visibility: 2,
      rating_grade: 8,
      comment_text: "even better on rewatch",
      tags: ["scifi"],
      created_time: "2026-01-02T03:04:05Z",
      post_to_fediverse: false,
    });
    expect(calls.some((c) => c.url.pathname === "/api/me/preference")).toBe(false);
  });

  it("drops the old time when the shelf changes, and clears fields on request", async () => {
    const { fetch, calls } = markStore(existingMark);
    const client = await connect(fetch);
    await client.callTool({
      name: "neodb_mark_item",
      arguments: { item_uuid: UUID, shelf: "dropped", rating: 0, comment: "", tags: [] },
    });
    expect(postBody(calls)).toEqual({
      shelf_type: "dropped",
      visibility: 2,
      rating_grade: 0,
      comment_text: "",
      tags: [],
      post_to_fediverse: false,
    });
  });

  it("passes explicit visibility, time and crosspost", async () => {
    const { fetch, calls } = markStore(undefined);
    const client = await connect(fetch);
    await client.callTool({
      name: "neodb_mark_item",
      arguments: {
        item_uuid: UUID,
        shelf: "complete",
        rating: 9,
        visibility: "public",
        created_time: "2026-03-01T20:00:00+08:00",
        post_to_fediverse: true,
      },
    });
    expect(postBody(calls)).toMatchObject({
      visibility: 0,
      rating_grade: 9,
      created_time: "2026-03-01T20:00:00+08:00",
      post_to_fediverse: true,
    });
  });

  it.each([{ rating: 11 }, { shelf: "reading" }, { created_time: "yesterday" }])(
    "rejects invalid input %o",
    async (extra) => {
      const client = await connect(markStore(undefined).fetch);
      const result = await client.callTool({
        name: "neodb_mark_item",
        arguments: { item_uuid: UUID, shelf: "complete", ...extra },
      });
      expect(result.isError).toBe(true);
    },
  );
});

describe("neodb_delete_mark", () => {
  it("deletes the mark", async () => {
    const client = await connect(markStore(existingMark).fetch);
    const result = await client.callTool({
      name: "neodb_delete_mark",
      arguments: { item_uuid: UUID },
    });
    expect(resultJson(result)).toEqual({ item_uuid: UUID, deleted: true });
  });

  it("explains when there is nothing to delete", async () => {
    const client = await connect(markStore(undefined).fetch);
    const result = await client.callTool({
      name: "neodb_delete_mark",
      arguments: { item_uuid: UUID },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/not marked/);
  });
});

describe("read-only mode", () => {
  it("does not register write tools", async () => {
    const client = await connect(stubFetch({}).fetch, { readOnly: true });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "neodb_get_item",
      "neodb_get_mark",
      "neodb_get_me",
      "neodb_list_shelf",
      "neodb_search_catalog",
    ]);
  });
});
