# Seerr - Project Guide

## What is Seerr?
Media request management application integrating with Jellyfin, Plex, and Emby. Users browse/search content via a web UI, submit requests, and Seerr routes them to Sonarr/Radarr for automated downloading and library management. Supports watchlists, blocklists, issues tracking, granular permissions, and notifications across Discord, Email, Slack, Telegram, and more.

## Architecture
- **Backend**: Node.js + Express 5 + TypeScript 6 (`server/`)
- **Frontend**: Next.js 16 + React 19 + Tailwind CSS 3 (`src/`)
- **Database**: SQLite via better-sqlite3 (default) or PostgreSQL, both through TypeORM
- **API**: REST v1 with OpenAPI spec (`seerr-api.yml`), validated by express-openapi-validator
- **Auth**: Session-based (cookies) + API key (`X-API-Key` header)
- **i18n**: react-intl with 30+ language files in `src/i18n/locale/`

## Key Directories
| Directory | Purpose |
|---|---|
| `server/api/` | External API integrations (Plex, Jellyfin, TMDB, Radarr, Sonarr, etc.) |
| `server/entity/` | TypeORM entities (User, Media, MediaRequest, Issue, etc.) |
| `server/routes/` | Express route handlers — maps to `/api/v1/*` |
| `server/lib/` | Core logic: notifications, permissions, settings, scanners |
| `server/migration/` | DB migrations, separate `sqlite/` and `postgres/` subdirs |
| `server/models/` | Data transform models (Movie, TV, Person) |
| `server/templates/` | Email templates (Pug format) |
| `src/pages/` | Next.js pages and routing |
| `src/components/` | React components |
| `src/hooks/` | Custom React hooks (useUser, useSettings, useLocale, etc.) |
| `src/context/` | React Context providers |
| `src/i18n/` | Internationalization — locale JSON files |
| `tests/e2e/` | Playwright end-to-end tests |

## Code Style
- **TypeScript**: 2-space indent, single quotes, ES5 trailing commas
- **Imports**: Absolute imports via `@server/*` and `@app/*` path aliases — no relative imports
- **Formatting**: Prettier with organize-imports and tailwindcss plugins
- **Linting**: ESLint with @typescript-eslint, jsx-a11y, @next/next rules
- **EditorConfig**: UTF-8, LF line endings, 2-space indent, trim trailing whitespace
- **Commits**: Conventional commits enforced by commitlint; commitizen interactive prompt via husky
- **Pre-commit**: lint-staged runs ESLint + Prettier on staged files

## Prerequisites
- **Node.js** >=22.0.0
- **pnpm** >=10.0.0 (activate via `corepack enable`)
- **Python** (for native module compilation via node-gyp)
- **node-gyp** (for better-sqlite3 native bindings)

## Build & Run
```bash
# Install dependencies
pnpm install

# Development (hot-reload, nodemon watches server/)
pnpm dev                   # http://localhost:3819

# Production build
pnpm build                 # builds Next.js frontend + TypeScript server
pnpm start                 # NODE_ENV=production, runs migrations, serves on :3819

# Individual build steps
pnpm build:next            # Next.js frontend only
pnpm build:server          # TypeScript server only
```

Port is configurable via `$PORT` env var (default 3819).

## Dependencies

**Always use `pnpm`, never `npm`.** `npm` on this machine is shadowed by a shim that blocks
state-changing commands, and it also silently fails some read-only queries — `npm view <pkg> time`
returns nothing, which reads like "no data" rather than "blocked".

```bash
pnpm outdated                      # what newer versions exist
pnpm view <pkg> version            # current latest
pnpm view <pkg> time --json        # publish dates for every version
```

Note `pnpm view <pkg> time.<version>` does **not** work — the dotted form returns empty. Fetch the
whole `time` object with `--json` and pick the version out of it.

### Why `pnpm update` appears to do nothing

Most dependencies here are **pinned exactly** (`"axios": "1.18.0"`), not ranged (`"next": "^16.3.0"`).
`pnpm update` respects the declared range, so it will only move the `^` ones. That is correct
behaviour, not the release-age cooldown, and it is easy to misdiagnose:

```bash
pnpm update <pkg>            # honours the pin -> no change for exact-pinned packages
pnpm update --latest <pkg>   # rewrites the pin to the new version
```

So a package appearing in `pnpm outdated` but not moving after `pnpm update` almost always means it
is pinned, not blocked.

### Release-age cooldown

A 7-day cooldown (`minimumReleaseAge: 10080` minutes) is set in **`pnpm-workspace.yaml`**. Brand-new
versions are withheld until the community has had time to spot malware. This is load-bearing — do not
disable it to get a fresh release. If something is genuinely urgent, say so and justify it rather than
silently overriding.

The machine-wide copy in `%LOCALAPPDATA%\pnpm\config\config.yaml` does **not** apply here: that file
is pnpm 11 config, and `packageManager` pins pnpm 10, which never reads it. Until 2026-12-01 the
cooldown was silently off in this repo. Check it is live with `pnpm config get minimumReleaseAge`
(should print `10080`, not `undefined`).

When the cooldown blocks a security fix, `pnpm install` fails with `ERR_PNPM_NO_MATCHING_VERSION ...
published by <date>`. Wait for it, or justify an exception; do not drop the setting.

### Security overrides

`pnpm.overrides` in `package.json` carries targeted overrides for vulnerable transitive dependencies
whose parent has not caught up (`handlebars`, `postcss-selector-parser`, email-templates' bundled
`nodemailer`, pinned to our own via `$nodemailer`). The others are range-scoped (`pkg@<fixed`) so they
stop applying once the parent moves past them.
`sqlite3: "-"` removes the legacy driver that typeorm resolves as an optional peer — we use
better-sqlite3 everywhere, tests included. Re-check with `pnpm audit` after every upstream merge.

`onlyBuiltDependencies` in `package.json` lists the packages allowed to run install scripts
(`better-sqlite3`, `bcrypt`, `sharp`, `@swc/core`). Native modules sometimes need an explicit
`pnpm rebuild <pkg>` — the global `ignore-scripts` hardening can leave them unbuilt even when listed,
which surfaces as "Could not locate the bindings file" at runtime.

## Deploy (Local)
**Destination:** `D:\Apps\Seerr`

All runtime data lives under `DEST/config/` and is **never touched** by a safe deploy:
- `config/db/db.sqlite3` — SQLite database
- `config/settings.json` — app settings (Plex, Jellyfin, Sonarr, etc.)
- `config/logs/` — log files
- `config/cache/images/` — image proxy cache
- `config/anime-list.xml` — cached anime list

```bash
# Safe push — overwrites build artifacts, preserves config/
bash deploy.sh                     # default dest D:/Apps/Seerr
bash deploy.sh /path/to/dest       # custom destination

# Clean push — wipes destination completely (loses db + settings)
bash deploy.sh --clean             # default dest
bash deploy.sh --clean /path/to    # custom destination
```

Start the deployed instance:
```bash
# Recommended: system tray app (auto-starts server, no console window)
# Double-click D:\Apps\Seerr\Seerr-Tray.vbs

# Or manually:
cd D:/Apps/Seerr
NODE_ENV=production node dist/index.js   # or: pnpm start
```

### System Tray Manager
`D:\Apps\Seerr\Seerr-Tray.vbs` — double-click to launch a tray icon (like Radarr/Sonarr).
- Auto-starts the server on launch
- Right-click: Start / Stop / Open Seerr / Exit
- Double-click tray icon: Open in browser
- No console window (VBS wrapper hides PowerShell)
- Add to `shell:startup` for auto-start on login

## Database
- **ORM**: TypeORM 0.3
- **SQLite**: `config/db/db.sqlite3` via better-sqlite3 driver (WAL mode enabled)
- **PostgreSQL**: configured via env vars (`DB_TYPE`, `DB_HOST`, `DB_PORT`, etc.)
- **Migrations**: separate paths for sqlite and postgres
```bash
pnpm migration:generate    # auto-generate from entity changes
pnpm migration:create      # create empty migration
pnpm migration:run         # apply pending migrations
```

## Testing
- **Unit tests**: Vitest (`pnpm test`)
- **E2E tests**: Playwright (`pnpm test:e2e`)
- **Base URL**: http://localhost:3819
```bash
pnpm test                  # run Vitest unit tests
pnpm test:watch            # run Vitest in watch mode
pnpm test:e2e              # run Playwright E2E tests
pnpm test:e2e:ui           # open Playwright UI
pnpm e2e:prepare           # prepare test database
pnpm e2e:build             # build + prepare
```

## Localization
- **Framework**: react-intl
- **Source strings**: extracted via `pnpm i18n:extract` → `src/i18n/locale/en.json`
- **Usage**: `defineMessages()` in components, `<FormattedMessage>` or `intl.formatMessage()`
- **Languages**: 30+ locales in `src/i18n/locale/`

## API Routes
Base path: `/api/v1` — full spec at `/api-docs`

| Route | Purpose |
|---|---|
| `/auth` | Login, logout, current user |
| `/request` | Media requests |
| `/media` | Media details and management |
| `/movie`, `/tv` | Movie/TV-specific endpoints |
| `/discover` | Trending and discovery |
| `/search` | Search |
| `/issue` | Issue tracking |
| `/settings` | App configuration |
| `/user` | User management |
| `/blocklist` | Blocklist management |
| `/watchlist` | Watchlist management |
| `/person` | Person (actor/crew) details |
| `/service` | Service status and info |
| `/overrideRule` | Override rule management |

## Git & Upstream

### Repository status
This is a **standalone repository** (detached from the GitHub fork of seerr-team/seerr). The `upstream` git remote is retained for merging upstream releases.

### Branch strategy

| Branch | Purpose |
|---|---|
| `main` | Our primary branch — all Seerr work lands here, deploy from here |
| `origin/develop` | Legacy — was the old default, now unused |
| `upstream/develop` | Upstream reference — fetch with `git fetch upstream` |

### Incorporating upstream changes
**We merge upstream release tags. Do not go back to cherry-picking.** PRs are not sent
upstream.

We cherry-picked for a long time, and it rotted: `git merge-base` never advances under
cherry-picking, so each release's three-way merge reached further back than the last and
cost more. By v3.4.1 we were carrying 52 *adapted* copies of upstream commits that then
conflicted against their own originals. The v3.4.1 merge reset the base — keep it that way.

```bash
git fetch upstream --tags
git log --oneline v<current>..upstream/develop      # review what is new
git switch -c chore/resync-upstream-v<next>
git config rerere.enabled true                      # record resolutions
git merge v<next>                                   # a release tag, not develop
pnpm build && pnpm test && pnpm audit:spec          # all three must pass
```

Compute the conflict surface against `git merge-base`, **never** against the last release
tag — measuring against the tag understates it badly.

See `docs/Spec-Upstream-v3.4.1-Migration.md` for the full worked example, including the
resolution decisions and the traps.

**Paths we deleted on purpose.** Upstream keeps editing these, so each merge raises
modify/delete conflicts on them. Keep them deleted — do not resolve in upstream's favour:

```bash
git rm -rq --ignore-unmatch .github charts cypress gen-docs bin/duplicate-detector \
  devenv.nix devenv.yaml devenv.lock cypress.config.ts
```

`.github/` is entirely ours now: only `.github/workflows/ci.yml` (build, test, `audit:spec`,
production `pnpm audit`) and `.github/workflows/release.yml` (Windows x64 zip). After the `git rm`
above, restore them with
`git checkout HEAD -- .github/workflows/ci.yml .github/workflows/release.yml`.

**Actions is on (re-enabled 2026-12-05).** `ci.yml` runs on every push to `main` (public repo: standard runners are free) and can be run by hand; gates still run locally first. `release.yml` builds the win-x64 zip (`seerr-<tag>-win-x64.zip` + `.sha256`, hoisted production `node_modules` inside) on every `v*` tag push and attaches it to the release, creating a DRAFT if none exists. Run it by hand with `gh workflow run release.yml` (no tag = test build, artifact only) or `-f tag=<tag>` to (re)attach to an existing release. The target machine needs Node 22+.

When merging or cherry-picking, watch for:
- Conflicts with our custom features (actor subscriptions, override rules, etc.)
- Dependency version mismatches (we may be ahead or behind upstream)
- Migration conflicts (we have custom migrations that upstream doesn't)
- **`seerr-api.yml` — the worst merge hazard in the repo.** Our custom endpoints are
  documented only in our fork, so resolving that file in upstream's favour silently
  deletes them. `express-openapi-validator` runs with `validateRequests: true`, so an
  undocumented route is rejected with 404/405 before its handler runs: the build
  passes, every test passes, and the UI keeps rendering buttons that do nothing.
  This has happened twice (`286b414b` killed Following, Backup & Restore, Resync and
  Remove All for six weeks). Always run the guard afterwards:

  ```bash
  pnpm build:server && pnpm audit:spec
  ```

  It diffs the spec against the real Express route tree and exits non-zero on any
  gap in either direction.

### Unlabelled upstream security patches
Upstream ships security fixes as merge commits titled only `"Merge commit from fork"`
with an empty body — no advisory, no label, no release-note entry. Check for them
when reviewing upstream:

```bash
git log v<last>..upstream/develop --merges --format='%h %s' | grep -i 'from fork'
```

### Versioning convention

Tags follow the pattern `v{upstream}-antforge.{n}`:

| Tag | Meaning |
|---|---|
| `v3.1.0-antforge.1` | Our 1st release, rooted in upstream v3.1.0 source |
| `v3.1.0-antforge.2` | Our 2nd release, still rooted in v3.1.0 |
| `v3.2.0-antforge.3` | After cherry-picking from upstream v3.2.0 |

The upstream version part reflects which source base we are aligned with. The `antforge.N` counter reflects our own commit cadence on top of it. When we cherry-pick from a new upstream release, bump the upstream part and keep our commit count.

### Remotes
- `origin` → `The-Ant-Forge/seerr` (standalone)
- `upstream` → `seerr-team/seerr` (reference for cherry-picks)

## Working Style

### Keep diffs focused
- One logical change per commit
- Avoid unrelated reformatting

### Planning sessions → write a spec
Whenever we do a planning session (plan mode), always write the finalised specification into `docs/` as a named document. This ensures we have a durable reference if context is lost or the session is interrupted.

### Compile/test locally after changes
1. Make a small, targeted change
2. Run `pnpm build` to verify after each change
3. Only then commit

### Documentation or commentary
Never use real movie or TV show names. Always make up example ones.

### Committing from non-interactive environments
The commitizen `prepare-commit-msg` hook requires a TTY. Use `HUSKY=0` to bypass all hooks when committing from non-interactive environments (e.g. Claude Code).


## Code Review Phases

See [docs/Spec-CodeReview.md](docs/Spec-CodeReview.md) for the full review checklist, process, and deliverable format.