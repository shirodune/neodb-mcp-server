# neodb-mcp-server

An [MCP](https://modelcontextprotocol.io) server that lets AI assistants (Claude, Cursor, VS Code, …) manage your [NeoDB](https://neodb.net) library: books, movies, TV, music, games, podcasts and performances.

> **Unofficial.** This is an independent community project, not affiliated with or endorsed by NeoDB.

Ask your assistant things like:

- "I just finished *Dune*, give it 8/10 and comment 'slow start, great ending'."
- "Add this to my wishlist: https://movie.douban.com/subject/1292052/"
- "What am I currently reading?" / "Have I watched *Arrival*? What did I rate it?"

## Tools

| Tool | What it does |
|------|--------------|
| `neodb_get_me` | Your profile and default visibility |
| `neodb_search_catalog` | Search the catalog by text, optionally by category |
| `neodb_get_item` | Item details by NeoDB uuid/URL, or **import from an external link** (Douban, IMDb, TMDB, Goodreads, Steam, Spotify, Bangumi, …) |
| `neodb_list_shelf` | List your wishlist / in progress / complete / dropped marks |
| `neodb_get_mark` | Your mark for one item |
| `neodb_mark_item` | Create or update a mark: shelf, rating, comment, tags, visibility, date |
| `neodb_delete_mark` | Remove a mark |

Safe defaults:

- `neodb_mark_item` changes only the fields you mention; the rest of the mark is kept.
- New marks use your NeoDB default visibility. Nothing is posted to the fediverse unless you ask for it.
- `NEODB_READ_ONLY=true` hides the two write tools.

## Get a NeoDB token

On your instance (e.g. neodb.social) go to **Settings → Applications → Create** (`/account/preferences/apps/create`) and create a token with **full access** (or read-only, together with `NEODB_READ_ONLY=true`). Treat it like a password.

## Install

Requires Node.js 22+ (from source) or Docker.

**From source**

```bash
git clone https://github.com/shirodune/neodb-mcp-server.git
cd neodb-mcp-server
pnpm install && pnpm build
```

**Docker** (image built from this repo; tagged releases are published to GHCR)

```bash
docker pull ghcr.io/shirodune/neodb-mcp-server
```

## Use it locally (stdio)

The client starts the server for you.

**Claude Code**

```bash
claude mcp add neodb -e NEODB_TOKEN=your-token -- node /path/to/neodb-mcp-server/dist/index.js
# or with Docker:
claude mcp add neodb -e NEODB_TOKEN=your-token -- docker run -i --rm -e NEODB_TOKEN ghcr.io/shirodune/neodb-mcp-server
```

**Claude Desktop / Cursor / other clients** (`mcpServers` JSON)

```json
{
  "mcpServers": {
    "neodb": {
      "command": "node",
      "args": ["/path/to/neodb-mcp-server/dist/index.js"],
      "env": { "NEODB_TOKEN": "your-token" }
    }
  }
}
```

Using another instance? Add `"NEODB_URL": "https://eggplant.place"` (default: `https://neodb.social`).

## Run it as a service (HTTP)

One server, used from several devices. It is stateless and stores nothing: every request carries the user's own NeoDB token as `Authorization: Bearer <token>`.

```bash
docker run -d --name neodb-mcp --restart unless-stopped \
  -p 127.0.0.1:3000:3000 -e MCP_TRANSPORT=http \
  ghcr.io/shirodune/neodb-mcp-server
# or from source:
MCP_TRANSPORT=http node dist/index.js   # listens on http://127.0.0.1:3000/mcp
```

Connect a client:

```bash
claude mcp add --transport http neodb https://your-host/mcp --header "Authorization: Bearer your-token"
```

```json
{ "mcpServers": { "neodb": { "url": "https://your-host/mcp", "headers": { "Authorization": "Bearer your-token" } } } }
```

**Never expose the port without encryption** — the token is in every request. Two easy options:

**Tailscale** (private to your tailnet, end-to-end encrypted)

```bash
tailscale serve --bg 3000          # https://<machine>.<tailnet>.ts.net → 127.0.0.1:3000
# start the server with:
ALLOWED_HOSTS=<machine>.<tailnet>.ts.net
```

**Cloudflare Tunnel** (public HTTPS hostname; TLS terminates at Cloudflare)

Route a hostname such as `neodb-mcp.example.com` to `http://localhost:3000` in your tunnel, then start the server with `ALLOWED_HOSTS=neodb-mcp.example.com`. The endpoint is public, so your NeoDB token is the only gate; add Cloudflare Access for a second one.

A `403` response means the `Host` header is not in `ALLOWED_HOSTS` (DNS-rebinding protection).

> claude.ai web and mobile connectors need OAuth, which is not supported yet.

## Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `NEODB_TOKEN` | — | Your token (stdio mode; ignored in HTTP mode) |
| `NEODB_URL` | `https://neodb.social` | NeoDB instance |
| `NEODB_READ_ONLY` | `false` | `true` hides write tools |
| `MCP_TRANSPORT` | `stdio` | `stdio` or `http` |
| `PORT` | `3000` | HTTP port |
| `HOST` | `127.0.0.1` (`0.0.0.0` in Docker) | HTTP bind address |
| `ALLOWED_HOSTS` | — | Extra hostnames accepted in the `Host` header, comma-separated |

## Development

```bash
pnpm install
pnpm check            # lint + typecheck + tests (no network)
pnpm build
pnpm smoke            # live read-only check, reads NEODB_TOKEN from .env
npx @modelcontextprotocol/inspector node dist/index.js
```

The design and decisions live in [SPEC.md](SPEC.md); contributor and agent conventions in [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE)
