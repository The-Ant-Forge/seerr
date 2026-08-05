# Spec — Upstream v3.4.1 Resync (merge)

**Status:** approved, execution in progress
**Date:** 2026-08-05
**Target:** merge `v3.4.1` into `main`, release as `v3.4.1-antforge.1`
**Current base:** `v3.3.0-antforge.1` (upstream `v3.3.0`, 2026-06-02)
**Strategy:** **single merge** of `v3.4.1`. Tiered cherry-pick and full rebase were both considered and rejected — see [§9](#9-alternatives-considered).
**Safety net:** `backup/pre-rebase-main` → `91fde33c`

---

## 1. Why merge

`git merge-base HEAD upstream/develop` is pinned at `ff4ab21a` (2026-03-06) and **cannot advance under a
cherry-pick-only workflow**. That is the actual disease: every upstream release costs more than the last
because the three-way merge always reaches back to March. A merge advances the base permanently and makes
v3.5.0 a routine operation.

### 1.1 Conflict surface — estimate vs actual

The pre-merge estimate was **wrong**, and the reason matters for planning the next resync.

| Metric | Predicted | Actual |
|---|---|---|
| Conflicted files | 53 | **119** |
| Conflict hunks | — | **644** (443 of them `pnpm-lock.yaml`) |

**Why the miss:** the estimate diffed both sides against **`v3.3.0`**, but a three-way merge uses the real
merge base, **`ff4ab21a` (2026-03-06)**. Upstream's `ff4ab21a..v3.4.1` diff is far larger than
`v3.3.0..v3.4.1` because it also contains everything in v3.3.0 — which we had already absorbed as 52
*adapted* cherry-picks. Those adapted picks then conflict against their own upstream originals. The
merge-base rot manifests *inside* the merge, which is precisely what the merge exists to cure.

**Lesson for next time:** always compute the surface against `git merge-base`, never against the last
release tag.

Even so, merge beat rebase: 119 resolutions once, versus 112 commit replays that revisit the same hot
files (`availabilitySync.ts`, `baseScanner.ts`, `auth.ts`) repeatedly plus a force-push of rewritten
history over `origin/main`. And because `rerere.enabled` was on, all 119 resolutions are now recorded and
will replay automatically if this merge ever needs redoing.

---

## 2. Audit of our divergence

164 commits since the merge base:

| Class | Count | Fate under merge |
|---|---|---|
| Adapted cherry-picks of upstream PRs (already in v3.4.1) | 52 | absorbed; may produce trivial both-modified hunks |
| Genuinely ours | 112 | must survive intact |

The 112 by type: 32 `fix`, 25 `docs`, 25 `chore`, 13 `feat`, 9 `refactor`, 3 `test`, 2 `perf`, 1 `style`,
1 `ci`, 1 unconventional.

### 2.1 Our features that must survive

Actor subscriptions (`39189a28`, `69c0c275`, `71501b32`, `239cab0b`), backup & restore + setup wizard
(`4834944b`), Windows tray manager (`aec18db2`), bulk remove (`d207f1a2`), resync button (`397ea07e`),
rating icons on request list (`8e11da63`), clear-logs button (`a80fcf58`), discover date-range presets
(`cd0c44d5`), Radarr/Sonarr delete-files toggle (`d2b46fc5`), auto-remove from Plex watchlist on delete
(`727ea9bc`).

Plus load-bearing hardening that is easy to lose in a bad resolution:

- `032ac2b5` session store — `TypeormStore` must not permanently disconnect on transient errors
- `7aa1cfae` `AsyncLock` in `MediaRequest.request()` — duplicate-request prevention
- `58985006` watchlist duplicate-request prevention under concurrent sync
- `d3685842` / `b0babc04` settings persistence hardening (crash corruption, `mergeSettings`)
- `3f13335e` global crash protection
- `5f1777e0` unique composite index on `media(tmdbId, mediaType)`
- `f1c64a32` / `268cdb7f` aggregated count query, N+1 fixes in Plex/Jellyfin import

### 2.2 The platform gap has closed

Upstream performed its own React 19 / Next 16 migration. Verified:

| Package | Ours | Upstream `develop` |
|---|---|---|
| react / react-dom | `^19.2.7` | `19.2.6` |
| next | `^16.2.9` | `16.2.6` |
| tailwindcss | `3.4.19` | `3.4.19` |
| express | `5.2.1` | `5.2.1` |
| typeorm | `0.3.29` | `0.3.29` |
| typescript | **`6.0.3`** | `5.4.5` |
| sqlite driver | **`better-sqlite3 ^12.11.1`** | `sqlite3 ^5.1.7` |
| mime | **removed** (allowlist) | `^4.1.0` |
| `engines.node` | **`>=24.0.0`** | `^22.19.0` |

Consequence: our five Turbopack/React-19 refactors (`78045cbf`, `abac5783`, `6119c828`, `c03c7298`,
`999de4c1`) are now **redundant**. Under merge they are simply absorbed — no action needed. (Under a
rebase they would have had to be dropped mid-flight, which was a significant argument against rebasing.)

---

## 3. Deliberate divergences — preserve these during resolution

This table is the resolution guide. When a conflict touches any of these, **ours wins**.

| Area | Keep | Reject from upstream |
|---|---|---|
| SQLite driver | `better-sqlite3`, WAL mode | `sqlite3` |
| TypeScript | `6.0.3` | downgrade to `5.4.5` |
| `engines.node` | `>=24.0.0` | `^22.19.0` |
| MIME lookup | `server/utils/mimeTypes.ts` allowlist | `mime` package import |
| Test runner | Vitest 4 (`vitest run`) | `node server/test/index.mts` |
| Upstream `node:test` files | stay deleted (see §5.1) | — |
| Package manager | pnpm, `minimumReleaseAge` cooldown | — |
| Deploy | `deploy.sh` → `D:\Apps\Seerr` | helm charts, devenv/nix |

Also **out of scope entirely** — do not accept upstream churn here: `charts/` (helm), `docs/blog/`,
`.github/workflows/` beyond what already exists, devenv/nix files.

---

## 4. Security fix folded into this merge

Upstream `f4847911` is titled only `"Merge commit from fork"` with an empty body — GitHub's private-fork
security-advisory pattern. No advisory text, no release-note entry. It sanitises two values interpolated
into a cache filename at `server/lib/imageproxy.ts:325`:

```ts
const filename = join(dir, `${maxAge}.${expireAt}.${etag}.${extension}`);
```

`server/lib/imageproxy.ts` **is in the conflict set** (ours 30 / upstream 11). Resolve it deliberately:

| Value | Upstream fix | Our status | Resolution |
|---|---|---|---|
| `extension` | `(mime.getExtension(ct) \|\| '').replace(/[^\w-]/g,'')` | **already safe** — allowlist returns 1 of 12 values or `null`; strictly stronger | **keep ours.** Do not accept the `mime` import. |
| `etag` | `(headers.etag ?? '').replace(/[^\w-]/g,'')` | **vulnerable** — line 285 strips only `"`; `../../../../foo` survives, `join()` normalises it, `writeFile` escapes the cache dir | **take upstream's regex.** |

Severity for our deployment: real, **not remotely exploitable by a Seerr user.** The proxy only talks to
the configured Jellyfin/Emby host (`getHostname()`), gravatar.com, image.tmdb.org, and
artworks.thetvdb.com. An attacker needs header control on one of those, or a MITM position.

**Verify post-merge** that line 285 reads `.replace(/[^\w-]/g, '')` and that `getExtension` still comes
from `@server/utils/mimeTypes`. This is the single most important line in the whole merge.

### 4.1 Related, non-blocking

- `server/routes/avatarproxy.ts:77` has the same weak `.replace(/"/g,'')`, but that value is only compared
  against `user.avatarVersion` and never reaches a path. No security impact.
- `server/routes/avatarproxy.ts:149` — `if (imageData.meta.extension === 'json')` is **dead code in our
  fork**. Our allowlist returns `null` for `application/json`, so `extension` becomes `''`. Introduced by
  our own `mime` removal, not upstream. The primary 404 path still works (Jellyfin 404s → axios throws →
  `set()` returns `null` → gravatar fallback at `imageproxy.ts:173`); this branch only caught servers
  returning HTTP 200 with a JSON error body. Either add `'application/json': 'json'` to `mimeToExt` or
  delete the branch. Do not leave it dead.

---

## 5. Resolution checklist — the 53 overlapping files

Grouped by resolution policy. Churn shown as ours/upstream.

### 5.1 Delete — upstream `node:test` files we dropped in `14efe0d4`

Expect **"deleted by us / modified by them"** conflicts. Resolve with `git rm`.

| File | ours/upstream |
|---|---|
| `server/lib/availabilitySync.test.ts` | 1170 / 1145 |
| `server/routes/auth.test.ts` | 397 / 439 |
| `server/lib/scanners/sonarr/sonarr.test.ts` | 522 / 335 |
| `server/lib/scanners/radarr/radarr.test.ts` | 399 / 261 |
| `server/lib/scanners/jellyfin/jellyfin.test.ts` | 350 / 155 |
| `server/api/servarr/{radarr,sonarr}.test.ts`, `server/routes/issue.test.ts` | upstream-only additions |

Rationale: upstream is still on `node:test` (`"test": "node server/test/index.mts"`); we run Vitest 4.

**Cost, stated plainly:** we forgo upstream's coverage for the availability-sync cluster — precisely the
riskiest code in this merge. The APIs are close (`describe`/`it`/`beforeEach`, `node:assert/strict` works
under Vitest), so porting is mechanical. Tracked as a follow-up in §8.

### 5.2 Ours wins — heavily customised, upstream churn is incidental

| File | ours/upstream | Note |
|---|---|---|
| `server/entity/MediaRequest.ts` | 780 / 34 | AsyncLock, quota bypass |
| `server/lib/availabilitySync.ts` | 672 / 129 | **hardest file** — take upstream's merged-version + demotion logic *into* our rewrite, do not overwrite |
| `server/routes/user/index.ts` | 203 / 7 | |
| `server/routes/media.ts` | 213 / 30 | bulk remove, resync |
| `server/routes/index.ts` | 183 / 56 | actor subscriptions, backup routes |
| `server/utils/customProxyAgent.test.ts` | 141 / 72 | ours is Vitest; upstream's is `node:test` |
| `src/components/{Movie,Tv}Details/index.tsx` | ~100 / ~15 | |
| `server/index.ts` | 81 / 24 | crash protection |
| `server/entity/User.ts` | 67 / 4 | |
| `server/i18n/index.ts`, `server/lib/settings/index.ts` | 62 / ~5 | settings hardening |
| `server/api/tautulli.ts`, `server/lib/notifications/agents/discord.ts` | ~55 / ~8 | |
| `src/pages/_app.tsx` | 51 / 10 | inline toast implementation |
| `src/components/Settings/SonarrModal/index.tsx` | 26 / 0 | no upstream change |

### 5.3 Theirs wins — we barely touched these

| File | ours/upstream |
|---|---|
| `src/components/UserList/PlexImportModal.tsx` | 4 / 98 |
| `src/components/RequestModal/AdvancedRequester/index.tsx` | 3 / 68 |
| `src/components/UserList/index.tsx` | 4 / 57 |
| `src/components/Login/JellyfinLogin.tsx` | 7 / 49 |
| `src/components/ManageSlideOver/index.tsx` | 3 / 35 |
| `src/components/Settings/SettingsMain/index.tsx` | 6 / 22 |
| `server/entity/Media.ts` | 10 / 26 |
| `src/components/RequestModal/{Movie,Tv}RequestModal.tsx` | ~8 / ~6 |

### 5.4 Genuine line-by-line merges — read both sides carefully

| File | ours/upstream | Why |
|---|---|---|
| `server/routes/auth.ts` | 98 / 180 | upstream adds Jellyfin/Emby Quick Connect; ours has Plex XML parsing, login-by-username, no-email crash fix, session destroy |
| `server/lib/scanners/baseScanner.ts` | 59 / 94 | orphan-request declining vs our changes |
| `server/api/jellyfin.ts` | 68 / 73 | |
| `server/routes/user/usersettings.ts` | 78 / 73 | |
| `server/routes/issue.ts` | 49 / 47 | upstream adds `userId` support |
| `server/api/servarr/{sonarr,radarr}.ts` | ~28 / 40 | already-removed-media handling + anime/seriesType vs our delete-files toggle |
| `server/lib/email/index.ts` | 39 / 39 | |
| `src/components/Settings/Notifications/NotificationsDiscord.tsx` | 86 / 36 | our Discord IDs work vs upstream's |
| `src/components/RequestList/RequestItem/index.tsx` | 47 / 20 | our rating icons vs their revalidation |
| `server/lib/imageproxy.ts` | 30 / 11 | **see §4 — security-critical** |

### 5.5 No-ops

`AddIgnoreQuotaToMediaRequest` migrations (sqlite + postgres) are **byte-identical** on both sides —
verified. Trivial resolution. No other migrations upstream in this range, so no migration ordering risk.

---

## 6. Behaviour changes arriving with this merge

Not conflicts, but semantics that shift. Watch these after deploy.

The servarr/availability cluster — `#3148`, `#3191`, `#3224`, `#3209`, `#3288` — changes **when media gets
demoted and when requests get declined or deleted**. Note `#3288` walks back part of `#3191`; a merge
takes the final state of both, which is correct and is another advantage over cherry-picking.

⚠️ **This cluster is adjacent to the open phantom-watchlist-request investigation.** Capture DB state
*before* deploying the merged build, or the behaviour change will confound that diagnosis.

Also arriving: `#3137` disable version check (valuable — `server/api/github.ts:86` polls
`seerr-team/seerr`, so our builds nag about upstream releases forever), `#3203` cross-instance external ID
collisions, `#3190` notification locale fallback, `#2212` Quick Connect, `#3121` Simkl links, `#2614` IPv6
`HOST` literals.

---

## 7. Execution protocol

```bash
git switch -c chore/resync-upstream-v3.4.1
git config rerere.enabled true          # record resolutions; helps if we retry
git merge v3.4.1                        # stable tag, not develop
git status --short                      # triage against §5
```

Resolve in §5 order — deletes first (fast, removes noise), then theirs-wins, then ours-wins, then §5.4
line-by-line. Then:

```bash
pnpm install
pnpm build                              # MUST pass
pnpm test                               # Vitest — MUST pass
git commit                              # HUSKY=0 if non-interactive
```

### Gates

1. **`pnpm build` green before commit.** Non-negotiable per `CLAUDE.md`.
2. **`pnpm test` green.** If a test fails, fix the resolution — do not delete our own tests.
3. **Do not deploy until §8 verification passes.** `D:\Apps\Seerr` is the live instance. `deploy.sh`
   preserves `config/`, but the availability-sync changes can mutate the database.
4. **Do not merge to `main` until deployed and smoke-tested** from the branch.

### Abort

```bash
git merge --abort                       # mid-merge
git reset --hard backup/pre-rebase-main # nuclear
```

---

## 8. Post-merge verification

Manual smoke test — these cover the features most likely to break silently:

- [ ] `server/lib/imageproxy.ts:285` uses `/[^\w-]/g`; `getExtension` still from `@server/utils/mimeTypes` (§4)
- [ ] `package.json`: `better-sqlite3` present, `sqlite3` absent, `mime` absent, node `>=24.0.0`, TS `6.0.3`
- [ ] `pnpm build` and `pnpm test` green
- [ ] Login works — both Plex and Jellyfin, including login-by-username and a Plex account with no email
- [ ] Logout destroys the session and redirects
- [ ] Actor subscriptions page loads; role filter and IMDb rating filter work
- [ ] Backup & restore tab loads; a backup completes
- [ ] Tray app starts the server
- [ ] Requests page: bulk remove, resync, rating icons, "Requested" filter label
- [ ] Discover date-range presets
- [ ] Images and avatars still render (proves the imageproxy resolution)
- [ ] Discord notification with thread ID still fires
- [ ] Settings survive a restart (persistence hardening intact)
- [ ] Migrations run clean against a **copy** of the live DB before touching the real one

### Follow-ups (separate commits, not blockers)

1. Port upstream's 8 `node:test` files to Vitest — reclaims availability-sync coverage (§5.1)
2. Resolve the dead `extension === 'json'` branch (§4.1)
3. Consider disabling the version check now that `#3137` is available (§6)
4. Add unlabelled-advisory detection to the upstream-review routine (§10)

### Release

Tag `v3.4.1-antforge.1`; write `docs/release-notes-v3.4.1-antforge.1.md` matching the existing
`release-notes-v3.3.0-antforge.1.md` format. **Call out the security fix explicitly** — upstream did not.

Optionally follow up with the 6 unreleased `develop` commits (`#3316`, `#3328`, `#3329`, `#3331`, `#3313`,
`#3337`) once v3.4.1 is confirmed stable.

---

## 9. Alternatives considered

**Tiered cherry-pick of ~34 commits.** Initially chosen, then rejected. Lower per-step risk, but leaves
the merge base pinned at March 2026, so v3.5.0 would be worse again. It also forces the
`#3148`→`#3191`→`#3224`→`#3209`→`#3288` cluster to be replayed in exact order with `#3288` partially
reverting `#3191` — a merge just takes the final state.

**Full rebase of all 112 commits onto `v3.4.1`.** Rejected. Replays every commit against a July tree,
resolving the same hot files repeatedly; requires dropping the 5 dead React-19 refactors mid-flight; and
force-pushes rewritten history over `origin/main`. Its one advantage — linear history — is worth little on
a history that is already a cherry-pick patchwork.

**Curated replay of ~20 feature commits onto a fresh `v3.4.1` branch.** Cleanest end state, drops
accumulated cruft, but highest risk of silently losing one of the 32 `fix` commits — several of which
(session store, AsyncLock, settings corruption) were found the hard way in production.

---

## 9a. Outcome (executed 2026-08-05)

Merge commit `b7f153d5`, parents `b9b67fde` (ours) + `69f73a6f` (v3.4.1).
335 files changed, 33999 insertions, 14092 deletions.

**Verification — all green:**

- `pnpm build:server` ✅ · `pnpm build:next` ✅ · `pnpm test` ✅ 261 tests / 20 files
- `imageproxy.ts:286` = `String(...).replace(/[^\w-]/g, '')`; allowlist intact at 275; no `mime` import
- divergences confirmed: `better-sqlite3 ^12.11.1`, no `sqlite3`/`mime`/`react-hot-toast`,
  TypeScript `6.0.3`, node `>=24.0.0`, `vitest run`, `next build --webpack`

**Migration dry-run against a copy of the live DB** (via the compiled `dist/` datasource with
`CONFIG_DIRECTORY` pointed at the copy — the same path `pnpm start` takes):

```
applied 2 migration(s):
  + RecoveryLinkExpirationDateTime1771337037917
  + UpgradeConnectTypeORM1777045861167
PRAGMA integrity_check: ok
foreign_key_check violations: 0
user columns (24)  -> unchanged, nothing dropped
session columns: expiredAt, id, json, destroyedAt  -> destroyedAt added as expected
rows: user 13, media 8074, media_request 11, session 30, actor_subscription 1
```

Note: `better-sqlite3`'s native binding needed `pnpm rebuild better-sqlite3` first — the global
`ignore-scripts` hardening leaves it unbuilt even though it is listed in `onlyBuiltDependencies`.

**Resolution decisions that differed from the plan:**

| File / area | Plan | Actual | Why |
|---|---|---|---|
| notification agents | ours | **theirs** | our `f7bc7d70` helper hardcoded English; upstream has server-side i18n (`#2731`, `#3190`) that we lacked. `notificationStatusHelper` retired as orphaned. |
| `availabilitySync.ts` | ours | **mixed** | ours for the batched `processBatch` orchestration, theirs for `#3224` (4k/std cache key, width-based version detection) |
| `baseScanner.ts` | ours | **theirs** | upstream's `countsTowardsRollup` (`#3148`) also distinguishes "not seen by this scan"; our side was a duplicate `const` declaration |
| `radarr.ts`/`sonarr.ts` remove* | ours | **hybrid** | upstream's `tmdbId` lookup + not-in-library guard (`#3209`) *plus* our `deleteFiles` toggle; callers already passed `tmdbId` |
| `server/routes/imageproxy.ts` | ours | **theirs** | Express 5 gives `*path` as an array; our `'/' + req.params.path` would stringify with commas. Real bug in ours. |
| `server/entity/User.ts` | ours | **hybrid** | our `randomBytes` (no `nanoid`) + upstream's missing `await this.setPassword(...)` |
| toasts | — | **ours + shim** | kept our inline `ToastContext`; added `src/hooks/useToasts.tsx` default-export shim so upstream call sites merge cleanly without `react-hot-toast` |

**Technique that carried the bulk of the work:** conflicts where *both* sides were purely `import`
statements were resolved as a **union**, then `prettier` + `prettier-plugin-organize-imports` deduped and
dropped whatever was unused. That cleared 77 hunks across 50 files automatically and is self-correcting —
`tsc` catches anything the union got wrong. Residual artifacts it could not fix (duplicate `JSX`/`useToasts`
imports, orphan imports of packages we had removed) were swept with one-off scripts and then verified by
the build.

**Still outstanding:**

1. Port upstream's 8 `node:test` files to Vitest — reclaims availability-sync coverage (§5.1)
2. Manual smoke test per §8 before deploying
3. Consider disabling the version check now that `#3137` has landed (§6)
4. `#2977` Plex user-details sync was skipped in `routes/user/index.ts` to preserve our N+1 fix; the
   `refreshedUsers` count was reimplemented on top of our Maps-based path

---

## 10. Standing risk: unlabelled upstream security patches

`f4847911` carried no advisory, no label, and no release-note entry. It was found only by inspecting a
merge commit with an empty body. A fork that samples upstream every two months **will** miss the next one.

Add to the upstream-review routine:

```bash
git log v<last>..upstream/develop --merges --format='%h %s' | grep -i 'from fork'
```

Watch `https://github.com/seerr-team/seerr/security/advisories` directly — the commit trail deliberately
does not describe the vulnerability.
