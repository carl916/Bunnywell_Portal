# Works staging release — 9 December 2026

## Scope and source

Implemented the percentage-based Works brief in `Forum-House-Codex-Pack-v3`, starting from the freshly fetched staging commit `7dc8369026c524211bedbaddae4e25941e6abf78`. Work is isolated on `codex/works-percentage-staging` and integrated into the active `/workspace` shell.

The release authorises staging implementation, validation and deployment. Benchmark's final catalogue and historical reconciliation are pending. No old workbook, prototype task list or screenshot has been accepted as real Forum House task data. The packet used in tests is explicitly synthetic and cannot pass the business-import path.

## Local validation

| Check | Result |
| --- | --- |
| Works server, database, model, importer and HTTP-boundary checks | 31 passed, 0 failed |
| Focused Playwright browser checks | 11 passed, 0 failed |
| Phone/tablet/desktop sizes | 320, 390, 834 and 1440 pixels; no horizontal overflow; progress controls at least 44 pixels high |
| Final repository Node suite | 748 tests: 739 passed, 9 failed |
| Untouched starting-branch Node suite | 717 tests: 708 passed, the same 9 failed |
| TypeScript and scoped ESLint | Passed |
| Optimised local release build | Passed using `npm run build -- --webpack` |
| System guide | Markdown updated and PDF regenerated using `npm run docs:pdf` |

The nine unchanged baseline failures concern existing sales/conveyancer responsibility wording and global building-context assertions. They are recorded rather than silently represented as a passing repository suite. There are no additional regression failures.

The execution environment cannot fetch the normal external font resources reliably. Local browser/build checks use the existing Next-bundled Geist font fixture. The standard Turbopack build with that local fixture failed at font resolution; the webpack build compiled, typechecked and generated all routes successfully. No font mock or bundler override is committed to the application or hosting configuration. The hosted build must be verified separately.

The focused browser checks exercise real components inside `ConnectedWorkspace`, with explicitly isolated synthetic auth/API interception. They are separate from database validation and the deployed authenticated smoke. See [UI validation](UI-VALIDATION.md) and [responsive captures](evidence/).

The importer tests execute the actual additive migrations against isolated PostgreSQL-compatible PGlite databases. They cover exact bytes and checksums, CSV/XLSX adapters, immutable identities, mapping ambiguity, source dates, unknown legacy progress, binary-only history, access boundaries, stale plans, exact retries, reviewed corrections, history-only backfill and safe reversal. A forced mid-transaction failure proves that no task, event, receipt, source record, coverage or historical evidence is partially committed, and that the same reviewed plan can then retry safely.

## Staging migrations and permissions

Reverified the existing staging runtime configuration, Supabase project and Vercel project before remote changes. Applied only these two additive migrations to `vxkpvdtrldwwqiddoyof`:

1. `20261209113020_works_percentage_core.sql`
2. `20261209113029_works_import_pipeline.sql`

Migration filenames match the applied Supabase migration history. No historical migration backlog was replayed. No production database migration or release was performed.

All eleven new tables have RLS enabled and deny direct authenticated SELECT. The daily snapshot and mutation functions are authenticated-only and enforce the verified actor's role, active membership, building and location ownership. Import functions are service-only and the server derives the actor from a verified active developer/admin session. The application does not expose private task audit data in daily snapshots or Setup's audit feed.

The security-advisor comparison contains the expected eleven informational notices for private RLS tables without browser policies, and three notices for intentionally authenticated `SECURITY DEFINER` functions. These functions have fixed search paths and explicit permission checks. No new anonymous execution grant or mutable-search-path finding was introduced. Existing unrelated advisor findings were preserved.

`WORKSPACE_WORKS_WRITES=1` was added only for the Vercel **preview** target on branch **staging** in project `prj_4s8vIyfrGh9DSGJcixTU5slevr5P`. Existing email redirection and cron configuration were not changed.

## Deployed validation

The reproducible authenticated smoke entry point is:

```bash
node scripts/works-staging-smoke.mjs \
  --execute-staging-fixture \
  --config /private/path/isolated-fixture-credentials.json \
  --output /private/path/works-staging-smoke.json
```

It permits only the verified existing staging alias, requires a registered, initially empty synthetic Works building, and uses normal developer, contractor and sales-agent logins. It does not create buildings, flats or users. Fixture provisioning is separate from the importer. Credentials and tokens are never included in its report.

The final deployment identity, authenticated smoke outcome and deployed captures are recorded after the staged release has completed.

## Later operations

Use [the importer runbook](import-runbook.md) for `npm run works:import -- help`, final-list preparation, mapping, dry-run review, exact-digest approval, receipts and correction/reversal. Real Forum House data requires Benchmark's reviewed final catalogue and defensible historical mappings. Production requires a separate reviewed release, selective migrations, independently verified production location mappings, a fresh dry run and a new receipt. Staging UUIDs, accounts and test clicks are not production data.
