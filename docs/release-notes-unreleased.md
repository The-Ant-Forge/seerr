# Unreleased

Running list of changes landed **after** `v3.4.1-antforge.1`. At release time, rename this file to
`release-notes-v3.4.1-antforge.2.md` (or the appropriate version) and start a fresh one.

Current `main` is ahead of the `v3.4.1-antforge.1` tag by the commits below. All are deployed to
`D:\Apps\Seerr` except where noted.

---

## Security

### TVDB bearer token was being written to the log
`server/api/tvdb/index.ts` interpolated `this.token` into an error message, so every failed show
enrichment wrote a bearer token to `config/logs/` in plaintext — 16 occurrences in the logs when found.
The JWT payload also carries a TVDB API key, and log files are exactly what gets attached to a support
thread.

Upstream's bug (`22b28244`, still present in v3.4.1), inherited by us. Replaced with a structured log
carrying the `tvdbId`, which is the part that actually helps diagnosis. Swept the rest of the server for
the same pattern — the remaining hits all build auth headers rather than log messages, so this was the
only one.

> **If you have old logs or backups from before this fix, they contain the token.** The deployed logs were
> cleared on 2026-08-05.

---

## Fixed

### Plex watchlist was only searched one page deep when removing media
Removing media from Radarr/Sonarr also clears the item from every user's Plex watchlist, so the sync does
not immediately re-request it. That lookup fetched a single page, and Plex rejects a container size above
~120 — so on a watchlist longer than 100 items the entry was never found and never removed. Because the
same handler then sets media status to `DELETED`, the next sync saw it as eligible and re-requested it,
and Radarr/Sonarr picked it straight back up.

The sync job already paginated (`13a907e9`); the two delete paths in `routes/media.ts` did not.

Adds `PlexTvAPI.getAllWatchlistItems()`, used by the single-item delete, the bulk-remove path, and the
sync job — one implementation instead of three. `routes/discover.ts` and `routes/user/index.ts` still call
`getWatchlist()` directly and should, since they deliberately serve one page at a time to the UI.

⚠️ **Relevant to the open phantom-watchlist-request investigation** — a delete path that silently failed
to clear the watchlist entry is a plausible way for a request to reappear on its own.

### DNS cache errors drowned the log — ~4,300 lines a day
`dns-caching` resolves through `dns.Resolver`, which queries nameservers directly rather than via the OS
resolver, and logs an error on every failed refresh. On this machine c-ares reports its server list as
`["127.0.0.1"]` with nothing listening there, so `resolve4`/`resolve6` return `ECONNREFUSED` for every
host while Windows itself resolves them perfectly well. The stale `fec0::/16` entries on the virtual
adapters are the usual cause.

The upshot: **the DNS cache has never returned a single useful answer**, and the failure produced 31,885
log lines across the retained logs — 96% of the total, burying everything else.

The app cannot fix the machine's resolver, but it should not spam either. The logger handed to
`DnsCacheManager` now throttles repeats: the first occurrence is reported as loudly as before, then at
most one summary per hour carrying the suppressed count. Levels and distinct messages are tracked
separately so a debug flood cannot mask an error.

**Still worth doing on the host:** either clear those stale IPv6 DNS entries so the cache actually works,
or turn off Settings → Network → DNS Caching, since it is currently delivering nothing.

### Image cache cleanup logged a missing directory as an error
Carried in v3.4.1 itself but worth restating: the cleanup job called `readdir` on
`config/cache/images/{tmdb,avatar}`, which had never been created, and logged the `ENOENT` at **error**
level. Now returns silently. On a Plex-only install with `cacheImages` off, those directories may never
exist, which is harmless.

---

## Changed

### Default port is now 3819, not 5055
5055 is Overseerr/Jellyseerr/Seerr's well-known default, so anything scanning for it finds an instance
immediately.

The tray already launched on 3819, but every other reference still said 5055 — including the fallbacks in
`server/index.ts`, `src/utils/urlHelper.ts` and the Discord agent's `applicationUrl`. That mattered: any
start where `PORT` was unset (`pnpm start` by hand, or the tray failing to pass it) silently bound the
well-known port and defeated the point. Changing the defaults closes that rather than relying on the
environment always being right.

Updated across code, container config, e2e config, the OpenAPI server URL and the docs — 23 files.
`CHANGELOG.md` is left alone as historical record.

Also fixes the tray comment, which claimed `param > $env:PORT > 5055 (matches server/index.ts logic)`
while the code below it used 3819.

> This is obscurity, not security — a port scan finds 3819 as easily as 5055. It only defeats someone
> probing specifically for the Seerr default. If the instance is reachable beyond the LAN, the reverse
> proxy, TLS, and `network.csrfProtection` (currently **false**) are what actually matter.

### Fresh installs are known broken — tracked, not yet fixed
Migrating an empty database aborts at `AddLastSeasonChangeMedia1608477467935`, because that 2020 migration
relies on SQLite's double-quoted-string misfeature which `better-sqlite3` rejects. Ours rather than
upstream's — a latent consequence of the `sqlite3` → `better-sqlite3` switch. Existing databases are
unaffected; a fresh install or `deploy.sh --clean` will not come up. See `docs/TODO.md`.

---

## Documentation

- `CLAUDE.md` still instructed future sessions to cherry-pick from upstream "because the histories have
  diverged too far" — the exact practice the v3.4.1 resync abandoned. Replaced with the merge recipe, the
  three gates that must pass (`build`, `test`, `audit:spec`), and the instruction to measure conflict
  surface against `git merge-base` rather than the last release tag.
- `deploy.sh` now removes files that upstream has renamed away. A safe deploy overwrites but never
  deletes, and Next resolves `next.config.js` *before* `next.config.ts`, so a stale config was silently
  winning over the new one.

---

## Verification

- `pnpm build` green
- **273 tests across 22 files** (up from 261/20 at `v3.4.1-antforge.1`)
- `pnpm audit:spec` — 226/226, no drift between the OpenAPI spec and the route tree
- New tests are confirmed *meaningful*, not just green: the watchlist pagination tests were re-run against
  a stubbed single-page implementation and 4 of 6 fail, and the DNS throttle is covered by 6 tests since
  the live path cannot be reproduced inside 24 hours

## Still to do before release

- [ ] Finish manual testing of the v3.4.1 merge (availability sync behaviour especially — see
      `docs/Spec-Upstream-v3.4.1-Migration.md` §8)
- [ ] Port upstream's 8 `node:test` files to Vitest to recover availability-sync coverage
- [ ] Decide on the DNS cache: fix the host resolver or disable the setting
- [ ] Fresh-install migration failure (`docs/TODO.md`)
