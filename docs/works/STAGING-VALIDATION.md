# Works staging release — 9 December 2026

## Scope and source

Implemented the percentage-based Works brief in `Forum-House-Codex-Pack-v3`, starting from the freshly fetched staging commit `7dc8369026c524211bedbaddae4e25941e6abf78`. Work is isolated on `codex/works-percentage-staging` and integrated into the active `/workspace` shell.

The release authorises staging implementation, validation and deployment. Benchmark's final catalogue and historical reconciliation are pending. No old workbook, prototype task list or screenshot has been accepted as real Forum House task data. The packet used in tests is explicitly synthetic and cannot pass the business-import path.

## Local validation

| Check | Result |
| --- | --- |
| Works server, database, model, importer, HTTP-boundary and hosted-proxy checks | 37 passed, 0 failed |
| Focused Playwright browser checks | 11 passed, 0 failed |
| Phone/tablet/desktop sizes | 320, 390, 834 and 1440 pixels; no horizontal overflow; progress controls at least 44 pixels high |
| Final repository Node suite | 754 tests: 745 passed, 9 failed |
| Untouched starting-branch Node suite | 717 tests: 708 passed, the same 9 failed |
| TypeScript and scoped ESLint | Passed |
| Optimised local release build | Passed using `npm run build -- --webpack` |
| Hosted release build | Standard `npm run build`, Next 16.2.7 Turbopack, passed with TypeScript |
| System guide | Markdown updated and PDF regenerated using `npm run docs:pdf` |

The nine unchanged baseline failures concern existing sales/conveyancer responsibility wording and global building-context assertions. They are recorded rather than silently represented as a passing repository suite. There are no additional regression failures.

The execution environment cannot fetch the normal external font resources reliably. Local browser/build checks use the existing Next-bundled Geist font fixture. The standard Turbopack build with that local fixture failed at font resolution; the webpack build compiled, typechecked and generated all routes successfully. No font mock or bundler override is committed to the application or hosting configuration. The hosted standard Turbopack build was separately verified: it compiled successfully, passed TypeScript, generated routes and reached READY.

The focused browser checks exercise real components inside `ConnectedWorkspace`, with explicitly isolated synthetic auth/API interception. They are separate from database validation and the deployed authenticated smoke. See [UI validation](UI-VALIDATION.md) and [responsive captures](evidence/).

The importer tests execute the actual additive migrations against isolated PostgreSQL-compatible PGlite databases. They cover exact bytes and checksums, CSV/XLSX adapters, immutable identities, mapping ambiguity, source dates, unknown legacy progress, binary-only history, access boundaries, stale plans, exact retries, reviewed corrections, history-only backfill and safe reversal. A forced mid-transaction failure proves that no task, event, receipt, source record, coverage or historical evidence is partially committed, and that the same reviewed plan can then retry safely.

## Staging migrations and permissions

Reverified the existing staging runtime configuration, Supabase project and Vercel project before remote changes. Applied only these three additive migrations to `vxkpvdtrldwwqiddoyof`:

1. `20261209113020_works_percentage_core.sql`
2. `20261209113029_works_import_pipeline.sql`
3. `20261209115304_works_import_conflict_response.sql`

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

The functionally validated release is commit `92ea3dfd86e1d71018b98aca5a7d69fe0e6570f5`, Vercel preview deployment `dpl_Azu2sX51szYeZGWfoefp4qYAk9cV`, on [staging.bunnywell.co.uk](https://staging.bunnywell.co.uk). The project, staging branch, exact commit, READY state and alias were verified. The release consists of [implementation PR 60](https://github.com/carl916/Bunnywell_Portal/pull/60), [hosted route guard PR 61](https://github.com/carl916/Bunnywell_Portal/pull/61), and [conflict-response PR 62](https://github.com/carl916/Bunnywell_Portal/pull/62). The source tree uploaded through the GitHub connector was hash-checked against the tested local tree.

The authenticated scripted run verified the staging target, ordinary developer/contractor/sales logins, role and cross-building denial, dry-run isolation, reviewed application, exact repeats, safe reversal, percentages, request retry, no-op, exact Undo, stale revisions, independent bulk additions, duplicate preservation and history-only backfill. Two integration findings were resolved during that validation:

- The existing hosted proxy initially rejected new Works routes. The exact read and POST paths are now admitted through their existing environment and independent Works gates. Four real-proxy regression tests cover this boundary and preserve unrelated route gates.
- PostgREST retried the deliberately raised `40001` live-edit conflict until the hosting timeout. The additive correction uses the [documented `PT409` business-conflict response](https://supabase.com/kb/troubleshooting/high-cpu-and-infinite-transaction-retries-when-using-custom-error-codes-in-rpc-functions-77326b). All four SQL branches are covered by actual database tests. No task data changed during the rejected reversal. Resumed deployed validation returned **HTTP 409 in 1,467 ms**, then verified identical persisted task state, role denial, binary history gaps and the private audit boundary.

The [deployed smoke record](evidence/deployed-staging-smoke.json) explicitly distinguishes the initial scripted run from the resumed final checks. It does not represent the interrupted run as an uninterrupted pass. The final automated totals and unchanged baseline failure names are in [automated validation](evidence/automated-validation.json).

### Actual deployed screenshots

Real contractor sign-in was used with no mocked responses and no task writes. Captures were taken at desktop 1440px and phone 390px. Both had no horizontal overflow; percentage controls measured at least 46px and 47px respectively. There were no page exceptions or Works/authentication HTTP failures. The existing performance-vitals collector returned six unrelated HTTP 403 telemetry responses, recorded in the [capture validation](evidence/deployed-capture-validation.json).

- [Desktop daily](evidence/deployed-desktop-daily.png)
- [Desktop reporting](evidence/deployed-desktop-reporting.png)
- [Phone daily](evidence/deployed-phone-daily.png)
- [Phone reporting](evidence/deployed-phone-reporting.png)

These deployed captures show the isolated fixture's actual saved state: partial progress, an unassessed legacy task, unresolved BC classification, incomplete baseline coverage and observed historical evidence. They do not show real Forum House progress.

### Fixture retirement and production boundary

Only the registered **SYNTHETIC Works validation 2026-12-09** building has Works data. It retains 10 task identities, 5 applicable tasks, three import receipts and two reversals for review. A separate empty synthetic isolation building was used for denied-access tests and is also retained. No other building has Works tasks.

All three temporary fixture profiles and their project-organisation links were deactivated, and their Auth logins were banned after the tests. Normal login attempts are checked in [fixture retirement](evidence/fixture-retirement.json). Immutable test evidence is deliberately retained, without creating an audit-delete bypass. A separate deletion attempt required connector confirmation and expired; cleanup therefore used reversible account retirement and retained the labelled fixtures.

The production alias remained on its original deployment, `dpl_63zzZzc3KFqbZjcmyCa6Jm8AfS5W`. No production migration, release or data import was performed. Staging email redirection and cron definitions were preserved.

## Later operations

Use [the importer runbook](import-runbook.md) for `npm run works:import -- help`, final-list preparation, mapping, dry-run review, exact-digest approval, receipts and correction/reversal. Real Forum House data requires Benchmark's reviewed final catalogue and defensible historical mappings. Production requires a separate reviewed release, selective migrations, independently verified production location mappings, a fresh dry run and a new receipt. Staging UUIDs, accounts and test clicks are not production data.
