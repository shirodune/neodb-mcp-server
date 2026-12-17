# neodb-mcp-server

**Let AI assistants manage your [NeoDB](https://neodb.net) library: books, movies, TV, music, games, podcasts and performances.**

Unofficial project. Not affiliated with NeoDB.

## What you can say

- "I just finished *Dune*. Give it 8/10 and comment 'slow start, great ending'."
- "Add this to my wishlist: https://movie.douban.com/subject/1292052/"
- "What am I reading right now?"
- "Have I watched *Arrival*? What did I rate it?"
- "Move *Elden Ring* to dropped."

## Tools

| Tool | What it does | Writes |
|------|--------------|:------:|
| `neodb_search_catalog` | Search the catalog by title, optionally by category | |
| `neodb_get_item` | Item details from a NeoDB uuid or URL, or a link from Douban, IMDb, TMDB, Goodreads, Steam, Spotify, Bangumi… (imported if new) | |
| `neodb_list_shelf` | List your wishlist / in progress / complete / dropped | |
| `neodb_get_mark` | Your shelf, rating, comment and tags for one item | |
| `neodb_mark_item` | Shelve, rate, comment, tag. Only the fields you mention change | ✓ |
| `neodb_delete_mark` | Remove a mark | ✓ |
| `neodb_get_me` | Your profile and default visibility | |

New marks use your NeoDB default visibility. Nothing is cross-posted to your linked Mastodon/Threads/Bluesky accounts unless you ask.

## Requirements

- Node.js 22.18+ and pnpm
- A NeoDB account (any instance) and a personal token: **Account → Authorized apps → Create personal token** (`/account/preferences/apps/create`). Choose full access, or read-only together with `NEODB_READ_ONLY=true`.

## Quick start

```bash
git clone https://github.com/shirodune/neodb-mcp-server.git
cd neodb-mcp-server
pnpm install && pnpm build
```

Add it to your MCP client:

```json
{
  "mcpServers": {
    "neodb": {
      "command": "node",
      "args": ["/absolute/path/to/neodb-mcp-server/dist/index.js"],
      "env": { "NEODB_TOKEN": "your-token" }
    }
  }
}
```

<details>
<summary>Claude Code</summary>

```bash
claude mcp add neodb -e NEODB_TOKEN=your-token -- node /absolute/path/to/neodb-mcp-server/dist/index.js
```
</details>

<details>
<summary>Claude Desktop</summary>

Put the JSON above in `claude_desktop_config.json` (Settings → Developer → Edit Config) and restart Claude Desktop.
</details>

## Configuration

| Variable | Default | Effect |
|----------|---------|--------|
| `NEODB_TOKEN` | — | Your token (required for stdio) |
| `NEODB_URL` | `https://neodb.social` | Your NeoDB instance |
| `NEODB_READ_ONLY` | `false` | `true` hides the write tools |
| `MCP_TRANSPORT` | `stdio` | `http` to run as a service (below) |
| `HOST` / `PORT` | `127.0.0.1` / `3000` | HTTP listen address |
| `ALLOWED_HOSTS` | — | Extra hostnames allowed in the `Host` header, comma-separated |

## HTTP mode (optional)

Run one server and use it from several devices:

```bash
MCP_TRANSPORT=http node dist/index.js    # http://127.0.0.1:3000/mcp
claude mcp add --transport http neodb https://your-host/mcp --header "Authorization: Bearer your-token"
```

The server is stateless and keeps no token: each request must send `Authorization: Bearer <NeoDB token>`.

> [!CAUTION]
> The token travels with every request. Only expose the port over an encrypted channel:
> - **Tailscale**: `tailscale serve --bg 3000`, then set `ALLOWED_HOSTS=<machine>.<tailnet>.ts.net`.
> - **Cloudflare Tunnel**: route a hostname to `http://127.0.0.1:3000`, then set `ALLOWED_HOSTS=<that hostname>`. The URL is public; your NeoDB token is the only gate.

**claude.ai**: with a public HTTPS URL (e.g. Cloudflare Tunnel), add it under Connectors → Add custom connector and put `Authorization: Bearer <token>` under request headers. A tailnet-only URL is not reachable from claude.ai.

## Troubleshooting

| Problem | Fix |
|---------|-----|
| `NEODB_TOKEN is not set` | Pass the token in the client's `env` |
| `NeoDB rejected the access token (HTTP 401)` | The token is wrong or revoked — or read-only and you tried to write. Create a full-access one |
| HTTP mode answers `401` | Send `Authorization: Bearer <token>` |
| HTTP mode answers `403` | The `Host` header is not allowed; add your hostname to `ALLOWED_HOSTS` |
| A link stays `pending` | NeoDB is still importing it; ask again in a minute |

## Development

```bash
pnpm check     # lint, typecheck, unit tests (no network)
pnpm build && pnpm smoke     # live read-only check; needs NEODB_TOKEN in .env
npx @modelcontextprotocol/inspector -e NEODB_TOKEN=your-token node dist/index.js
```

Design and decisions: [SPEC.md](SPEC.md). Conventions: [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE)
