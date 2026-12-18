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
| `neodb_get_item` | Item details from a NeoDB uuid or URL, or a link from Douban, IMDb, TMDB, Goodreads, Steam, Spotify, Bangumi… (imported if new) | |
| `neodb_list_shelf` | List your wishlist / in progress (with progress) / complete / dropped | |
| `neodb_search_library` | Search your own marked and reviewed items, with filters like `tag:` or `rating:8..10` (left out where the instance has library search off, e.g. neodb.social) | |
| `neodb_get_mark` | Your shelf, rating, comment, tags and progress for one item; for a book, also your marks on its other editions | |
| `neodb_get_marks` | The same for up to 20 items at once, e.g. "which of these have I seen?" (without progress) | |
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

## Requirements

- Node.js 24+
- A NeoDB account (any instance) and a personal token: **Account → Authorized apps → Create personal token** (`/account/preferences/apps/create`). Choose full access, or read-only together with `NEODB_READ_ONLY=true`.

## Quick start

Add it to your MCP client:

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

## Configuration

| Variable | Default | Effect |
|----------|---------|--------|
| `NEODB_TOKEN` | — | Your token (required for stdio) |
| `NEODB_URL` | `https://neodb.social` | Your NeoDB instance |
| `NEODB_READ_ONLY` | `false` | `true` hides the write tools |
| `MCP_TRANSPORT` | `stdio` | `http` to run as a service (below); implied by `MCP_AUTH=oauth` |
| `HOST` / `PORT` | `127.0.0.1` / `3000` | HTTP listen address |
| `ALLOWED_HOSTS` | — | Extra hostnames allowed in the `Host` header, comma-separated |
| `MCP_AUTH` | `token` | `oauth` for sign-in (below); then also `PUBLIC_URL` and `OAUTH_ALLOWED_USERS` |

## HTTP mode (optional)

Run one server and use it from several devices:

```bash
MCP_TRANSPORT=http npx -y @shirodune/neodb-mcp-server    # http://127.0.0.1:3000/mcp
claude mcp add --transport http neodb https://your-host/mcp --header "Authorization: Bearer your-token"
```

The server is stateless and keeps no token: each request must send `Authorization: Bearer <NeoDB token>`.

> [!CAUTION]
> The token travels with every request. Only expose the port over an encrypted channel:
> - **Tailscale**: `tailscale serve --bg 3000`, then set `ALLOWED_HOSTS=<machine>.<tailnet>.ts.net`.
> - **Cloudflare Tunnel**: route a hostname to `http://127.0.0.1:3000`, then set `ALLOWED_HOSTS=<that hostname>`. The URL is public; your NeoDB token is the only gate.

**claude.ai**: with a public HTTPS URL (e.g. Cloudflare Tunnel), add it under Connectors → Add custom connector and put `Authorization: Bearer <token>` under request headers. A tailnet-only URL is not reachable from claude.ai.

### Sign-in with OAuth (optional)

Instead of pasting a token, clients sign in: "Connect" → NeoDB login → Allow. This is what claude.ai (web, desktop, mobile) and ChatGPT need. Claude Code works too. Clients never see your NeoDB token: the server gives them its own short-lived tokens.

**What you need**

- A machine that stays on, with Node.js 24+. Claude and ChatGPT connect from their clouds, so the server must be running whenever you use it.
- A public HTTPS hostname for it. The steps below use a free [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/), which needs a domain on Cloudflare and [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/). Any HTTPS reverse proxy to `127.0.0.1:3000` works as well. A tailnet is not enough.
- Your NeoDB username. Nothing to set up on NeoDB: the server registers itself there.

The examples use `neodb-mcp.example.com`; replace it with your hostname.

**1. Create the tunnel** (once)

```bash
cloudflared tunnel login                  # pick your domain in the browser
cloudflared tunnel create neodb-mcp       # prints the tunnel id and writes ~/.cloudflared/<tunnel-id>.json
```

Save this as `~/.cloudflared/neodb-mcp.yml`, with your tunnel id and home directory:

```yaml
tunnel: <tunnel-id>
credentials-file: /home/you/.cloudflared/<tunnel-id>.json
ingress:
  - hostname: neodb-mcp.example.com
    service: http://127.0.0.1:3000
  - service: http_status:404
```

```bash
cloudflared --config ~/.cloudflared/neodb-mcp.yml tunnel route dns <tunnel-id> neodb-mcp.example.com
```

Always pass `--config`. Without it, `cloudflared` may use another tunnel's `~/.cloudflared/config.yml` and point the hostname there. If you already run `cloudflared` as a service, this second tunnel runs beside it and changes nothing there.

**2. Try it**

In two terminals:

```bash
MCP_AUTH=oauth PUBLIC_URL=https://neodb-mcp.example.com OAUTH_ALLOWED_USERS=your-neodb-username \
  npx -y @shirodune/neodb-mcp-server
cloudflared --config ~/.cloudflared/neodb-mcp.yml tunnel run
```

`OAUTH_ALLOWED_USERS` lists the NeoDB usernames that may sign in (comma-separated). On the first start the server registers itself as an app on your NeoDB instance and generates its signing secret. Both are kept in `~/.config/neodb-mcp-server/oauth.json` (mode 600; `STATE_DIR` moves it). Deleting that file signs everyone out. To manage them yourself instead, set `OAUTH_SECRET` (`openssl rand -base64 32`) and `NEODB_CLIENT_ID`/`NEODB_CLIENT_SECRET`.

Then connect with the URL `https://neodb-mcp.example.com/mcp`:

- **claude.ai**: Settings → Connectors → Add custom connector, no headers. It also appears in Claude Desktop and the mobile apps.
- **ChatGPT** (web): chatgpt.com/plugins → + → Add custom MCP server, authentication OAuth.
- **Claude Code**: `claude mcp add --transport http neodb https://neodb-mcp.example.com/mcp`, then `/mcp` to sign in.

Each sign-in shows two pages: this server's (which app, and where access is sent) and NeoDB's. To sign out, revoke the app on NeoDB under Account → Authorized apps; the client asks you to sign in again within an hour.

**3. Keep it running** (systemd)

Install a fixed version and put the settings in a file only root can read:

```bash
sudo npm install --prefix /opt/neodb-mcp @shirodune/neodb-mcp-server@VERSION
printf 'MCP_AUTH=oauth\nPUBLIC_URL=https://neodb-mcp.example.com\nOAUTH_ALLOWED_USERS=your-neodb-username\nSTATE_DIR=/var/lib/neodb-mcp\n' \
  | sudo install -m 600 /dev/stdin /etc/neodb-mcp.env
```

Add two services, one for the server and one for the tunnel. Use the paths from `which node` (Node 24+) and `which cloudflared`, and your user name:

```ini
# /etc/systemd/system/neodb-mcp.service
[Unit]
Description=neodb-mcp-server
After=network-online.target

[Service]
EnvironmentFile=/etc/neodb-mcp.env
ExecStart=/usr/bin/node /opt/neodb-mcp/node_modules/@shirodune/neodb-mcp-server/dist/index.js
DynamicUser=yes
StateDirectory=neodb-mcp
Restart=always

[Install]
WantedBy=multi-user.target
```

```ini
# /etc/systemd/system/neodb-mcp-tunnel.service
[Unit]
Description=Cloudflare Tunnel for neodb-mcp-server
After=network-online.target

[Service]
User=you
ExecStart=/usr/bin/cloudflared --no-autoupdate --config /home/you/.cloudflared/neodb-mcp.yml tunnel run
Restart=always

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now neodb-mcp neodb-mcp-tunnel
journalctl -u neodb-mcp -f      # logs
```

The service keeps its state in `/var/lib/neodb-mcp`, not in your home directory, so on its first start it registers a new app and secret: sign in again from each client. To update, install the new version and run `sudo systemctl restart neodb-mcp`.

## Troubleshooting

| Problem | Fix |
|---------|-----|
| `NEODB_TOKEN is not set` | Pass the token in the client's `env` |
| `NeoDB rejected the access token (HTTP 401)` | The token is wrong or revoked — or read-only and you tried to write. Create a full-access one |
| HTTP mode answers `401` | Send `Authorization: Bearer <token>` |
| HTTP mode answers `403` | The `Host` header is not allowed; add your hostname to `ALLOWED_HOSTS` |
| A link stays `pending` | NeoDB is still importing it; ask again in a minute |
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
