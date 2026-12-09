import { test, expect, type Page } from "@playwright/test";
import { worksFixture, worksPath, syntheticWorks } from "./helpers/works-ui-fixture";

const cylinder = "Install and commission test cylinder";
const control = (page: Page, title: string, value: number) => page.getByRole("radio", { name: `${title}: ${value}% complete`, exact: true });

test("partial updates, exact Undo, reopening, retries and another session use saved state", async ({ page }) => {
  const fixture = await worksFixture(page);
  await fixture.open();
  await expect(control(page, cylinder, 0)).toBeChecked();
  await control(page, cylinder, 25).click();
  await expect(control(page, cylinder, 25)).toBeChecked();
  await expect(page.getByRole("tab", { name: "Remaining 4", exact: true })).toBeVisible();
  await control(page, cylinder, 25).click();
  expect(fixture.commands).toHaveLength(1);
  await control(page, cylinder, 75).click();
  await expect(control(page, cylinder, 75)).toBeChecked();
  await control(page, cylinder, 100).click();
  await expect(control(page, cylinder, 100)).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Complete 2", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(control(page, cylinder, 75)).toBeChecked();
  await page.getByRole("tab", { name: "Complete 1", exact: true }).click();
  await control(page, "Fit test kitchen sink", 50).click();
  await page.getByRole("tab", { name: "Remaining 5", exact: true }).click();
  await expect(control(page, "Fit test kitchen sink", 50)).toBeChecked();
  await page.reload();
  await expect(control(page, cylinder, 75)).toBeChecked();
  const second = await page.context().newPage();
  await second.goto(worksPath());
  await expect(control(second, cylinder, 75)).toBeChecked();
  await second.close();
  expect(fixture.errors).toEqual([]);
  expect(fixture.rejected).toEqual([]);
});

test("pending and rejected saves are honest; retry preserves request identity and conflicts keep latest state", async ({ page }) => {
  const fixture = await worksFixture(page);
  await fixture.open();
  fixture.setDelay(500);
  fixture.failNext();
  await control(page, cylinder, 25).click();
  await expect(control(page, cylinder, 0)).toBeChecked();
  await expect(page.getByRole("region", { name: "Works", exact: true }).getByRole("alert")).toContainText("save was not confirmed");
  await expect(control(page, cylinder, 0)).toBeChecked();
  await page.getByRole("button", { name: "Retry save", exact: true }).click();
  await expect(control(page, cylinder, 25)).toBeChecked();
  expect(fixture.commands[0].requestId).toBe(fixture.commands[1].requestId);
  fixture.setDelay(0);
  fixture.failAfterNext();
  await control(page, cylinder, 75).click();
  await expect(page.getByRole("region", { name: "Works", exact: true }).getByRole("alert")).toContainText("response was lost");
  await page.getByRole("button", { name: "Retry save", exact: true }).click();
  await expect(control(page, cylinder, 75)).toBeChecked();
  expect(fixture.commands[2].requestId).toBe(fixture.commands[3].requestId);
  expect(fixture.state.tasks[0].revision).toBe(3);
  fixture.conflictNext();
  await control(page, cylinder, 25).click();
  await expect(page.getByRole("region", { name: "Works", exact: true }).getByRole("alert")).toContainText("latest saved values");
  await expect(control(page, cylinder, 50)).toBeChecked();
  await expect(page.getByRole("button", { name: "Retry save", exact: true })).toHaveCount(0);
  expect(fixture.errors).toEqual([]);
});

test("bulk addition keeps current selection, skips normalized duplicates and creates independent 0% tasks", async ({ page }) => {
  const fixture = await worksFixture(page);
  await fixture.open();
  await page.getByRole("button", { name: "Add task", exact: true }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("What needs doing?", { exact: true }).fill("  Install and commission test cylinder  ");
  await dialog.getByRole("checkbox", { name: "Required for building control" }).uncheck();
  await dialog.getByRole("button", { name: "Also add to other flats" }).click();
  await dialog.getByRole("button", { name: "Selected Flat LG01", exact: true }).click({ force: true });
  await expect(dialog.getByRole("button", { name: "Selected Flat LG01", exact: true })).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: "Select Flat LG02", exact: true }).click();
  await expect(dialog).toContainText("1 selected location already has this exact description");
  await dialog.getByRole("button", { name: "Add to 2 flats", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("1 task added at 0%");
  await expect(page.getByRole("status")).toContainText("1 existing match was skipped");
  expect(fixture.state.tasks[0].bc_classification).toBe("required");
  const independent = fixture.state.tasks.find(task => task.title === cylinder && task.location_id !== fixture.state.tasks[0].location_id)!;
  expect(independent.progress_percent).toBe(0);
  expect(independent.bc_classification).toBe("not_required");
  await page.getByRole("button", { name: "Next: Flat LG02", exact: true }).click();
  await control(page, cylinder, 75).click();
  await expect(control(page, cylinder, 75)).toBeChecked();
  expect(fixture.state.tasks[0].progress_percent).toBe(0);
});

test("navigation crosses floors, search reaches other floors, communal scope remains distinct", async ({ page }) => {
  const fixture = await worksFixture(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture.open();
  await page.getByRole("button", { name: "Next: Flat LG02", exact: true }).click();
  await page.getByRole("button", { name: "Next: Flat G01", exact: true }).click();
  await expect(page.getByRole("region", { name: "Selected works location" })).toContainText("Ground floor");
  await page.getByRole("button", { name: "Change", exact: true }).click();
  await page.getByRole("dialog").getByRole("searchbox", { name: "Search flat number", exact: true }).fill("201");
  await page.getByRole("dialog").getByRole("button", { name: "Open Flat 201", exact: true }).click();
  await expect(page.getByRole("region", { name: "Selected works location" })).toContainText("Flat 201");
  await page.getByRole("button", { name: "Communal areas", exact: true }).click();
  await page.getByRole("button", { name: "Change", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Open Shared / whole building", exact: true }).click();
  await expect(page.getByRole("region", { name: "Selected works location" })).toContainText("Shared / whole building");
  await page.locator('[class*="mobileBar"]').getByRole("button", { name: "Add task", exact: true }).click();
  await page.getByRole("dialog").getByLabel("What needs doing?", { exact: true }).fill("Fire alarm system");
  await page.getByRole("dialog").getByRole("button", { name: "Add to Shared / whole building", exact: true }).click();
  await expect(control(page, "Fire alarm system", 0)).toBeChecked();
  expect(fixture.state.tasks.filter(task => task.title === "Fire alarm system")).toHaveLength(1);
});

test("reporting weights tasks, shows metadata gaps and never invents binary percentages", async ({ page }) => {
  const state = syntheticWorks();
  state.tasks.push({ ...state.tasks[0], id: "94000000-0000-4000-8000-000000000001", task_key: "unknown", title: "Legacy unassessed test work", progress_percent: null, progress_knowledge: "unfinished_unknown", bc_classification: "review" });
  state.history = [{ date: "2026-11-01", mode: "flats", floorId: null, bcOnly: false, progressPercent: null, recorded: 0, applicable: 20, fullyComplete: 10, remaining: 10, completions: 0, additions: 0, reopenings: 0, corrections: 0, scopeAdjustments: 0, comparabilityKey: "binary-review", basis: "binary" }];
  const fixture = await worksFixture(page, { snapshot: state });
  await fixture.open();
  const unknown = page.locator('[data-works-task="94000000-0000-4000-8000-000000000001"]');
  await expect(unknown).toContainText("Set progress");
  await expect(unknown.getByRole("radio", { checked: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Reporting", exact: true }).click();
  const summary = page.getByRole("region", { name: "Works summary", exact: true });
  // 250% across five tasks + 100% in the second flat = 350 / 6, not 75%.
  await expect(summary).toContainText("58.3%");
  await expect(summary).toContainText("Recorded task progress");
  await expect(summary).toContainText("6 of 7 applicable tasks");
  await expect(page.getByRole("region", { name: "Task progress over time" })).toContainText("Percentage history is not available yet");
  await page.getByRole("checkbox", { name: "Building control only" }).check();
  await expect(summary).toContainText("1 building-control classification awaiting review");
  await page.getByRole("combobox", { name: "Reporting floor" }).selectOption(state.floors[4].id);
  await expect(summary).toContainText("Awaiting baseline");
  await expect(summary).toContainText("Not recorded");
  await page.getByRole("button", { name: "Open Flat 301 checklist" }).click();
  await expect(page.getByRole("heading", { name: "Daily works", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Selected works location" })).toContainText("Flat 301");
});

test("keyboard percentage selection and large lists remain usable without task history UI", async ({ page }) => {
  const state = syntheticWorks();
  for (let i = 0; i < 80; i++) state.tasks.push({ ...state.tasks[0], id: `95000000-0000-4000-8000-${String(i).padStart(12, "0")}`, task_key: `large:${i}`, title: `Synthetic finishing task ${i + 1}`, progress_percent: 0 });
  const fixture = await worksFixture(page, { snapshot: state });
  await fixture.open();
  await control(page, cylinder, 0).focus();
  await page.keyboard.press("ArrowRight");
  await expect(control(page, cylinder, 25)).toBeChecked();
  await expect(control(page, cylinder, 25)).toBeFocused();
  await expect(control(page, "Synthetic finishing task 80", 0)).toBeAttached();
  const works = page.getByRole("region", { name: "Works", exact: true });
  await expect(works.getByRole("button", { name: /activity|history|comment|photo/i })).toHaveCount(0);
  await expect(works.locator('input[type="range"],textarea')).toHaveCount(0);
  await expect(works).not.toContainText("Prince");
  expect(fixture.errors).toEqual([]);
});

test("sales agents have no Works navigation or daily controls", async ({ page }) => {
  const fixture = await worksFixture(page, { role: "sales_agent" });
  await fixture.open();
  await expect(page.getByText("Works is unavailable for this role.", { exact: true })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Building modules" }).getByRole("button", { name: "Works", exact: true })).toHaveCount(0);
  await expect(page.getByRole("radio")).toHaveCount(0);
  expect(fixture.commands).toHaveLength(0);
});

for (const viewport of [{ width: 390, height: 844, name: "phone" }, { width: 834, height: 1112, name: "tablet" }, { width: 1440, height: 1000, name: "desktop" }, { width: 320, height: 760, name: "small-phone" }]) {
  test(`${viewport.name} keeps five touch controls and location context within width`, async ({ page }, testInfo) => {
    const fixture = await worksFixture(page);
    await page.setViewportSize(viewport);
    await fixture.open();
    await expect(control(page, cylinder, 0)).toBeVisible();
    const widths = await page.evaluate(() => ({ viewport: innerWidth, document: document.documentElement.scrollWidth }));
    expect(widths.document).toBeLessThanOrEqual(widths.viewport + 1);
    for (const value of [0, 25, 50, 75, 100]) {
      const box = await control(page, cylinder, value).boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
    }
    await page.screenshot({ path: testInfo.outputPath(`works-${viewport.name}-daily.png`), fullPage: true });
    if (viewport.width <= 650) {
      await page.evaluate(() => window.scrollTo(0, 600));
      await expect(page.getByRole("region", { name: "Selected works location" }).getByRole("heading", { name: "Flat LG01", exact: true })).toBeVisible();
    }
    await page.getByRole("button", { name: "Reporting", exact: true }).click();
    await expect(page.getByRole("region", { name: "Works summary" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: testInfo.outputPath(`works-${viewport.name}-reporting.png`), fullPage: true });
    expect(fixture.errors).toEqual([]);
    expect(fixture.rejected).toEqual([]);
  });
}
