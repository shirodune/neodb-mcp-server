import { describe, expect, it } from "vitest";
import book from "./fixtures/item_book.json" with { type: "json" };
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

describe("neodb_get_marks", () => {
  const BOOK_UUID = book.uuid;
  const OTHER_UUID = "0000000000000000000000";
  const bookMark = { ...existingMark, shelf_type: "wishlist", item: book, rating_grade: null };

  it("returns marks in the given order and lists unmarked items", async () => {
    const { fetch, calls } = stubFetch({
      // NeoDB answers in no particular order and leaves unmarked items out.
      [`GET /api/me/shelf/items/${UUID},${OTHER_UUID},${BOOK_UUID}`]: () => [
        bookMark,
        existingMark,
      ],
    });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_get_marks",
      arguments: { item_uuids: [UUID, OTHER_UUID, BOOK_UUID, UUID] },
    });
    expect(calls).toHaveLength(1);
    expect(resultJson(result)).toEqual({
      marks: [
        expect.objectContaining({
          item: expect.objectContaining({ uuid: UUID }),
          shelf: "complete",
        }),
        expect.objectContaining({
          item: expect.objectContaining({ uuid: BOOK_UUID }),
          shelf: "wishlist",
          rating: null,
        }),
      ],
      not_marked: [OTHER_UUID],
    });
  });

  it("accepts at most 20 uuids", async () => {
    const client = await connect(stubFetch({}).fetch);
    const result = await client.callTool({
      name: "neodb_get_marks",
      arguments: { item_uuids: Array(21).fill(UUID) },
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
      "neodb_get_collection",
      "neodb_get_item",
      "neodb_get_mark",
      "neodb_get_mark_history",
      "neodb_get_marks",
      "neodb_get_me",
      "neodb_get_review",
      "neodb_list_collections",
      "neodb_list_notes",
      "neodb_list_reviews",
      "neodb_list_shelf",
      "neodb_list_tag_items",
      "neodb_list_tags",
      "neodb_search_catalog",
      "neodb_search_library",
    ]);
  });
});

describe("progress (D18)", () => {
  const PROGRESS_PATH = `${MARK_PATH}/progress`;
  const reading = { ...existingMark, shelf_type: "progress" };

  /** A fake NeoDB with one mark and its progress; mark POSTs off the progress shelf drop it. */
  function progressStore(initial: typeof existingMark | undefined, initialProgress?: object) {
    let mark = initial;
    let progress: { type: string | null; value: string | null } = {
      type: null,
      value: null,
      ...initialProgress,
    };
    return stubFetch({
      "GET /api/me/preference": () => preference,
      [`GET ${MARK_PATH}`]: () => mark ?? notFound(),
      [`POST ${MARK_PATH}`]: (call: RecordedCall) => {
        const body = call.body as { shelf_type: string };
        mark = { ...(mark ?? existingMark), shelf_type: body.shelf_type };
        if (body.shelf_type !== "progress") progress = { type: null, value: null };
        return { message: "OK" };
      },
      [`GET ${PROGRESS_PATH}`]: () => (mark ? progress : notFound()),
      [`POST ${PROGRESS_PATH}`]: (call: RecordedCall) => {
        progress = call.body as typeof progress;
        return progress;
      },
      [`DELETE ${PROGRESS_PATH}`]: () => {
        progress = { type: null, value: null };
        return { message: "OK" };
      },
    });
  }

  it("neodb_get_mark includes progress on the progress shelf", async () => {
    const { fetch } = progressStore(reading, { type: "page", value: "120" });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_get_mark",
      arguments: { item_uuid: UUID },
    });
    expect(resultJson(result)).toMatchObject({
      shelf: "progress",
      progress: { type: "page", value: "120" },
    });
  });

  it("neodb_get_mark does not ask for progress on other shelves", async () => {
    const { fetch, calls } = progressStore(existingMark);
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_get_mark",
      arguments: { item_uuid: UUID },
    });
    expect(resultJson(result)).not.toHaveProperty("progress");
    expect(calls.map((c) => c.url.pathname)).toEqual([MARK_PATH]);
  });

  it("sets only progress on an existing mark without re-posting the mark", async () => {
    const { fetch, calls } = progressStore(reading);
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_mark_item",
      arguments: { item_uuid: UUID, progress: { type: "page", value: "120" } },
    });
    expect(calls.filter((c) => c.method === "POST").map((c) => c.url.pathname)).toEqual([
      PROGRESS_PATH,
    ]);
    expect(resultJson(result)).toMatchObject({ progress: { type: "page", value: "120" } });
  });

  it("creates a progress mark and its progress in one call", async () => {
    const { fetch, calls } = progressStore(undefined);
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_mark_item",
      arguments: { item_uuid: UUID, shelf: "progress", progress: { type: "chapter", value: "3" } },
    });
    expect(calls.filter((c) => c.method === "POST").map((c) => c.url.pathname)).toEqual([
      MARK_PATH,
      PROGRESS_PATH,
    ]);
    expect(resultJson(result)).toMatchObject({
      shelf: "progress",
      progress: { type: "chapter", value: "3" },
    });
  });

  it("clears progress with null", async () => {
    const { fetch, calls } = progressStore(reading, { type: "page", value: "120" });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_mark_item",
      arguments: { item_uuid: UUID, progress: null },
    });
    expect(calls.some((c) => c.method === "DELETE" && c.url.pathname === PROGRESS_PATH)).toBe(true);
    expect(resultJson(result)).not.toHaveProperty("progress");
  });

  it("refuses progress for a mark that is not on the progress shelf", async () => {
    const { fetch, calls } = progressStore(existingMark);
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_mark_item",
      arguments: { item_uuid: UUID, progress: { type: "page", value: "5" } },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/only on the progress shelf/);
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("rejects unknown progress types", async () => {
    const client = await connect(progressStore(reading).fetch);
    const result = await client.callTool({
      name: "neodb_mark_item",
      arguments: { item_uuid: UUID, progress: { type: "minute", value: "5" } },
    });
    expect(result.isError).toBe(true);
  });
});

describe("neodb_get_mark_history", () => {
  it("returns history entries, a deletion as shelf 'removed'", async () => {
    const { fetch, calls } = stubFetch({
      [`GET ${MARK_PATH}/logs`]: () => ({
        data: [
          {
            shelf_type: "progress",
            timestamp: "2026-01-01T00:00:00Z",
            comment_text: null,
            rating_grade: null,
            progress_type: "page",
            progress_value: "50",
          },
          {
            shelf_type: "complete",
            timestamp: "2026-02-01T00:00:00Z",
            comment_text: "great",
            rating_grade: 9,
            progress_type: null,
            progress_value: null,
          },
          {
            shelf_type: null,
            timestamp: "2026-03-01T00:00:00Z",
            comment_text: null,
            rating_grade: null,
            progress_type: null,
            progress_value: null,
          },
        ],
        pages: 1,
        count: 3,
      }),
    });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_get_mark_history",
      arguments: { item_uuid: UUID },
    });
    expect(calls[0]?.url.searchParams.toString()).toBe("page=1&page_size=20");
    expect(resultJson(result)).toEqual({
      items: [
        {
          time: "2026-01-01T00:00:00Z",
          shelf: "progress",
          progress: { type: "page", value: "50" },
        },
        { time: "2026-02-01T00:00:00Z", shelf: "complete", rating: 9, comment: "great" },
        { time: "2026-03-01T00:00:00Z", shelf: "removed" },
      ],
      page: 1,
      pages: 1,
      total: 3,
      has_more: false,
    });
  });
});

describe("neodb_search_library", () => {
  it("searches the library scope and returns compact items", async () => {
    const { fetch, calls } = stubFetch({
      "GET /api/me/search": () => ({
        items: [movie],
        pages: 2,
        count: 25,
        counts: { library: 25, article: 0, post: 3 },
      }),
    });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_search_library",
      arguments: { query: "tag:scifi rating:8..10" },
    });
    expect(Object.fromEntries(calls[0]?.url.searchParams ?? [])).toEqual({
      q: "tag:scifi rating:8..10",
      scope: "library",
      page: "1",
    });
    expect(resultJson(result)).toMatchObject({
      items: [{ uuid: UUID, title: "Arrival" }],
      page: 1,
      pages: 2,
      total: 25,
      has_more: true,
    });
  });

  it("suggests neodb_list_shelf when search is unavailable (503)", async () => {
    const { fetch } = stubFetch({
      "GET /api/me/search": () =>
        Response.json({ message: "Search is not available now" }, { status: 503 }),
    });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_search_library",
      arguments: { query: "dune" },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/not available.*neodb_list_shelf/);
  });
});
