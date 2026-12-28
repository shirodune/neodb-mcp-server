# AGENTS.md

Guidance for AI coding agents (and humans) working on this repository.

## Project

`neodb-mcp-server` — an unofficial MCP server that lets AI assistants manage a user's NeoDB records (books, movies, TV, music, games, podcasts, performances). Not affiliated with NeoDB.

## Spec-driven workflow

- `SPEC.md` is the single source of truth. Read it before any change.
- Order of work: **update SPEC.md → implement → test against the spec**. Behavior that is not in the spec is not implemented; if code and spec disagree, fix one of them in the same change.
- Decisions live in SPEC §4 with status `[OPEN]` / `[DECIDED]` / `[DEFERRED]`; add a line to the SPEC changelog for every spec change.
- KISS: prefer the smallest change that satisfies the spec. No speculative abstractions, options or dependencies.
- Plan in milestones (`M1`, `M2`, …) only (D20).

## Working with the maintainer

- Research before proposing: check official docs, the source and how large, well-maintained projects do it (not small ones), cite what you found, and fact-check it. Give one recommendation, not a survey.
- Clarify through discussion; implement only after the maintainer approves the SPEC change.
- When asking for approval, end with the question in its own paragraph, naming each action and its target.
- Ask first, every time: any write to the maintainer's NeoDB account, a push to `main`, a GitHub Release, and anything else public or hard to undo (DNS, tunnels, apps on NeoDB).
- Claude develops, tests and releases; the maintainer deploys and runs their own instance. Do not offer to deploy it.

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
- The account's default visibility is public: test writes must be private, and `pnpm smoke:write` refuses to run if its test tags already exist.
- Live OAuth checks need a temporary public URL (e.g. a Cloudflare Tunnel): always pass `--config` to `cloudflared`, run the server read-only, and remove the tunnel, its DNS record and the state file afterwards. The maintainer then revokes only the `neodb-mcp-server` entry under Authorized apps on NeoDB, not their personal token.
- Mutation-check new tests: break the code they cover and confirm they fail, then restore it.
- An outside review (e.g. Codex) runs only on a `git archive HEAD` copy, which has no `.env`, in a read-only sandbox.

## Secrets

- The NeoDB token lives only in `.env` (git-ignored, mode 600). Never print, log, commit or paste it; never include it in error messages.
- `.claude/settings.local.json` is personal and git-ignored.
- No personal details in the repo or in requests to outside services: no email, real name or the maintainer's own hostnames; docs use `example.com`.
- Biome does not format Markdown (it pads tables); keep `.md` files hand-formatted.

## Commits

- Small, focused commits with imperative English subjects. Run `pnpm check` first.
- Repo: https://github.com/shirodune/neodb-mcp-server (public). Push development branches without asking; push to `main` only when the maintainer asks.

## Releases

- Bump the version in `package.json` and `server.json` together (a test checks they match).
- To release, push a commit titled `Release X.Y.Z` (the package version) to `main`, with the release notes as its body; only when the maintainer asks. `release.yml` then creates the tag and GitHub Release, stages the npm package (the maintainer approves it on npmjs.com with 2FA, or `npm stage approve <id>`, within 30 minutes), and publishes `server.json` to the MCP Registry (SPEC D34).
- Do not create releases or tags by hand: the `Release` commit is the only path. If a step fails or the approval times out, use "Re-run failed jobs" on the run.
- After a release, verify: npm `latest` is the new version with provenance, the MCP Registry marks it latest, and the package installed from npm passes `pnpm smoke` over stdio and HTTP.
- A breaking change bumps the minor version while below 1.0 (e.g. 0.7.3 → 0.8.0) and is called out in the release notes.

## Cloud sessions (Claude Code on the web)

- Node 22 is the default there: put `/opt/node24/bin` first on `PATH` (e.g. in the environment's setup script). pnpm is preinstalled.
- `pnpm check` needs no network. `neodb.social` is not reachable unless the environment allows it, so live checks (`pnpm smoke`) are for a local machine or a configured environment.
- `cloudflared` and Codex are not available there, and the gh CLI's GraphQL commands (`gh pr`, `gh issue`) are refused; `gh api` works.
- The GitHub proxy refuses tag pushes, GitHub Releases and repository settings (e.g. topics); branch pushes work, so releases go through a `Release X.Y.Z` commit (D34).
