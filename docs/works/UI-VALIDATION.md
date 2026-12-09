# Works interface validation

Validated 9 December 2026 against the fresh v3 percentage-progress reference screenshots.

## Result

`playwright.works.config.ts`: **11 passed**, 59.2 seconds in the final full run.
The focused UI/client/fixture/config ESLint check passes. The TypeScript check
reported no diagnostics when run after the UI implementation.

The browser suite runs the real `ConnectedWorkspace` and Works React module,
with authenticated-session and Works API responses intercepted by an isolated
synthetic fixture. Every other external request is blocked. It does not write to
a project database. Server transactions, database permissions, importer behavior
and deployed staging persistence need their separate server/deployment evidence;
these browser checks do not substitute for that evidence.

## Behavior checked

- 0 → 25 → 75 changes progress while fully-complete/remaining counts stay stable;
  same-value selection does not send another request.
- 75 → 100 moves a task to Complete; Undo returns exactly to 75. A completed
  task reduced to 50 returns to Remaining.
- Accepted values survive reload and appear in a second browser page using the
  same authenticated synthetic fixture.
- Pending or failed saves retain the last confirmed selected value. Retrying a
  failed or lost response retains its request identity. A stale revision returns
  the latest saved value and requires a fresh deliberate selection.
- Bulk add retains the current destination, creates independent 0% instances,
  skips exact normalized duplicates, and preserves their BC classification and
  progress.
- Navigation crosses a floor boundary; search finds another floor's flat;
  a whole-building communal task is created only once in its selected scope.
- Reporting averages the underlying tasks: a five-task total of 250 plus a
  second flat's single 100 task yields 58.3%, not an average of flat averages.
- Legacy unknown percentage shows Set progress with no selected value. Empty
  scope shows awaiting-baseline information. Binary-only history does not
  fabricate a percentage point. Unresolved BC classifications remain visible
  when the BC-only filter is enabled.
- Keyboard arrow selection retains focus, and an 85-task location remains
  usable. No task activity, audit, comments, photo, slider or detail-page
  workflow is exposed.
- A sales-agent role has no Works module navigation or daily controls.
- At 320, 390, 834 and 1440 pixels wide, no horizontal page scrolling occurs;
  all five percentage targets are at least 44 pixels high. Phone location
  context remains visible when scrolling the checklist.

## Reference comparison and captures

The implementation keeps the approved green/gold content treatment, Update
works/Reporting tabs, Flats/Communal modes, left-side location picker on wider
screens, sticky phone context, five inline controls, task-add sheet and report
summary/trajectory/comparison/overview structure.

Intentional integration differences:

- The existing portal sidebar, building identity, breadcrumbs and staging
  banner remain. The prototype's separate review frame is not reproduced.
- All values and names in the captured interface are synthetic test fixtures.
  The reference's example curves are replaced with a useful no-history state
  when no actual observations exist. Available observed points are shown
  without invented daily interpolation.
- Coverage and unresolved classification messages appear where the synthetic
  fixture has missing scope. They are not silently represented as zero or
  complete.
- Detailed Works audit has no interface, including for administrators.

Captures in `evidence/`:

| Width | Daily checklist | Reporting |
| --- | --- | --- |
| 390 px phone | `works-phone-daily.png` | `works-phone-reporting.png` |
| 834 px tablet | `works-tablet-daily.png` | `works-tablet-reporting.png` |
| 1440 px desktop | `works-desktop-daily.png` | `works-desktop-reporting.png` |
| 320 px narrow phone | `works-small-phone-daily.png` | `works-small-phone-reporting.png` |

The local Next development indicator is hidden by the test harness for these
captures; that is not a deployed application change. Full-page captures retain
the fixed phone action bar at its viewport position; normal interaction scrolls
the checklist behind it with bottom padding so every task can be reached.

## Repeat locally

```sh
npx playwright test --config playwright.works.config.ts
```

The config starts its own local Next server. A normal Playwright Chromium
installation is sufficient. This execution environment used an available
Chromium 153 runtime because the browser download endpoint was unavailable,
passing its executable and arguments through `WORKS_CHROMIUM_EXECUTABLE` and
`WORKS_CHROMIUM_ARGS`. The runtime's `--single-process` flag was removed to
support Playwright's separate test contexts. A local font response fixture was
supplied through `NEXT_FONT_GOOGLE_MOCKED_RESPONSES`. None of those paths or
runtime substitutions is required by the deployed application.
