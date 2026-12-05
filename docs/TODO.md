# TODO

Last reviewed against the tree on 2026-08-06, after the upstream v3.4.1 merge.

## Dependencies

- [x] ~~**Replace `react-toast-notifications`**~~ — Done. Replaced with inline `ToastContext`
  (`src/context/ToastContext.tsx`). 58 files updated.

  **Post-v3.4.1 note:** upstream solved the same problem differently, moving to
  `react-hot-toast` behind `import useToasts from '@app/hooks/useToasts'`. We kept our
  implementation (no new dependency) and added a default-export shim at
  `src/hooks/useToasts.tsx` so upstream call sites merge cleanly. Both import styles now
  resolve to our context. Don't "tidy up" the shim — it is what stops every upstream
  toast change from conflicting.

- [x] ~~**Switch from `sqlite3` to `better-sqlite3`**~~ — Done. TypeORM type changed to
  `better-sqlite3` in `server/datasource.ts`.

  **Decision (2026-08-06): keeping `better-sqlite3`.** It is the newer, better-maintained
  and more reliable driver — synchronous API, no callback layer, actively released
  (upstream is still on `sqlite3 ^5.1.7`). This is a deliberate divergence we intend to
  keep, not drift to be reconciled at the next merge.

  ⚠️ **It does have one known consequence:** it broke fresh installs, because
  `better-sqlite3` is compiled with `SQLITE_DQS=0` and correctly rejects a double-quoted
  string literal that older migrations rely on. That is arguably `better-sqlite3` being
  *right* and the 2020 migration being wrong. Fix the migrations, not the driver — see
  [Database](#database). Existing databases are unaffected.

- [ ] **Tailwind CSS 3→4** — Complete config rewrite (`tailwind.config.js` → CSS-based
  config), class name changes, PostCSS plugin changes. Every component potentially
  affected. Dedicated session.

  Still current: we and upstream are both on `tailwindcss 3.4.19`, so this is not a
  divergence — it is a shared upgrade neither side has done.

## Build

- [ ] **Decide whether to drop `--webpack` now that Turbopack works** — *was* "Enable
  Turbopack for production builds", blocked on Turbopack's SSR externalization failing to
  resolve transitive deps (SWR → `dequal`, `use-sync-external-store`). That is why
  `999de4c1` reverted `build:next` to `next build --webpack`.

  **Retested on 2026-08-06 against Next 16.2.9 and it now works.** A plain `next build`
  (Turbopack) completed, and — more importantly, since the original failure was at
  *runtime* rather than build time — the resulting app served every page correctly:

  ```
  /login 200 (40 inline <svg>)   /setup 200
  / 200      /requests 200       /following 200   /settings/backup 200
  zero SSR errors in the log
  ```

  Authenticated pages were included deliberately, because that is where SWR is exercised
  hardest.

  Not switched, because this needs a judgement call rather than a green run:

  1. One successful build does not prove every code path is fixed; the original bug was a
     subtle module-resolution failure, not a hard error.
  2. `use-sync-external-store` is a direct dependency only because `c03c7298` added it as
     a Turbopack workaround. It may be *why* the build now succeeds, so removing it and
     switching at the same time would confound the result.
  3. The v3.4.1 merge brought upstream's `turbopack` SVGR rule into `next.config.ts`
     alongside our `webpack` one, so both loaders are now configured. Keep both whichever
     way this goes — `next dev` uses the Turbopack rule.

  If we do switch, verify by *running* the build, not just building it. A Turbopack build
  that compiles but externalizes a transitive dep will fail only on first render, which is
  exactly how it slipped through before.

## Internationalization

- [ ] **30+ locales still show the pre-2026-08-05 wording for the delete buttons** —
  `components.RequestList.RequestItem.deleterequest`, `components.RequestCard.deleterequest`
  and `components.RequestBlock.delete` changed from "Delete Request" to "Delete from Seerr".
  The message *keys* are unchanged, so every non-English locale keeps its translation of the
  old phrasing (French "Supprimer la demande", German "Anfrage löschen", and so on).

  Normal consequence of editing a `defineMessages` default, and harmless if you only use
  English. Resolves itself when Weblate next syncs, or by editing
  `src/i18n/locale/<lang>.json` directly for the languages you care about.

  Related: the change had to be applied to `src/i18n/locale/en.json` **by hand** because
  `pnpm i18n:extract` does not run — see [Tooling](#tooling).

## Lint

`pnpm lint` reported **187 errors** before 2026-08-06. 154 of those were a single
misconfigured rule (`no-undef` on TypeScript — fixed in `29d38f70`), and 9 more were real
and fixed the same day. **24 errors remain**, all from `eslint-plugin-react-hooks` v7,
which ships the React Compiler's static analysis. Triaged below in priority order.

Note our CI cannot catch these: every job in `.github/workflows/ci.yml` is `if: false`.
Upstream's CI *does* gate on `pnpm lint`, and they run the same
`eslint-plugin-react-hooks@7.1.1` — but on ESLint 9 with their own config, so their
results will not match ours.

- [ ] **`react-hooks/set-state-in-render` (1)** — `NotificationTypeSelector/index.tsx:366`.
  *"Calling setState from useMemo may trigger an infinite loop."* **Highest priority of the
  remainder** — this is a correctness bug, not a style complaint. A `useMemo` that sets
  state re-triggers itself; it survives today only because something else stabilises the
  dependency.

- [ ] **`react-hooks/static-components` (5)** — `UserList/index.tsx:713,721,729,737,745`.
  Components declared *during* render get a new identity each pass, so React unmounts and
  remounts them and **their state resets**. Real bug. Lift the declarations out of the
  component body. Note this file was resolved to upstream's side during the v3.4.1 merge
  for `#3311`, so the offending code is theirs.

- [ ] **`react-hooks/refs` (11)** — `Layout/PullToRefresh/index.tsx:98,119` (10 of the 11,
  reported once per violating expression) and `Slider/index.tsx:59`. Refs read during
  render. Genuinely wrong under concurrent rendering, though usually benign in practice —
  which is why it has gone unnoticed.

- [ ] **`react-hooks/immutability` (4)** — `BlocklistedTagsSelector/index.tsx:255`,
  `Settings/SettingsJobsCache/index.tsx:209,216`, `Settings/SettingsMetadata.tsx:318`.
  *"`handleSubmit` is accessed before it is declared."* Almost certainly Formik render-prop
  closures capturing a `const` declared later. Needs reading case by case; may be a false
  positive where the access only happens after mount.

- [ ] **`react-hooks/use-memo` (1)** — `Slider/index.tsx:59`. Wants an inline function
  expression as the first argument. Cosmetic, but sits on the same line as one of the `refs`
  errors, so fix them together.

- [ ] **`react-hooks/preserve-manual-memoization` (2)** —
  `RequestModal/CollectionRequestModal.tsx:186`, `RequestModal/MovieRequestModal.tsx:79`.
  *"React Compiler has skipped optimizing this component."* **Not a bug** — a missed
  optimisation. Lowest priority; only worth touching if we ever enable the compiler.

Also outstanding: **119 warnings**, dominated by `@typescript-eslint/no-explicit-any` (54),
`react-hooks/set-state-in-effect` (35) and `react-hooks/purity` (16). Left as warnings
deliberately — worth a sweep eventually, not worth blocking on.

## Won't fix

- [x] ~~**DNS cache logs a resolution failure for every refresh**~~ — **Decided
  2026-08-06: not ours to fix.**

  `dns-caching` resolves through `dns.Resolver`, which queries nameservers directly rather
  than via the OS resolver. On this host c-ares reports its server list as `["127.0.0.1"]`
  with nothing answering, so every refresh fails while Windows itself resolves fine. The
  cache has therefore never returned a useful answer, and it produced ~4,300 log lines a
  day.

  This is a host DNS configuration problem plus upstream's choice of resolution library —
  neither is Seerr's to correct, and the app works fine because normal HTTP requests go
  through `dns.lookup()` (the OS path), not the cache.

  **Mitigated rather than fixed:** the logger handed to `DnsCacheManager` now throttles
  repeats to one line plus an hourly summary, so it no longer buries everything else. If
  the noise ever returns or matters, turn off Settings → Network → DNS Caching — it is
  delivering nothing on this machine either way.

## CI and releases

GitHub Actions is **on** (re-enabled 2026-12-05). `ci.yml` is manual-only (`workflow_dispatch`);
`release.yml` builds the Windows x64 zip on `v*` tag push. Every gate still runs locally before a commit.

- [x] ~~**Release workflow**~~ — Done: `.github/workflows/release.yml`. Tag push (or `gh workflow run release.yml -f tag=<tag>`) builds, tests, stages the `deploy.sh` payload with hoisted production `node_modules` (win32-x64 natives included, so the zip is runnable with Node 22+), and attaches zip + sha256 to the release (DRAFT created from `docs/release-notes-<tag>.md` or generated notes if absent). `ci.yml` stays manual. Original plan, for reference: — a `workflow_dispatch` (or tag-push) workflow that builds a release
  for us instead of doing it by hand:
  - `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm test`, `pnpm audit:spec`
  - packages what `deploy.sh` copies (`dist/`, `.next/`, `public/`, `package.json`,
    `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `seerr-api.yml`, `next.config.mjs`, the tray
    scripts, `bin/prepare.mjs`) into a zip — no `node_modules`, native modules are built on the
    target
  - creates the GitHub release from `docs/release-notes-v<tag>.md`
  - needs Actions re-enabled; decide whether `ci.yml` goes back on with it or stays manual
- [ ] **`tar` advisories (21, dev-only)** — reached only through `node-gyp` (devDependency, used to
  build better-sqlite3), which pins `tar@^7` even at its latest (13.1.0). Every fix is in `tar@8`, and
  an override to `^8.0.2` was tried on 2026-12-05: node-gyp's header download then crashes
  (`TypeError: extract needs input or file`), so native rebuilds break. Never shipped — `pnpm audit --prod`
  doesn't see it. Wait for a node-gyp release on tar 8 (or a 7.x backport), then drop this item.
- [ ] **Bump `cross-spawn`** (on or after 2026-12-06, when 7.1.2 clears the 7-day cooldown):
  `pnpm update cross-spawn`, then `pnpm audit --prod --audit-level=high` should pass. It is
  the only thing keeping the `dependency-audit` CI job red.

## Tooling

- [ ] **`ts-node` scripts fail to resolve `@types/node`** — `pnpm i18n:extract` and
  `pnpm migration:run` both abort with TS2591 (`Cannot find name 'process'` /
  `'require'`) and TS7006, despite `@types/node` being installed and
  `pnpm build:server` compiling the same files cleanly via `tsc`.

  Consequences: locale files cannot be regenerated (`src/i18n/locale/en.json` has to
  be hand-edited when a `defineMessages` default changes), and migrations can only be
  run through the compiled `dist/` datasource rather than the documented script. Both
  are worked around today, neither is fixed.

  Likely the `types`/`typeRoots` resolution in `server/tsconfig.json` versus what
  ts-node passes, or ts-node 10.9's handling of pnpm's symlinked store. Worth trying
  `tsx` as a drop-in replacement before debugging ts-node's resolver — upstream still
  uses ts-node, so switching is a divergence, but the scripts are ours to run.

  For migrations, the working alternative is a small runner against
  `dist/datasource.js` with `CONFIG_DIRECTORY` pointed at a copy of the database —
  that is the exact path `pnpm start` takes, so it is arguably a better dry-run than
  the ts-node script ever was.

## Database

- [ ] **Fresh installs fail: old migrations rely on SQLite's double-quoted-string
  misfeature** — Migrating an empty database aborts at
  `AddLastSeasonChangeMedia1608477467935` with:

  ```
  no such column: "lastSeasonChange" - should this be a string literal in single-quotes?
  ```

  **Root cause.** That 2020 TypeORM-generated migration creates `temporary_media`
  *with* the new column and then copies across with
  `INSERT INTO "temporary_media"(..., "lastSeasonChange") SELECT ..., "lastSeasonChange" FROM "media"`
  — selecting the very column it is adding, which does not exist on `media` yet.

  SQLite has a [documented misfeature](https://www.sqlite.org/quirks.html#dblquote)
  where a double-quoted token that is not a valid identifier is silently treated as a
  string literal. Under the old `sqlite3` package that `SELECT` therefore returned the
  string `'lastSeasonChange'` for every row and the migration "worked". `better-sqlite3`
  is compiled with `SQLITE_DQS=0` and rejects it. Confirmed empirically:

  ```js
  new Database(':memory:').prepare('SELECT "nope" FROM t')  // throws under better-sqlite3
  ```

  **So this is ours, not upstream's** — a latent consequence of the `sqlite3` →
  `better-sqlite3` switch. Upstream fresh installs still work because `sqlite3`
  tolerates the quirk.

  **Impact.** Existing databases are unaffected — they are long past this migration,
  which is why it went unnoticed. But a genuinely fresh install, or
  `bash deploy.sh --clean`, will not come up. Found 2026-08-05 while standing up a
  throwaway instance for the OpenAPI audit.

  **Options, roughly in order of preference:**
  1. Fix the offending migrations to use single quotes / omit the not-yet-existing
     column from the `SELECT`. Correct, but rewrites historical migrations — needs
     care that already-migrated databases are untouched (they never re-run these).
  2. Squash the pre-3.0 migration chain into a single baseline schema for fresh
     installs, keeping the old chain only for upgrades.
  3. Audit for other `"`-quoted string literals across `server/migration/sqlite/`
     first — this is unlikely to be the only one, so fix the class, not the instance.

  Worth confirming how upstream provisions a fresh DB before choosing, and note
  `synchronize` is `false` for real SQLite (`server/datasource.ts`) with `:memory:`
  the only config that uses `synchronize: true`, so there is no bootstrap path that
  bypasses migrations.
