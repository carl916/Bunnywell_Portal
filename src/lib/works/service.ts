import { createClient } from '@supabase/supabase-js';
import { validId } from '@/lib/experiments/building-contracts/contracts';
import { sortUnitsByBuildingFloorOrder } from '@/lib/units/commercial-allocation';
import { operationsFetch } from '@/lib/workspace/operations-fetch';
import { check, ReadError, viewer, type Viewer } from '@/lib/workspace/server';
import { stagingEnabled, stagingOrigin, worksWritesEnabled } from '@/lib/workspace/staging';
import type { WorksLocation, WorksSnapshot, WorksTask } from './types';

type Fields = Record<string, unknown>;
type DatabaseSnapshot = Omit<WorksSnapshot, 'accessRevision' | 'canWrite' | 'locations'> & {
  units: { id: string; building_id: string; unit_number: string; floor: string | null }[];
  floors: { id: string; building_id: string; name: string; sort_order: number }[];
  baselines: { location_id: string; state: WorksLocation['baselineState'] }[];
};
function fields(value: unknown): Fields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ReadError('Valid Works fields required.', 400);
  return value as Fields;
}
function clientFor(v: Viewer, buildingId: string) {
  return createClient(stagingOrigin, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${v.token}` }, fetch: operationsFetch(v.profile.id, { buildingId }) },
  });
}
function databaseError(error: { code?: string; message: string }): never {
  throw new ReadError(error.message, error.code === '42501' ? 403 : error.code?.startsWith('22') || error.code?.startsWith('23') ? 400 : 503);
}
export function projectWorksSnapshot(data: DatabaseSnapshot, accessRevision: string, canWrite: boolean): WorksSnapshot {
  const floors = [...data.floors].sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id));
  const baseline = new Map(data.baselines.map(item => [item.location_id, item.state]));
  const units = sortUnitsByBuildingFloorOrder(data.units, floors, [{ id: data.buildingId }]);
  const locations: WorksLocation[] = units.map((unit, index) => {
    const floor = floors.find(candidate => candidate.name.trim().toLowerCase() === (unit.floor || '').trim().toLowerCase());
    const id = `flat:${unit.id}`;
    return { id, type: 'flat', label: `Flat ${unit.unit_number}`, floorId: floor?.id || null,
      floorName: floor?.name || unit.floor || null, unitId: unit.id, sortOrder: index, baselineState: baseline.get(id) || 'awaiting' };
  });
  for (const [index, floor] of floors.entries()) {
    const id = `floor:${floor.id}`;
    locations.push({ id, type: 'communal_floor', label: floor.name, floorId: floor.id, floorName: floor.name,
      unitId: null, sortOrder: index, baselineState: baseline.get(id) || 'awaiting' });
  }
  const id = `shared:${data.buildingId}`;
  locations.push({ id, type: 'whole_building', label: 'Shared / whole building', floorId: null, floorName: null,
    unitId: null, sortOrder: floors.length, baselineState: baseline.get(id) || 'awaiting' });
  return { buildingId: data.buildingId, accessRevision, canWrite, canImport: data.canImport, floors,
    locations, tasks: data.tasks, history: data.history };
}
export async function readWorks(v: Viewer, buildingId: string): Promise<WorksSnapshot> {
  if (!validId(buildingId)) throw new ReadError('Choose an exact building.', 400);
  const response = await clientFor(v, buildingId).rpc('workspace_works_snapshot', { p_building: buildingId });
  if (response.error) databaseError(response.error);
  await check(v);
  return projectWorksSnapshot(response.data as DatabaseSnapshot, v.revision, worksWritesEnabled());
}
export async function worksRead(request: Request) {
  if (!stagingEnabled()) throw new ReadError('Works is unavailable in this environment.', 404);
  const v = await viewer(request);
  const expected = request.headers.get('x-workspace-access-revision');
  if (expected && expected !== v.revision) throw new ReadError('Access changed. Reload the workspace.', 409);
  return readWorks(v, new URL(request.url).searchParams.get('building') || '');
}
export async function worksWrite(request: Request) {
  if (!worksWritesEnabled()) throw new ReadError('Works updates are unavailable in this environment.', 404);
  if (request.headers.get('origin') !== new URL(request.url).origin) throw new ReadError('Use this workspace to save Works changes.');
  if (!request.headers.get('content-type')?.startsWith('application/json')) throw new ReadError('JSON fields required.', 415);
  if (Number(request.headers.get('content-length')) > 64000) throw new ReadError('Request too large.', 413);
  const raw = await request.text();
  if (raw.length > 64000) throw new ReadError('Request too large.', 413);
  const p = fields(JSON.parse(raw));
  const v = await viewer(request);
  if (p.accessRevision !== v.revision) throw new ReadError('Access changed. Reload the workspace.', 409);
  await check(v);
  const buildingId = String(p.buildingId || '');
  if (!validId(buildingId) || !validId(String(p.requestId || ''))) throw new ReadError('Building and submission reference required.', 400);
  const action = p.action;
  const payload: Fields = {};
  if (action === 'progress' || action === 'undo') {
    if (!validId(String(p.taskId || '')) || !Number.isSafeInteger(p.expectedRevision) || Number(p.expectedRevision) < 1) throw new ReadError('Task and current revision required.', 400);
    Object.assign(payload, { taskId: p.taskId, expectedRevision: p.expectedRevision });
    if (action === 'progress') {
      if (![0, 25, 50, 75, 100].includes(Number(p.progressPercent)) || typeof p.progressPercent !== 'number') throw new ReadError('Choose 0, 25, 50, 75 or 100 percent.', 400);
      payload.progressPercent = p.progressPercent;
    } else {
      if (!validId(String(p.eventId || ''))) throw new ReadError('The exact update to undo is required.', 400);
      payload.eventId = p.eventId;
    }
  } else if (action === 'add') {
    if (typeof p.title !== 'string' || p.title.trim().length < 1 || p.title.length > 300 || /[\r\n]/u.test(p.title)
      || typeof p.requiredForBc !== 'boolean' || !Array.isArray(p.locationIds) || p.locationIds.length < 1 || p.locationIds.length > 1000
      || p.locationIds.some(id => typeof id !== 'string' || id.length > 50)) throw new ReadError('Enter one line and choose the destination locations.', 400);
    Object.assign(payload, { title: p.title, requiredForBc: p.requiredForBc, locationIds: p.locationIds });
  } else throw new ReadError('Unsupported Works action.', 400);
  const response = await clientFor(v, buildingId).rpc('workspace_works_operation', {
    p_building: buildingId, p_request: p.requestId, p_action: action, p_payload: payload,
  });
  if (response.error) databaseError(response.error);
  const result = response.data as { ok: boolean; conflict?: boolean; message?: string; task?: WorksTask };
  const snapshot = await readWorks(v, buildingId);
  return { ...result, snapshot };
}
