/**
 * Live WRITE check against a real NeoDB account. Needs the account owner's approval.
 * Uses one item, private visibility, never cross-posts, and deletes the mark and review at the end.
 * Refuses to run if the item is already marked or reviewed.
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

let created = false;
let reviewed = false;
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
} finally {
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
