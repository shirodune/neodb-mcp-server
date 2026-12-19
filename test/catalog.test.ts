import { describe, expect, it } from "vitest";
import album from "./fixtures/item_album.json" with { type: "json" };
import book from "./fixtures/item_book.json" with { type: "json" };
import game from "./fixtures/item_game.json" with { type: "json" };
import movie from "./fixtures/item_movie.json" with { type: "json" };
import tvseason from "./fixtures/item_tvseason.json" with { type: "json" };
import tvshow from "./fixtures/item_tvshow.json" with { type: "json" };
import searchBook from "./fixtures/search_book.json" with { type: "json" };
import { BASE_URL, connect, resultJson, stubFetch } from "./helpers.ts";

// Same 1:3 ratio as the default 15 s / 45 s: fetches at 0, 1, 2 and 3 intervals.
const FAST_IMPORT = { readOnly: false, importWait: { intervalMs: 5, budgetMs: 15 } };

describe("neodb_search_catalog", () => {
  it("returns compact items and pagination", async () => {
    const { fetch, calls } = stubFetch({ "GET /api/catalog/search": () => searchBook });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_search_catalog",
      arguments: { query: "dune", category: "book", page: 2 },
    });
    expect(calls[0]?.url.searchParams.toString()).toBe("query=dune&category=book&page=2");
    const page = resultJson(result) as { items: unknown[]; page: number; has_more: boolean };
    expect(page).toMatchObject({ page: 2, pages: 11, total: 213, has_more: true });
    expect(page.items[0]).toEqual({
      uuid: "4DNZzw57hgloDCLMjrROH9",
      category: "book",
      type: "Edition",
      title: "沙丘",
      original_title: "Dune",
      year: 2017,
      creators: ["[美] 弗兰克·赫伯特"],
      neodb_rating: 7.5,
      neodb_rating_count: 165,
      url: "https://neodb.social/book/4DNZzw57hgloDCLMjrROH9",
    });
  });

  it("rejects unknown categories", async () => {
    const client = await connect(stubFetch({}).fetch);
    const result = await client.callTool({
      name: "neodb_search_catalog",
      arguments: { query: "x", category: "anime" },
    });
    expect(result.isError).toBe(true);
  });
});

describe("neodb_get_item", () => {
  it("resolves a bare uuid through catalog/fetch with an instance URL", async () => {
    const { fetch, calls } = stubFetch({ "GET /api/catalog/fetch": () => movie });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_get_item",
      arguments: { ref: "2rFzXaThldylZrWVMG0TcS" },
    });
    expect(calls[0]?.url.searchParams.get("url")).toBe(`${BASE_URL}/book/2rFzXaThldylZrWVMG0TcS`);
    const item = resultJson(result) as Record<string, unknown>;
    expect(item).toMatchObject({
      uuid: "2rFzXaThldylZrWVMG0TcS",
      category: "movie",
      title: "Arrival",
      year: 2016,
      creators: ["Denis Villeneuve"],
      details: { imdb: "tt2543164", duration: "1h 56m", release_date: "2016-09-01" },
    });
    expect((item.description as string).length).toBeLessThanOrEqual(500);
    expect((item.tags as string[]).length).toBeLessThanOrEqual(10);
    expect(item.external_urls).toContain("https://www.themoviedb.org/movie/329865");
  });

  it("passes external URLs through unchanged", async () => {
    const { fetch, calls } = stubFetch({ "GET /api/catalog/fetch": () => book });
    const client = await connect(fetch);
    await client.callTool({
      name: "neodb_get_item",
      arguments: { ref: "https://book.douban.com/subject/26836970/" },
    });
    expect(calls[0]?.url.searchParams.get("url")).toBe("https://book.douban.com/subject/26836970/");
  });

  it.each([
    [
      "TV season",
      tvseason,
      {
        year: 2008,
        details: { season_number: 1, episode_count: 7, show_uuid: "5QjxyOiGAJX5gpzpEmv72U" },
      },
    ],
    [
      "TV show",
      tvshow,
      {
        type: "TVShow",
        details: {
          imdb: "tt0903747",
          season_uuids: [
            "643sJVpZEpQGT7BIzmnM00",
            "1mXAyR60koQYq5kCM31SjN",
            "0hf3Ri6zjTS8KKMwNrVZx7",
            "3AcEhHBoS9vyZABHQsCAb6",
            "6UCSSRLU5Qdd9MmH8sIFqz",
            "2pctBXAnE1l4zdZJLtpxW4",
          ],
        },
      },
    ],
    [
      "game",
      game,
      { year: 2017, creators: ["Nintendo"], details: { platform: ["switch", "wiiu"] } },
    ],
    ["album", album, { year: 1997, creators: ["Radiohead"] }],
    ["book", book, { details: { isbn: "9787539967363", pages: 632 } }],
  ])("maps %s fields", async (_name, fixture, expected) => {
    const client = await connect(stubFetch({ "GET /api/catalog/fetch": () => fixture }).fetch);
    const result = await client.callTool({
      name: "neodb_get_item",
      arguments: { ref: "https://x.test/1" },
    });
    expect(resultJson(result)).toMatchObject(expected);
  });

  it("polls while NeoDB imports (202), then returns the item", async () => {
    let n = 0;
    const { fetch, calls } = stubFetch({
      "GET /api/catalog/fetch": () =>
        ++n < 2 ? Response.json({ message: "Fetch in progress" }, { status: 202 }) : movie,
    });
    const client = await connect(fetch, FAST_IMPORT);
    const result = await client.callTool({
      name: "neodb_get_item",
      arguments: { ref: "https://www.imdb.com/title/tt2543164/" },
    });
    expect(calls).toHaveLength(2);
    expect(resultJson(result)).toMatchObject({ uuid: "2rFzXaThldylZrWVMG0TcS" });
  });

  it("keeps polling through 429 while NeoDB holds the URL during an import (SPEC §6 M14)", async () => {
    let n = 0;
    const { fetch, calls } = stubFetch({
      "GET /api/catalog/fetch": () =>
        ++n === 1
          ? Response.json({ message: "Fetch in progress" }, { status: 202 })
          : n === 2
            ? Response.json({ message: "Try again later" }, { status: 429 })
            : movie,
    });
    const client = await connect(fetch, FAST_IMPORT);
    const result = await client.callTool({
      name: "neodb_get_item",
      arguments: { ref: "https://www.imdb.com/title/tt2543164/" },
    });
    expect(result.isError).toBeFalsy();
    expect(calls).toHaveLength(3);
    expect(resultJson(result)).toMatchObject({ uuid: "2rFzXaThldylZrWVMG0TcS" });
  });

  it("returns pending, not a rate-limit error, when every attempt answers 429", async () => {
    const { fetch, calls } = stubFetch({
      "GET /api/catalog/fetch": () =>
        Response.json({ message: "Try again later" }, { status: 429 }),
    });
    const client = await connect(fetch, FAST_IMPORT);
    const result = await client.callTool({
      name: "neodb_get_item",
      arguments: { ref: "https://www.imdb.com/title/tt0000003/" },
    });
    expect(result.isError).toBeFalsy();
    expect(calls).toHaveLength(4);
    expect(resultJson(result)).toMatchObject({
      status: "pending",
      message: expect.stringMatching(/5 minutes.*TMDB or Douban/),
    });
  });

  // A book edition's parent_uuid is its work, not a show.
  it.each([
    ["movie", movie],
    ["book", book],
  ])("does not link a %s to a show or seasons", async (_name, fixture) => {
    const client = await connect(stubFetch({ "GET /api/catalog/fetch": () => fixture }).fetch);
    const result = await client.callTool({
      name: "neodb_get_item",
      arguments: { ref: "https://x.test/1" },
    });
    const { details } = resultJson(result) as { details: Record<string, unknown> };
    expect(details).not.toHaveProperty("show_uuid");
    expect(details).not.toHaveProperty("season_uuids");
  });

  it("returns pending with a retry hint after 4 attempts", async () => {
    const { fetch, calls } = stubFetch({
      "GET /api/catalog/fetch": () =>
        Response.json({ message: "Fetch in progress" }, { status: 202 }),
    });
    const client = await connect(fetch, FAST_IMPORT);
    const result = await client.callTool({
      name: "neodb_get_item",
      arguments: { ref: "https://www.imdb.com/title/tt0000001/" },
    });
    expect(result.isError).toBeFalsy();
    expect(calls).toHaveLength(4);
    expect(resultJson(result)).toMatchObject({ status: "pending", retry_after_seconds: 0 });
  });

  it("counts the import steps from the first request, not from the end of each (SPEC §6 M11)", async () => {
    const pending = stubFetch({
      "GET /api/catalog/fetch": () =>
        Response.json({ message: "Fetch in progress" }, { status: 202 }),
    });
    const slow: typeof pending.fetch = async (input, init) => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return pending.fetch(input, init);
    };
    const client = await connect(slow, {
      readOnly: false,
      importWait: { intervalMs: 100, budgetMs: 300 },
    });
    const started = Date.now();
    await client.callTool({
      name: "neodb_get_item",
      arguments: { ref: "https://www.imdb.com/title/tt0000002/" },
    });
    // Fetches start at 0, 100, 200 and 300 ms; the old timing needed 4 × 100 + 3 × 100 = 700 ms.
    expect(pending.calls).toHaveLength(4);
    expect(Date.now() - started).toBeLessThan(600);
  });

  it.each([
    [422, /cannot import this link.*neodb_search_catalog/],
    [404, /No NeoDB item found/],
  ])("explains HTTP %i", async (status, pattern) => {
    const { fetch } = stubFetch({
      "GET /api/catalog/fetch": () => Response.json({ message: "x" }, { status }),
    });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_get_item",
      arguments: { ref: "https://example.com/x" },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(pattern);
  });

  it("rejects refs that are neither uuid nor URL", async () => {
    const client = await connect(stubFetch({}).fetch);
    const result = await client.callTool({
      name: "neodb_get_item",
      arguments: { ref: "Dune" },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/neodb_search_catalog/);
  });
});
