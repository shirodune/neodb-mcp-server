# Remote setup

Run neodb-mcp-server on a machine that stays on, and use it from claude.ai (web, desktop, mobile), ChatGPT or Claude Code anywhere. Clients sign in with your NeoDB account; they never see your NeoDB token.

The examples use `neodb-mcp.example.com`; replace it with your hostname.

## What you need

- A machine that stays on, with Node.js 24+. Claude and ChatGPT connect from their clouds, so the server must be running whenever you use it.
- A public HTTPS hostname for it. This guide uses a free [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/), which needs a domain on Cloudflare and [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/). Any HTTPS reverse proxy to `127.0.0.1:3000` works as well. A tailnet is not enough.
- Your NeoDB username. Nothing to set up on NeoDB: the server registers itself there.

## 1. Create the tunnel (once)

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

## 2. Start the server and the tunnel

```bash
MCP_AUTH=oauth PUBLIC_URL=https://neodb-mcp.example.com OAUTH_ALLOWED_USERS=your-neodb-username \
  npx -y @shirodune/neodb-mcp-server
cloudflared --config ~/.cloudflared/neodb-mcp.yml tunnel run      # in a second terminal
```

`OAUTH_ALLOWED_USERS` lists the NeoDB usernames that may sign in (comma-separated). On the first start the server registers itself as an app on your NeoDB instance and generates its signing secret. Both are kept in `~/.config/neodb-mcp-server/oauth.json` (mode 600; `STATE_DIR` moves it). Deleting that file signs everyone out. To manage them yourself instead, set `OAUTH_SECRET` (`openssl rand -base64 32`) and `NEODB_CLIENT_ID`/`NEODB_CLIENT_SECRET`.

Both stop when you close the terminals. To keep them running, use systemd instead (Linux, no root needed except for one command):

<details>
<summary>Run both as services (systemd)</summary>

Install a fixed version and put the settings in a file only you can read:

```bash
npm install --prefix ~/neodb-mcp @shirodune/neodb-mcp-server@VERSION
printf 'MCP_AUTH=oauth\nPUBLIC_URL=https://neodb-mcp.example.com\nOAUTH_ALLOWED_USERS=your-neodb-username\n' \
  | install -m 600 /dev/stdin ~/.config/neodb-mcp.env
```

Save two user services in `~/.config/systemd/user/`. Use the paths from `which node` (Node 24+) and `which cloudflared`; `%h` is your home directory:

```ini
# ~/.config/systemd/user/neodb-mcp.service
[Unit]
Description=neodb-mcp-server

[Service]
EnvironmentFile=%h/.config/neodb-mcp.env
ExecStart=/usr/bin/node %h/neodb-mcp/node_modules/@shirodune/neodb-mcp-server/dist/index.js
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
```

```ini
# ~/.config/systemd/user/neodb-mcp-tunnel.service
[Unit]
Description=Cloudflare Tunnel for neodb-mcp-server

[Service]
ExecStart=/usr/bin/cloudflared --no-autoupdate --config %h/.cloudflared/neodb-mcp.yml tunnel run
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
```

```bash
systemctl --user daemon-reload
systemctl --user enable --now neodb-mcp neodb-mcp-tunnel
sudo loginctl enable-linger "$USER"       # once: keep them running when you log out, and start them at boot
journalctl --user -u neodb-mcp -f         # logs
```

To update, install the new version and run `systemctl --user restart neodb-mcp`. If you upgrade Node with a version manager such as nvm, its path changes: update `ExecStart`.
</details>

## 3. Connect

Use the URL `https://neodb-mcp.example.com/mcp`:

- **claude.ai**: Settings → Connectors → Add custom connector, no headers. It also appears in Claude Desktop and the mobile apps.
- **ChatGPT** (web): chatgpt.com/plugins → + → Add custom MCP server, authentication OAuth.
- **Claude Code**: `claude mcp add --transport http neodb https://neodb-mcp.example.com/mcp`, then `/mcp` to sign in.

Each sign-in shows two pages: this server's (which app, and where access is sent) and NeoDB's. To sign out, revoke the app on NeoDB under Account → Authorized apps; the client asks you to sign in again within an hour.

## Without sign-in: HTTP mode with a token

For clients that can send a header, such as Claude Code on several of your machines, the server can instead pass your NeoDB token through. It is stateless and keeps no token: each request must send `Authorization: Bearer <NeoDB token>`.

```bash
MCP_TRANSPORT=http npx -y @shirodune/neodb-mcp-server    # http://127.0.0.1:3000/mcp
claude mcp add --transport http neodb https://your-host/mcp --header "Authorization: Bearer your-token"
```

> [!CAUTION]
> The token travels with every request. Only expose the port over an encrypted channel:
> - **Tailscale**: `tailscale serve --bg 3000`, then set `ALLOWED_HOSTS=<machine>.<tailnet>.ts.net`.
> - **Cloudflare Tunnel**: as in step 1, then set `ALLOWED_HOSTS=<that hostname>`. The URL is public; your NeoDB token is the only gate.

claude.ai accepts this too, with `Authorization: Bearer <token>` under the connector's request headers, but ChatGPT does not: use sign-in there.
