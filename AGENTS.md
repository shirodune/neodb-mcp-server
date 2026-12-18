# AGENTS.md

Guidance for AI coding agents (and humans) working on this repository.

## Project

`neodb-mcp-server` — an unofficial MCP server that lets AI assistants manage a user's NeoDB records (books, movies, TV, music, games, podcasts, performances). Not affiliated with NeoDB.

## Spec-driven workflow

- `SPEC.md` is the single source of truth. Read it before any change.
- Order of work: **update SPEC.md → implement → test against the spec**. Behavior that is not in the spec is not implemented; if code and spec disagree, fix one of them in the same change.
- Decisions live in SPEC §4 with status `[OPEN]` / `[DECIDED]` / `[DEFERRED]`; add a line to the SPEC changelog for every spec change.
- KISS: prefer the smallest change that satisfies the spec. No speculative abstractions, options or dependencies.

## Language

- Conversation with the maintainer: Chinese.
- Everything in the repo — code, comments, docs, commit messages, tool descriptions, error messages: English.

## Commands

```bash
pnpm install          # install dependencies
pnpm build            # compile TypeScript to dist/
pnpm dev              # run src/index.ts directly (stdio)
pnpm test             # vitest (no network)
pnpm lint             # biome check
pnpm typecheck        # tsc --noEmit
pnpm check            # lint + typecheck + test (run before committing)
pnpm smoke [http]     # live read-only check against NEODB_URL using .env (after pnpm build)
pnpm smoke:write      # live write check (creates and deletes a private mark): ask the maintainer first
pnpm format           # biome check --write
```

## Code conventions

- TypeScript, ESM, Node ≥ 24 (runs `.ts` directly), strict mode. MCP TypeScript SDK **v2** (`@modelcontextprotocol/server`) with `zod/v4`; never import from the v1 package `@modelcontextprotocol/sdk`.
- Tool names: `neodb_<verb>_<noun>`, snake_case, each with a `title`, a model-oriented `description`, a strict zod input schema and full annotations.
- All NeoDB HTTP calls go through `src/client.ts`; tools never call `fetch` directly.
- Tool results are compact JSON (SPEC D7). Errors are thrown with actionable messages; the SDK turns them into `isError` results.
- stdout belongs to the MCP protocol in stdio mode: log with `console.error` only.

## Testing

- Unit tests must not hit the network: inject a stub `fetch` into the client.
- Fixtures come from real API responses with personal data replaced.
- Live checks against a real account use the token from `.env`; any write to the account needs the maintainer's explicit approval first.

## Secrets

- The NeoDB token lives only in `.env` (git-ignored, mode 600). Never print, log, commit or paste it; never include it in error messages.
- `.claude/settings.local.json` is personal and git-ignored.
- Biome does not format Markdown (it pads tables); keep `.md` files hand-formatted.

## Commits

- Small, focused commits with imperative English subjects. Run `pnpm check` first.
- Repo: https://github.com/shirodune/neodb-mcp-server (public). Push to `main` only when the maintainer asks.

## Releases

- Bump the version in `package.json` and `server.json` together (a test checks they match).
- Publishing a GitHub Release `vX.Y.Z` runs `release.yml`: it stages the npm package (the maintainer approves it on npmjs.com with 2FA), then publishes `server.json` to the MCP Registry. Create a release only when the maintainer asks.
