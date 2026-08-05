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

  ⚠️ **Has a known consequence:** it broke fresh installs, because `better-sqlite3` is
  compiled with `SQLITE_DQS=0` and rejects a double-quoted string literal that older
  migrations rely on. See [Database](#database) below. Existing databases are unaffected.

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
