# TODO

## Dependencies

- [x] ~~**Replace `react-toast-notifications`**~~ — Done. Replaced with inline `ToastContext` (src/context/ToastContext.tsx). 58 files updated.

- [x] ~~**Switch from `sqlite3` to `better-sqlite3`**~~ — Done. TypeORM type changed to `better-sqlite3` in `server/datasource.ts`.

- [ ] **Enable Turbopack for production builds** — Currently using `--webpack` flag because Turbopack's SSR externalization doesn't resolve transitive deps (SWR → dequal, use-sync-external-store). Wait for a future Next.js release to fix this, then remove `--webpack` from `build:next` script.

- [ ] **Tailwind CSS 3→4** — Complete config rewrite (`tailwind.config.js` → CSS-based config), class name changes, PostCSS plugin changes. Every component potentially affected. Dedicated session.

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
