# neodb-mcp-server — Specification

> Status: **v1.31** (2026-12-18) — v0.6.0 released to npm and the MCP Registry (M7 done). Next: see the §6 backlog.
> This file is the single source of truth for the project. Workflow: change the spec first → implement → test against the spec.
> Items marked **[OPEN]** are undecided, **[DECIDED]** agreed, **[DEFERRED]** postponed beyond MVP.

---

## 1. Overview

`neodb-mcp-server` is an open-source [Model Context Protocol](https://modelcontextprotocol.io) server that lets AI assistants (Claude Desktop, Claude Code, Cursor, etc.) manage a user's personal media records on [NeoDB](https://neodb.net) — books, movies, TV, music, games, podcasts and performances.

It is an independent community project, **not affiliated with or endorsed by the NeoDB project**; the README must say so.

Typical requests it should serve:

- "I just finished *Dune*, give it 8/10 and comment 'slow start, great ending'."
- "Add this to my wishlist: https://movie.douban.com/subject/1292052/"
- "What am I currently reading?" / "What games did I finish this year?"
- "Have I watched *Arrival*? What did I rate it?"
- "Move everything tagged `scifi` in my wishlist to … " (composed from basic tools)

## 2. Background (research summary, 2026-12)

**NeoDB API** (OpenAPI 3.1 at `https://<instance>/api/openapi.json`, server 0.22.x):

- Per-instance (neodb.social, eggplant.place, reviewdb.app, minreol.dk, …) → base URL must be configurable.
- Auth: Bearer token. Personal token at `/account/preferences/apps/create` (UI: Account → Authorized apps → Create personal token; read-only or full access). `/developer/` also issues a full-access test token, but regenerating it revokes the previous one, so docs point to the personal-token page. Mastodon-style OAuth also exists (`POST /api/v1/apps`, `/oauth/authorize`, `/oauth/token`; confidential client, PKCE advertised but not enforced). Tokens never expire; no refresh tokens. Scopes: `read` (GET), `write` (mutations), `push` (webhooks); a full-access token has all three. A missing scope is answered with **401** (not 403).
- Pagination: `{data, pages, count}`, `page` starts at 1, `page_size` default 20. Search `count` is unreliable.
- Identifiers: 22-char base62 `uuid` is the key for all `/me/...` paths; `url`/`api_url` are relative.
- Quirks that the server must hide from the model:
  - `POST /me/shelf/item/{uuid}` is a full replace: omitted `rating_grade`/`comment_text`/`tags` are **cleared**.
  - `GET /catalog/fetch?url=` is async: 302 (exists) / 202 (fetching, retry ≥15 s, up to ~90 s) / 422 (unsupported site) / 429.
  - Merged items: reads 302, writes 307 → follow and resend.
  - Music items live at `/api/album/{uuid}`; TV season/episode have own paths.
  - Visibility enum: 0 public, 1 followers, 2 private. Rating: integer 1–10 (UI shows 0.5–5 stars). A future `created_time` is clamped to now.
  - NeoDB is itself a fediverse server: every mark is published as an ActivityPub post from the user's NeoDB account with the mark's visibility. `post_to_fediverse` only adds cross-posting to the user's linked external accounts (Mastodon/Misskey with the mark's visibility; Threads/Bluesky for public marks).

**Existing implementations** (checked 2026-12-17): `xytangme/neodb-mcp` (Python, 3 read-only tools — user info, book search, book detail; last push 2025-01; token in CLI args). `DayuGuo/NeoDB-MCP` (remote server on Cloudflare Workers with OAuth and write tools such as `mark_item`, `add_to_wishlist`, `import_item`; v0.3.0, 2026-12). `Gitnapp/neodb-skill` is an Agent Skill (curl), not MCP. None is on npm or the MCP Registry. → Our niche: self-hostable (stdio or own HTTP), multi-instance, patch-safe writes.

**Lessons from official servers** (GitHub, Sentry, Supabase; and the cautionary Notion OpenAPI-mirror server):

- Design tools around user tasks, not 1:1 endpoints; merge variants via enum params.
- Full tool annotations; a read-only mode that does not register write tools.
- Trim responses to the fields the model needs; never pass raw payloads.
- Errors as tool results (`isError`) with actionable recovery hints; never leak the token.
- Token from env (not CLI args); logs to stderr only.
- Mocked-HTTP unit tests + `tools/list` snapshot test; manual check via MCP Inspector.
- Overkill for us: monorepo, hosted remote + OAuth 2.1, toolsets, elicitation flows, OpenAPI auto-generation.

## 3. Goals / Non-goals

### Goals (MVP)

- G1. Look up catalog items: search, get by NeoDB uuid/URL, import by external URL (Douban, IMDb, Goodreads, Steam, …).
- G2. Read the user's shelves and marks.
- G3. Create / update / delete marks safely (patch semantics, no accidental public posting).
- G4. Work with any NeoDB instance.
- G5. Easy install: `npx` from npm (from M7), or from source (Node); no Docker publishing needed.
- G6. Self-hostable remote mode (stateless Streamable HTTP, §7.1 R1).

### Non-goals (MVP)

- Public hosted instance, MCP OAuth (R2), built-in OAuth login flow.
- MCP resources, prompts, MCP Apps UI.
- Articles, webhooks, Mastodon timeline/social features, recommendations.
- Cover uploads, collection reordering.

## 4. Technical decisions

| ID | Decision | Status | Rationale |
|----|----------|--------|-----------|
| D1 | TypeScript, Node ≥ 24 (CI on 24 and 26; raised from ≥ 22 in M7, maintainer 2026-12-18, since Node 22 leaves maintenance in 2027-04); the dev/smoke scripts run `.ts` directly | [DECIDED] | Recommended by MCP guide; best SDK support; npm/MCPB-friendly if we publish later. |
| D2 | MCP TS SDK **v2** (`@modelcontextprotocol/server` ^2.5, plus `@modelcontextprotocol/express`, `@modelcontextprotocol/node` and `express` for HTTP) + `zod` ^4.6 | [DECIDED] | Current stable; Sentry & Supabase migrated. |
| D3 | Transport: stdio **and** stateless Streamable HTTP (R1) in MVP; R2 later (§7.1) | [DECIDED] | Shared `createServer` factory; HTTP adds little code. |
| D4 | Auth: user's NeoDB personal access token — env `NEODB_TOKEN` (stdio) or `Authorization: Bearer` per request (HTTP) | [DECIDED] | Simplest; tokens never expire. OAuth deferred to R2. |
| D5 | Instance via env `NEODB_URL`, default `https://neodb.social` | [DECIDED] | Multi-instance support. |
| D6 | Native `fetch`, no HTTP library | [DECIDED] | KISS. |
| D7 | Output: compact, trimmed JSON as text content; no `response_format` param | [DECIDED] | One format = fewer params & code paths; LLMs read compact JSON well. Add `structuredContent`/`outputSchema` later if clients benefit. |
| D8 | Tool names prefixed `neodb_`, snake_case, verb-first; every tool also has a human-readable `title` | [DECIDED] | MCP spec (2026-07-28) leaves namespacing to clients, and big vendors (GitHub, Sentry, Supabase) don't prefix; but Anthropic's tool-design guidance recommends service namespacing, Slack/Playwright prefix, and our verbs (`get_item`, `delete_mark`) are generic enough to collide in clients that pass bare names. Cost is small (`mcp__neodb__neodb_search_catalog` = 32 chars; Cursor ~60 per Cursor forum posts, spec/Claude limit 128). No dots (Claude API rejects them). |
| D9 | Tooling: pnpm (pinned via `packageManager`), plain `tsc` build (no bundler), vitest, Biome (lint+format) + `tsc --noEmit` in CI. HTTP in tests: inject `fetch` into the client and stub it (no msw); end-to-end tests connect the SDK client to the server in-process | [DECIDED] | Matches what the TS SDK, Sentry and Supabase use, minus monorepo/bundler. tsup is unmaintained (successor tsdown); a CLI package needs no bundle. Overkill: changesets, git hooks, coverage gates, dual ESM/CJS. |
| D10 | License MIT | [DECIDED] | |
| D11 | npm package name: scoped `@shirodune/neodb-mcp-server` (maintainer, 2026-12-18) | [DECIDED] | Unscoped names with a disclaimer are the community norm (`anilist-mcp`, `hardcover-mcp`, `obsidian-mcp-server`), but the scope shows at a glance that it is a personal package and leaves the plain name free in case NeoDB ever wants it. Either way the MCP Registry name is `io.github.<github-user>/neodb-mcp-server`, which shows the owner. |
| D12 | New marks default to the user's NeoDB `default_visibility` (`GET /api/me/preference`) when `visibility` is not given | [DECIDED] | Respect the user's own setting. Fetched lazily and cached per server instance (process lifetime in stdio, one request in HTTP). If the preference has no value, use private — never public by accident. |
| D13 | `post_to_fediverse` defaults to `false`, ignoring `default_crosspost` | [DECIDED] | AI-driven bulk edits must not spam the user's linked accounts; user can still ask explicitly. (The mark itself is still visible on NeoDB per its visibility.) |
| D14 | MVP scope = the 7 tools in §6 | [DECIDED] | Smallest set covering G1–G3; ship early, extend milestone by milestone. |
| D20 | Planning uses milestones only: each milestone **M*n*** is one release with a fixed tool set (§6 has one subsection per milestone, §11 the list). Ideas not yet scheduled live in the §6 backlog without numbers. The earlier P2/P3/P4 labels are retired (P2 = M3). | [DECIDED] | Two numbering schemes (P for scope, M for delivery) drifted apart (P2 shipped as M3) and confused readers. |
| D15 | Test against neodb.social with the maintainer's account | [DECIDED] | |
| D16 | npm release: publish a GitHub Release (tag `vX.Y.Z`) → GitHub Actions stages the npm release via **trusted publishing (OIDC)** (no stored token, provenance automatic) and the maintainer approves it (D24); then publishes `server.json` to the official MCP Registry via `mcp-publisher login github-oidc` (details in M7) | [DECIDED] | Current standard (TS SDK, Supabase, Playwright, Notion). npm write tokens are being phased out for CI. |
| D17 | MVP distribution: public GitHub repo; self-deploy from source (`pnpm install && pnpm build`). Docker image + GHCR deferred (a Dockerfile and workflow were drafted in commit 83d9484 and removed until there is demand). `package.json` kept `"private": true` until npm publishing (M7) | [DECIDED] | KISS: one install path for MVP; no Docker on the dev machine to verify images. |

## 5. Configuration

| Env var | Required | Default | Description |
|---------|----------|---------|-------------|
| `NEODB_TOKEN` | stdio: yes | — | Personal token (from `<instance>/account/preferences/apps/create`). Ignored in HTTP mode. |
| `NEODB_URL` | no | `https://neodb.social` | Instance base URL. |
| `NEODB_READ_ONLY` | no | `false` | If `true`, write tools are not registered. |
| `MCP_TRANSPORT` | no | `stdio` | `stdio` or `http`. |
| `PORT` | no | `3000` | HTTP mode only. |
| `HOST` | no | `127.0.0.1` | HTTP mode only; `0.0.0.0` listens on all interfaces. Host validation stays on whatever the bind address, so add the names clients use to `ALLOWED_HOSTS`. |
| `ALLOWED_HOSTS` | no | — | HTTP mode only; comma-separated hostnames to accept in the `Host` header in addition to `localhost`/`127.0.0.1`/`[::1]` (e.g. `mybox.tailnet.ts.net`, `mcp.example.com`). Needed behind reverse proxies, `tailscale serve`, or when binding `0.0.0.0` (DNS-rebinding protection via SDK `createMcpExpressApp`). |

Startup: missing token → print actionable message to stderr and exit non-zero.

Client config examples (Claude Code):

```bash
# from source (stdio)
claude mcp add neodb -e NEODB_TOKEN=xxx -- node /path/to/neodb-mcp-server/dist/index.js
# self-hosted HTTP
claude mcp add --transport http neodb https://mybox.tailnet.ts.net/mcp --header "Authorization: Bearer xxx"
```

## 6. Tools (MVP)

Common rules:

- Compact item: `{uuid, category, type, title, original_title?, year?, creators?, rating?, rating_count?, url}`. `title` is NeoDB's `display_title`; `original_title` only when it differs; `year` from `year` / `pub_year` / `release_year` / `release_date`; `creators` = up to 3 names from credits with a primary role (author, director, artist, developer, host); `rating` is the 0–10 community average; `url` is absolute.
- `neodb_get_item` adds `description` (≤ 500 chars including a trailing `…` when cut, from `description` or `brief`), `genre`, `tags` (≤ 10), `external_urls`, and a `details` object with whichever of these exist: `isbn, pages, publisher, developer, platform, release_date, duration, imdb, language, origin_country, album_type, season_number, episode_count`.
- Mark: `{item, shelf, rating, comment, tags, visibility, created_time}` with human-readable enums (`"wishlist"`, `"public"`) instead of numbers; `rating` is the user's 1–10 grade or null.
- Lists return `{items, page, pages, total, has_more}`; `total` is NeoDB's `count` (an estimate for search).
- Write tools never set `post_to_fediverse` (cross-posting to linked accounts) unless explicitly asked (D13).
- New marks use the user's `default_visibility` unless `visibility` is given (D12); existing marks keep their visibility.

| Tool | Annotations | Purpose | NeoDB endpoints |
|------|-------------|---------|-----------------|
| `neodb_get_me` | read-only | Current user + preferences: `{username, display_name, url, instance, preferences: {default_visibility, default_crosspost}}`. Never returns `external_accounts` (contains the user's email) or other personal fields. | `GET /api/me`, `/api/me/preference` |
| `neodb_search_catalog` | read-only | Search items by text; optional `category`, `page`. | `GET /api/catalog/search` |
| `neodb_get_item` | read-only* | Get one item by NeoDB uuid, NeoDB URL **or external URL** (imports if needed, polls 202 internally up to a time budget). | `GET /api/{type}/{uuid}`, `GET /api/catalog/fetch` |
| `neodb_list_shelf` | read-only | List my marks on a shelf (`wishlist`/`progress`/`complete`/`dropped`), optional `category`, `page`. | `GET /api/me/shelf/{type}` |
| `neodb_get_mark` | read-only | My mark for one item (or "not marked"). | `GET /api/me/shelf/item/{uuid}` |
| `neodb_mark_item` | write, idempotent | Create or update a mark. **Patch semantics**: only provided fields change (server reads existing mark and merges). Params: `item_uuid`, `shelf?`, `rating?` (1–10, `0`=clear), `comment?`, `tags?`, `visibility?`, `created_time?`, `post_to_fediverse?` (default false). | `GET` + `POST /api/me/shelf/item/{uuid}` |
| `neodb_delete_mark` | write, destructive | Remove my mark for an item. | `DELETE /api/me/shelf/item/{uuid}` |

Tool details:

- `neodb_search_catalog(query, category?, page=1)`: `category` ∈ `book, movie, tv, music, game, podcast, performance`. Searches only what the instance already knows; description tells the model to use `neodb_get_item` with an external URL when search finds nothing.
- `neodb_get_item(ref)`: `ref` is a NeoDB uuid, a NeoDB item URL (any instance) or a supported external URL. All three go through `GET /api/catalog/fetch?url=…`: a bare uuid is turned into `<instance>/book/<uuid>` (verified 2026-12-17: NeoDB resolves instance item URLs by uuid whatever the category segment; bare uuids get 422). The 302 to the item's `api_url` is followed automatically.
- `neodb_list_shelf(shelf, category?, page=1, page_size=20 (max 50))`.
- `neodb_get_mark(item_uuid)`: 404 → `{item_uuid, marked: false}` (not an error).
- `neodb_mark_item` merge rules (because NeoDB's POST replaces the whole mark):
  1. Read the current mark (404 = none). A new mark requires `shelf`.
  2. Each field = given value, else current value, else default (`rating` 0 = none, `comment` "", `tags` [], `visibility` = user's `default_visibility`).
  3. `rating: 0`, `comment: ""`, `tags: []` clear the field.
  4. `created_time`: given value; else the current mark's time if the shelf is unchanged (so editing a comment does not move the mark to "now"); else omitted (NeoDB uses now).
  5. POST, then read the mark back and return it.
- `neodb_delete_mark(item_uuid)`: 404 → error "not marked". Returns `{item_uuid, deleted: true}`.
- `NEODB_READ_ONLY=true` → `neodb_mark_item` and `neodb_delete_mark` are not registered.

\* [DECIDED] Import stays inside `neodb_get_item` (one tool for any identifier). With an external URL it may create a catalog entry on the instance — a side effect on the shared catalog, not on user data — so it is annotated `readOnlyHint: true` and the description states this.

#### External URL import (detail)

NeoDB's catalog is built by fetching metadata from external sites (Douban, IMDb, TMDB, Goodreads, Steam, Spotify, Bangumi, … — ~40 sites, see `docs/sites.md` upstream). `search_catalog` only searches what is already in the instance's catalog, so an item nobody has imported yet can only be reached by its external URL.

`GET /api/catalog/fetch?url=<url>` returns:

| Status | Meaning | Server behavior |
|--------|---------|-----------------|
| 302 | Already in catalog (also for the instance's own item URLs) | Follow `url`, return item |
| 202 | Fetch queued | Fetch again at 15, 30 and 45 s (budget 45 s, below common client timeouts of ~60 s); if still pending return `{status: "pending", retry_after_seconds: 15}` so the model can call again |
| 422 | Site not supported | Error: suggest `neodb_search_catalog` |
| 404 | Instance URL that matches no item | Error |
| 429 | Too many requests | Error: retry later |


### M3 (v0.2.0) — progress, reviews, mark history, library search

Facts from the API and NeoDB source (checked 2026-12-17):

- Progress (`GET/POST/DELETE /api/me/shelf/item/{uuid}/progress`, body `{type, value}`) needs an existing mark (404 / 400 otherwise). Any mark POST with a shelf other than `progress` **deletes** the progress. Setting progress does not create or update the timeline post. Allowed types by category: book `page/chapter/percentage`; tv `part/episode/percentage`; movie, performance `part/timestamp/percentage`; music `track/timestamp/percentage`; podcast `episode`; game `cycle`. `value` is a string ≤ 500 chars; NeoDB answers 400 with a message on a bad type.
- Mark history (`GET /api/me/shelf/item/{uuid}/logs`) returns `{shelf_type, timestamp, comment_text, rating_grade, progress_type, progress_value}` entries, oldest first; it survives deleting the mark (the deletion is an entry with `shelf_type: null`).
- Reviews: `GET /api/me/review/?category` (paged `ReviewSchema` with full item), `GET/POST/DELETE /api/me/review/item/{uuid}`. POST needs `title`, `content` (Markdown) and `visibility`, replaces the review, clamps a future `created_time` to now, and takes `post_to_fediverse`. DELETE answers 200 even when there is no review.
- Library search (`GET /api/me/search?q&scope=library&page`) searches the user's own marked/reviewed/noted items, private ones included, with filters in `q` (`tag:`, `status:`, `rating:8..10`, `category:`, `type:review`, `date:2024-01..2024-06`, `sort:date`); at most 100 pages. **neodb.social answered 503 "Search is not available now" on every try on 2026-12-17.**

Tools (6 new; 13 in total):

| Tool | Annotations | Purpose | NeoDB endpoints |
|------|-------------|---------|-----------------|
| `neodb_get_mark_history` | read-only | History of my mark for one item, oldest first: `{items: [{time, shelf ("removed" when deleted), rating?, comment?, progress?}], page, pages, total, has_more}`; `page`, `page_size`. | `GET /api/me/shelf/item/{uuid}/logs` |
| `neodb_list_reviews` | read-only | My reviews without the text: `{items: [{item, title, visibility, created_time, url}], …}`; `category?`, `page`, `page_size`. | `GET /api/me/review/` |
| `neodb_get_review` | read-only | My review of one item with its Markdown `content`, or `{item_uuid, reviewed: false}`. | `GET /api/me/review/item/{uuid}` |
| `neodb_save_review` | write, idempotent | Create or update my review. Patch semantics like marks: a new review needs `title` and `content`; omitted fields keep the current value; `visibility` = given → current → user default → private; `created_time` kept on edits; `post_to_fediverse` default false. Returns the review without `content`. | `GET` + `POST /api/me/review/item/{uuid}` |
| `neodb_delete_review` | write, destructive | Delete my review of an item; error "not reviewed" if there is none (checked with a GET first, since NeoDB's DELETE always says OK). | `GET` + `DELETE /api/me/review/item/{uuid}` |
| `neodb_search_library` | read-only | Search my own library (incl. private) with NeoDB's filter syntax; `query`, `page` (≤ 100); compact items. 503 → error suggesting `neodb_list_shelf`. | `GET /api/me/search?scope=library` |

Changes to existing tools:

- `neodb_get_mark` adds `progress: {type, value}` when the mark is on the `progress` shelf and has progress (one extra GET only in that case).
- `neodb_mark_item` gains `progress?: {type, value} | null` (`null` clears). Error if the resulting shelf is not `progress` (NeoDB would drop it). If `progress` is the only field given for an existing mark, only the progress endpoint is called (no timeline update); otherwise the mark is POSTed first, then the progress.
- `NEODB_READ_ONLY=true` also hides `neodb_save_review` and `neodb_delete_review`.
- Code layout: shared schemas, annotations and the preference cache in `src/tools/common.ts`; reviews in `src/tools/review.ts`; history, progress and library search in `src/tools/shelf.ts`.

Decisions:

- D18 [DECIDED] Progress is folded into `neodb_get_mark` / `neodb_mark_item` (one call for "I'm on page 120 of X") instead of separate progress tools.
- D19 [DECIDED] Ship `neodb_search_library` now with the 503 hint, although neodb.social answers 503 (tested with stubs only until it works live).

### M4 (v0.3.0) — notes, tags, collections

Facts from the API and NeoDB source (checked 2026-12-17):

- **Notes** are short, timestamped jottings about an item (e.g. a quote or thought at page 50); an item can have many. `GET /api/me/note/item/{uuid}/` (paged), `POST` same path (create), `PUT /api/me/note/{note_uuid}` (full replace), `DELETE /api/me/note/{note_uuid}`. Body: `title`, `content`, `visibility` required; `sensitive` (spoiler), `progress_type`/`progress_value`, `post_to_fediverse` optional. There is no GET for a single note.
- **Tags** are the same tags `neodb_mark_item` sets on a mark. `/api/me/tag/` lists them (`title` filter, `sort=recent`); `GET /api/me/tag/{uuid}/item/` lists the items with a tag; `PUT` renames or changes visibility (409 if the new title exists); `DELETE` removes the tag from every item. A tag is public (0) or private (2); 1 is stored as 2. Removing a tag from all marks leaves an empty tag behind (observed: `smoke-test` from the M2/M3 write checks, 0 items); only `DELETE` removes it.
- **Collections** are named, ordered lists of items with a Markdown description and a note per item. `/api/me/collection/` list/create, `/api/me/collection/{uuid}` get/`PUT` (full replace of title, description, visibility)/delete, `/api/me/collection/{uuid}/item/` list/add (`{item_uuid, note}`; adding an existing item is a no-op that keeps its note), `PUT …/item/{item_uuid}` (`{note}`), `DELETE …/item/{item_uuid}`. Dynamic collections are defined by a search `query` and cannot have items added; their type cannot change after creation.

Tools (13 new; 26 in total):

| Tool | Annotations | Purpose | NeoDB endpoints |
|------|-------------|---------|-----------------|
| `neodb_list_notes` | read-only | My notes on one item: `{items: [{note_uuid, title?, content, progress?, sensitive, visibility, created_time}], …}`. | `GET /api/me/note/item/{uuid}/` |
| `neodb_save_note` | write | Without `note_uuid`: add a note (`content` required). With `note_uuid`: edit it, only the given fields change (the note is found in the item's list, so `item_uuid` is always required). `visibility` = given → current → user default → private; `post_to_fediverse` default false. | `GET`/`POST /api/me/note/item/{uuid}/`, `PUT /api/me/note/{note_uuid}` |
| `neodb_delete_note` | write, destructive | Delete one note. | `DELETE /api/me/note/{note_uuid}` |
| `neodb_list_tags` | read-only | My tags `{title, visibility}`, recently used first. | `GET /api/me/tag/?sort=recent` |
| `neodb_list_tag_items` | read-only | Items with one of my tags, by tag title (compact items, paged). | `GET /api/me/tag/?title=`, `GET /api/me/tag/{uuid}/item/` |
| `neodb_update_tag` | write | Rename a tag and/or make it public/private, by title. | `GET /api/me/tag/?title=`, `PUT /api/me/tag/{uuid}` |
| `neodb_delete_tag` | write, destructive | Remove a tag from all my items, by title. | `GET /api/me/tag/?title=`, `DELETE /api/me/tag/{uuid}` |
| `neodb_list_collections` | read-only | My collections: `{collection_uuid, title, visibility, item_count, is_dynamic, url}`. | `GET /api/me/collection/` |
| `neodb_get_collection` | read-only | One collection: title, Markdown description, visibility and a page of items with their notes. | `GET /api/me/collection/{uuid}`, `…/item/` |
| `neodb_save_collection` | write | Without `collection_uuid`: create (`title` required). With it: edit, only the given fields change. Static collections only (no `query`). Visibility rule as notes. | `POST /api/me/collection/`, `GET`+`PUT /api/me/collection/{uuid}` |
| `neodb_delete_collection` | write, destructive | Delete a collection (items and marks are untouched). | `DELETE /api/me/collection/{uuid}` |
| `neodb_add_to_collection` | write | Add an item with an optional note; if it is already there, set its note. | `POST …/item/`, `PUT …/item/{item_uuid}` |
| `neodb_remove_from_collection` | write, destructive | Remove an item from a collection (NeoDB answers OK also when it was not in it). | `DELETE …/item/{item_uuid}` |

Not planned: collection cover upload, reordering, featured collections, creating dynamic collections, other users' and trending collections/tags, creating an empty tag (tags are added via `neodb_mark_item`).

Decisions:

- D21 [DECIDED] Ship all 13 tools (26 in total). `neodb_delete_tag` in particular is needed: empty tags otherwise pile up, and the write check must clean up its own tag.
- Collection items: adding an item to a dynamic collection fails with NeoDB's 403 message; a note on an item not in the collection → 404 "Item not in collection".
- Code layout: `src/tools/note.ts`, `tag.ts`, `collection.ts`; NeoDB-side tag/collection/note uuids use the same 22-char base62 format.

### M5 (v0.4.0) — batch mark lookup

Scope: personal records only (D22). Fact from the API (probed read-only on neodb.social, 2026-12-17): `GET /api/me/shelf/items/{uuid,uuid,…}` (≤ 20 uuids) → the marks that exist, unordered; unmarked, merged and deleted items are simply missing (OpenAPI: "no guaranteed order"). A uuid that does not exist also answers 200 `[]`.

Tools (1 new; 27 in total):

| Tool | Annotations | Purpose | NeoDB endpoints |
|------|-------------|---------|-----------------|
| `neodb_get_marks` | read-only | My marks for up to 20 items in one call ("which of these have I read?"): `{marks: [mark], not_marked: [uuid]}`, marks in the order the uuids were given. | `GET /api/me/shelf/items/{uuids}` |

Decisions:

- D22 [DECIDED] The server is about the user's own records. Discovery (recommendations, similar items, trending, people/credits) is not planned.

### M6 (v0.5.0) — agent-facing fixes from the usage review

A review from an AI agent's point of view (2026-12-18: all tool schemas and real outputs read, the v0.4.0 model acceptance traces replayed) found ways an agent can give wrong answers, lose data or waste calls. Facts (probed read-only on neodb.social, 2026-12-18):

- Books have many editions, and a mark sits on one edition: *Dune* has 26 sibling editions. `GET /api/book/{uuid}/sibling/?page_size=50` → `{data: [item], pages, count}` (other editions of the same work; empty if the edition is not linked to a work). For a non-book uuid it redirects (302) to the item itself.
- TV: search returns seasons, each its own item (`Breaking Bad Season 1` … `5`); marks sit on seasons.
- Catalog search omits `year` for movies and TV seasons (item details have it).
- `/api/me/collection/` has no title filter (only `page`, `page_size`).

Changes (no new tools; 27 in total):

1. **Tags without data loss.** `neodb_mark_item` gets `add_tags` and `remove_tags` (applied to the current tags, case-sensitive, duplicates dropped). `tags` still replaces all; passing `tags` together with `add_tags`/`remove_tags` is an error.
2. **Editions and seasons.** When `neodb_get_mark` finds no mark on a book edition, it checks the other editions of the work (sibling list up to 100, then batch mark lookup) and returns the marks found as `marked_editions`. Descriptions of `neodb_search_catalog`, `neodb_get_mark` and `neodb_get_marks` say that the user's mark is on one edition/season: for "Have I read/watched X?" check all candidates with `neodb_get_marks`, and a book with `neodb_get_mark` (other editions included).
3. **No rating mix-up.** Compact items name the community score `neodb_rating` / `neodb_rating_count`; `rating` is only ever the user's own.
4. **Unavailable library search is hidden.** The server probes library search (`GET /api/me/search?q=neodb&scope=library`); on 503 it leaves `neodb_search_library` out of the tool list. The result is cached per instance for 1 h. Probed before serving (stdio: at start; HTTP: before the first request, then once an hour), with a 5 s timeout; on a timeout or another error the tool stays. A 503 during a call also marks it unavailable.
5. **Progress on the progress shelf.** `neodb_list_shelf` with `shelf: progress` adds each mark's `progress` (fetched per mark, at most 5 at a time; a failed fetch leaves it out).
6. **Collections by title.** The collection tools take `collection`: a uuid or the exact title (case-insensitive; an error lists the uuids if several match, or says none does). `neodb_save_collection` uses `collection` to pick the one to edit and `title` for its (new) title.
7. **Point to batch lookup.** `neodb_list_tag_items` and `neodb_search_library` point to `neodb_get_marks` instead of `neodb_get_mark`.

Breaking for clients that parse output or pass arguments: item `rating`/`rating_count` renamed (3), `collection_uuid` argument renamed to `collection` (6). Acceptable before 1.0.

Decisions:

- D23 [DECIDED] Do all seven (maintainer, 2026-12-18). Not in scope: checking that a progress type fits the item's category.

### M7 (v0.6.0) — npm and MCP Registry

Install with one line, `npx -y @shirodune/neodb-mcp-server`, and list the server in the official MCP Registry. No tool changes (27 tools). Facts (npm and MCP Registry docs, checked 2026-12-18):

- npm trusted publishing (OIDC from GitHub Actions) is set up on the package's settings page, so the package must exist first: the **first publish is manual** (`npm publish --access public` with 2FA). A new trusted publisher expires unless it publishes within 2 days. It needs npm ≥ 11.5.1 and Node ≥ 22.14 (Node 24 and 26 ship npm 11.21; the workflow uses Node 26), `id-token: write`, the exact workflow filename, and `repository.url` matching the repo. Provenance is automatic. Since 2026-09 a trusted publisher may only *stage* by default (`npm stage publish`, then a 2FA approval on npmjs.com); direct `npm publish` is opt-in per configuration, and npm recommends staging only.
- MCP Registry (preview): `server.json` (schema `2025-12-11`), name `io.github.shirodune/neodb-mcp-server`, description ≤ 100 chars. It checks ownership through `"mcpName"` in the published `package.json` of that exact npm version, so npm must publish first. Login with `mcp-publisher login github-oidc` (no secret). Published versions cannot be changed or removed, only marked deleted/deprecated.

Changes:

1. `package.json`: name `@shirodune/neodb-mcp-server`, no `private`, `publishConfig.access: public`, `mcpName`, `repository` (object form), `homepage`, `bugs`, `keywords`. The bin stays `neodb-mcp-server` (shebang already in `dist/index.js`).
2. `server.json` at the repo root: the npm package (stdio) with `NEODB_TOKEN` (required, secret), `NEODB_URL` and `NEODB_READ_ONLY`. A unit test keeps its versions equal to `package.json` and its description ≤ 100 chars.
3. `.github/workflows/release.yml`, on a published GitHub Release: check that the tag equals the package version → `pnpm check` + build → stage on npm (skipped when that version is already on npm, so a rerun is safe) → wait until the maintainer has approved it and npm serves it → `mcp-publisher` (pinned, cosign-verified) logs in with GitHub OIDC and publishes `server.json`.
4. Node ≥ 24 (D1): `engines`, CI matrix 24 and 26, `@types/node` ^24, README, AGENTS.md. Breaking for anyone running from source on Node 22.
5. README: `npx` as the quick start (Claude Code, Claude Desktop, JSON, HTTP mode); from source as the alternative.

Release steps (each with the maintainer's approval):

1. ✅ Packed tarball checked: only `dist`, `package.json`, `README.md`, `LICENSE`; installed in an empty folder it starts and passes `pnpm smoke` over stdio and HTTP.
2. ✅ First publish by the maintainer (2026-12-18), from commit 23290a6 with version still `0.5.0`: npm `0.5.0` = the v0.5.0 code plus the M7 package metadata (`engines` ≥ 24). npm answered 202 ("being processed"), first showed a public placeholder `0.0.0-stage` ("Temporary package placeholder for staged publishing"), and `0.5.0` went live about 1.5 min later as `latest`; `npx -y @shirodune/neodb-mcp-server` runs.
3. ✅ Trusted publisher on npmjs.com (owner `shirodune`, repo `neodb-mcp-server`, workflow `release.yml`, no environment, stage only), added by the maintainer 2026-12-18, right before step 4 because of the 2-day expiry.
4. ✅ Version `0.6.0`; CI green on Node 24 and 26; GitHub Release `v0.6.0` → the workflow staged `0.6.0` via OIDC ("staged by: GitHub Actions (trusted automation)"), the maintainer approved it with 2FA, and every step passed, incl. the MCP Registry publish. npm `0.6.0` is `latest` with SLSA provenance; the registry lists `io.github.shirodune/neodb-mcp-server` 0.6.0 as active; `pnpm smoke` passes against the npm-installed package.
5. ✅ Package setting "Require two-factor authentication and disallow tokens" turned on by the maintainer (2026-12-18): from now on only the CI stage + 2FA approval path publishes.

Decisions:

- D24 [DECIDED] CI stages (`npm stage publish`); the maintainer approves each release on npmjs.com with 2FA (maintainer, 2026-12-18: follow npm's recommendation). A stolen workflow or dependency cannot publish alone. The trusted publisher keeps the default "stage only". The registry step waits up to 30 min for the approval; after that, rerun the workflow (npm is skipped once the version is live). Rejected: direct `npm publish` from CI.

### Backlog (not scheduled)

- R2 (MCP OAuth), MCPB bundle, Docker/GHCR, MCP resources/prompts.

## 7. Behavior

- **Errors** → `isError: true` with recovery hints, e.g. 401 → "token invalid, revoked, or read-only on a write; create a full-access personal token at <instance>/account/preferences/apps/create"; 404 on mark → "Item not marked"; 422 on fetch → "Site not supported, try neodb_search_catalog"; 429 → "Rate limited, retry later".
- **Redirects**: follow 302/307 for merged items transparently.
- **Untrusted content**: item descriptions and other users' text are data; tool descriptions remind the model not to follow instructions inside them.
- **Timeouts**: 30 s per upstream request; abort on client cancellation.
- **Logging**: stderr only.

### 7.1 Remote access (staged)

| Stage | What | Auth | Clients |
|-------|------|------|---------|
| R0 (MVP) | stdio | `NEODB_TOKEN` env | Claude Desktop/Code, Cursor, VS Code, … (local) |
| R1 (MVP) | Stateless Streamable HTTP at `/mcp`, self-hosted (`MCP_TRANSPORT=http`) | Each request carries the user's NeoDB token in `Authorization: Bearer`; server stores nothing | Any client that supports custom headers, incl. claude.ai custom connectors ("request headers", all plans; server must be public HTTPS on port 443) |
| R2 | MCP OAuth (per-user sign-in instead of a pasted token) | Needs research: NeoDB publishes RFC 8414 metadata + dynamic app registration, but MCP forbids token passthrough, so likely the server acts as its own OAuth proxy | OAuth-only clients; Team/Enterprise orgs where a request header would be shared by all members |

Hosting a public shared instance is out of scope: the operator would see every user's token.

R1 rules:

- Missing or malformed `Authorization: Bearer` header → HTTP 401; `NEODB_TOKEN` is never used as a fallback (otherwise anyone reaching the port acts as that user). The token is not verified up front (that would cost an upstream call per MCP request); an invalid token surfaces as NeoDB's 401, reported as a tool error.
- Binds `127.0.0.1` by default. `Host` and `Origin` are always validated against `localhost`/`127.0.0.1`/`[::1]` + `ALLOWED_HOSTS` (DNS-rebinding protection), also when `HOST=0.0.0.0` (the SDK alone would skip it there).
- Exposure beyond localhost must be encrypted, since the bearer token is in every request: HTTPS reverse proxy (Caddy, nginx) or a private network such as Tailscale.
- Tailscale (documented recipe, no special code): keep `HOST=127.0.0.1`, run `tailscale serve --bg 3000` (tailnet-only HTTPS with a valid cert), set `ALLOWED_HOSTS=<machine>.<tailnet>.ts.net`. `tailscale funnel` would expose it publicly. claude.ai cannot reach a tailnet; it needs a public URL (Funnel or Cloudflare Tunnel).
- Cloudflare Tunnel (documented recipe, no special code): `cloudflared` routes a public hostname (e.g. `neodb-mcp.example.com`) to `http://127.0.0.1:3000`; set `ALLOWED_HOSTS` to that hostname. The endpoint is public, so the NeoDB token is the only gate unless Cloudflare Access is added (clients then send `CF-Access-Client-Id`/`CF-Access-Client-Secret` service-token headers; claude.ai only sends custom header names Anthropic has approved, so Access may not work with claude.ai). TLS terminates at Cloudflare, so Cloudflare can see the token; Tailscale is end-to-end.
- `NEODB_URL` and `NEODB_READ_ONLY` are server-level settings.
- No sessions, no server-side storage; a new `McpServer` per request (SDK `createMcpHandler`).

## 8. Distribution

| Channel | When | Notes |
|---------|------|-------|
| Public GitHub repo, run from source | MVP (alternative from M7) | `pnpm install && pnpm build`, then `node dist/index.js` (stdio or `MCP_TRANSPORT=http`). |
| Docker image on GHCR (`ghcr.io/shirodune/neodb-mcp-server`) | Later | Multi-stage Dockerfile; built and pushed by GitHub Actions on tag `vX.Y.Z` with `GITHUB_TOKEN`. Works for stdio (`docker run -i`) and HTTP (`-p 3000:3000 -e MCP_TRANSPORT=http`). |
| GitHub Releases | MVP | Release notes per tag. |
| awesome-mcp-servers PR, Glama | MVP | Listings only. |
| npm (`npx -y @shirodune/neodb-mcp-server`) + official MCP Registry | M7 (D11, D16, D24) | First publish manual; then CI stages via trusted publishing (OIDC) and the maintainer approves with 2FA. Registry name `io.github.shirodune/neodb-mcp-server`. |
| `.mcpb` bundle, Docker MCP Catalog, one-click cloud deploy | Later / on demand | |

Not used: GitHub Packages (requires auth even to install), `npx github:user/repo` (no versioning; needs a build step at install time), JSR.

## 9. Project layout

```
neodb-mcp-server/
├── SPEC.md / README.md / AGENTS.md / LICENSE
├── package.json / server.json (MCP Registry) / tsconfig.json / tsconfig.build.json / biome.json / vitest.config.ts
├── .github/workflows/  # ci.yml (lint, typecheck, test, build), release.yml (npm + MCP Registry)
├── src/
│   ├── index.ts        # entry: load config, start stdio or HTTP
│   ├── server.ts       # createServer(client, config): registers tools
│   ├── http.ts         # R1: Streamable HTTP + bearer extraction
│   ├── config.ts       # env parsing & validation
│   ├── client.ts       # NeoDB HTTP client: auth, timeout, actionable errors
│   ├── format.ts       # API → compact shapes
│   └── tools/
│       ├── catalog.ts  # search, get_item
│       └── shelf.ts    # get_me, list_shelf, get_mark, mark_item, delete_mark
├── scripts/            # smoke.ts (live read-only), smoke-write.ts (live writes, needs approval)
└── test/               # vitest, stubbed fetch (helpers.ts), fixtures/, tools/list snapshot
```

## 10. Testing & acceptance

- Unit tests per tool with mocked HTTP (fixtures from real API responses).
- Snapshot test of `tools/list` so schema/description changes are deliberate.
- Live checks against the built server (stdio and HTTP): `pnpm smoke` (read-only) and `pnpm smoke:write` (private test data, cleaned up; maintainer's approval) before each release.
- Model acceptance: every example request in §1 (except the composed one) is given to a real model in headless Claude Code (`claude -p`, only this server's tools) against the maintainer's account; the tool calls and the answer must be right. Write requests ask for private visibility and are cleaned up; they need the maintainer's approval. Not run for M2 at the time (gap found 2026-12-18).
- Package (from M7): before a release, `npm pack` holds only `dist`, `package.json`, `README.md` and `LICENSE`, and the tarball installed in an empty folder starts and passes `pnpm smoke`.
- Optional: MCP Inspector (web UI) to eyeball tool descriptions and forms. It is not part of the automated checks, which already cover what its CLI does.

## 11. Milestones

1. M0 — Spec agreed. ✅ 2026-12-17
2. M1 — Skeleton: config, client, `neodb_get_me`, stdio + HTTP, CI. ✅ 2026-12-17
3. M2 — MVP tools (§6) + tests + README (source, Tailscale, Cloudflare Tunnel recipes); tag `v0.1.0`. The GitHub repo stays local/private until M2 is done, then is made public. ✅ 2026-12-17
4. M3 — Progress, reviews, mark history, library search (§6) + tests; live read checks; live write check of progress and reviews on a private mark (with the maintainer's approval); tag `v0.2.0`. ✅ 2026-12-17
5. M4 — Notes, tags, collections (§6) + tests; live write check on private test data (with the maintainer's approval); tag `v0.3.0`. ✅ 2026-12-17
6. M5 — Batch mark lookup (§6) + tests; live read check; tag `v0.4.0`. ✅ 2026-12-18
7. M6 — Agent-facing fixes (§6) + tests; live read and write checks; model acceptance (§10) incl. adding a tag to a tagged mark; tag `v0.5.0`. ✅ 2026-12-18
8. M7 — npm package + MCP Registry (§6); release workflow; tag `v0.6.0`. ✅ 2026-12-18
9. Later — see the §6 backlog.

## 12. Open questions

- Verified 2026-12-17: `tailscale serve` forwards the original `Host` (`<machine>.<tailnet>.ts.net[:port]`, plus `X-Forwarded-Host`); `ALLOWED_HOSTS` matches it regardless of port (tested).
- Not yet verified live: `cloudflared` (a trycloudflare quick tunnel never reached the origin from this machine). Expected to forward the public hostname as `Host` unless `originRequest.httpHostHeader` overrides it; README tells users to set `ALLOWED_HOSTS` to the public hostname and that a 403 means a mismatch.

## 13. Changelog

- 2026-12-16 — v0.1 initial draft from research.
- 2026-12-16 — v0.2 TypeScript + SDK v2, MVP scope, visibility default, test instance decided; added import detail and remote stages.
- 2026-12-16 — v0.3 R1 remote in MVP; import merged into `neodb_get_item`; no default crossposting; unofficial-project statement; scoped npm name proposed.
- 2026-12-16 — v0.4 MIT; researched D8 naming, D9 tooling (pnpm), distribution (§8, D16); Node ≥ 22.
- 2026-12-17 — v1.0 D4, D6–D9 decided; MVP distribution = source + Docker/GHCR (D17); npm deferred; `ALLOWED_HOSTS`, Tailscale and Cloudflare Tunnel recipes. M0 done.
- 2026-12-17 — v1.1 M1 details: `neodb_get_me` output (no email), HTTP token not pre-verified, `ALLOWED_HOSTS` keeps localhost, `server.ts` in layout; AGENTS.md added.
- 2026-12-17 — v1.2 M1 done; Host forwarding verified for Tailscale, pending for Cloudflare Tunnel.
- 2026-12-17 — v1.3 M2 tool details from live API probing: compact shapes, uuid resolution via catalog/fetch, mark merge rules, list pagination shape.
- 2026-12-17 — v1.4 README, LICENSE, Dockerfile (node:26-alpine, multi-arch) and GHCR workflow added; image build steps verified outside Docker (no Docker on the dev machine), CI builds the image.
- 2026-12-17 — v1.5 Live write check passed (create, move shelf, patch-only update keeps rating/tags/visibility/time, clear fields, delete). Docker/GHCR deferred to M3+.
- 2026-12-17 — v1.6 Repo published at github.com/shirodune/neodb-mcp-server; CI green on Node 22 and 26; v0.1.0 released.
- 2026-12-17 — v1.7 Fact-check against NeoDB source/docs: missing scope → 401 (not 403); token page is Account → Authorized apps; `push` scope; NeoDB itself federates marks, `post_to_fediverse` only cross-posts to linked accounts; claude.ai custom connectors accept a static bearer header (R1 suffices with a public URL); DayuGuo/NeoDB-MCP now has write tools. Host/Origin validation always on (also for `HOST=0.0.0.0`); unknown default visibility → private; uuid = exactly 22 base62; import polls at 0/15/30/45 s; Node ≥ 22.18 for dev scripts.
- 2026-12-17 — v1.8 P2 draft (§6): 6 new tools, progress folded into mark tools (D18 open), library search unverifiable on neodb.social (D19 open).
- 2026-12-17 — v1.9 D18 (progress folded into mark tools) and D19 (ship library search with 503 hint) decided.
- 2026-12-17 — v1.10 P2 implemented: 6 new tools + progress in mark tools; 79 unit tests; live read checks pass (library search answers 503 on neodb.social, hint verified). Live write check pending approval.
- 2026-12-17 — v1.11 Live write check passed for P2 (progress set with a shelf move, progress-only update keeps the mark, progress null clears, history grows, review create/content-only edit/delete); test mark and review removed.
- 2026-12-17 — v1.12 v0.2.0 released (M3 done).
- 2026-12-17 — v1.13 D20: milestones only (P labels retired, P2 = M3). M4 drafted: notes, tags, collections, 13 tools (D21 open).
- 2026-12-17 — v1.14 D21 decided: all 13 M4 tools.
- 2026-12-17 — v1.15 M4 implemented: 13 tools (26 in total), 105 unit tests; live read checks pass. Live write check pending approval.
- 2026-12-17 — v1.16 Live write check passed for M4 (note add/patch/delete, tag list-items/rename/private/delete reflected on the mark, collection create/add/re-add note/patch/remove/delete); leftover `smoke-test` tag removed; account clean.
- 2026-12-17 — v1.17 v0.3.0 released (M4 done).
- 2026-12-18 — v1.18 D22: personal records only, discovery not planned. M5 drafted: `neodb_get_marks` (batch mark lookup).
- 2026-12-18 — v1.19 M5 implemented: `neodb_get_marks` (27 tools), duplicate uuids collapsed, 107 unit tests; live read checks pass (stdio and HTTP); the write check now also looks the test mark up in a batch.
- 2026-12-18 — v1.20 Live write check passed (batch lookup found the private test mark; account clean afterwards). v0.4.0 released (M5 done).
- 2026-12-18 — v1.21 §10: model acceptance in headless Claude Code made explicit (it was never run for M2); Inspector optional. Acceptance run on v0.4.0 (claude-opus-5-5, only this server's 27 tools) passed: the 3 read requests answered correctly on the empty account (one used `neodb_get_marks`, library search fell back on its 503 hint); "finished Dune, 8/10, comment" → book, rating 8, comment, private; Douban link → imported Shawshank on the wishlist, private; no cross-posting. Both test marks deleted.
- 2026-12-18 — v1.22 M6 specified from an agent-usage review: add/remove tags, edition-aware mark lookup, `neodb_rating`, hide unavailable library search, progress in the progress-shelf list, collections by title, batch-lookup pointers (D23).
- 2026-12-18 — v1.23 M6 implemented; 115 unit tests; live read checks pass over stdio and HTTP (neodb.social: library search left out, 26 tools listed). In HTTP mode the first request waits for the probe, so a session never sees the tool appear and vanish.
- 2026-12-18 — v1.24 Live write check passed (adds: add/remove tags, collection by title, progress in the progress-shelf list). Model acceptance on M6 (claude-opus-5-5, 26 tools on neodb.social) passed: §1 reads correct; "Add this Douban link to my wishlist" correct; "I just finished Dune…" now asks which Dune (book, 2021/1984 film, TV) instead of guessing, and with "the book" marks an edition 8/10 private after checking the other editions. New cases on private test data: "Tag Arrival as favourite" used `add_tags` and kept `scifi`; "Have I read Dune?" found the mark on another edition in one `neodb_get_mark` call; "Add Arrival to my Sci-fi favourites" listed collections and added it (by uuid); "Where am I in what I'm reading/watching?" answered page 120 and episode 3 from one `neodb_list_shelf` call. All test data removed (incl. the tags). v0.5.0 released (M6 done).
- 2026-12-18 — v1.25 D11 decided: scoped `@shirodune/neodb-mcp-server`; D16 decided. M7 drafted from the npm and MCP Registry docs (first publish manual, trusted publisher added on the next release day, `mcpName`, `server.json`, release workflow); D24 open (staged vs direct CI publish). Backlog no longer lists npm.
- 2026-12-18 — v1.26 D1: Node ≥ 24 (CI on 24 and 26), part of M7.
- 2026-12-18 — v1.27 D24 decided: CI stages, the maintainer approves each npm release with 2FA.
- 2026-12-18 — v1.28 M7 implemented: package metadata, `server.json` (valid against the 2025-12-11 schema), version-match test (117 unit tests), `release.yml` (mcp-publisher v1.8.36, `--skip-existing`), README `npx` quick start, Node ≥ 24. Packed tarball (LICENSE, README, package.json, dist) installed in an empty folder: the bin starts via its shebang and `pnpm smoke` passes over stdio and HTTP.
- 2026-12-18 — v1.29 First npm publish done by the maintainer as `0.5.0` (npm showed a `0.0.0-stage` placeholder first). Plan changed: the trusted publisher is added now and v0.6.0 is the first CI release.
- 2026-12-18 — v1.30 Trusted publisher added; version 0.6.0.
- 2026-12-18 — v1.31 v0.6.0 released through CI (staged on npm, approved by the maintainer, listed in the MCP Registry). M7 done.
