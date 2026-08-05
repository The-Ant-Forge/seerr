## Security

### Unpatched path traversal in the image cache — now fixed
Upstream shipped commit `f4847911` titled only **"Merge commit from fork"** with an empty body — GitHub's
private-fork advisory pattern. No advisory text, no label, no release-note entry. It sanitises two values
that get interpolated into an image-cache filename.

We were exposed on one of the two halves. `server/lib/imageproxy.ts` stripped only quotes from the remote
`ETag`, so an ETag containing `../../../../foo` survived, `join()` normalised the traversal, and the
fetched bytes were written **outside the cache directory**. Now stripped with `[^\w-]`.

The other half needed nothing: upstream sanitises `mime.getExtension()` output with a regex, whereas our
`server/utils/mimeTypes.ts` resolves against a fixed 12-entry allowlist — strictly stronger. The `mime`
dependency stays out.

**Severity for a home deployment: real, but not remotely exploitable by a Seerr user.** The proxy only
ever talks to four hosts — your configured Jellyfin/Emby, gravatar.com, image.tmdb.org and
artworks.thetvdb.com. An attacker needs response-header control on one of those, or a MITM position.

> Worth knowing for the future: this was found only by inspecting a merge commit with an empty body.
> A fork that samples upstream every couple of months **will** miss the next one. See
> `docs/Spec-Upstream-v3.4.1-Migration.md` §10 for the detection recipe.

---

## Fixed — four of our own features had been dead in production since 21 June

`286b414b` (our manual adaptation of upstream's `#2026` quota bypass) resolved `seerr-api.yml` against
upstream's copy and, in doing so, deleted **every path block for our own features** — 74 insertions
against 326 deletions. Because `express-openapi-validator` runs with `validateRequests: true`, any path
missing from the spec is rejected before it reaches a route handler:

| Feature | Endpoint | Was | Now |
|---|---|---|---|
| Following (actor subscriptions) | `GET /actorSubscription` | 404 | ✅ |
| Backup & Restore | `GET /settings/backup` | 404 | ✅ |
| Resync button | `POST /request/resync` | 405 | ✅ |
| Remove All (bulk remove) | `POST /media/bulk-remove` | 405 | ✅ |

The UI kept rendering all the buttons, so nothing looked wrong until something was clicked. The Following
page simply showed an empty list. Confirmed pre-existing rather than caused by this merge — the previously
deployed build returns the same 404s.

All eight path blocks and the `ActorSubscription` schema were restored verbatim from `286b414b^` and
spliced into the current spec, so upstream's v3.4.1 additions are preserved. Paths 163 → 171, schemas
66 → 67.

**Lesson recorded:** `seerr-api.yml` is a merge hazard. Our custom paths exist only in our fork, so taking
upstream's version of that file silently disables our features without failing the build or a single test.

### A full audit of the spec found four more gaps
Rather than trust that the eight restored paths were the only casualties, the spec was diffed against the
routes Express **actually registers** — 226 registered against 222 documented:

| Route | Was | Impact |
|---|---|---|
| `DELETE /settings/logs` | 405 | **Clear-logs button was dead** (`a80fcf58`) |
| `GET /` | 404 | API root; no UI caller |
| `POST /blacklist/collection/{id}` | 404 | legacy deprecation alias |
| `DELETE /blacklist/collection/{id}` | 404 | legacy deprecation alias |

`DELETE /settings/logs` is the notable one — `SettingsLogs/index.tsx:289` calls it, and only the `GET` on
that path was documented, so the validator answered *"DELETE method not allowed"*. The `/blacklist`
deprecation shim covered the root and `{tmdbId}` but not `collection/{id}`, so API clients still on the old
path got a 404 where `/blocklist/collection/{id}` worked fine.

All four are now documented, with the aliases marked `deprecated: true` to match the existing `/blacklist`
entries. Spec and route tree now agree exactly: **226 / 226, zero gaps in either direction.**

### `pnpm audit:spec` — so it cannot rot again
New guard at `bin/audit-api-spec.mjs`:

```bash
pnpm build:server && pnpm audit:spec
```

It instruments `express.Router` before loading the compiled route tree, composes the real mount prefixes,
and diffs both directions — undocumented routes *and* documented-but-unrouted operations — exiting
non-zero on either. Confirmed it fails as intended by deleting a path and watching it name exactly that
route.

Deliberately a script rather than a Vitest test: the route tree pulls in TypeORM entities that need
`emitDecoratorMetadata`, which esbuild cannot emit, so a unit test would have meant adding `unplugin-swc`
and reworking the global Vitest config. The script runs against `dist/`, where `tsc` has already emitted
the metadata. `CLAUDE.md` now lists it as a required step after any cherry-pick or merge touching
`seerr-api.yml`.

### Login page was an infinite redirect
Upstream renamed `next.config.js` → `next.config.ts` and replaced the `webpack()` SVGR rule with a
**Turbopack-only** one. We build with `next build --webpack` (`999de4c1` — Turbopack SSR externalizes
transitive deps), so no SVGR loader ran at all: `import PlexLogo from './plex.svg'` resolved to Next's
static-image *object* instead of a component, and every `<Logo />` threw
`Element type is invalid ... got: object`.

That took out the whole login page. The SSR exception made Next render `_error`, whose pathname `/_error`
does not match the `/(login|setup|resetpassword)/` guard in `_app.tsx`, so the unauthenticated redirect
fired again — `/login` redirecting to itself forever, `ERR_TOO_MANY_REDIRECTS` in the browser.

Neither `pnpm build` nor 261 passing tests caught this. Only requesting the page did.

### Avatar 404 fallback restored
Our MIME allowlist returned `null` for `application/json`, making the
`imageData.meta.extension === 'json'` check in `avatarproxy.ts` dead code. That branch catches media
servers which answer a missing user image with HTTP 200 and a JSON error body instead of a 404. Added
`application/json` to the allowlist; `json` is path-safe, so the filename sanitising is unaffected.

### Deploy script followed the renames
`deploy.sh` still copied `next.config.js` and `bin/prepare.js`; with `set -euo pipefail` the first missing
file aborts the deploy. It now also **removes** the renamed-away copies from the destination — a safe
deploy overwrites but never deletes, and Next resolves `next.config.js` *before* `next.config.ts`, so a
stale June config was silently winning over the new one.

---

## New Features (from upstream v3.4.0 / v3.4.1)

### Notifications
- **Server-side i18n for every notification agent** (`#2731`, `#3190`) — notification bodies are now
  localised, with a fallback to the server locale when a user's language is "Default". Replaces our own
  `notificationStatusHelper`, which had hardcoded English and was quietly a regression against upstream.
- **Use Notification Recipient Locale** toggle for Discord

### Auth
- **Jellyfin/Emby Quick Connect** (`#2212`) — sign in by approving a code in your media server

### Requests & Availability
- **Orphaned requests are declined when media is removed from Radarr/Sonarr** (`#3191`)
- **Requests are no longer deleted when removing media from an arr** (`#3288`, corrects `#3191`)
- **Already-removed media handled gracefully in Radarr/Sonarr delete** (`#3209`)
- **False removals prevented for merged-version Plex items** (`#3224`) — 4k/std cache separation and
  width-based version detection
- **Availability-sync demotion and orphan season rollup edge cases** (`#3148`)
- **Cross-instance external ID collisions prevented** (`#3203`)
- **Sonarr series type / anime root folder decoupled** (`#3328`, `#3329`)

### UI & Discover
- **Version check can be disabled** (`#3137`) — valuable for a fork, since `server/api/github.ts` polls
  `seerr-team/seerr` and would otherwise nag about upstream releases forever
- **Recent Requests slider uses added-sort** (`#3202`)
- **Request list revalidates after approve/decline**, with a spinner on the button (`#3283`)
- **Air-date badge anchors to UTC midnight** (`#3273`)
- **Simkl external link** (`#3121`)
- **Plex user details sync in the import modal** (`#2977`)
- **IPv6 address literals supported in `HOST`** (`#2614`)

---

## Code Improvements

### Source Base
This release is rooted in upstream **v3.4.1** (was v3.3.0), and for the first time it was reached by a
**merge rather than cherry-picks**.

The merge base had been pinned at `ff4ab21a` (2026-03-06) ever since we switched to a cherry-pick-only
workflow, which meant every upstream release cost more than the last. It has now advanced to v3.4.1, so
v3.5.0 becomes an ordinary `git merge` instead of commit-by-commit archaeology.

Of our 164 commits since the old merge base, **52 were adapted cherry-picks already present in v3.4.1**
and 112 were genuinely ours. The merge produced **119 conflicted files / 644 hunks** (443 of them in
`pnpm-lock.yaml`, regenerated). `rerere` recorded every resolution.

A pleasant surprise: upstream had independently completed its own React 19 / Next 16 migration, so our
five Turbopack/React-19 refactors were simply absorbed. Remaining deliberate divergences are just
`better-sqlite3`, TypeScript 6, node `>=24`, Vitest, the webpack build, and the MIME allowlist.

### Notable merge resolutions
- **`availabilitySync.ts`** — mixed: our batched `processBatch` orchestration kept, upstream's `#3224`
  merged-version Plex fix taken
- **`baseScanner.ts`** — upstream's `countsTowardsRollup` replaces our UNKNOWN-filter heuristic; it also
  distinguishes "season not seen by this scan" from "season is UNKNOWN"
- **`radarr.ts` / `sonarr.ts`** — hybrid: upstream's `tmdbId` lookup and not-in-library guard, plus our
  `deleteFiles` toggle. Our callers already passed `tmdbId`.
- **`server/routes/imageproxy.ts`** — upstream's version taken; Express 5 hands `*path` back as an
  **array**, so our `'/' + req.params.path` would have stringified with commas. A real bug in ours.
- **`User.generatePassword()`** — our `randomBytes` (no `nanoid` dependency) plus upstream's missing
  `await` on the bcrypt hash
- **Toasts** — kept our inline `ToastContext` over upstream's `react-hot-toast`, with a default-export
  shim at `src/hooks/useToasts.tsx` so upstream call sites merge cleanly

### New dependencies
Only two, both required by upstream code we kept: `@formatjs/intl` (server-side i18n) and `ip-address`
(IPv6 `HOST` literals).

### Dropped as out of scope
Helm charts, devenv/nix, upstream CI workflows, and the upstream `node:test` harness (we run Vitest 4).

---

## Database

Two migrations arrive with timestamps **earlier** than migrations the database had already run, so TypeORM
applies them out of order. Both were verified against a copy of the production database before deploying,
then confirmed on the real one:

```
applied 2 migration(s):
  + RecoveryLinkExpirationDateTime1771337037917
  + UpgradeConnectTypeORM1777045861167
migrations 54 -> 56
PRAGMA integrity_check: ok      foreign_key_check violations: 0
user columns: 24 (unchanged — the table rebuild names exactly the columns present)
session columns: expiredAt, id, json, destroyedAt  (destroyedAt added)
```

`UpgradeConnectTypeORM` pairs with upstream's `@DeleteDateColumn` on the `Session` entity — the two must
ship together, and do.

---

## Verification

- `pnpm build` green; **261 tests pass across 20 files**
- Migrations dry-run against a copy of the production DB, then confirmed on the live one
- Full deploy dry-run to a scratch destination, including `pnpm install --prod` and native rebuild, to
  confirm a production-only install boots (`next.config.ts` loads without `jiti` — Next 16 bundles its own
  TypeScript config loader)
- Live smoke test: login, Discover, Requests (rating icons, Resync, Remove All, Remove from Sonarr/Radarr),
  Following (actor subscription with all filter badges), Backup & Restore producing a valid 609 KB zip
  containing `db.sqlite3` and `settings.json`

## Known issues

- Upstream's 8 `node:test` files remain deleted, so this release carries **less** availability-sync test
  coverage than upstream despite taking their availability-sync behaviour changes. Porting them to Vitest
  is the highest-value follow-up.
- `#2977` Plex user-details sync was skipped in `server/routes/user/index.ts` to preserve our N+1 fix; its
  `refreshedUsers` count was reimplemented on our Maps-based path.
- A stale `media` row pointing at a deleted TMDB title (`tmdbId 1732883`) makes `/api/v1/movie/1732883`
  return 500. Pre-existing; the UI degrades correctly to a "Movie Not Found / Clear Data" card.
- `seerr-api.yml` may contain other silently-dropped custom paths from earlier cherry-picks. A systematic
  diff of the spec against the registered route tree is worth doing.
