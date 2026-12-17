import { describe, expect, it } from "vitest";
import movie from "./fixtures/item_movie.json" with { type: "json" };
import preference from "./fixtures/preference.json" with { type: "json" };
import { connect, type RecordedCall, resultJson, stubFetch } from "./helpers.ts";

const UUID = "2rFzXaThldylZrWVMG0TcS";
const NOTE_UUID = "3nOtEaBcDeFgHiJkLmNoPq";
const NOTES_PATH = `/api/me/note/item/${UUID}/`;

const note = {
  uuid: NOTE_UUID,
  api_url: `/api/me/note/${NOTE_UUID}`,
  post_id: 1,
  item: movie,
  owner: {},
  title: "Heptapods",
  content: "Time is not linear",
  sensitive: true,
  progress_type: "timestamp",
  progress_value: "1:02:00",
  visibility: 1,
  created_time: "2026-01-02T03:04:05Z",
};

const echo = (call: RecordedCall) => ({ ...note, ...(call.body as object) });
const bodyOf = (calls: RecordedCall[], method: string) =>
  calls.find((c) => c.method === method)?.body;

describe("neodb_list_notes", () => {
  it("lists compact notes", async () => {
    const { fetch } = stubFetch({
      [`GET ${NOTES_PATH}`]: () => ({ data: [note], pages: 1, count: 1 }),
    });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_list_notes",
      arguments: { item_uuid: UUID },
    });
    expect(resultJson(result)).toEqual({
      items: [
        {
          note_uuid: NOTE_UUID,
          title: "Heptapods",
          content: "Time is not linear",
          progress: { type: "timestamp", value: "1:02:00" },
          sensitive: true,
          visibility: "followers_only",
          created_time: "2026-01-02T03:04:05Z",
        },
      ],
      page: 1,
      pages: 1,
      total: 1,
      has_more: false,
    });
  });
});

describe("neodb_save_note", () => {
  it("adds a note with the user's default visibility and no crosspost", async () => {
    const { fetch, calls } = stubFetch({
      "GET /api/me/preference": () => ({ ...preference, default_visibility: 2 }),
      [`POST ${NOTES_PATH}`]: echo,
    });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_save_note",
      arguments: { item_uuid: UUID, content: "Hello", progress: { type: "page", value: "50" } },
    });
    expect(bodyOf(calls, "POST")).toEqual({
      title: "",
      content: "Hello",
      sensitive: false,
      progress_type: "page",
      progress_value: "50",
      visibility: 2,
      post_to_fediverse: false,
    });
    expect(resultJson(result)).toMatchObject({ note_uuid: NOTE_UUID, content: "Hello" });
  });

  it("requires content for a new note", async () => {
    const { fetch, calls } = stubFetch({});
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_save_note",
      arguments: { item_uuid: UUID, title: "T" },
    });
    expect(result.isError).toBe(true);
    expect(calls).toEqual([]);
  });

  it("edits only the given fields, finding the note across pages", async () => {
    const other = { ...note, uuid: "0tHeRaBcDeFgHiJkLmNoPq" };
    const { fetch, calls } = stubFetch({
      [`GET ${NOTES_PATH}`]: (call: RecordedCall) =>
        call.url.searchParams.get("page") === "1"
          ? { data: [other], pages: 2, count: 2 }
          : { data: [note], pages: 2, count: 2 },
      [`PUT /api/me/note/${NOTE_UUID}`]: echo,
    });
    const client = await connect(fetch);
    await client.callTool({
      name: "neodb_save_note",
      arguments: { item_uuid: UUID, note_uuid: NOTE_UUID, content: "Edited", progress: null },
    });
    expect(bodyOf(calls, "PUT")).toEqual({
      title: "Heptapods",
      content: "Edited",
      sensitive: true,
      progress_type: null,
      progress_value: null,
      visibility: 1,
      post_to_fediverse: false,
    });
    expect(calls.some((c) => c.url.pathname === "/api/me/preference")).toBe(false);
  });

  it("explains when the note is not on that item", async () => {
    const { fetch, calls } = stubFetch({
      [`GET ${NOTES_PATH}`]: () => ({ data: [], pages: 1, count: 0 }),
    });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_save_note",
      arguments: { item_uuid: UUID, note_uuid: NOTE_UUID, content: "x" },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/neodb_list_notes/);
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
  });
});

describe("neodb_delete_note", () => {
  it("deletes a note", async () => {
    const { fetch } = stubFetch({
      [`DELETE /api/me/note/${NOTE_UUID}`]: () => ({ message: "OK" }),
    });
    const client = await connect(fetch);
    const result = await client.callTool({
      name: "neodb_delete_note",
      arguments: { note_uuid: NOTE_UUID },
    });
    expect(resultJson(result)).toEqual({ note_uuid: NOTE_UUID, deleted: true });
  });

  it("explains a missing note", async () => {
    const client = await connect(stubFetch({}).fetch);
    const result = await client.callTool({
      name: "neodb_delete_note",
      arguments: { note_uuid: NOTE_UUID },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toMatch(/not found/);
  });
});
