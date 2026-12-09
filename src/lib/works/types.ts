/** Works task projections deliberately omit actors and detailed change history. */
export const WORKS_PERCENTAGES = [0, 25, 50, 75, 100] as const;
export type WorksPercent = (typeof WORKS_PERCENTAGES)[number];
export type WorksMode = 'flats' | 'communal';
export type WorksLocation = {
  id: string;
  type: 'flat' | 'communal_floor' | 'whole_building';
  label: string;
  floorId: string | null;
  floorName: string | null;
  unitId: string | null;
  sortOrder: number;
  baselineState: 'awaiting' | 'partial' | 'confirmed';
};
export type WorksTask = {
  id: string;
  building_id: string;
  location_id: string;
  source_namespace: string;
  task_key: string;
  group_key: string | null;
  title: string;
  applicability: 'applicable' | 'not_applicable' | 'unconfirmed';
  progress_percent: WorksPercent | null;
  progress_knowledge: 'recorded' | 'unfinished_unknown' | 'unconfirmed' | 'not_applicable';
  bc_classification: 'required' | 'not_required' | 'review';
  revision: number;
};
export type WorksHistoryPoint = {
  date: string;
  mode: WorksMode;
  floorId: string | null;
  bcOnly: boolean;
  progressPercent: number | null;
  recorded: number;
  applicable: number;
  fullyComplete: number;
  remaining: number;
  completions: number;
  additions: number;
  reopenings: number;
  corrections: number;
  scopeAdjustments: number;
  comparabilityKey: string;
  basis: 'live' | 'reported' | 'binary' | 'group';
  coverageNote?: string;
};
export type WorksSnapshot = {
  buildingId: string;
  accessRevision: string;
  canWrite: boolean;
  canImport: boolean;
  floors: { id: string; name: string; sort_order: number }[];
  locations: WorksLocation[];
  tasks: WorksTask[];
  history: WorksHistoryPoint[];
};
export type WorksFilter = { mode: WorksMode; floorId?: string | null; bcOnly?: boolean };
export type WorksSummary = {
  applicable: number;
  fullyComplete: number;
  remaining: number;
  bcRemaining: number;
  recorded: number;
  unrecorded: number;
  unconfirmed: number;
  excluded: number;
  bcReview: number;
  progressPercent: number | null;
  label: 'Task progress' | 'Recorded task progress';
  missingLocations: number;
  emptyConfirmed: boolean;
};
export type WorksCommand = {
  buildingId: string;
  accessRevision: string;
  requestId: string;
} & (
  | { action: 'progress'; taskId: string; expectedRevision: number; progressPercent: WorksPercent }
  | { action: 'undo'; taskId: string; expectedRevision: number; eventId: string }
  | { action: 'add'; title: string; requiredForBc: boolean; locationIds: string[] }
);
export type WorksResult = { ok: boolean; snapshot: WorksSnapshot; eventId?: string; task?: WorksTask; created?: number; skipped?: number; noop?: boolean; conflict?: boolean; message?: string };
