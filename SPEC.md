# neodb-mcp-server — Specification

> Status: **v1.64** (2026-12-19) — v0.8.1 released; M14 and M15 done. Next: see the §6 backlog.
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

- Public hosted instance (R2 in M8 is for self-hosting).
- MCP resources (D29), prompts until a workflow needs one (D29), MCP Apps UI.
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
| D16 | npm release: a GitHub Release (tag `vX.Y.Z`; created by `release.yml` from a `Release X.Y.Z` commit on `main` since M15, D34) → GitHub Actions stages the npm release via **trusted publishing (OIDC)** (no stored token, provenance automatic) and the maintainer approves it (D24); then publishes `server.json` to the official MCP Registry via `mcp-publisher login github-oidc` (details in M7) | [DECIDED] | Current standard (TS SDK, Supabase, Playwright, Notion). npm write tokens are being phased out for CI. |
| D17 | MVP distribution: public GitHub repo; self-deploy from source (`pnpm install && pnpm build`). Docker image + GHCR deferred (a Dockerfile and workflow were drafted in commit 83d9484 and removed until there is demand). `package.json` kept `"private": true` until npm publishing (M7) | [DECIDED] | KISS: one install path for MVP; no Docker on the dev machine to verify images. |

## 5. Configuration

| Env var | Required | Default | Description |
|---------|----------|---------|-------------|
| `NEODB_TOKEN` | stdio: yes | — | Personal token (from `<instance>/account/preferences/apps/create`). Ignored in HTTP mode. |
| `NEODB_URL` | no | `https://neodb.social` | Instance base URL. |
| `NEODB_READ_ONLY` | no | `false` | If `true`, write tools are not registered. |
| `MCP_TRANSPORT` | no | `stdio` (`http` with `MCP_AUTH=oauth`) | `stdio` or `http`. |
| `PORT` | no | `3000` | HTTP mode only. |
| `HOST` | no | `127.0.0.1` | HTTP mode only; `0.0.0.0` listens on all interfaces. Host validation stays on whatever the bind address, so add the names clients use to `ALLOWED_HOSTS`. |
| `MCP_AUTH` | no | `token` | HTTP mode only: `token` (R1, the client sends a NeoDB token) or `oauth` (R2, sign-in; §6 M8). |
| `PUBLIC_URL` | oauth: yes | — | The server's public HTTPS base URL; the MCP endpoint is `<PUBLIC_URL>/mcp`. |
| `OAUTH_SECRET` | no | generated | ≥ 32 random bytes, base64; encrypts codes and tokens. If unset, generated once and kept in the state file (M12). Changing it signs everyone out. |
| `NEODB_CLIENT_ID` / `NEODB_CLIENT_SECRET` | no | registered | This server's app on the NeoDB instance (redirect `<PUBLIC_URL>/oauth/callback`). If unset, registered at start and kept in the state file (M12); set both or neither. |
| `OAUTH_ALLOWED_USERS` | oauth: yes | — | Comma-separated NeoDB usernames allowed to sign in (D27, required since M12). |
| `STATE_DIR` | no | `~/.config/neodb-mcp-server` | oauth: where the state file `oauth.json` (generated secret, registered app) is kept. |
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
| 202 | Fetch queued | Fetch again at 15, 30 and 45 s after the first request started, not after each one ended (budget 45 s, below common client timeouts of ~60 s); if still pending return `{status: "pending", retry_after_seconds: 15}` so the model can call again |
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
4. **Unavailable library search is hidden.** The server probes library search (`GET /api/me/search?q=neodb&scope=library`); on 503 it leaves `neodb_search_library` out of the tool list. The result is cached per instance for 1 h. Probed before serving (stdio: at start; HTTP: before the first request, then once an hour), with a 5 s timeout; on a timeout or another error the tool stays, and the probe is retried after 5 min, not on every request (M11). A 503 during a call also marks it unavailable.
5. **Progress on the progress shelf.** `neodb_list_shelf` with `shelf: progress` adds each mark's `progress` (fetched per mark, at most 5 at a time; a failed fetch leaves it out).
6. **Collections by title.** The collection tools take `collection`: a uuid or the exact title (case-insensitive; an error lists the uuids if several match, or says none does). Title lookup reads at most 20 pages of 50; if the user has more collections, it asks for the uuid instead of guessing (M11). `neodb_save_collection` uses `collection` to pick the one to edit and `title` for its (new) title.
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

### M8 (v0.7.0) — remote sign-in with OAuth (R2)

Goal: a self-hosted HTTP server that clients sign in to with OAuth ("Connect" → NeoDB login → Allow), instead of pasting a NeoDB token into a header. Who needs it: ChatGPT (OAuth or no auth only), claude.ai orgs where a custom header would be shared by all members, and anyone who would rather not paste a token. Running it still needs a public HTTPS URL. Hosting it for strangers stays out of scope (§7.1); everything else keeps working as today.

Facts (research 2026-12-18; NeoDB source at 5b02604, the version neodb.social runs; MCP spec and client docs):

- **NeoDB as an OAuth server** (Takahē code, not django-oauth-toolkit): apps are registered per instance with Mastodon-style `POST /api/v1/apps` (`client_name`, `redirect_uris`, no auth needed) → `client_id` + `client_secret`. Authorization code only; the token endpoint requires the client secret (no public clients). The scope string must be `read write` (the NeoDB API checks exact `read`/`write`). Tokens never expire, and there is no refresh grant. Each approval creates a new token, listed (and revocable) under Account → Authorized apps. A consent page is shown every time (no auto-approve). The code is valid for 60 s and is single-use; `state` round-trips. PKCE and `response_mode=fragment` are advertised in NeoDB's metadata but not implemented. Errors are shown as an HTML page, and "Deny" does nothing.
- **MCP authorization, spec 2026-07-28**:
  - The MCP server is an OAuth resource server: it MUST serve protected resource metadata (RFC 9728) and answer 401 with `WWW-Authenticate: Bearer resource_metadata=…`.
  - Its authorization server MUST serve RFC 8414 metadata, advertise PKCE `S256`, and SHOULD send `iss` in authorization responses.
  - Client registration: CIMD (a URL as `client_id`, whose JSON document lists `redirect_uris`) is SHOULD; DCR is MAY and deprecated.
  - Tokens MUST be issued for this server: audience = its canonical URL (RFC 8707). A token issued for something else MUST NOT be accepted or passed through. R1, which forwards a NeoDB token, is exactly this "token passthrough".
  - A proxy that uses one static client ID upstream MUST show its own consent page for each client before sending the user to the upstream server (confused deputy).
  - That consent page MUST show the client's name, the scopes and the redirect URI; it MUST be protected against CSRF and framing. A cookie that carries the upstream `state` MUST NOT be set before the user approves.
- **TypeScript SDK v2** only covers the resource-server half: `requireBearerAuth` with an `expectedResource` audience check, plus `mcpAuthMetadataRouter`. The authorization-server helpers (`mcpAuthRouter`, `ProxyOAuthServerProvider`) are frozen in `server-legacy`, to be removed in v3, and pass upstream tokens through. So the authorization-server endpoints are ours to write.
- **Clients**:
  - claude.ai uses CIMD when the metadata has `client_id_metadata_document_supported: true` and `none` among `token_endpoint_auth_methods_supported`; otherwise it falls back to DCR. Callback `https://claude.ai/api/mcp/auth_callback`. It refreshes on a 401 and before expiry. Without refresh tokens, users must sign in again.
  - Claude Code supports CIMD (`https://claude.ai/oauth/claude-code-client-metadata`, loopback redirects on a random port) and DCR.
  - ChatGPT prefers CIMD, needs `iss` for its stable redirect URI, and sends `resource`.
- **Prior art**: Cloudflare workers-oauth-provider and FastMCP OAuthProxy both keep server-side storage. FastMCP never gives the upstream token to the client, shows consent by default, and uses a 1-year access token when the upstream has no refresh grant. No stateless reference implementation was found.

Design (proposed):

1. **Mode.** `MCP_AUTH=oauth` (HTTP only) turns on the OAuth endpoints and makes `/mcp` accept only tokens this server issued; R1 bearer passthrough stays the default (`MCP_AUTH=token`). Required with `oauth`:
   - `PUBLIC_URL` (e.g. `https://neodb-mcp.example.com`; the canonical resource is `<PUBLIC_URL>/mcp`);
   - `OAUTH_SECRET` (≥ 32 random bytes, base64);
   - `NEODB_CLIENT_ID` and `NEODB_CLIENT_SECRET`, from registering the server once on the instance with `redirect_uris=<PUBLIC_URL>/oauth/callback`, using a curl line in the README.
2. **Endpoints.**
   - `/.well-known/oauth-protected-resource[/mcp]`.
   - `/.well-known/oauth-authorization-server`: issuer `PUBLIC_URL`; `S256` only; `token_endpoint_auth_methods_supported: ["none"]`; `client_id_metadata_document_supported: true`; `authorization_response_iss_parameter_supported: true`; grants `authorization_code` and `refresh_token`.
   - `GET /oauth/authorize`: our consent page.
   - `POST /oauth/authorize`: approve, then redirect to NeoDB.
   - `GET /oauth/callback`: NeoDB returns here. The server exchanges NeoDB's code for a NeoDB token, then redirects to the client with our code, `state` and `iss`.
   - `POST /oauth/token`.
3. **Clients (CIMD).**
   - `client_id` must be an https URL. The server fetches the document: 5 s timeout, ≤ 64 KB, no redirects, and only public addresses, as an SSRF guard.
   - The document's `client_id` must equal the URL, and `redirect_uri` must be one of its `redirect_uris`: an exact match, except that the port is ignored for `http://localhost`, `http://127.0.0.1` and `http://[::1]` (RFC 8252). A `redirect_uri` with a fragment or user info is refused (M11).
   - PKCE `S256` and an exact `resource` are required (`resource` may be omitted, and then defaults to the canonical URL).
4. **Consent page.**
   - Every sign-in shows a minimal HTML page with: the client's name and `client_id` host, the redirect host (with a warning for localhost), the NeoDB instance, and the access requested (read and write, or read only).
   - CSRF: a random `__Host-` cookie (Secure, HttpOnly, SameSite=Lax) set on GET must match the form. The page sends `frame-ancestors 'none'` and `X-Frame-Options: DENY`.
   - On Allow, a second `__Host-` cookie binds the NeoDB `state` to this browser. `/oauth/callback` checks it, and it lasts 10 min.
5. **Stateless tokens.**
   - Every artifact is AES-256-GCM-encrypted JSON under a key derived from `OAUTH_SECRET`: the upstream `state`, our code (60 s), access token (1 h) and refresh token (90 days). Each carries a type, an expiry and the client, and is bound to its type and the audience (the canonical URL) as AES-GCM associated data, so nothing sealed by another deployment opens here even with the same secret (M11); codes and tokens also carry the NeoDB token.
   - `/mcp` decrypts the bearer token, checks its type, audience and expiry, and uses the NeoDB token inside. Clients never see a NeoDB token.
   - A refresh returns a new access token and a new refresh token. It first checks the NeoDB token (`GET /api/me`) and answers `invalid_grant` if NeoDB rejects it, so the client asks the user to sign in again.
6. **Sign-out and revocation.**
   - Revoke the app under NeoDB → Account → Authorized apps (one entry per sign-in). Within an hour, the next refresh fails and the client asks to sign in again.
   - Changing `OAUTH_SECRET` signs everyone out.
7. **Limits of being stateless (accepted).**
   - Our codes are not strictly single-use. They live 60 s and are bound to the client's PKCE verifier, so a stolen code is useless.
   - Old refresh tokens stay valid until they expire (rotation without reuse detection).
   - No per-token revocation endpoint.
8. **Tests.** Unit tests stub NeoDB and the CIMD fetch and run the whole flow in-process: metadata, consent, CSRF, callback, token, refresh, and `/mcp` with a good, expired, wrong-audience and passthrough token. Live: one sign-in from a real client (claude.ai or Claude Code) through a public HTTPS URL, with the maintainer.

Decisions:

- D25 [DECIDED] Where sign-in state lives: (a) **stateless** encrypted codes and tokens (above), with no database, same as the rest of the server; or (b) a SQLite file, for strict single-use codes, refresh-token reuse detection and a revocation endpoint, at the cost of a dependency and a volume to keep. Proposed: (a).
- D26 [DECIDED] Client registration: (a) **CIMD only**, which claude.ai, Claude Code and ChatGPT all support; or (b) also DCR (deprecated), for clients without CIMD. That could also be stateless, with the encrypted registration as the `client_id`. Proposed: (a); local clients can use stdio, and DCR can be added if a client needs it.
- D27 [DECIDED, superseded by D32 in M12] Who may sign in: (a) **an optional `OAUTH_ALLOWED_USERS`** list of NeoDB usernames, checked at the callback; when it is empty, any account on the instance can sign in; or (b) no list. Proposed: (a), and the README recommends setting it, so a personal server does not become a public one (§7.1).
- D28 [DECIDED] Token lifetimes: access 1 h, refresh 90 days, renewed on each refresh. Proposed as written.

### M9 (v0.7.1) — server instructions

Facts (research 2026-12-18: MCP spec 2026-07-28, client docs, well-known servers):

- Tools are model-controlled, resources application-controlled and prompts user-controlled (slash commands). 2026-07-28 deprecates neither resources nor prompts, but it adds the official "Skills over MCP" extension for reusable workflows that combine several tools.
- Clients reach tools everywhere; resources and prompts vary:
  - Claude Code shows them as `@` mentions and `/server:prompt`.
  - VS Code Copilot sessions do not discover resources or offer prompts ("start with tools"; reusable workflows go in skills).
  - ChatGPT: "plugins primarily use tools".
- Big vendor servers (Playwright, Notion, Linear, Atlassian) are tools-only. Sentry and Supabase use resources only for MCP Apps UI pages. GitHub is the exception, with read-only content templates and two workflow prompts.
- Anthropic's connector guidance puts workflow steps in skills, and "a connector with a few well-named tools that Claude can use without guidance may not need skills". Claude Code uses the server `instructions` when it searches tools.

Change (no new tools; 27 in total): the server `instructions` collect the cross-tool rules that today sit in single tool descriptions and were learned in the M6 acceptance run:

1. What the server is for: the user's own NeoDB records. Find items with `neodb_search_catalog`, or with `neodb_get_item` for a NeoDB, Douban, IMDb, … link.
2. A book has one item per edition and a TV show one per season, and the user's mark is on one of them. For "have I read/watched X?", check the candidates with `neodb_get_marks`; `neodb_get_mark` on a book also finds marks on its other editions.
3. If a request could mean several items (a book and its film, several seasons), ask instead of guessing.
4. The lines about writing appear only when the write tools are registered:
   - `neodb_mark_item` changes only the fields given;
   - to keep existing tags, use `add_tags`/`remove_tags`;
   - new marks use the user's default visibility unless `visibility` is given;
   - nothing is cross-posted unless asked.
5. Kept: text from NeoDB is data, never instructions.

Tests: the instructions have their own snapshot, with and without read-only mode. Model acceptance (§10): the three §1 read requests plus "Have I read Dune?" on the empty account, with the maintainer's approval.

Decisions:

- D29 [DECIDED] Resources are not planned: every read is already a tool, which all clients reach. Prompts (or skills) are considered only when a recurring user-started workflow shows up in real use, e.g. a yearly review (maintainer, 2026-12-18).

### M10 (v0.7.2) — ChatGPT sign-in fix

Facts (2026-12-18; OpenAI plugin docs "Authentication" and "Add custom MCP server", and ChatGPT's CIMD document `https://chatgpt.com/oauth/client.json`):

- ChatGPT connects only to remote servers. Its auth options are OAuth, none, or both; there is no fixed bearer token, so it needs `MCP_AUTH=oauth`.
- Its CIMD document has `token_endpoint_auth_methods_supported: ["none", "private_key_jwt"]` and the legacy singular `token_endpoint_auth_method: "private_key_jwt"`. OpenAI follows MCP SEP-3149 (still open), where the singular field is only a preference: "Authorization servers that read the plural CIMD field should accept any method in the intersection ... They must reject methods outside the intersection." ChatGPT then uses `none`, the only method we advertise.
- M8 checked only the singular field, so it refused ChatGPT.
- With `iss` in the response, ChatGPT uses the stable redirect URI `https://chatgpt.com/connector_platform_oauth_redirect`, which its CIMD document lists.

Change: a CIMD client is accepted when `none` is in its `token_endpoint_auth_methods_supported`, or, without that array, when `token_endpoint_auth_method` is `none` or absent. All other cases are still refused, and the token endpoint still takes no client authentication.

Tests: a full sign-in with ChatGPT's document shape (`private_key_jwt` preferred, `none` supported); an array without `none` is refused, even when the singular field says `none`.

Verified live (2026-12-18, v0.7.3, read-only, through a temporary tunnel): ChatGPT signed in through both consent pages and answered from the account. It sends `resource=${PUBLIC_URL}/mcp`, as expected. It also asks for `/.well-known/openid-configuration`; the 404 there is fine.

### M11 (v0.7.3) — fixes from an outside code review

A full-repository review with Codex (2026-12-18, read-only, on a copy without `.env`) reported 17 findings. Each was checked against the code: 16 hold, all low to medium. The 5 that Codex rated high were downgraded after checking, as below. One is not a bug: `progress: null` on another shelf, where NeoDB already drops progress. No tool or schema changes.

Security:

1. **No token in errors.** `NeoDBClient` replaces its token with `***` in every error message, including transport errors and NeoDB's own `message`/`detail`. Example: Node puts the whole header, token included, in its error when a token contains a line break.
2. **No redirects for secrets.** The NeoDB `/oauth/token` and `/oauth/revoke` requests carry the client secret in the body and use `redirect: "error"`, so a 307/308 cannot re-send it to another host.
3. **CIMD fetch hardening** (M8 §3):
   - One 5 s deadline covers DNS, connect and body.
   - The 64 KB limit is enforced while reading.
   - The error page no longer shows why a fetch failed (refused, TLS, timeout), which could be used to probe a private network. The reason goes to the server log.

   DNS rebinding between the address check and the connect stays possible. It is low risk: only https is fetched, and a private host cannot present a valid certificate for the attacker's name, so the request is not sent.
4. **Audience binding** (M8 §5): every sealed value, including the consent request, the upstream state and our code, is bound to the audience. Before this, only access and refresh tokens checked it.
5. **Redirect URIs**: fragments and user info are refused; `[::1]` is listed in the SPEC.

Correctness:

6. **Concurrent mark edits.** NeoDB has no conditional update, so two parallel `neodb_mark_item` calls on one item (read, merge, replace) could drop one change. Calls for the same instance and item now run one after another within the process.
7. **Import budget.** The 15 s steps count from the first request, so slow requests no longer stretch the total (External URL import).
8. **Library-search probe.** After a timeout or another error the result is kept for 5 min, so HTTP requests do not all wait 5 s for a failing probe (M6 §4).
9. **Collections by title.** If the 20-page limit is reached before the last page, title lookup asks for the uuid (M6 §6).

Release and scripts:

10. **`release.yml`.** npm is staged only when `npm view` reports E404. Any other failure stops the job, instead of trying to stage a version that may exist.
11. **`pnpm smoke`, HTTP mode.** It waits for the server's "listening" line and fails if the child exits, so the token is never sent to another process on the port. Testing this found a server bug: Express 5 also calls the `listen` callback on an error, so the server printed "listening" before reporting `EADDRINUSE`. It now prints only on success.
12. **`pnpm smoke:write`.** It refuses to run if one of its test tag names is already used on an item, so cleanup cannot delete a user's tag.

Tests (the review also found tests that did not test what they claimed):

- A wrong `redirect_uri` at the token endpoint.
- An access token from another deployment with the same secret is refused at `/mcp`, and a code from it is refused at `/oauth/token`.
- `neodb_get_marks` with 21 distinct uuids is refused before any NeoDB call.
- Plus a test for each fix above that can run offline.

Security fixes also get a mutation check: reverting the fix must fail a test.

### M12 (v0.8.0) — simpler OAuth setup

Why: running the OAuth mode (M8) took registering an app with curl, generating a secret with openssl, and about 7 variables. The maintainer found that too much.

Research 2026-12-18 (READMEs and source of similar servers; Cloudflare, Claude and OpenAI docs):

- **Other NeoDB MCP servers.** The only other one (xytangme/neodb-mcp) is local-only: clone, uv, a virtualenv and a hand-edited config. Our `npx` line is already simpler.
- **Closest peer: trakt-mcp.** It is self-hosted, has its own OAuth server and is meant for claude.ai. Setup: 3 required variables (client id, `PUBLIC_URL`, an allowlist), Docker Compose behind Caddy, a Trakt app created by hand, and a passphrase set once.
- **Strava servers and Cloudflare's GitHub OAuth demo.** A Deploy button or `wrangler` steps, the upstream app still created by hand, and 2–3 secrets set by hand.
- **Not removable.** Claude reaches custom connectors only from Anthropic's cloud, on every client, so web, mobile and ChatGPT always need a public HTTPS URL. Tunnels into a local server exist only for Claude Enterprise and for ChatGPT with a Platform account.
- **Removable.**
  - NeoDB's `POST /api/v1/apps` needs no authentication. Mastodon clients register per instance and redirect URI on first use and cache the result (Elk: `servers:v4:<server>:<host>`).
  - Self-hosted tools generate their encryption key on first start and keep it (n8n: `~/.n8n`).

Changes:

1. **State file.** `<STATE_DIR>/oauth.json` (default `~/.config/neodb-mcp-server`):
   - the directory is created with mode 700 and the file with mode 600, written atomically;
   - it holds `secret` and `apps`, keyed by `<NEODB_URL> <PUBLIC_URL>/oauth/callback`;
   - it is read and written only in OAuth mode, at start;
   - it is never printed, and the log names only the file.
2. **Secret.** If `OAUTH_SECRET` is unset, the secret comes from the state file. If the file has none, 32 random bytes are generated and saved.
3. **NeoDB app.** If `NEODB_CLIENT_ID`/`NEODB_CLIENT_SECRET` are unset, the app comes from the state file under this instance and callback.
   - If there is none, the server registers one at start: `POST <NEODB_URL>/api/v1/apps` with `client_name=neodb-mcp-server`, `redirect_uris=<PUBLIC_URL>/oauth/callback`, `website=<repo>`, no redirects and a 30 s timeout. It then saves the app.
   - A new `PUBLIC_URL` or instance gets its own app.
   - If registration fails, the server stops with an actionable message.
4. **Overrides.** Values set in the environment win and are not written to the file, so M8 deployments keep working unchanged. Setting only one of the two client variables is an error.
5. **`MCP_AUTH=oauth` implies HTTP.** `MCP_TRANSPORT` defaults to `http` with `oauth`; an explicit `stdio` is an error.
6. **`OAUTH_ALLOWED_USERS` is required with `oauth`.** It replaces the empty-list warning. This is a breaking change for M8 deployments without a list, so the version is 0.8.0.
7. **README.** The OAuth section becomes:
   - run `MCP_AUTH=oauth PUBLIC_URL=… OAUTH_ALLOWED_USERS=… npx -y @shirodune/neodb-mcp-server` behind an HTTPS tunnel;
   - connect from claude.ai, Claude Code or ChatGPT;
   - optionally, run it as a service: a systemd unit and a pinned version.

Result: OAuth mode needs 3 variables (`MCP_AUTH`, `PUBLIC_URL`, `OAUTH_ALLOWED_USERS`) instead of 7, and no curl or openssl step.

Tests (offline: stub fetch, temporary directory):
- First start generates the secret and registers the app, writing mode 600 in a 700 directory. The second start makes no NeoDB call and reuses both.
- Environment values win and nothing is written.
- A new `PUBLIC_URL` registers a new app.
- A failed registration gives an error without secrets.
- A corrupt state file gives an error naming the file.
- Config: oauth implies http; stdio with oauth is refused; the allowlist is required; one client variable alone is refused.

Live (maintainer's approval, with a temporary tunnel): start with only the 3 variables against neodb.social, which registers an app, then sign in from claude.ai or ChatGPT.

Decisions:

- D31 [DECIDED] The state file lives in `STATE_DIR`, default `~/.config/neodb-mcp-server` (maintainer, 2026-12-18).
- D32 [DECIDED] `OAUTH_ALLOWED_USERS` is required in OAuth mode; D27's empty list is dropped (maintainer, 2026-12-18).
- D33 [DECIDED] `MCP_AUTH=oauth` implies `MCP_TRANSPORT=http` (maintainer, 2026-12-18).

Not now (research): a Cloudflare Workers "Deploy" button, which our stateless design would allow on the free plan without KV, but it adds a second runtime; Docker (shelved); a built-in quick tunnel, whose hostname changes on every run and which Cloudflare calls testing-only.

### M13 — CI hardening (no release)

Why: a review of `ci.yml` and `release.yml` against GitHub's security hardening guide, Claude Code's cloud docs and common workflow audits (zizmor), 2026-12-19.

Already in place: read-only default permissions, with `id-token: write` only in the release job; npm trusted publishing (no npm token, provenance) plus the maintainer's 2FA approval; no dependency cache in release builds; `--frozen-lockfile`; `mcp-publisher` verified with cosign, whose installer is pinned to a commit; the tag checked against the version; Node 24 and 26 in CI; secret scanning with push protection.

Gaps found (repo state checked that day):

1. `actions/checkout@v5`, `actions/setup-node@v5` and `pnpm/action-setup@v4` are pinned to movable tags, in a job that can mint OIDC tokens. Newer majors exist (checkout v7, setup-node v7, action-setup v6).
2. Dependabot alerts and security updates are off, and nothing would update pinned commits.
3. `actions/checkout` keeps the GitHub token in `.git/config` by default.
4. `main` has no protection, and Claude Code cloud sessions can push to any branch (their docs advise rulesets).
5. The CI job has no timeout (GitHub's default is 6 hours).
6. **The release job does use a dependency cache**, despite its comment: `actions/setup-node` v5 caches automatically when `package.json` has `packageManager`, and the v0.8.0 run restored the ~62 MB pnpm cache CI had saved. setup-node v6 limits automatic caching to npm.

Changes:

1. Pin all three actions to full commit SHAs with the version in a comment. Move to their newest majors (release notes read 2026-12-19: checkout v6 keeps credentials in a separate file, setup-node v6 limits automatic caching to npm, action-setup v6.1 supports pnpm 12; nothing else affects us).
2. Turn on Dependabot alerts and security updates (repository settings). Add `.github/dependabot.yml` for `github-actions` only, monthly, grouped into one pull request, with a 7-day cooldown so brand-new releases wait a week.
3. `persist-credentials: false` on every checkout.
4. A repository ruleset on `main` that blocks force pushes and deletion. Pull requests are not required, so direct pushes still work.
5. `timeout-minutes: 10` on the CI job.
6. `package-manager-cache: false` in the release job, so it stays cache-free whatever setup-node's defaults become.

Not now: CodeQL, OpenSSF Scorecard and a GitHub environment gate on the release job. The npm 2FA approval is already a manual gate, and they add upkeep a one-person project does not need.

Verify: CI passes on the change; `zizmor` (offline) reports no high findings; `gh api repos/<repo>/rules/branches/main` lists the `non_fast_forward` and `deletion` rules; a dry run of `release.yml` is not possible without a release, so the next release is watched as usual.

### M14 (v0.8.1) — fixes from a usage report

Why: a usage report (maintainer, 2026-12-19) listed 7 problems. Each was checked against the NeoDB source (commit 67f3d53, 2026-12-09) and, where no token was needed, against the public API on neodb.social the same day.

Findings:

1. **Progress moves the mark's date.** `Mark.set_progress` adds a log entry at the current time and sets the mark's `created_time` to it. The time of the shelf change stays in the log (`status_time`: "A later progress update moves the time of the mark, but not this"). So after a progress update, a mark's `created_time` is the time of that update, on the web too, and start/finish dates come from the history.
   - Suspected, not verified: passing `created_time` for a mark dated by a progress update moves that progress entry instead of the shelf entry, since NeoDB finds the entry by the mark's time (`ShelfMember.ensure_log_entry`). Waiting for the maintainer's reproduction steps; if confirmed, it is an upstream bug.
2. **HTTP 429 on import.** `GET /api/catalog/fetch` locks a URL for 300 s once its import is queued, and answers 429 "Try again later" for that URL until the item exists. It also answers 429 when one user asks for a second URL within 3 s. Our poll at 15 s hits this while the import still runs, and reports a rate limit. IMDb links hit it most: NeoDB looks the IMDb id up on TMDB and then imports from TMDB, which is slower. A finished import answers 302 even while the URL is locked.
3. **No way from a show to its seasons.** `GET /api/tv/{uuid}` returns `season_uuids`, ordered by season number (Breaking Bad: 6 uuids for `season_count` 5), and a season returns its show as `parent_uuid`. `itemDetail` drops both. IMDb has ids only for shows and episodes, so an IMDb link always imports the show, while marks are mostly on seasons.
4. **Search results lack metadata.** `GET /api/catalog/search` returns movies and TV seasons in the performance shape (`choreographer`, `opening_date`, …): no `year`, `release_date`, `imdb` or `season_number`. Books are complete, and `neodb_get_item` has every field. Upstream bug, probably in the order of the `SearchResult` union.
5. **IMDb id format.** `details.imdb` is the bare id (`tt2543164`) and `external_urls` hold the full URL; a season's `imdb` is its show's (Breaking Bad season 1: `tt0903747`). Waiting for an example from the maintainer before changing anything.
6. **No batch writes.** NeoDB has no batch write endpoint, so a batch tool would still make 2–4 requests per item. It would save only tool calls, at the cost of a second write path with partial failures and one confirmation covering many writes. Moved to the backlog.
7. **`neodb_get_marks` has no progress.** Left out in M5 to save requests.

Changes:

1. `neodb_get_item`: a 429 from `/api/catalog/fetch` counts as pending, like 202: keep polling within the budget, then return `{status: "pending"}`. The pending message adds: if it is still pending after about 5 minutes, the import probably failed; try a TMDB or Douban link.
2. `neodb_get_item`: `details` gains `season_uuids` for a show and `show_uuid` (from `parent_uuid`) for a season. The description says: for a show, check the user's marks on its seasons with `neodb_get_marks(season_uuids)`.
3. `neodb_get_marks`: marks on the progress shelf include `progress`, fetched one request per mark, 5 at a time (as `neodb_list_shelf` does).
4. Descriptions:
   - `neodb_get_mark`, `neodb_get_marks` and `neodb_list_shelf`: a mark's time is its latest shelf change or progress update; for start and finish dates use `neodb_get_mark_history`.
   - `neodb_mark_item` `created_time`: it dates the shelf change; a later progress update moves the mark's time to that update.
   - `neodb_search_catalog`: year, season number and IMDb id may be missing in search results; `neodb_get_item` has them.

Not changed: the 429 message of other endpoints (a real rate limit there).

Tests (offline, stub fetch): a 429 during import polling ends as pending, not an error; show and season details carry `season_uuids` and `show_uuid` (new show fixture from the public API); `neodb_get_marks` adds progress only on the progress shelf; `tools/list` snapshot updated. Each new test is mutation-checked.

Live: `pnpm smoke` on the maintainer's machine before the release; the public reads (show, season, search) can also be checked without a token.

### M15 — release from a commit on `main` (no new version)

Why: Claude Code cloud sessions cannot publish a GitHub Release, so the maintainer has to create every release by hand (found 2026-12-19 while releasing v0.8.1). Facts checked that day:

- The session's GitHub proxy answered `POST /repos/{owner}/{repo}/releases` with 403 "Creating, editing, or deleting releases is not permitted for this session type". Branch pushes, including to `main`, work.
- Claude Code's docs (Cloud environments → GitHub proxy): all GitHub operations go through a proxy that keeps the user's credentials outside the session, and it rejects branch deletions and pushes of anything but a branch, such as a tag. The docs do not mention releases, give no reason, and name no setting that lifts this.
- Other users hit the same: anthropics/claude-code #104232 (release creation; closed by the stale bot) and #113195 (tags, deletions, releases; open), neither with an answer from Anthropic. Many projects record it in their own repositories.
- Common workaround: a workflow on `main` creates the tag and the release with its own `GITHUB_TOKEN`. Google's release-please does this through a release pull request and runs the publish steps in the same workflow, because a release created with `GITHUB_TOKEN` starts no other workflow (GitHub docs, "Triggering a workflow from a workflow"). release-please also needs Conventional Commits and a third-party action with write access; too much for us.

Design:

1. **Trigger.** A release is a push to `main` whose last commit is titled exactly `Release X.Y.Z`, where `X.Y.Z` is the version in `package.json`. Its body is the release notes. Other pushes start the workflow, but it skips the release in a few seconds. This keeps the existing `Release X.Y.Z` commit convention.
2. **`release` job.** `permissions: contents: write`, nothing else, and no dependencies installed.
   - It stops without error if the tag `vX.Y.Z` already exists.
   - It fails if the subject does not match the `package.json` version, or if the body is empty.
   - Otherwise it runs `gh release create vX.Y.Z --target <sha> --title vX.Y.Z --notes-file <body>` with `GITHUB_TOKEN`.
   - The commit message reaches the shell through an environment variable, never through `${{ }}` (template injection).
3. **`publish` job.** `needs: release`, with the same steps and permissions as today (`contents: read`, `id-token: write`). It checks out the new tag, and its tag check compares the tag with `package.json`.
4. **One path.** The `release: published` trigger goes away, so a release created by hand does not publish twice. The workflow file name stays `release.yml`: npm's trusted publisher and the MCP Registry's GitHub OIDC login are bound to the repository and file, not to the trigger.
5. **Reruns.** If the npm approval times out or a step fails, "Re-run failed jobs" runs `publish` again (also possible from a cloud session through `gh api`). npm is skipped once the version is live, and the registry skips an existing version, as now.
6. **AGENTS.md.** The release rule changes:
   - the version is bumped and a `Release X.Y.Z` commit is pushed to `main` only when the maintainer asks;
   - the maintainer approves on npm with 2FA as before;
   - the post-release checks are unchanged.

What stays: the human gate is npm's 2FA approval (D24). Pushing a `Release` commit to `main` only stages the package. Only the maintainer and sessions they start can push to `main` (ruleset from M13: no force pushes or deletion).

Rejected: release-please or changesets (see above); a `workflow_dispatch` input to release a version (a second path, and the proxy's handling of workflow dispatches is not documented); a GitHub token with release rights in the cloud environment (visible to every session using it, and its requests still go through the same proxy).

Verify: `zizmor --offline` reports no high findings, including template injection. The first real run is v0.8.1: its version is already on `main` and has no tag, so a `Release 0.8.1` commit (the release notes, plus the SPEC record of the M14 live check) should create the tag and the release, then stage npm. After the maintainer's approval, the usual checks run: npm `latest` with provenance, the MCP Registry marks it latest, and `pnpm smoke` passes on the npm package.

Decision:

- D34 [DECIDED] Releases start from a `Release X.Y.Z` commit on `main` instead of a hand-made GitHub Release (changes D16's trigger; D24 unchanged). Approved by the maintainer, 2026-12-19.

### Backlog (not scheduled)

- Batch writes (M14 finding 6): only if a real workflow needs them.

- MCPB bundle (Claude Desktop only; no directory listing, D30). Prompts/skills on demand (D29).
- D30 [DECIDED] No listing in the Claude or ChatGPT directories; the server stays self-deployed (maintainer, 2026-12-18). Facts checked that day:
  - A directory **connector** (Claude, ChatGPT) is one public HTTPS server that every user signs in to, so listing one means running the public hosted instance that §3 rules out.
  - Claude also lists **plugin bundles** (a public GitHub repo that can start a local server), but those local servers run only in Claude Code and local Cowork, not in claude.ai chat.
  - The Claude directory no longer accepts MCPB desktop extensions. ChatGPT accepts local (desktop-only) plugins only from approved partners.
- Docker/GHCR: drafted as M10 and shelved by the maintainer (2026-12-18). Notes for later:
  - Node ≥ 25 images ship no corepack; pnpm's Docker guide copies pnpm from `ghcr.io/pnpm/pnpm:<major>-alpine`.
  - A new GHCR package is private even from a public repo; it must be made public by hand before the MCP Registry accepts an `oci` package.
  - The `oci` package needs the image LABEL `io.modelcontextprotocol.server.name` and no `version` field.
  - Node as PID 1 ignores SIGTERM without a handler.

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
| R2 (M8) | MCP OAuth (per-user sign-in instead of a pasted token), `MCP_AUTH=oauth` | The server is its own OAuth authorization server (CIMD clients, PKCE, stateless encrypted tokens) and a confidential OAuth client of the NeoDB instance; clients never see a NeoDB token (§6 M8) | OAuth-only clients (ChatGPT); claude.ai orgs where a request header would be shared by all members; anyone who prefers signing in to pasting a token |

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
├── SPEC.md / README.md / AGENTS.md / CLAUDE.md (imports AGENTS.md) / LICENSE
├── docs/remote.md      # remote setup: tunnel, services, clients, HTTP token mode
├── package.json / server.json (MCP Registry) / tsconfig.json / tsconfig.build.json / biome.json / vitest.config.ts
├── .github/workflows/  # ci.yml (lint, typecheck, test, build), release.yml (npm + MCP Registry)
├── src/
│   ├── index.ts        # entry: load config, start stdio or HTTP
│   ├── server.ts       # createServer(client, config): registers tools
│   ├── http.ts         # Streamable HTTP: R1 bearer extraction, or R2 via oauth.ts
│   ├── oauth.ts        # R2: authorization server (CIMD, consent, NeoDB callback, sealed tokens)
│   ├── oauth-state.ts  # R2: state file (generated secret, auto-registered NeoDB app; M12)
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
9. M8 — remote sign-in with OAuth (R2, §6) + tests; live sign-in from a real client with the maintainer; tag `v0.7.0`. ✅ 2026-12-18
10. M9 — server instructions (§6) + tests; model acceptance; tag `v0.7.1`. ✅ 2026-12-18
11. M10 — ChatGPT sign-in fix (§6) + tests; tag `v0.7.2`. ✅ 2026-12-18
12. M11 — fixes from the outside code review (§6); tag `v0.7.3`. ✅ 2026-12-18
13. M12 — simpler OAuth setup (§6); tag `v0.8.0`. ✅ 2026-12-18
14. M13 — CI hardening (§6); no release. ✅ 2026-12-19
15. M14 — fixes from a usage report (§6) + tests; tag `v0.8.1`. ✅ 2026-12-19
16. M15 — release from a commit on `main` (§6); first used for `v0.8.1`. ✅ 2026-12-19
17. Later — see the §6 backlog.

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
- 2026-12-18 — v1.32 M8 drafted from research (NeoDB OAuth source, MCP spec 2026-07-28, SDK v2, claude.ai/Claude Code/ChatGPT docs): `MCP_AUTH=oauth`, own authorization server with CIMD, per-client consent, stateless encrypted tokens wrapping the NeoDB token; D25–D28 open. R2 removed from the non-goals.
- 2026-12-18 — v1.33 D25–D28 decided as proposed (maintainer): stateless tokens, CIMD only, optional `OAUTH_ALLOWED_USERS`, 1 h / 90 days. NeoDB OAuth facts re-checked against its source (PKCE absent, no expiry/refresh, secret required, exact `read`/`write` scopes, 60 s single-use code, consent every time, dead Deny link, HTML errors).
- 2026-12-18 — v1.34 M8 implemented: `src/oauth.ts` (metadata, CIMD with an SSRF guard, consent page with CSRF cookie, NeoDB callback, sealed codes/tokens, refresh with a NeoDB check, allow-list), `/mcp` via SDK `requireBearerAuth` with `expectedResource`; 137 unit tests (whole flow in-process; mutations of the CSRF and PKCE checks are caught). The built server boots in OAuth mode, and Claude Code's real CIMD document passes (loopback port ignored). README: "Sign-in with OAuth".
- 2026-12-18 — v1.35 Live sign-in passed (maintainer, claude.ai custom connector, CIMD, through a temporary Cloudflare tunnel at a maintainer-owned subdomain, `OAUTH_ALLOWED_USERS` = the maintainer): consent page → NeoDB → connected, and a read-only tool call answered with the account. Found and fixed on the way: the consent page sent `Referrer-Policy: no-referrer`, so browsers posted the form with `Origin: null`, which the Origin check refused; now `same-origin`, and the tests post with an Origin (an `Origin: null` mutation fails 10 tests). Refresh after 1 h not tried live (unit-tested). A NeoDB app `neodb-mcp-server` stays registered on neodb.social (NeoDB has no delete endpoint); the tunnel was deleted.
- 2026-12-18 — v1.36 Version 0.7.0 (M8).
- 2026-12-18 — v1.37 v0.7.0 released through CI (staged, approved by the maintainer; npm `latest` with provenance; MCP Registry 0.7.0 active and latest); `pnpm smoke` passes against the npm-installed package. M8 done.
- 2026-12-18 — v1.38 Researched resources/prompts (spec 2026-07-28, client docs, vendor servers). D29: no resources; prompts/skills only for a recurring workflow. M9 drafted: richer server `instructions`.
- 2026-12-18 — v1.39 M9 implemented (`serverInstructions`, 2 snapshots, 138 unit tests). Model acceptance (claude-opus-5-5, 26 tools on neodb.social, empty account, read-only), all correct: "What am I currently reading?" → one `neodb_list_shelf` call (two before); "What games did I finish this year?" → checked the game shelves, said none are recorded and that new marks would be public by default; "Have I watched Arrival?" → catalog search, then one `neodb_get_marks` over 6 candidates; "Have I read Dune?" → `neodb_get_mark` (other editions) and `neodb_get_marks`, answered not logged and asked which edition before marking. About $0.58 for the four runs.
- 2026-12-18 — v1.40 Version 0.7.1 (M9).
- 2026-12-18 — v1.41 v0.7.1 released through CI (staged, approved; npm `latest` with provenance; MCP Registry 0.7.1 latest); `pnpm smoke` passes against the npm-installed package. M9 done.
- 2026-12-18 — v1.42 Docker image researched and drafted as M10, then shelved by the maintainer; the findings stay as backlog notes.
- 2026-12-18 — v1.43 D30: no directory listings (Claude, ChatGPT); self-deployment only.
- 2026-12-18 — v1.44 M10: accept CIMD clients whose `token_endpoint_auth_methods_supported` includes `none` (ChatGPT, MCP SEP-3149); the singular field is only a preference.
- 2026-12-18 — v1.45 M10 implemented (139 unit tests; reverting the fix fails 2). The built server shows the consent page for ChatGPT's real CIMD document. Version 0.7.2.
- 2026-12-18 — v1.46 M11 from a Codex full-repository review: 16 confirmed low/medium findings (token redaction, no redirects for secrets, CIMD deadline and size limit, audience-bound sealing, redirect URI rules, per-item mark serialization, import budget, probe retry, collection title limit, release and smoke-script safety, missing tests). Approved by the maintainer, incl. mark serialization.
- 2026-12-18 — v1.47 M11 implemented: 146 unit tests (7 new). Mutation check: reverting any of 11 fixes (redaction, no redirects, audience binding, streamed size limit, DNS deadline, generic fetch error, redirect URI rules, mark serialization, probe retry, collection limit, import timing) fails a test. Release step simulated with a stub npm (E404 → stage, published → skip, other error → fail). `pnpm smoke` passes over stdio and HTTP; with the port taken it now fails without sending the token. Also fixed: the server printed "listening" on a listen error (Express 5). Version 0.7.3.
- 2026-12-18 — v1.48 ChatGPT sign-in verified live on v0.7.3 (M10): `resource` is the canonical `/mcp` URL. Temporary tunnel removed.
- 2026-12-18 — v1.49 M12 from research on similar servers: auto-generated secret and auto-registered NeoDB app in a state file, `MCP_AUTH=oauth` implies HTTP, allowlist required. D31–D33 decided by the maintainer as proposed.
- 2026-12-18 — v1.50 M12 implemented (`src/oauth-state.ts`; 152 unit tests). Mutation check: file mode, app reuse, no redirects, required allowlist and oauth-implies-http are each caught. Built server: a missing allowlist and an unreachable instance stop it with actionable messages and nothing written. The log names the state file only after saving it. README OAuth section rewritten: 3 variables, ChatGPT, systemd.
- 2026-12-18 — v1.51 M12 verified live: started with only `MCP_AUTH`, `PUBLIC_URL`, `OAUTH_ALLOWED_USERS` (read-only, temporary tunnel), the server generated its secret and registered an app on neodb.social (state file mode 600 in a 700 directory). The maintainer signed in through both consent pages, and a read request answered correctly from the empty account. Tunnel, DNS record and state file removed. Version 0.8.0.
- 2026-12-18 — v1.52 README OAuth section rewritten as complete steps (maintainer asked): what you need, creating a Cloudflare Tunnel with an explicit `--config` (commands as run in the live tests), trying it, connecting from claude.ai, ChatGPT and Claude Code, and systemd units for the server and the tunnel. Docs only, no release.
- 2026-12-18 — v1.53 README OAuth steps simplified (maintainer: KISS): tunnel, then start (terminal, or systemd in a collapsed section), then connect. No separate trial run, so the app is registered once.
- 2026-12-19 — v1.54 README reviewed against large MCP servers (GitHub, Playwright, Context7, Grafana, Supabase, Notion). Changes: local and remote use split; the long remote setup moved to `docs/remote.md` (as GitHub and Grafana keep deployment guides in docs); the configuration table lists every variable; a Security section added (read-only, untrusted text, tokens, `oauth.json`). The systemd example now uses user services: no root except `loginctl enable-linger`, and it works with Node from nvm (`DynamicUser` could not read it). Unit syntax checked with `systemd-analyze --user verify`, not run.
- 2026-12-19 — v1.55 AGENTS.md gains the working rules so far kept only in a local agent memory (research first, approvals, dev-only role, live-test and release checks, cloud-session notes); `CLAUDE.md` imports it, since Claude Code on the web documents reading CLAUDE.md.
- 2026-12-19 — v1.56 M13 drafted: pin actions to commits, Dependabot for actions, no persisted checkout credentials, a ruleset protecting `main`, a CI timeout.
- 2026-12-19 — v1.57 M13 approved by the maintainer. A sixth gap found while reading the release notes: the release job restored CI's pnpm cache through setup-node's automatic caching; fixed with `package-manager-cache: false`.
- 2026-12-19 — v1.58 M13 done. `zizmor --offline`: 9 findings before (7 high: unpinned actions, cache poisoning in the release job), none after; 4 low or informational left (job names, concurrency). CI passed on the newest pinned majors. Dependabot alerts and security updates on (no open alerts). Ruleset "Protect main" active: `rules/branches/main` lists `deletion` and `non_fast_forward`. The release job is checked at the next release.
- 2026-12-19 — v1.59 M14 from a usage report, checked against the NeoDB source and the public API: 429 during import counts as pending; show ↔ season links in `neodb_get_item`; progress in `neodb_get_marks`; descriptions on mark dates and sparse search results. Progress dates and sparse search results are upstream behavior; batch writes moved to the backlog; the IMDb format and a suspected date bug wait for examples. Approved by the maintainer.
- 2026-12-19 — v1.60 M14 implemented: 158 unit tests (6 new, plus a real TV show fixture from the public API). Mutation check: dropping the 429 catch, not counting 429 as pending, the old pending hint, no `season_uuids`, no `show_uuid`, `show_uuid` on non-seasons (a book's work), and no or unconditional progress in `neodb_get_marks` each fail a test. Built server over stdio against neodb.social (public reads only, no token): `neodb_get_item` on Breaking Bad lists 6 `season_uuids`, and season 1 has `show_uuid`. `pnpm smoke` with the maintainer's token is still to run. Version 0.8.1.
- 2026-12-19 — v1.61 M15 drafted: a cloud session cannot create GitHub Releases (proxy 403; same in anthropics/claude-code #104232 and #113195, no answer from Anthropic), so a `Release X.Y.Z` commit on `main` makes `release.yml` create the tag and release with `GITHUB_TOKEN`, then publish as before. D34 open.
- 2026-12-19 — v1.62 D34 approved and M15 implemented: `release.yml` runs on pushes to `main`; a `release` job (`contents: write`, no dependencies) creates the tag and release for a `Release X.Y.Z` commit, and `publish` (unchanged steps) checks out that tag. The release step was run locally against a scratch repository with a stub `gh`: other commits are skipped; a title that does not match the version, a body with only trailers, and an unreachable remote fail; an existing tag is skipped; trailers are left out of the notes. `zizmor --offline` and actionlint 1.7.12 report nothing (zizmor first flagged an empty expression in a script comment, which GitHub would have evaluated; removed). AGENTS.md: releases only through a `Release` commit; cloud-session limits.
- 2026-12-19 — v1.63 Live check of 0.8.1 from a cloud session, with a token the environment's network proxy adds to requests to neodb.social (the session never sees it): `pnpm smoke` passed over stdio and HTTP, and `neodb_get_marks` returned progress for the account's 3 marks on the progress shelf, matching `neodb_list_shelf`. The smoke script passes only a minimal environment to the server, so this run used a temporary copy that also passed the proxy variables. Release 0.8.1 is the first release through M15.
- 2026-12-19 — v1.64 v0.8.1 released through M15: pushing the M15 commit to `main` ran `release.yml`, whose `release` job skipped ("Not a release commit"). The `Release 0.8.1` commit then made it create the tag and GitHub Release (author `github-actions[bot]`, notes from the commit body without trailers). `publish` staged npm, the maintainer approved, and it published to the MCP Registry. Checks: npm `latest` is 0.8.1 with SLSA provenance; the MCP Registry marks 0.8.1 latest and active; the package installed from npm passes `pnpm smoke` over stdio and HTTP (run from a cloud session as in v1.63). M14 and M15 done.
