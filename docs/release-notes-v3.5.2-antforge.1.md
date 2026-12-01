Rooted in upstream **v3.5.2** (was v3.4.1). Covers upstream v3.5.0, v3.5.1 and v3.5.2 (134 upstream
commits), plus everything that landed on our side after `v3.4.1-antforge.1`.

> `v3.4.1-antforge.1` was tagged but never published as a release. Its notes are in
> `docs/release-notes-v3.4.1-antforge.1.md`. If you are coming from `v3.3.0-antforge.1`, read those first.

---

## Security

### Five upstream security fixes, all unlabelled
Upstream shipped each of these as a merge commit titled only **"Merge commit from fork"**, with an empty
body: no advisory, no label, no release-note entry. All five are carried, and upstream's route tests for
them run in our suite.

| Commit | Fix | Severity for a home deployment |
|---|---|---|
| `8828c519` | **The password change never checked the current password.** The handler compared against `user.password`, which is a `select: false` column and so was always `undefined`. Any session that reached the endpoint could set a new password without knowing the old one. | **High**: a stolen or shared session becomes a permanent account takeover |
| `eeead16f` | `canModifyUser()`: only the owner (user 1) may modify another admin. Users can also no longer raise their own permissions through bulk edit. | High if you have more than one admin, or users with `MANAGE_USERS` |
| `53e77bf3` | `/auth/me` returns an allowlist of `settings` fields instead of the entire `UserSettings` row, which included notification tokens and IDs | Medium |
| `9fda1c62` | Movie and TV details strip user objects from requests and media, and hide issues from users without issue permissions. Email addresses and Plex tokens of *other users* were reachable by anyone who could open a details page. | Medium: any logged-in user could read other users' emails |
| `66d31daf` | The image proxy cache is now size-bounded, with eviction | Low: disk exhaustion via the proxy |

Verified against the merged build: a password change with the wrong current password is rejected with 403
(it returned 200 before), and `requestedBy` on a details page carries no email or token.

### Credentials no longer leak into logs
- **TVDB bearer token** (ours): `server/api/tvdb/index.ts` interpolated `this.token` into an error message,
  so every failed show enrichment wrote a bearer token to `config/logs/` in plaintext (16 occurrences when
  found). The token also carries a TVDB API key. Replaced with a structured log carrying the `tvdbId`.
  **Old logs or backups from before this fix contain the token.**
- **Background cache refresh** (upstream `#3699`): a failed refresh logged the request config, credentials
  included.

---

## Fixed

### Phantom watchlist re-requests: two mechanisms closed
Removing media from Radarr/Sonarr also clears it from every user's Plex watchlist, so the sync does not
immediately request it again. That clearing step could fail silently in three ways, and each one left the
media marked `DELETED`, which the sync treats as eligible to re-request. The result was the arr
downloading it all over again.

1. **Only the first page was searched.** Plex caps the page size at about 120, so on a watchlist longer
   than 100 items the entry was never found. `PlexTvAPI.getAllWatchlistItems()` now paginates for both
   delete paths and the sync job: one implementation instead of three.
2. **A Plex outage looked like an empty watchlist.** `getWatchlist()` swallowed its errors and returned
   `{ items: [] }`, so a 504 from plex.tv meant "not on the watchlist, nothing to remove". It now reports
   `failed: true`, and `getAllWatchlistItems()` throws instead of returning a partial list.
3. **Failures were invisible.** Success was logged at `info` and failure at `debug`, while `LOG_LEVEL`
   defaults to `error`, so both were discarded. Failures now log at `error` and name the consequence. Bulk
   remove fails closed: it keeps the media row and reports a failure rather than deleting a row whose
   watchlist entry is still there.

### Following would have broken on this merge — caught before release
Upstream switched TypeORM from glob-loaded entities to an explicit list (`#3375`). Our `ActorSubscription`
entity was not on it. Nothing fails at build time or in a test without a database: the first query that
touched `User.actorSubscriptions` would have thrown at runtime. Registered, and confirmed against the
production database after deploy.

### Request `updatedAt` never changed on SQLite
The v3.4.1 merge had silently reverted upstream's `@UpdateDateColumn` to `onUpdate: 'CURRENT_TIMESTAMP'`,
which only MySQL honours. Upstream's version is restored, so request timestamps update again.

### Requests (upstream)
- **Concurrent duplicate requests are serialized**: per user (`#3377`), then per title (`#3380`). Two
  identical requests sent at the same instant now produce one 201 and one 409.
- Editing a request no longer steals another request's season (`#3376`), re-requests seasons that are
  already covered (`#3379`), or bypasses the quota (`#3378`)
- Advanced-request permission is enforced on the API, not just in the UI (`#3674`)
- Pending and failed states are enforced on request routes (`#3385`)
- Deleting a request resets orphaned season statuses (`#3279`)
- "Request all seasons" skips seasons with no episodes (`#2698`), and phantom specials no longer block a
  season request (`#3351`)
- Request cards scope download status to the requested seasons (`#3412`)
- Requests sort by creation date, not just id (`#3589`)
- Radarr only starts a search when the movie is actually available (`#3533`)

### Scanners and availability (upstream)
- Orphan candidates are confirmed against the media servers before their request is declined (`#3399`)
- A request is declined when its media resets to UNKNOWN (`#3578`), and abandoned seasons are resolved at
  the end of a run (`#3579`)
- Jellyfin: season and episode items handled in the recently-added scan (`#3551`); episodes filtered by
  the requested season (`#3697`); updated Authorization headers (`#3502`)
- Custom Plex metadata-provider GUID schemes recognised (`#3316`)
- Library reads no longer reset the enabled flags (`#3321`), and renamed libraries keep their settings
  (`#3323`)
- Connection failures are no longer masked as success across media-server sync and login (`#3324`)

### Database and subscribers (upstream)
- Request-status updates and issue-comment lookups stay on the owning save's connection (`#3366`,
  `#3536`), and request completion no longer collides on savepoints (`#3630`). These were sources of
  intermittent `SQLITE_BUSY`-style failures.
- Leftover Overseerr `DELETED` statuses are remapped (`#3510`)

### Override rules (upstream, with our weighting kept)
- Rules now apply to advanced requests (`#2164`), match the requested server (`#3538`) and the default arr
  server by id (`#3428`), and no longer overwrite values an advanced requester set (`#3539`)
- Upstream moved rule matching into `server/lib/overrideRules.ts`. Our ×2 weight for user-targeted rules
  was re-applied there, so a rule naming a specific user still beats a broader one.

### Auth (upstream)
- Intermittent plex.tv PIN 404s are treated as transient (`#3599`)
- `mediaServerType` is set on Plex login for existing users (`#3652`)
- The avatar refreshes on Quick Connect login (`#3504`), and the Quick Connect button is hidden for Emby
  (`#3369`)

### UI (upstream)
- The manage slide-over closes properly, and download polling on details pages is fixed (`#3676`)
- The slide-over backdrop no longer flashes back on close (`#3451`)
- Trending filters survive back navigation (`#3608`); TV title sorting fixed (`#3305`)
- Empty collections are no longer shown as available (`#3431`)
- `hideAvailable`/`hideBlocklisted` no longer filter person results (`#3434`)
- The TV request modal handles a 202 "no seasons" response (`#3573`)

### Other (ours)
- **Override-rule tiles had no React keys** (`OverrideRuleTiles.tsx`). React reconciled by position, so
  editing or deleting a rule could bleed state into the neighbouring tile.
- **DNS cache errors are throttled.** On this host the DNS cache resolver gets `ECONNREFUSED` on every
  lookup, which produced about 4,300 log lines a day (96% of all log volume). The first occurrence is still
  logged in full, then at most one summary per hour with the suppressed count.
- The i18n polyfills left half-merged by v3.4.1 were removed, following upstream. Every browser that runs
  React 19 has shipped `Intl.PluralRules` and `Intl.DisplayNames` for years.
- `deploy.sh` follows upstream's `next.config.ts` → `next.config.mjs` rename and removes the stale `.ts`
  from the destination. Without this, the deploy aborted partway.

---

## New Features

### From upstream
- **Hide already-requested media** in Discover (`#1855`)
- **User search** by username or email (`#2482`)
- **ntfy tags** (`#3350`) and **Gotify poster embeds** (`#3332`)
- **Seerr User-Agent** on outbound requests (`#3395`), so upstream services can identify the client
- **Web push fixes** for multiple devices and shared browsers (`#3142`)
- **Demo mode** (`#3017`). Inert unless `UNSAFE_DO_NOT_USE_DEMO=true`. Kept so it does not conflict on every
  future merge.

### Ours
- **"Delete from Seerr"** replaces "Delete Request" on request cards. It sits next to "Remove from
  Radarr/Sonarr", and the old wording suggested it did more than delete the Seerr row.

---

## Changed

### Default port is 3819, not 5055
5055 is the well-known Overseerr/Jellyseerr/Seerr default. The tray already used 3819, but the code
fallbacks still said 5055, so any start without `PORT` set bound the well-known port. Updated across code,
container config, e2e config, the OpenAPI server URL and the docs.

> This is obscurity, not security. It only defeats someone probing specifically for the Seerr default.

### Dependencies
- **Added:** `lru-cache@11.2.1`, needed by upstream's bounded TMDB cache (`#3367`). `supertest` and
  `@types/supertest` were added as dev dependencies for upstream's route tests. `vite` is now declared
  as a dev dependency (see below).
- **Removed:** `@formatjs/intl-displaynames`, `@formatjs/intl-pluralrules`, `sqlite3`, `@types/adm-zip`
- **Held back deliberately:** better-sqlite3 13, typeorm 1.x, TypeScript 7, Tailwind 4. Each needs its
  own session.

---

## Dependency security

### The 7-day release-age cooldown was not running in this repo
The machine-wide `minimumReleaseAge` lives in pnpm 11's global config. `package.json` pins pnpm 10, which
never reads that file, so `pnpm config get minimumReleaseAge` printed `undefined` and brand-new releases
installed without complaint. It is now set in `pnpm-workspace.yaml`, which pnpm 10.16+ reads. Every
version in this release was resolved with the cooldown active.

### `pnpm audit`: 270 advisories down to 5
On the app's lockfile: **13 critical / 120 high → 1 critical / 0 high.**

| Change | Clears |
|---|---|
| nodemailer 8.0.7 → **10.6.1** | 20 advisories: SMTP and address-parser DoS, recipient injection via comments and groups |
| next 16.3.0 → **16.4.6** | 19 advisories, critical included |
| axios 1.19.0 → **1.21.1** | 12 advisories: HTTP/2 DoS, header injection |
| adm-zip 0.5.17 → **0.6.1** | 8 advisories: SUID bits from untrusted zips, DoS, duplicate-entry confusion. Relevant to Backup & Restore. |
| zod 4.4.3 → **4.6.7**, typeorm 0.3.29 → **0.3.31**, sharp 0.34.5 → **0.35.5**, undici 8.13.1, ip-address 10.7.6 | memory exhaustion, DoS, TLS validation bypass |
| In-range refresh of the whole tree | express internals (proxy-addr IP spoofing, body-parser, path-to-regexp, qs), multer, follow-redirects, brace-expansion, js-yaml, picomatch and others |
| Range-scoped overrides | handlebars (critical, via email-templates), postcss-selector-parser, and email-templates' bundled nodemailer 7. That copy never runs, since we hand it a ready-made transport. |
| `sqlite3` removed | tar (critical), glob, minimatch, `@tootallnate/once`. Only the in-memory test datasource used it, and it now uses better-sqlite3 like everything else. |
| `vite` declared directly | 10 advisories. It was peer-installed by vitest and stuck at 7.3.1. |

**Accepted for now:** cross-spawn (via eslint, dev-only; the only fixed version is inside the cooldown
until about 6 December), glob/minimatch via typeorm and typescript-eslint (the fix is a major; the patterns
are our own config, not user input), esbuild (low, dev server only).

### Upstream's docs site and issue bot removed
`gen-docs/` and `bin/duplicate-detector/` are never built or deployed here, and their five workflows were
already disabled. Their lockfiles accounted for about half of the Dependabot alerts. Same treatment as
Cypress, Helm and devenv. On future merges, resolve modify/delete conflicts in those paths with `git rm`.

---

## Code Improvements

### Second merge, and the merge base held
The merge base for v3.5.2 was exactly `v3.4.1`, so the reset from the previous release held, and this was
an ordinary `git merge v3.5.2`. 261 files changed upstream against 283 of ours: 105 overlapped, and 63
conflicted. `rerere` recorded every resolution.

### Upstream's tests now run unmodified
Upstream writes tests for `node:test`. We run Vitest. Instead of porting them file by file:

- `vitest.config.ts` aliases `node:test` to `server/test/nodeTestCompat.ts`. That shim maps
  `before`/`after` to Vitest hooks and implements the `mock.fn`, `mock.method`, `mock.timers` and
  `restoreAll` subset upstream uses. Anything else throws, rather than silently passing.
- A small Vite plugin runs decorated server files through `tsc`, so `emitDecoratorMetadata` works. esbuild
  cannot emit it, and upstream's entities rely on inferred column types.

**Future merges can take upstream `*.test.ts` files as-is.** That is how the five security fixes are
tested here.

### Notable merge resolutions
- **`MediaRequest.ts`**: took upstream's version for its two-level request lock, then re-applied our
  deltas: the available-movie guard (409 instead of a request), and `PARTIALLY_AVAILABLE` seasons staying
  re-requestable
- **`seerr-api.yml`**: kept ours, plus upstream's `/overrideRule/advancedRequest`. `pnpm audit:spec` passes
  at 231/231.
- **`index.ts`**: kept our `connect-typeorm` store and Express's `req.ip` (no `@supercharge/request-ip`);
  took upstream's error handler, which defers to `next(err)` once headers have been sent
- **`imageproxy.ts`**: kept our MIME allowlist and the `[^\w-]` ETag sanitiser, plus upstream's cache bound
- **`Modal`**: kept our React 19 ref-as-prop version, plus upstream's `TransitionChild` and `appear` fixes
- **Lint**: `no-undef`'s 154 false positives on TypeScript are switched off; 33 real errors reduced to 24,
  the rest triaged in `docs/TODO.md`

The full resolution table is in `docs/Spec-Upstream-v3.5.2-Migration.md`.

---

## Database

Two migrations, applied automatically on start:

```
+ DropPushSubscriptionAuthUnique1786619443939   (upstream #3391)
+ RemapOverseerrDeletedStatus1789257612345      (upstream #3510)
migrations 56 -> 58
PRAGMA integrity_check: ok      foreign_key_check violations: 0
```

Both were run first against a copy of the production database, then applied to the real one.

---

## Verification

- `pnpm build` green
- **335 tests across 33 files** (up from 261/20 at `v3.4.1-antforge.1`), including upstream's route tests
  for the security fixes
- `pnpm audit:spec`: 231/231, no drift between the OpenAPI spec and the route tree
- The merged build ran against a copy of the production database with Radarr, Sonarr and notifications
  removed. Checked: every page; the request modal; the manage slide-over; backup download; the password
  check; data stripped from details pages; concurrent requests (201 + 409); an available-movie request
  (409); request delete resetting the media; and Plex recently-added, watchlist sync and availability sync
  with zero errors.
- After deploy: migrations applied, the API responded across requests, media, users, issues, blocklist,
  jobs and Following, and Radarr/Sonarr were reachable. **A real request went end to end: Seerr → Radarr →
  downloading.**
- Dependency upgrades, before redeploying: an email was sent through the built `PreparedEmail` (nodemailer 10
  + email-templates + pug) to a local SMTP sink and accepted. `backup.test.ts` round-trips through adm-zip
  0.6. `next/image` WebP output was byte-identical between the old and new builds (sharp 0.35). After
  redeploying, all API checks were repeated on live.

## Known issues

- `ActorSubscription.updatedAt` uses `onUpdate`, the same MySQL-only bug `MediaRequest` had, so it never
  updates on SQLite. Cosmetic; the fix is a one-line switch to `@UpdateDateColumn`.
- `/profile` logs React hydration error #418. The merge did not touch that page; probably pre-existing.
- Upstream's versions of four tests we had already rewritten (`plextv`, `watchlistsync`, `request`,
  `imageproxy`) were not ported. Ours still run.
- **Fresh installs:** a migration from 2020 relies on SQLite double-quoted strings, which `better-sqlite3`
  rejects (see `docs/TODO.md`). Not re-verified against v3.5.2. Existing databases are unaffected.
- `HUSKY=0` does not bypass the commit hooks in this repo, because `core.hooksPath` points straight at
  `.husky`.
