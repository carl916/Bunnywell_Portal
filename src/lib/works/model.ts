import type { WorksFilter, WorksHistoryPoint, WorksLocation, WorksSnapshot, WorksSummary, WorksTask } from './types';

export function filterWorksLocations(locations: WorksLocation[], filter: WorksFilter) {
  return locations.filter(location => (filter.mode === 'flats' ? location.type === 'flat' : location.type !== 'flat')
    && (!filter.floorId || location.floorId === filter.floorId));
}
export function filterWorksTasks(snapshot: Pick<WorksSnapshot, 'tasks' | 'locations'>, filter: WorksFilter) {
  const locations = new Set(filterWorksLocations(snapshot.locations, filter).map(location => location.id));
  return snapshot.tasks.filter(task => locations.has(task.location_id) && (!filter.bcOnly || task.bc_classification === 'required'));
}
export function summarizeWorks(tasks: WorksTask[], locations: WorksLocation[] = []): WorksSummary {
  const applicable = tasks.filter(task => task.applicability === 'applicable');
  const recorded = applicable.filter(task => task.progress_percent !== null);
  const fullyComplete = applicable.filter(task => task.progress_percent === 100).length;
  const missingLocations = locations.filter(location => location.baselineState !== 'confirmed').length;
  const unconfirmed = tasks.filter(task => task.applicability === 'unconfirmed').length;
  return {
    applicable: applicable.length, fullyComplete, remaining: applicable.length - fullyComplete,
    bcRemaining: applicable.filter(task => task.bc_classification === 'required' && task.progress_percent !== 100).length,
    recorded: recorded.length, unrecorded: applicable.length - recorded.length, unconfirmed,
    excluded: tasks.filter(task => task.applicability === 'not_applicable').length,
    bcReview: tasks.filter(task => task.applicability !== 'not_applicable' && task.bc_classification === 'review').length,
    progressPercent: recorded.length ? recorded.reduce((total, task) => total + task.progress_percent!, 0) / recorded.length : null,
    label: recorded.length !== applicable.length || unconfirmed > 0 || missingLocations > 0 ? 'Recorded task progress' : 'Task progress',
    missingLocations,
    emptyConfirmed: tasks.every(task => task.applicability === 'not_applicable') && locations.length > 0 && missingLocations === 0,
  };
}
/** Avoid rounding 99.95% incomplete work into a claim of completion. */
export function formatWorksPercent(value: number | null) {
  if (value === null) return 'Not recorded';
  const rounded = value < 100 ? Math.min(99.9, Math.round(value * 10) / 10) : 100;
  return `${rounded}%`;
}
export function filterWorksHistory(history: WorksHistoryPoint[], filter: WorksFilter) {
  return history.filter(point => point.mode === filter.mode && point.floorId === (filter.floorId || null) && point.bcOnly === Boolean(filter.bcOnly))
    .sort((a, b) => a.date.localeCompare(b.date));
}
export function normaliseWorksTitle(title: string) { return title.trim().replace(/\s+/gu, ' ').toLocaleLowerCase('en-GB'); }
