# Works importer and later release

This additive importer is separate from the cleanup-template importer. It never creates buildings, flats, rooms or users, clears another module, sends operational notifications, or treats an omitted task as complete. The December 2026 release authorises staging implementation and isolated synthetic testing. Benchmark's approved final catalogue, historical reconciliation and production execution remain later operations.

## Entry point

Run `npm run works:import -- help` from the repository. The CLI uses the protected `/workspace/works-import` API with the same verified user session and access revision as the staging workspace. Only active administrators and developers can import. Daily contractor/developer-representative access does not permit imports. Direct authenticated database execution of import RPCs is denied; the server validates exact packet bytes before using its narrow service transport.

The commands are `prepare`, `validate`, `context`, `dry-run`, `apply` and `reverse`. A normal logged-in developer/admin access token goes in `WORKS_USER_ACCESS_TOKEN`; never put a service-role key in this variable. Do not paste tokens into tickets, commit them, or pass them as command-line arguments. The CLI does not print the token. A short-lived session can be obtained through the organisation's existing authorised test/login tooling. Refresh an expired session and rerun the command.

The target is an explicit URL and existing building UUID. The endpoint independently verifies the configured staging/integration environment and current access. The CLI's URL does not permit overriding the server's database environment.

```bash
npm run works:import -- context \
  --url https://staging.bunnywell.co.uk \
  --building EXISTING_BUILDING_UUID \
  --out /private/path/target-context.json
```

The context lists existing target locations. IDs have the form `flat:<existing-unit-uuid>`, `floor:<existing-floor-uuid>` or `shared:<existing-building-uuid>`. Resolve portable source locations independently in each environment; do not copy staging mappings into production. The environment mapping CSV headers are:

```csv
environment,organization_key,building_external_key,portal_building_id,location_key,portal_location_id,mapping_review_ref
```

`organization_key` records the reviewed portable organisation identity; it is provenance, not an access grant. Every mapping is tied to the exact building and environment. Duplicate, unmatched, wrong-type and cross-building locations are rejected. Building authority is checked against the active developer/admin profile on the server and database boundary.

## Prepare the final Benchmark list

`docs/works/import-templates/` contains the canonical v2 seven-file template and manifest. The portable packet preserves task/location/group/source/observation keys, exact source bytes and hashes, raw values, source dates and locators. Task titles and spreadsheet row positions are not stable identities.

The final-list adapter accepts CSV or XLSX, with configurable sheet/header/column mapping and explicit location-to-floor mappings. It rejects formulas, macros, external spreadsheet links, unsafe paths and oversized files. It never evaluates a formula or trusts an overview total. Export reviewed values if Benchmark's workbook contains formulas in the selected data table. Each row represents one task at one location on an observation date. Missing stable task references require an explicit reviewed `identity_assignments` entry; fuzzy name matching never authorises identity.

An example adapter configuration is below. These values are placeholders, not an approved Forum House catalogue:

```json
{
  "source_namespace": "benchmark-approved",
  "building_external_key": "reviewed-building-key",
  "packet_id": "reviewed-current-001",
  "mode": "initialize_current",
  "sample_only": false,
  "catalogue_approved": true,
  "approval_ref": "recorded-current-catalogue-decision",
  "review_ref": "recorded-task-mapping-decision",
  "sheet": "Final task list",
  "header_row": 1,
  "columns": {
    "task_reference": "Task reference",
    "location_type": "Location type",
    "location_code": "Location",
    "task_description": "Description",
    "progress_percent": "Progress",
    "building_control": "Building control",
    "applicability": "Applicable",
    "as_of_date": "Observed on"
  },
  "location_floors": {"flat:REVIEWED_UNIT_LABEL": "REVIEWED_FLOOR_KEY"},
  "groups": {
    "REVIEWED_TASK_REFERENCE": {
      "group_key": "reviewed-comparable-group",
      "title": "Reviewed work scope",
      "comparison_basis": "The exact reviewed scope shared by these observations",
      "comparison_version": "1"
    }
  }
}
```

Modern final-list percentages are 0, 25, 50, 75 or 100, or blank when not assessed. BC is Yes/No/Review, applicability is Yes/No/Unconfirmed, dates are YYYY-MM-DD. A blank progress cell stays unconfirmed. Confirmed applicability with no progress needs the explicit catalogue approval. A newly created live task starts at 0%; an imported blank is never automatically 0%.

```bash
npm run works:import -- prepare \
  --source /private/path/benchmark-final.xlsx \
  --config /private/path/reviewed-adapter.json \
  --packet /private/path/canonical-packet

npm run works:import -- validate --packet /private/path/canonical-packet
```

The adapter intentionally leaves report coverage unconfirmed. Add only reviewed coverage decisions to `coverage.csv`, then recalculate that CSV's manifest SHA-256. This prevents a list from silently asserting that omitted flats, systems or work are complete. Packages are limited to 3 MiB of decoded files, 300 files and 20,000 rows per table; split large historical sources into separately reviewed packets. Directory input is deliberate: there is no archive extraction attack surface. Symlinks escaping the packet, traversal and undeclared files are rejected. Review CSV exports escape spreadsheet formula prefixes.

## Review history without manufacturing progress

Prepare dated historical evidence in the same seven-table contract. The historical CSVs can be reviewed manually; PDF/OCR automation is not needed. Preserve old O/open as unfinished with unknown percentage. Preserve C as 100 with its reported/assumed evidence quality. Keep blank cells and absent flats unreported. BC Review remains unresolved.

Dates remain distinct: exact timezone timestamps, exclusive-after/inclusive-by windows, known-by dates and unknown dates. Date-only evidence uses Europe/London; import time and importing user never become the original completion time or performer. A portable original-performer key is retained as provenance without inventing a portal user mapping.

Map equivalent/renamed observations to the stable task identity only after review. Splits/merges preserve raw evidence and may use an approved comparable group; a parent's completion is never copied onto every child. Unsupported or pending mappings remain stored but are excluded from comparative claims. Binary-only history carries counts and coverage, with no percentage point. Percentage series uses only actual reported percentages and live accepted changes. New, removed and reclassified scope must not be interpreted as physical progress.

Use `history_only` to append history without resetting current tasks. `initialize_current` creates a reviewed baseline but cannot overwrite an existing changed task. `reconcile_current` requires an explicit correction decision and expected revisions for proposed current changes. Missing task rows never archive or complete existing tasks.

## Dry run, then apply the exact reviewed plan

```bash
npm run works:import -- dry-run \
  --url https://staging.bunnywell.co.uk \
  --building EXISTING_BUILDING_UUID \
  --packet /private/path/canonical-packet \
  --mapping /private/path/staging-location-map.csv \
  --out /private/path/staging-plan.json \
  --review-csv /private/path/staging-changes.csv
```

The plan shows proposed creates, skips, conflicts, changed tasks, BC review, unknown applicability, raw/history evidence retained, evidence excluded from comparisons, coverage, and per-location totals. Its digest binds exact packet bytes, source hashes, parser and mapping versions, reviewed environment mapping, the target building and current revisions. The full packet and mapping are retained in the hidden immutable plan. A changed input, location registry, existing task, baseline or prior import state requires a fresh dry run. The database rechecks state under the same building transaction lock used by daily Works writes.

A file's `catalogue_approved` field is not permission to apply it. An authenticated developer/admin must review the returned plan, supply its exact digest and record a decision reference:

```bash
npm run works:import -- apply \
  --url https://staging.bunnywell.co.uk \
  --building EXISTING_BUILDING_UUID \
  --plan /private/path/staging-plan.json \
  --approve EXACT_REVIEWED_PLAN_DIGEST \
  --decision RECORDED_REVIEW_DECISION \
  --out /private/path/staging-receipt.json
```

Application is transactional. A failed row rolls back the entire batch, including its receipt and events. An exact retry returns the existing receipt without duplicate changes. A reused packet ID with changed bytes fails. Rewording does not change task identity; duplicate text with a different identity is surfaced for mapping review, rather than creating another instance. Current reconciliation is explicitly requested with `--correction-ref REVIEW_DECISION` on its dry run.

Changed source/observation/mapping content under an existing identity requires a new packet ID and an explicit reviewed record correction file supplied to `dry-run --record-corrections /private/path/corrections.json`. Entries use `record-type:record-key`, for example:

```json
{
  "observations:reviewed-observation-key": {
    "expected_digest": "EXACT_PREVIOUS_RECORD_DIGEST_FROM_CONTEXT",
    "decision_ref": "RECORDED_EVIDENCE_CORRECTION"
  }
}
```

The new evidence version links to the previous immutable record. Corrections never rewrite original raw evidence. A change to history that alters comparison semantics should use a reviewed source/group comparison version so it does not join unlike populations. The receipt records packet/plan/mapping digests, actor, time, environment, building, decisions, totals and resulting per-location baseline summary.

## Conflict-aware reversal

```bash
npm run works:import -- reverse \
  --url https://staging.bunnywell.co.uk \
  --building EXISTING_BUILDING_UUID \
  --batch EXACT_BATCH_ID \
  --decision RECORDED_REVERSAL_DECISION \
  --out /private/path/reversal-receipt.json
```

A reversal appends correction events and preserves original input, provenance and audit. Previously existing tasks restore their exact prior progress/evidence; newly imported tasks leave the applicable scope rather than being deleted. Derived historical evidence from that batch is excluded after reversal, while raw records remain retained. A later live task change blocks reversal. Newer unreversed import batches in the same building also block reversal conservatively; review/reverse those first or prepare an explicit correction packet. A reversed packet cannot be reapplied under its old packet identity.

## Isolated synthetic testing

Synthetic packets must carry `sample_only: true`. Business mode rejects them. `--fixture` additionally requires an explicitly registered, dedicated existing test building in `works_import_test_scopes`. That registry is service-only and is populated by authorised test setup, never by an import command. Naming a real building "test" is not sufficient. Changing a packet to `sample_only: false` while keeping fixture mode is rejected. Test scopes do not grant access to unauthorised roles.

```bash
npm run test:works:import
npm run works:import -- validate --packet tests/fixtures/works-import/packet --fixture
```

The PGlite tests install the actual additive SQL migrations and exercise authenticated denials, exact reviewed transactions, repeat/no-op, stale plans, live progress protection, binary history, rewording, versioned evidence, reversal/dependencies, source retention, adapter handling and isolation. They create no remote business data. Remote staging smoke tests use only a separately registered synthetic building. Retire their temporary accounts after validation; any cleanup must be explicitly limited to that fixture. A labelled demonstration and its immutable evidence may be retained for review, as recorded in `STAGING-VALIDATION.md`. Never seed Forum House or introduce a general audit-delete capability for test cleanup.

## Later production cutover

Keep SharePoint as the current project record until Carl and Benchmark agree a cutover. Review the current catalogue and historical reconciliation separately. Capture changed names, genuinely new scope, removed/N/A work, splits/merges, unresolved mappings and coverage gaps. Incomplete historical mapping must not force invented current percentages.

After the staged feature, catalogue and totals are accepted, prepare a separate authorised production release: verify production project IDs, apply only these new additive migrations, connect the shared module to the active production shell, and review an environment-specific importer gate. This release intentionally refuses production import environments. No production migrations, flags or deployment are performed by this staging work.

Then independently resolve the same portable business packet against production's existing locations, run a fresh production dry run and approve its exact plan. Do not copy staging UUIDs, users, test clicks or the staging database. If a genuine business pilot records updates in staging, export its business events with provenance separately, review the delta and exclude synthetic events. Freeze the old record or agree a final snapshot time, reconcile changes after rehearsal, preserve newer production edits and retain both receipts. Keep the conflict-aware correction route available after cutover.
