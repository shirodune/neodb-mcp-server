import { describe, expect, it } from "vitest";
import movie from "./fixtures/item_movie.json" with { type: "json" };
import preference from "./fixtures/preference.json" with { type: "json" };
import { connect, type RecordedCall, resultJson, stubFetch } from "./helpers.ts";

const UUID = "2rFzXaThldylZrWVMG0TcS";
const REVIEW_PATH = `/api/me/review/item/${UUID}`;

const existingReview = {
  id: "https://neodb.test/review/5xYz",
  uuid: "5xYzAbCdEfGhIjKlMnOpQr",
  url: "/review/5xYzAbCdEfGhIjKlMnOpQr",
  api_url: "/api/review/5xYzAbCdEfGhIjKlMnOpQr",
  visibility: 1,
  post_id: 1,
  item: movie,
  owner: {},
  created_time: "2026-01-02T03:04:05Z",
  title: "Language shapes time",
  body: "Old **text**",
  content: "Old **text**",
  html_content: "<p>Old <b>text</b></p>",
};

const notFound = () => Response.json({ message: "Review not found" }, { status: 404 });

/** A fake NeoDB keeping one review in memory; POST replaces it, DELETE always says OK. */
function reviewStore(initial: typeof existingReview | undefined, defaultVisibility = 0) {
  let review = initial;
  return stubFetch({
    "GET /api/me/preference": () => ({ ...preference, default_visibility: defaultVisibility }),
    [`GET ${REVIEW_PATH}`]: () => review ?? notFound(),
    [`POST ${REVIEW_PATH}`]: (call: RecordedCall) => {
      const body = call.body as Record<string, unknown>;
      review = {
        ...existingReview,
        title: body.title as string,
        content: body.content as string,
        body: body.content as string,
        visibility: body.visibility as number,
        created_time: (body.created_time as string) ?? "2026-12-17T00:00:00Z",
      };
      return { message: "OK" };
    },
    [`DELETE ${REVIEW_PATH}`]: () => {
      review = undefined;
      return { message: "OK" };
    },
  });
}

const postBody = (calls: RecordedCall[]) => calls.find((c) => c.method === "POST")?.body;

describe("neodb_list_reviews", () => {
  it("lists reviews without their text", async () => {
    const { fetch, calls } = stubFetch({
      "GET /api/me/review/": () => ({ data: [existingReview], pages: 1, count: 1 }),
    });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_list_reviews",
      arguments: { category: "movie" },
    });
    expect(calls[0]?.url.searchParams.toString()).toBe("category=movie&page=1&page_size=20");
    expect(resultJson(result)).toEqual({
      items: [
        {
          item: expect.objectContaining({ uuid: UUID, title: "Arrival" }),
          title: "Language shapes time",
          visibility: "followers_only",
          created_time: "2026-01-02T03:04:05Z",
          url: "https://neodb.test/review/5xYzAbCdEfGhIjKlMnOpQr",
        },
      ],
      page: 1,
      pages: 1,
      total: 1,
      has_more: false,
    });
  });
});

describe("neodb_get_review", () => {
  it("returns the review with its Markdown text", async () => {
    const client = await connect(reviewStore(existingReview).fetch);
    const result = await client.callTool({
      name: "neodb_get_review",
      arguments: { item_uuid: UUID },
    });
    expect(resultJson(result)).toMatchObject({
      reviewed: true,
      title: "Language shapes time",
      content: "Old **text**",
    });
  });

  it("returns reviewed: false when there is none", async () => {
    const client = await connect(reviewStore(undefined).fetch);
    const result = await client.callTool({
      name: "neodb_get_review",
      arguments: { item_uuid: UUID },
    });
    expect(resultJson(result)).toEqual({ item_uuid: UUID, reviewed: false });
  });
});

describe("neodb_save_review", () => {
  it("creates a review with the user's default visibility and no crosspost", async () => {
    const { fetch, calls } = reviewStore(undefined, 1);
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_save_review",
      arguments: { item_uuid: UUID, title: "T", content: "C" },
    });
    expect(postBody(calls)).toEqual({
      title: "T",
      content: "C",
      visibility: 1,
      post_to_fediverse: false,
    });
    expect(resultJson(result)).toMatchObject({ reviewed: true, title: "T" });
    expect(resultJson(result)).not.toHaveProperty("content");
  });

  it("falls back to private if the preference has no default visibility", async () => {
    const { fetch, calls } = stubFetch({
      "GET /api/me/preference": () => ({}),
      [`GET ${REVIEW_PATH}`]: notFound,
      [`POST ${REVIEW_PATH}`]: () => ({ message: "OK" }),
    });
    const client = await connect(fetch);
    await client.callTool({
      name: "neodb_save_review",
      arguments: { item_uuid: UUID, title: "T", content: "C" },
    });
    expect(postBody(calls)).toMatchObject({ visibility: 2 });
  });

  it("requires title and content for a new review", async () => {
    const { fetch, calls } = reviewStore(undefined);
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_save_review",
      arguments: { item_uuid: UUID, title: "T" },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/pass both title and content/);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("keeps title, visibility and time when only the content changes", async () => {
    const { fetch, calls } = reviewStore(existingReview);
    const client = await connect(fetch);
    await client.callTool({
      name: "neodb_save_review",
      arguments: { item_uuid: UUID, content: "New text" },
    });
    expect(postBody(calls)).toEqual({
      title: "Language shapes time",
      content: "New text",
      visibility: 1,
      created_time: "2026-01-02T03:04:05Z",
      post_to_fediverse: false,
    });
    expect(calls.some((c) => c.url.pathname === "/api/me/preference")).toBe(false);
  });
});

describe("neodb_delete_review", () => {
  it("deletes the review", async () => {
    const { fetch, calls } = reviewStore(existingReview);
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_delete_review",
      arguments: { item_uuid: UUID },
    });
    expect(resultJson(result)).toEqual({ item_uuid: UUID, deleted: true });
    expect(calls.some((c) => c.method === "DELETE")).toBe(true);
  });

  it("explains when there is nothing to delete, without calling DELETE", async () => {
    const { fetch, calls } = reviewStore(undefined);
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_delete_review",
      arguments: { item_uuid: UUID },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/has no review/);
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });
});
