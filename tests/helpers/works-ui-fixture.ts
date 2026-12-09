import { expect, type Page } from "@playwright/test";
import type { WorksCommand, WorksPercent, WorksSnapshot, WorksTask } from "../../src/lib/works/types";

export const worksBuilding = "91000000-0000-4000-8000-000000000001";
export const worksUser = "92000000-0000-4000-8000-000000000001";
export const worksRevision = "synthetic-works-access-v1";
const project = "vxkpvdtrldwwqiddoyof";
const origin = `https://${project}.supabase.co`;
const uuid = (number: number) => `93000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
export const worksPath = (values: Record<string, string> = {}) => "/workspace?" + new URLSearchParams({ view: "works", building: worksBuilding, ...values });

export function syntheticWorks(): WorksSnapshot {
  const floors = ["Lower ground", "Ground floor", "First floor", "Second floor", "Third floor"].map((name, index) => ({ id: uuid(index + 1), name, sort_order: index }));
  const locations = [["LG01", 0], ["LG02", 0], ["G01", 1], ["G02", 1], ["G10", 1], ["101", 2], ["201", 3], ["301", 4]].map(([label, floor], index) => ({ id: `flat:${uuid(100 + index)}`, type: "flat" as const, label: `Flat ${label}`, unitId: uuid(100 + index), floorId: floors[Number(floor)].id, floorName: floors[Number(floor)].name, sortOrder: index, baselineState: index < 2 ? "confirmed" as const : "awaiting" as const }));
  const tasks: WorksTask[] = ["Install and commission test cylinder", "Complete test electrical second fix", "Fit test smoke detector", "Connect test bathroom basin", "Fit test kitchen sink"].map((title, index) => ({ id: uuid(200 + index), building_id: worksBuilding, location_id: locations[0].id, source_namespace: "synthetic-browser", task_key: `synthetic:${index}`, group_key: null, title, applicability: "applicable", progress_percent: [0, 25, 50, 75, 100][index] as WorksPercent, progress_knowledge: "recorded", bc_classification: index < 3 ? "required" : "not_required", revision: 1 }));
  tasks.push({ ...tasks[0], id: uuid(205), location_id: locations[1].id, task_key: "synthetic:5", title: "Install independent test task", progress_percent: 100 });
  return { buildingId: worksBuilding, accessRevision: worksRevision, canWrite: true, canImport: true, floors, locations: [...locations, ...floors.map((floor, index) => ({ id: `floor:${floor.id}`, type: "communal_floor" as const, label: floor.name, floorId: floor.id, floorName: floor.name, unitId: null, sortOrder: index, baselineState: "awaiting" as const })), { id: `shared:${worksBuilding}`, type: "whole_building", label: "Shared / whole building", floorId: null, floorName: null, unitId: null, sortOrder: floors.length, baselineState: "awaiting" }], tasks, history: [] };
}

export async function worksFixture(page: Page, options: { role?: string; snapshot?: WorksSnapshot } = {}) {
  const state = options.snapshot || syntheticWorks();
  const commands: WorksCommand[] = [];
  const reads: string[] = [];
  const rejected: string[] = [];
  const errors: string[] = [];
  const role = options.role || "developer";
  const base = new URL(page.context().browser() ? process.env.PLAYWRIGHT_BASE_URL || `http://127.0.0.1:${process.env.WORKS_TEST_PORT || "3031"}` : "http://127.0.0.1:3031").origin;
  const user = { id: worksUser, email: "synthetic-works@example.test", role: "authenticated", aud: "authenticated", user_metadata: {}, app_metadata: { provider: "email" }, created_at: "2026-12-01T00:00:00Z" };
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const session = { access_token: `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: worksUser, exp: expires, role: "authenticated" })}.synthetic`, refresh_token: "synthetic-no-network", token_type: "bearer", expires_at: expires, expires_in: 3600, user };
  await page.context().addCookies([{ name: `sb-${project}-auth-token`, url: base, value: "base64-" + encode(session) }]);
  const events = new Map<string, { taskId: string; before: WorksPercent | null; revision: number }>();
  const accepted = new Map<string, { eventId?: string; created?: number; skipped?: number }>();
  let failNext = false, conflictNext = false, failAfterNext = false;
  let delay = 0;
  page.on("pageerror", error => errors.push(error.message));
  await page.context().route("**/*", async route => {
    const request = route.request(), url = new URL(request.url());
    const send = (json: unknown, status = 200) => route.fulfill({ status, json });
    if (url.origin === origin && url.pathname === "/auth/v1/user") return send(user);
    if (url.origin !== base) { rejected.push(url.origin + url.pathname); return route.abort(); }
    if (url.pathname === "/workspace/read") {
      const kind = url.searchParams.get("kind"); reads.push(kind || "");
      if (kind === "config") return send({ projectId: project, apiOrigin: origin, anonKey: "synthetic-browser-fixture-only", readOnly: false, completionReview: true, coreSales: true, operations: true });
      const access = { identity: worksUser, role, organisationId: null, active: true, buildingIds: [worksBuilding], accessRevision: worksRevision };
      if (kind === "catalog") return send({ access, buildings: [{ id: worksBuilding, name: "Works UI Test House", address: "Synthetic browser fixture" }] });
      if (kind === "summary" || kind === "workspace") return send({ contract: "building-workspace.v1", scope: { ...access, buildingId: worksBuilding }, building: { id: worksBuilding, name: "Works UI Test House" }, asOf: "2026-12-09T10:00:00Z", fixtureOnly: true, population: "synthetic", rows: [], sources: [], counts: { units: 8, stages: {}, complete: true, ours: { actions: 0, sales: 0 }, others: { actions: 0, sales: 0 }, unallocated: { actions: 0, sales: 0 }, distinctSales: 0 }, overview: { items: [], summaries: [], sources: [] } });
      return send({ error: "Unexpected mocked read: " + kind }, 400);
    }
    if (url.pathname === "/workspace/works") {
      if (!["developer", "admin", "developer_representative", "contractor"].includes(role)) return send({ error: "Works is unavailable for this role." }, 403);
      if (request.method() === "GET") return send(state);
      const command = request.postDataJSON() as WorksCommand;
      commands.push(command);
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      if (failNext) { failNext = false; return send({ error: "Synthetic connection failure; the save was not confirmed." }, 503); }
      const previous = accepted.get(command.requestId);
      if (previous) return send({ ok: true, snapshot: state, ...previous });
      if (command.action === "add") {
        let created = 0, skipped = 0;
        for (const locationId of command.locationIds) {
          if (state.tasks.some(task => task.location_id === locationId && task.title.trim().replace(/\s+/g, " ").toLowerCase() === command.title.trim().replace(/\s+/g, " ").toLowerCase())) { skipped++; continue; }
          state.tasks.push({ id: uuid(1000 + state.tasks.length), building_id: worksBuilding, source_namespace: "synthetic-browser", task_key: crypto.randomUUID(), group_key: null, location_id: locationId, title: command.title, applicability: "applicable", progress_knowledge: "recorded", progress_percent: 0, bc_classification: command.requiredForBc ? "required" : "not_required", revision: 1 }); created++;
        }
        accepted.set(command.requestId, { created, skipped });
        return send({ ok: true, snapshot: state, created, skipped });
      }
      const task = state.tasks.find(item => item.id === command.taskId)!;
      if (conflictNext) { conflictNext = false; task.progress_percent = 50; task.revision++; }
      if (task.revision !== command.expectedRevision) return send({ error: "This task changed in another session.", conflict: true, snapshot: state }, 409);
      const eventId = uuid(3000 + commands.length);
      if (command.action === "progress") {
        if (task.progress_percent === command.progressPercent) return send({ ok: true, snapshot: state, noop: true });
        events.set(eventId, { taskId: task.id, before: task.progress_percent, revision: task.revision + 1 });
        task.progress_percent = command.progressPercent;
      } else {
        const original = events.get(command.eventId);
        if (!original || original.taskId !== task.id || original.revision !== task.revision) return send({ error: "A later change prevents Undo.", conflict: true, snapshot: state }, 409);
        task.progress_percent = original.before;
      }
      task.progress_knowledge = task.progress_percent === null ? "unfinished_unknown" : "recorded";
      task.revision++;
      accepted.set(command.requestId, { eventId });
      if (failAfterNext) { failAfterNext = false; return send({ error: "The response was lost. Retry to confirm the save." }, 503); }
      return send({ ok: true, snapshot: state, task, eventId });
    }
    if (url.pathname.startsWith("/workspace/") && !url.pathname.startsWith("/workspace/works")) return send({ error: "No other business action is permitted in the synthetic fixture." }, 403);
    return route.continue();
  });
  return { state, commands, reads, rejected, errors, failNext: () => { failNext = true; }, failAfterNext: () => { failAfterNext = true; }, conflictNext: () => { conflictNext = true; }, setDelay: (value: number) => { delay = value; }, async open(values: Record<string, string> = {}) { await page.goto(worksPath(values)); await page.addStyleTag({ content: "nextjs-portal { display:none!important; }" }); await expect(page.getByRole("heading", { name: "Daily works", exact: true }).or(page.getByRole("heading", { name: "Works reporting", exact: true })).or(page.getByText("Works is unavailable for this role.", { exact: true }))).toBeVisible(); } };
}
