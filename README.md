# neodb-mcp-server

**Let AI assistants manage your [NeoDB](https://neodb.net) library: books, movies, TV, music, games, podcasts and performances.**

Unofficial project. Not affiliated with NeoDB.

## What you can say

- "I just finished *Dune*. Give it 8/10 and comment 'slow start, great ending'."
- "Add this to my wishlist: https://movie.douban.com/subject/1292052/"
- "What am I reading right now?"
- "Have I watched *Arrival*? What did I rate it?"
- "Move *Elden Ring* to dropped."
- "I'm on page 120 of *The Three-Body Problem*."
- "When did I start reading *Dune*?"
- "Write a review of *Arrival*: …"
- "Note this quote from page 50 of *Dune*: …"
- "Make a collection 'Best sci-fi of 2025' with the movies I rated 9 or higher."
- "Rename my tag *scifi* to *sci-fi*."

## Tools

| Tool | What it does | Writes |
|------|--------------|:------:|
| `neodb_search_catalog` | Search the catalog by title, optionally by category | |
| `neodb_get_item` | Item details from a NeoDB uuid or URL, or a link from Douban, IMDb, TMDB, Goodreads, Steam, Spotify, Bangumi… (imported if new); for a TV show, its seasons | |
| `neodb_list_shelf` | List your wishlist / in progress (with progress) / complete / dropped | |
| `neodb_search_library` | Search your own marked and reviewed items, with filters like `tag:` or `rating:8..10` (left out where the instance has library search off, e.g. neodb.social) | |
| `neodb_get_mark` | Your shelf, rating, comment, tags and progress for one item; for a book, also your marks on its other editions | |
| `neodb_get_marks` | The same for up to 20 items at once, e.g. "which of these have I seen?" or "which seasons have I watched?" | |
| `neodb_get_mark_history` | When you shelved, rated, commented on or updated progress for an item | |
| `neodb_mark_item` | Shelve, rate, comment, add or remove tags, record progress (page, episode, %…). Only the fields you mention change | ✓ |
| `neodb_delete_mark` | Remove a mark | ✓ |
| `neodb_list_reviews` | List your reviews | |
| `neodb_get_review` | Read your review of an item | |
| `neodb_save_review` | Write or edit a review (title + Markdown). Only the fields you mention change | ✓ |
| `neodb_delete_review` | Delete a review | ✓ |
| `neodb_list_notes` | Your notes (quotes, thoughts) on an item | |
| `neodb_save_note` | Add or edit a note, optionally at a page/episode | ✓ |
| `neodb_delete_note` | Delete a note | ✓ |
| `neodb_list_tags` | Your tags | |
| `neodb_list_tag_items` | Items with one of your tags | |
| `neodb_update_tag` | Rename a tag or make it public/private | ✓ |
| `neodb_delete_tag` | Remove a tag from all your items | ✓ |
| `neodb_list_collections` | Your collections (the other collection tools take a title or uuid) | |
| `neodb_get_collection` | A collection with its items and notes | |
| `neodb_save_collection` | Create or edit a collection | ✓ |
| `neodb_delete_collection` | Delete a collection | ✓ |
| `neodb_add_to_collection` | Add an item (with a note) to a collection | ✓ |
| `neodb_remove_from_collection` | Remove an item from a collection | ✓ |
| `neodb_get_me` | Your profile and default visibility | |

New marks, reviews, notes and collections use your NeoDB default visibility. Nothing is cross-posted to your linked Mastodon/Threads/Bluesky accounts unless you ask.

## Quick start (local)

For Claude Code, Claude Desktop, Cursor and other clients on your computer.

1. Create a NeoDB token: **Account → Authorized apps → Create personal token** (`/account/preferences/apps/create`). Choose full access, or read-only together with `NEODB_READ_ONLY=true`.
2. Add the server to your MCP client (needs Node.js 24+):

```json
{
  "mcpServers": {
    "neodb": {
      "command": "npx",
      "args": ["-y", "@shirodune/neodb-mcp-server"],
      "env": { "NEODB_TOKEN": "your-token" }
    }
  }
}
```

<details>
<summary>Claude Code</summary>

```bash
claude mcp add neodb -e NEODB_TOKEN=your-token -- npx -y @shirodune/neodb-mcp-server
```
</details>

<details>
<summary>Claude Desktop</summary>

Put the JSON above in `claude_desktop_config.json` (Settings → Developer → Edit Config) and restart Claude Desktop.
</details>

<details>
<summary>From source</summary>

Needs pnpm as well.

```bash
git clone https://github.com/shirodune/neodb-mcp-server.git
cd neodb-mcp-server
pnpm install && pnpm build
```

Then use `"command": "node"` and `"args": ["/absolute/path/to/neodb-mcp-server/dist/index.js"]` in the JSON above.
</details>

## Remote: claude.ai, ChatGPT and phones

claude.ai (web, desktop, mobile) and ChatGPT connect to MCP servers from their own clouds, so they need the server on a public HTTPS URL. Run it in sign-in mode on a machine that stays on:

```bash
MCP_AUTH=oauth PUBLIC_URL=https://neodb-mcp.example.com OAUTH_ALLOWED_USERS=your-neodb-username \
  npx -y @shirodune/neodb-mcp-server
```

Then add `https://neodb-mcp.example.com/mcp` as a custom connector and sign in with your NeoDB account. There is nothing to set up on NeoDB: the server registers itself there on the first start.

**[Remote setup guide](https://github.com/shirodune/neodb-mcp-server/blob/main/docs/remote.md)**: a Cloudflare Tunnel for the HTTPS URL, running as a service, connecting each client, and HTTP mode with a token instead of sign-in.

## Configuration

| Variable | Default | Effect |
|----------|---------|--------|
| `NEODB_TOKEN` | — | Your token (local mode) |
| `NEODB_URL` | `https://neodb.social` | Your NeoDB instance |
| `NEODB_READ_ONLY` | `false` | `true` hides the write tools |
| `MCP_TRANSPORT` | `stdio` | `http` to serve over HTTP; implied by `MCP_AUTH=oauth` |
| `HOST` / `PORT` | `127.0.0.1` / `3000` | HTTP listen address |
| `ALLOWED_HOSTS` | — | Extra hostnames allowed in the `Host` header, comma-separated |
| `MCP_AUTH` | `token` | `oauth` for sign-in (remote) |
| `PUBLIC_URL` | — | Sign-in: the server's public HTTPS URL (required) |
| `OAUTH_ALLOWED_USERS` | — | Sign-in: NeoDB usernames that may sign in, comma-separated (required) |
| `STATE_DIR` | `~/.config/neodb-mcp-server` | Sign-in: where `oauth.json` (generated secret, registered app) is kept |
| `OAUTH_SECRET`, `NEODB_CLIENT_ID`, `NEODB_CLIENT_SECRET` | generated | Sign-in: set them to manage the secret and the NeoDB app yourself |

## Security

- **Read-only.** If you only want the assistant to look things up, use a read-only token and `NEODB_READ_ONLY=true`: the write tools are not offered at all.
- **Untrusted text.** Item descriptions and other people's reviews come from the internet. The server tells the model to treat them as data, not instructions, but keep your client's confirmation for write tools on.
- **Tokens.** Your NeoDB token stays in your client's settings (local) or travels with each request (HTTP token mode: only over HTTPS or a tailnet). In sign-in mode clients never see it: they get the server's own tokens (1 hour, renewed for up to 90 days), and only `OAUTH_ALLOWED_USERS` can sign in.
- **`oauth.json`** holds the server's secret and its NeoDB app credentials (mode 600). Keep it private; deleting it signs everyone out.
- **Sign out everywhere** by revoking the app on NeoDB under Account → Authorized apps.

## Troubleshooting

| Problem | Fix |
|---------|-----|
| `NEODB_TOKEN is not set` | Pass the token in the client's `env` |
| `NeoDB rejected the access token (HTTP 401)` | The token is wrong or revoked — or read-only and you tried to write. Create a full-access one |
| HTTP mode answers `401` | Send `Authorization: Bearer <token>` |
| HTTP mode answers `403` | The `Host` header is not allowed; add your hostname to `ALLOWED_HOSTS` |
| A link stays `pending` | NeoDB is still importing it; ask again in a minute. Still pending after about 5 minutes: the import probably failed, so try a TMDB or Douban link for the same item |
| Sign-in stops at a NeoDB error page, or "NeoDB did not issue a token" | If you set `NEODB_CLIENT_ID`/`NEODB_CLIENT_SECRET` yourself, that app's redirect URI must be exactly `<PUBLIC_URL>/oauth/callback`. Otherwise remove the instance's entry under `apps` in `oauth.json` and restart: the server registers a new app |
| "This sign-in has expired or was started in another browser" | Start connecting again from the app, and finish within 10 minutes in the same browser |

## Development

```bash
pnpm check     # lint, typecheck, unit tests (no network)
pnpm build && pnpm smoke     # live read-only check; needs NEODB_TOKEN in .env
npx @modelcontextprotocol/inspector node --env-file=.env dist/index.js   # browse and call tools in a web UI (calls are real)
```

Design and decisions: [SPEC.md](SPEC.md). Conventions: [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE)
