/**
 * Live WRITE check against a real NeoDB account. Needs the account owner's approval.
 * Uses one item, private visibility, never cross-posts, and at the end deletes everything it made:
 * mark, review, note, collection and the test tags (incl. a "smoke-test" tag left by older runs).
 * Refuses to run if the item is already marked, reviewed or noted, or a test tag is in use.
 * Usage: pnpm build && node --env-file=.env scripts/smoke-write.ts
 */
import { strict as assert } from "node:assert";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const ITEM_REF = "https://www.imdb.com/title/tt2543164/"; // Arrival (2016)
const token = process.env.NEODB_TOKEN ?? "";
assert.ok(token, "NEODB_TOKEN must be set");

const client = new Client(
  { name: "smoke-write", version: "0.0.0" },
  { versionNegotiation: { mode: "auto" } },
);
await client.connect(
  new StdioClientTransport({
    command: "node",
    args: ["dist/index.js"],
    env: {
      ...getDefaultEnvironment(),
      NEODB_TOKEN: token,
      NEODB_URL: process.env.NEODB_URL ?? "https://neodb.social",
    },
  }),
);

// biome-ignore lint/suspicious/noExplicitAny: ad-hoc script
const call = async (name: string, args: Record<string, unknown>): Promise<any> => {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as Array<{ text: string }>)[0]?.text ?? "";
  assert.ok(!result.isError, `${name} failed: ${text}`);
  return JSON.parse(text);
};
const step = (msg: string) => console.error(`✓ ${msg}`);

const item = await call("neodb_get_item", { ref: ITEM_REF });
const uuid: string = item.uuid;
const before = await call("neodb_get_mark", { item_uuid: uuid });
assert.equal(before.marked, false, "item is already marked; refusing to touch the user's data");
const beforeReview = await call("neodb_get_review", { item_uuid: uuid });
assert.equal(beforeReview.reviewed, false, "item is already reviewed; refusing to touch it");
const beforeNotes = await call("neodb_list_notes", { item_uuid: uuid });
assert.equal(beforeNotes.total, 0, "item already has notes; refusing to touch them");

const TAG = "smoke-test";
const RENAMED_TAG = "smoke-test-renamed";
const ADDED_TAG = "smoke-test-added";
// Cleanup deletes these tags by name: refuse if the user has any of them on an item (SPEC §6 M11).
// An existing tag with no items is a leftover of an earlier run and may go.
for (const tag of [TAG, RENAMED_TAG, ADDED_TAG]) {
  const result = await client.callTool({ name: "neodb_list_tag_items", arguments: { tag } });
  if (result.isError) continue; // no such tag
  const text = (result.content as Array<{ text: string }>)[0]?.text ?? "";
  const { total } = JSON.parse(text) as { total: number };
  assert.equal(total, 0, `the tag "${tag}" is in use; refusing to touch the user's tags`);
}
let created = false;
let reviewed = false;
let noteUuid: string | undefined;
let collectionUuid: string | undefined;
try {
  // 1. create: private, wishlist
  let m = await call("neodb_mark_item", {
    item_uuid: uuid,
    shelf: "wishlist",
    visibility: "private",
  });
  created = true;
  assert.equal(m.shelf, "wishlist");
  assert.equal(m.visibility, "private");
  step(`created wishlist mark (time ${m.created_time})`);
  const batch = await call("neodb_get_marks", { item_uuids: [uuid] });
  assert.equal(batch.marks[0]?.shelf, "wishlist");
  assert.deepEqual(batch.not_marked, []);
  step("batch lookup found the mark");

  // 2. move to complete with rating, comment, tags and an explicit time
  m = await call("neodb_mark_item", {
    item_uuid: uuid,
    shelf: "complete",
    rating: 8,
    comment: "smoke test",
    tags: ["smoke-test"],
    created_time: "2026-01-02T03:04:05+00:00",
  });
  assert.deepEqual(
    [m.shelf, m.rating, m.comment, m.tags],
    ["complete", 8, "smoke test", ["smoke-test"]],
  );
  const time = m.created_time;
  step(`moved to complete, rating 8, comment, tags (time ${time})`);

  // 3. change only the comment: rating, tags, visibility and time must survive (patch semantics)
  m = await call("neodb_mark_item", { item_uuid: uuid, comment: "smoke test 2" });
  assert.deepEqual(
    [m.shelf, m.rating, m.comment, m.tags, m.visibility],
    ["complete", 8, "smoke test 2", ["smoke-test"], "private"],
  );
  assert.equal(m.created_time, time, "created_time changed on a comment-only update");
  step("comment-only update kept rating, tags, visibility and time");

  // 4. clear rating and tags
  m = await call("neodb_mark_item", { item_uuid: uuid, rating: 0, tags: [] });
  assert.equal(m.rating, null);
  assert.deepEqual(m.tags, []);
  assert.equal(m.comment, "smoke test 2");
  step("rating 0 and tags [] cleared them, comment kept");

  // 5. move to progress with progress in one call
  m = await call("neodb_mark_item", {
    item_uuid: uuid,
    shelf: "progress",
    progress: { type: "timestamp", value: "1:02:00" },
  });
  assert.equal(m.shelf, "progress");
  assert.deepEqual(m.progress, { type: "timestamp", value: "1:02:00" });
  step("moved to progress with progress 1:02:00");
  const reading = await call("neodb_list_shelf", { shelf: "progress", category: "movie" });
  assert.deepEqual(
    reading.items.find((r: { item: { uuid: string } }) => r.item.uuid === uuid)?.progress,
    { type: "timestamp", value: "1:02:00" },
  );
  step("progress shelf list shows the progress");

  // 6. progress only: the rest of the mark is kept
  m = await call("neodb_mark_item", {
    item_uuid: uuid,
    progress: { type: "percentage", value: "80" },
  });
  assert.deepEqual(
    [m.shelf, m.comment, m.visibility, m.progress],
    ["progress", "smoke test 2", "private", { type: "percentage", value: "80" }],
  );
  step("progress-only update kept shelf, comment and visibility");

  // 7. clear progress
  m = await call("neodb_mark_item", { item_uuid: uuid, progress: null });
  assert.equal(m.progress, undefined);
  step("progress null cleared it");

  const history = await call("neodb_get_mark_history", { item_uuid: uuid });
  assert.ok(history.total >= 5, `expected history entries, got ${history.total}`);
  step(`history has ${history.total} entries`);

  // 8. review: create private, edit content only, read back
  let r = await call("neodb_save_review", {
    item_uuid: uuid,
    title: "smoke review",
    content: "smoke **test**",
    visibility: "private",
  });
  reviewed = true;
  assert.deepEqual([r.title, r.visibility], ["smoke review", "private"]);
  r = await call("neodb_save_review", { item_uuid: uuid, content: "smoke test 2" });
  const full = await call("neodb_get_review", { item_uuid: uuid });
  assert.deepEqual(
    [full.title, full.content, full.visibility, full.created_time],
    ["smoke review", "smoke test 2", "private", r.created_time],
  );
  step("review created, content-only edit kept title and visibility");

  // 9. note: add private with progress, edit content only, list
  let n = await call("neodb_save_note", {
    item_uuid: uuid,
    title: "smoke note",
    content: "smoke **note**",
    progress: { type: "timestamp", value: "0:30:00" },
    visibility: "private",
  });
  noteUuid = n.note_uuid;
  assert.deepEqual(
    [n.title, n.visibility, n.progress],
    ["smoke note", "private", { type: "timestamp", value: "0:30:00" }],
  );
  n = await call("neodb_save_note", {
    item_uuid: uuid,
    note_uuid: noteUuid,
    content: "smoke note 2",
  });
  assert.deepEqual(
    [n.note_uuid, n.title, n.content, n.visibility, n.progress?.value],
    [noteUuid, "smoke note", "smoke note 2", "private", "0:30:00"],
  );
  const notes = await call("neodb_list_notes", { item_uuid: uuid });
  assert.equal(notes.total, 1);
  step("note added, content-only edit kept title, progress and visibility");
  await call("neodb_delete_note", { note_uuid: noteUuid });
  noteUuid = undefined;
  assert.equal((await call("neodb_list_notes", { item_uuid: uuid })).total, 0);
  step("note deleted");

  // 10. tags: tag the mark, list by tag, rename and make private, delete
  m = await call("neodb_mark_item", { item_uuid: uuid, tags: [TAG] });
  assert.deepEqual(m.tags, [TAG]);
  m = await call("neodb_mark_item", { item_uuid: uuid, add_tags: [ADDED_TAG] });
  assert.deepEqual(m.tags, [TAG, ADDED_TAG]);
  m = await call("neodb_mark_item", { item_uuid: uuid, remove_tags: [ADDED_TAG] });
  assert.deepEqual(m.tags, [TAG]);
  await call("neodb_delete_tag", { tag: ADDED_TAG }); // removing it from items leaves it behind
  step("add_tags kept the existing tag; remove_tags removed only its own");
  const tagged = await call("neodb_list_tag_items", { tag: TAG });
  assert.ok(
    tagged.items.some((i: { uuid: string }) => i.uuid === uuid),
    "item not listed under its tag",
  );
  const renamed = await call("neodb_update_tag", {
    tag: TAG,
    new_title: RENAMED_TAG,
    visibility: "private",
  });
  assert.deepEqual(renamed, { title: RENAMED_TAG, visibility: "private" });
  m = await call("neodb_get_mark", { item_uuid: uuid });
  assert.deepEqual(m.tags, [RENAMED_TAG]);
  step("tag listed its item; rename showed on the mark");
  await call("neodb_delete_tag", { tag: RENAMED_TAG });
  m = await call("neodb_get_mark", { item_uuid: uuid });
  assert.deepEqual(m.tags, []);
  step("tag deleted and gone from the mark");

  // 11. collection: create private, add with note, re-add with new note, edit title, remove
  let c = await call("neodb_save_collection", { title: "smoke collection", visibility: "private" });
  collectionUuid = c.collection_uuid;
  assert.equal(c.visibility, "private");
  await call("neodb_add_to_collection", {
    collection: "SMOKE collection", // by title, case-insensitive
    item_uuid: uuid,
    note: "first",
  });
  await call("neodb_add_to_collection", {
    collection: collectionUuid,
    item_uuid: uuid,
    note: "second",
  });
  let full2 = await call("neodb_get_collection", { collection: collectionUuid });
  assert.equal(full2.total, 1);
  assert.equal(full2.items[0].note, "second");
  step("collection created; re-adding the item updated its note");
  c = await call("neodb_save_collection", {
    collection: collectionUuid,
    title: "smoke collection 2",
  });
  assert.deepEqual([c.title, c.visibility], ["smoke collection 2", "private"]);
  await call("neodb_remove_from_collection", { collection: collectionUuid, item_uuid: uuid });
  full2 = await call("neodb_get_collection", { collection: collectionUuid });
  assert.equal(full2.total, 0);
  step("title-only edit kept visibility; item removed");
} finally {
  if (collectionUuid) {
    await call("neodb_delete_collection", { collection: collectionUuid });
    step("deleted the collection");
  }
  if (noteUuid) {
    await call("neodb_delete_note", { note_uuid: noteUuid });
    step("deleted the note");
  }
  const { items: leftTags } = await call("neodb_list_tags", { page_size: 50 });
  for (const t of leftTags as Array<{ title: string }>) {
    if ([TAG, RENAMED_TAG, ADDED_TAG].includes(t.title)) {
      await call("neodb_delete_tag", { tag: t.title });
      step(`deleted leftover tag ${t.title}`);
    }
  }
  if (reviewed) {
    const d = await call("neodb_delete_review", { item_uuid: uuid });
    assert.equal(d.deleted, true);
    const after = await call("neodb_get_review", { item_uuid: uuid });
    assert.equal(after.reviewed, false);
    step("deleted the review");
  }
  if (created) {
    const d = await call("neodb_delete_mark", { item_uuid: uuid });
    assert.equal(d.deleted, true);
    const after = await call("neodb_get_mark", { item_uuid: uuid });
    assert.equal(after.marked, false);
    step("deleted the mark; item is unmarked again");
  }
  await client.close();
}
console.error("smoke-write passed");
