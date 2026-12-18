/**
 * Live smoke test against a real NeoDB instance (read-only calls only).
 * Usage: pnpm build && node --env-file=.env scripts/smoke.ts [stdio|http]
 */
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const mode = process.argv[2] ?? "stdio";
const token = process.env.NEODB_TOKEN ?? "";
const neodbUrl = process.env.NEODB_URL ?? "https://neodb.social";
assert.ok(token, "NEODB_TOKEN must be set (e.g. node --env-file=.env scripts/smoke.ts)");

const client = new Client(
  { name: "smoke", version: "0.0.0" },
  { versionNegotiation: { mode: "auto" } },
);
let child: ReturnType<typeof spawn> | undefined;

if (mode === "http") {
  const port = "3999";
  child = spawn("node", ["dist/index.js"], {
    env: { ...getDefaultEnvironment(), MCP_TRANSPORT: "http", PORT: port, NEODB_URL: neodbUrl },
    stdio: ["ignore", "inherit", "pipe"],
  });
  // Send the token only once our own server says it is listening (SPEC §6 M11).
  await waitForListening(child);
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
} else {
  await client.connect(
    new StdioClientTransport({
      command: "node",
      args: ["dist/index.js"],
      env: { ...getDefaultEnvironment(), NEODB_TOKEN: token, NEODB_URL: neodbUrl },
    }),
  );
}

try {
  const { tools } = await client.listTools();
  console.error(`tools: ${tools.map((t) => t.name).join(", ")}`);

  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as Array<{ text: string }>)[0]?.text ?? "";
    assert.ok(!text.includes(token), `token leaked into ${name} output`);
    assert.ok(!result.isError, `${name} failed: ${text}`);
    return JSON.parse(text);
  };

  const me = await call("neodb_get_me", {});
  console.error(`neodb_get_me: user=${me.username} prefs=${JSON.stringify(me.preferences)}`);

  const search = await call("neodb_search_catalog", { query: "Arrival", category: "movie" });
  assert.ok(search.items.length > 0, "search returned no items");
  console.error(
    `neodb_search_catalog: ${search.items.length} items, first="${search.items[0].title}"`,
  );

  const byUrl = await call("neodb_get_item", { ref: "https://www.imdb.com/title/tt2543164/" });
  const byUuid = await call("neodb_get_item", { ref: byUrl.uuid });
  assert.equal(byUuid.uuid, byUrl.uuid);
  console.error(`neodb_get_item: ${byUrl.title} (${byUrl.year}) by ${byUrl.creators?.join(", ")}`);

  const mark = await call("neodb_get_mark", { item_uuid: byUrl.uuid });
  console.error(`neodb_get_mark: marked=${mark.marked}`);

  const marks = await call("neodb_get_marks", { item_uuids: [byUrl.uuid] });
  assert.equal(
    marks.marks.length,
    mark.marked ? 1 : 0,
    "neodb_get_marks disagrees with neodb_get_mark",
  );
  console.error(`neodb_get_marks: ${marks.marks.length} marked, ${marks.not_marked.length} not`);

  const shelf = await call("neodb_list_shelf", { shelf: "complete" });
  console.error(`neodb_list_shelf(complete): total=${shelf.total}`);

  const history = await call("neodb_get_mark_history", { item_uuid: byUrl.uuid });
  console.error(`neodb_get_mark_history: ${history.total} entries`);

  const reviews = await call("neodb_list_reviews", {});
  console.error(`neodb_list_reviews: total=${reviews.total}`);

  const review = await call("neodb_get_review", { item_uuid: byUrl.uuid });
  console.error(`neodb_get_review: reviewed=${review.reviewed}`);

  const notes = await call("neodb_list_notes", { item_uuid: byUrl.uuid });
  console.error(`neodb_list_notes: total=${notes.total}`);

  const tags = await call("neodb_list_tags", {});
  console.error(`neodb_list_tags: total=${tags.total}`);
  if (tags.items[0]) {
    const tagged = await call("neodb_list_tag_items", { tag: tags.items[0].title });
    console.error(`neodb_list_tag_items: total=${tagged.total}`);
  }

  const collections = await call("neodb_list_collections", {});
  console.error(`neodb_list_collections: total=${collections.total}`);
  if (collections.items[0]) {
    const c = await call("neodb_get_collection", {
      collection: collections.items[0].collection_uuid,
    });
    console.error(`neodb_get_collection: ${c.total} items`);
  }

  // A book edition: when unmarked, neodb_get_mark also looks at its other editions.
  const edition = await call("neodb_get_mark", { item_uuid: "4DNZzw57hgloDCLMjrROH9" });
  console.error(
    `neodb_get_mark (Dune edition): marked=${edition.marked}, ` +
      `other editions marked=${edition.marked_editions?.length ?? 0}`,
  );

  const reading = await call("neodb_list_shelf", { shelf: "progress" });
  console.error(`neodb_list_shelf(progress): total=${reading.total}`);

  // Left out of the tool list when the instance answers 503 (neodb.social).
  if (!tools.some((t) => t.name === "neodb_search_library")) {
    console.error("neodb_search_library: left out (library search unavailable on this instance)");
    console.error(`smoke (${mode}) passed`);
  } else {
    // If it fails anyway (503 after the probe), the error must point to neodb_list_shelf.
    const library = await client.callTool({
      name: "neodb_search_library",
      arguments: { query: "Arrival" },
    });
    const libraryText = (library.content as Array<{ text: string }>)[0]?.text ?? "";
    assert.ok(!libraryText.includes(token), "token leaked into neodb_search_library output");
    if (library.isError) {
      assert.match(libraryText, /neodb_list_shelf/, `neodb_search_library failed: ${libraryText}`);
      console.error("neodb_search_library: unavailable on this instance (503 hint OK)");
    } else {
      console.error(`neodb_search_library: total=${JSON.parse(libraryText).total}`);
    }

    console.error(`smoke (${mode}) passed`);
  }
} finally {
  await client.close();
  child?.kill();
}

/** Resolves when the child logs that it is listening; rejects if it exits or takes over 10 s. */
function waitForListening(proc: ReturnType<typeof spawn>): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("the HTTP server did not start in 10 s")),
      10_000,
    );
    proc.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`the HTTP server exited (code ${code}); is the port in use?`));
    });
    proc.stderr?.on("data", (chunk: Buffer) => {
      process.stderr.write(chunk);
      if (chunk.toString().includes("listening on http://")) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
}
