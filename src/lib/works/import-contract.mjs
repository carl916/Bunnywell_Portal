import { createHash } from 'node:crypto';

export const PARSER_VERSION = 'works-v2.1';
export const MAX_PACKET_BYTES = 3 * 1024 * 1024;
export const MAX_ROWS = 20000;
export const HEADERS = Object.freeze({
  'locations.csv': 'location_key,location_type,source_label,floor_key',
  'groups.csv': 'group_key,title,comparison_basis,comparison_version',
  'sources.csv': 'source_key,file_path,sha256,observed_on,source_type,evidence_note',
  'observations.csv': 'observation_key,source_key,location_key,source_task_key,raw_description,raw_status,raw_bc,normalized_state,progress_percent,evidence_basis,source_locator',
  'coverage.csv': 'coverage_key,source_key,location_key,group_key,coverage_status,omission_implies_complete,review_status,decision_ref',
  'mappings.csv': 'mapping_key,source_key,source_task_key,location_key,target_type,target_key,relationship,review_status,decision_ref',
  'tasks.csv': 'task_key,location_key,group_key,title,applicability,progress_percent,progress_knowledge,bc_classification,baseline_observation_key,completion_kind,completed_at,completed_after_date,completed_by_date,completed_by_actor_key',
});
const percentages = new Set(['0', '25', '50', '75', '100']);
const shaPattern = /^[a-f0-9]{64}$/;
export const sha256 = value => createHash('sha256').update(value).digest('hex');
export function stableJSON(value) {
  if (Array.isArray(value)) return '[' + value.map(stableJSON).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stableJSON(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
export function safeRelativePath(name) {
  return typeof name === 'string' && name.length > 0 && name.length < 240 && !/[\\\0\r\n:]/.test(name) && !name.startsWith('/') && name.split('/').every(part => part && part !== '.' && part !== '..');
}
export function parseCSV(text, { preserveCells = false } = {}) {
  if (typeof text !== 'string' || text.includes('\0')) throw Error('Invalid CSV text');
  text = text.replace(/^\uFEFF/, '');
  const matrix = []; let row = [], cell = '', quoted = false, closed = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') { quoted = false; closed = true; }
      else cell += c;
    } else if (c === '"') {
      if (cell || closed) throw Error('Malformed CSV quoting');
      quoted = true;
    } else if (c === ',') { row.push(cell); cell = ''; closed = false; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); matrix.push(row); row = []; cell = ''; closed = false;
      if (matrix.length > MAX_ROWS + 1) throw Error('CSV row limit exceeded');
    } else { if (closed) throw Error('Unexpected data after CSV quote'); cell += c; }
  }
  if (quoted) throw Error('Unterminated CSV quote');
  if (cell || row.length || closed) { row.push(cell); matrix.push(row); }
  const headers = matrix.shift() || [];
  if (new Set(headers).size !== headers.length) throw Error('Duplicate CSV columns');
  const rows = matrix.filter(row => !(row.length === 1 && row[0] === '')).map((row, i) => {
    if (row.length !== headers.length) throw Error('CSV row ' + (i + 2) + ' has incorrect column count');
    return Object.fromEntries(headers.map((header, j) => [header, preserveCells || header.startsWith('raw_') ? row[j] : row[j].trim()]));
  });
  return { headers, rows };
}
// Review exports are spreadsheet-safe. Canonical packet CSVs retain raw evidence;
// they are parsed as text and are never opened/executed by this service.
export function csvText(headers, rows, safeForSpreadsheet = false) {
  const quote = value => {
    let text = value == null ? '' : String(value);
    if (safeForSpreadsheet && /^[\s]*[=+\-@\t\r]/.test(text)) text = "'" + text;
    return /[,"\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
  };
  return headers.join(',') + '\r\n' + rows.map(row => headers.map(key => quote(row[key])).join(',')).join('\r\n') + (rows.length ? '\r\n' : '');
}
export function isoDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value + 'T12:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}
function londonDay(value) { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value)); }

/** Exact file bytes are base64 encoded in transit, including manifest.json. */
export function validatePacket(input, { fixture = false } = {}) {
  const errors = [], warnings = []; const tables = {}, indexes = {}, bytes = {};
  const check = (ok, message) => { if (!ok) errors.push(message); return ok; };
  if (!input || typeof input !== 'object' || !input.files || typeof input.files !== 'object' || Array.isArray(input.files)) throw Error('A packet files object is required');
  let total = 0;
  for (const [name, encoded] of Object.entries(input.files)) {
    if (!check(safeRelativePath(name), 'Unsafe packet path: ' + name)) continue;
    if (!check(typeof encoded === 'string' && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded), 'Invalid base64: ' + name)) continue;
    const buffer = Buffer.from(encoded, 'base64'); total += buffer.length; bytes[name] = buffer;
  }
  check(total <= MAX_PACKET_BYTES, 'Packet exceeds 3 MiB; split reviewed source batches');
  check(Object.keys(bytes).length <= 300, 'Too many packet files');
  let manifest;
  try { manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes['manifest.json'])); } catch { throw Error('Invalid UTF-8 manifest.json'); }
  if (!manifest || Array.isArray(manifest) || typeof manifest !== 'object') throw Error('Manifest must be an object');
  check(manifest.schema_version === 'forum-works-import/v2', 'Unsupported schema version');
  check(['initialize_current', 'history_only', 'reconcile_current'].includes(manifest.mode), 'Invalid import mode');
  check(manifest.timezone === 'Europe/London', 'Report dates require Europe/London');
  for (const key of ['source_namespace', 'building_external_key', 'packet_id']) check(typeof manifest[key] === 'string' && /^[\w:./-]{1,160}$/.test(manifest[key]) && !manifest[key].includes('REPLACE_'), 'Invalid stable manifest key: ' + key);
  for (const key of ['sample_only', 'catalogue_approved']) check(typeof manifest[key] === 'boolean', key + ' must be boolean');
  check(!manifest.sample_only || fixture, 'Synthetic packet rejected in business-import mode');
  check(!fixture || manifest.sample_only === true, 'Fixture mode accepts only explicitly synthetic packets');
  const fixtureMarker = /(^|[-:._])(?:synthetic|example|demo|fixture)([-:._]|$)/i;
  check(manifest.sample_only === true || ![manifest.source_namespace, manifest.building_external_key, manifest.packet_id].some(value => typeof value === 'string' && fixtureMarker.test(value)), 'Synthetic identity markers cannot be relabelled as business data');
  if (manifest.sample_only) warnings.push('SYNTHETIC fixture; isolated test building only');
  if (!manifest.catalogue_approved) warnings.push('Catalogue is awaiting approval');
  check(isoDay(manifest.baseline_as_of), 'Invalid baseline_as_of');
  if (manifest.catalogue_approved) check(typeof manifest.approval_ref === 'string' && manifest.approval_ref.trim(), 'Approved catalogue needs an approval reference');
  check(manifest.files && Object.keys(manifest.files).sort().join('|') === Object.keys(HEADERS).sort().join('|'), 'Manifest must declare exactly the seven v2 CSVs');
  for (const [name, header] of Object.entries(HEADERS)) {
    const expected = manifest.files?.[name]?.sha256;
    check(shaPattern.test(expected || ''), name + ': invalid SHA-256');
    check(bytes[name] && sha256(bytes[name]) === expected, name + ': byte hash mismatch');
    try {
      const parsed = parseCSV(new TextDecoder('utf-8', { fatal: true }).decode(bytes[name]));
      check(parsed.headers.join(',') === header, name + ': header/order differs from v2');
      tables[name.slice(0, -4)] = parsed.rows;
      indexes[name.slice(0, -4)] = new Map();
      const identity = header.split(',')[0];
      for (const row of parsed.rows) {
        check(typeof row[identity] === 'string' && /^[\w:./-]{1,200}$/.test(row[identity]), name + ': invalid stable identity');
        check(!indexes[name.slice(0, -4)].has(row[identity]), name + ': duplicate identity ' + row[identity]);
        indexes[name.slice(0, -4)].set(row[identity], row);
      }
    } catch (error) { errors.push(name + ': ' + error.message); tables[name.slice(0, -4)] = []; indexes[name.slice(0, -4)] = new Map(); }
  }
  const { locations, groups, sources, observations, tasks } = indexes;
  const ref = (value, index, label) => check(index.has(value), label + ': unresolved reference ' + value);
  const enumValue = (row, key, allowed, label) => check(allowed.includes(row[key]), label + ': invalid ' + key);
  for (const row of tables.locations) {
    enumValue(row, 'location_type', ['flat', 'communal_floor', 'whole_building'], row.location_key);
    check(row.source_label, row.location_key + ': empty source label');
    check((row.location_type === 'whole_building') === !row.floor_key, row.location_key + ': only whole-building has no floor');
  }
  for (const row of tables.groups) check(row.title && row.comparison_basis && row.comparison_version, row.group_key + ': incomplete comparable group');
  const allowedFiles = new Set(['manifest.json', ...Object.keys(HEADERS)]);
  for (const row of tables.sources) {
    allowedFiles.add(row.file_path);
    check(safeRelativePath(row.file_path), row.source_key + ': unsafe source path');
    check(shaPattern.test(row.sha256) && bytes[row.file_path] && sha256(bytes[row.file_path]) === row.sha256, row.source_key + ': source byte hash mismatch');
    check(isoDay(row.observed_on) && row.observed_on <= manifest.baseline_as_of, row.source_key + ': invalid or future report date');
    check(row.source_type, row.source_key + ': source type required');
  }
  check(Object.keys(bytes).every(name => allowedFiles.has(name)), 'Undeclared packet file');
  const sourceItems = new Set();
  for (const row of tables.observations) {
    const key = row.observation_key;
    ref(row.source_key, sources, key); ref(row.location_key, locations, key);
    check(row.source_task_key && row.raw_description?.trim() && row.source_locator, key + ': missing raw evidence/locator');
    const sourceItemIdentity = [row.source_key, row.location_key, row.source_task_key].join('|');
    check(!sourceItems.has(sourceItemIdentity), key + ': duplicate source-item identity; reconcile conflicting observations first'); sourceItems.add(sourceItemIdentity);
    enumValue(row, 'normalized_state', ['unfinished', 'complete', 'unconfirmed', 'not_applicable'], key);
    enumValue(row, 'evidence_basis', ['reported_progress', 'reported_complete', 'legacy_assumed_or_reported_complete', 'reported_unfinished', 'no_status', 'inferred_omission', 'not_applicable'], key);
    const p = row.progress_percent, s = row.normalized_state, basis = row.evidence_basis;
    check(!p || percentages.has(p), key + ': unsupported percentage');
    check((s === 'complete' && p === '100') || (s === 'unfinished' && p !== '100') || (['unconfirmed', 'not_applicable'].includes(s) && !p), key + ': state/percentage mismatch');
    const raw = row.raw_status.trim().toUpperCase();
    if (['O', 'OPEN', 'P', 'B'].includes(raw)) check(s === 'unfinished' && !p && basis === 'reported_unfinished', key + ': legacy open cannot establish a percentage');
    if (['C', 'COMPLETE'].includes(raw)) check(s === 'complete' && p === '100' && ['reported_complete', 'legacy_assumed_or_reported_complete'].includes(basis), key + ': invalid legacy complete evidence');
    if (p && p !== '100') check(basis === 'reported_progress', key + ': partial progress needs actual observed percentage');
    if (basis === 'reported_progress') check(percentages.has(p) && ['unfinished', 'complete'].includes(s), key + ': recorded percentage missing');
    if (basis === 'reported_unfinished') check(s === 'unfinished' && !p, key + ': binary unfinished has unknown percentage');
    if (['reported_complete', 'legacy_assumed_or_reported_complete', 'inferred_omission'].includes(basis)) check(s === 'complete' && p === '100', key + ': completion evidence requires a complete observation');
    if (basis === 'no_status') check(s === 'unconfirmed' && !p, key + ': blank status cannot establish progress');
    if (basis === 'not_applicable') check(s === 'not_applicable' && !p, key + ': N/A evidence mismatch');
  }
  for (const row of tables.coverage) {
    const key = row.coverage_key; ref(row.source_key, sources, key); ref(row.location_key, locations, key); ref(row.group_key, groups, key);
    enumValue(row, 'coverage_status', ['complete_comparable', 'partial', 'unknown', 'not_covered'], key);
    enumValue(row, 'omission_implies_complete', ['true', 'false'], key); enumValue(row, 'review_status', ['approved', 'pending'], key);
    if (row.omission_implies_complete === 'true') check(row.coverage_status === 'complete_comparable' && row.review_status === 'approved' && row.decision_ref, key + ': omission needs approved comparable coverage');
  }
  for (const row of tables.mappings) {
    const key = row.mapping_key; ref(row.source_key, sources, key); ref(row.location_key, locations, key);
    enumValue(row, 'relationship', ['equivalent', 'renamed', 'split', 'merge', 'new_scope', 'unresolved'], key); enumValue(row, 'review_status', ['approved', 'pending'], key);
    if (row.relationship === 'unresolved') check(row.review_status === 'pending' && !row.target_type && !row.target_key, key + ': unresolved mapping must have no target');
    else { enumValue(row, 'target_type', ['task', 'group'], key); ref(row.target_key, row.target_type === 'task' ? tasks : groups, key); }
    check(tables.observations.some(o => o.source_key === row.source_key && o.source_task_key === row.source_task_key && o.location_key === row.location_key), key + ': mapping lacks source observation');
    if (row.review_status === 'approved') check(row.decision_ref, key + ': approved mapping needs a decision reference');
    if (row.target_type === 'task' && tasks.has(row.target_key)) check(tasks.get(row.target_key).location_key === row.location_key, key + ': task is in another location');
  }
  const taskDescriptions = new Set();
  for (const row of tables.tasks) {
    const key = row.task_key; ref(row.location_key, locations, key); ref(row.group_key, groups, key); ref(row.baseline_observation_key, observations, key);
    check(row.title && row.title.length <= 300 && !/[\r\n]/.test(row.title), key + ': task title must be one line, at most 300 characters');
    const descriptionIdentity = row.location_key + ':' + row.title.trim().replace(/\s+/g, ' ').toLowerCase();
    check(!taskDescriptions.has(descriptionIdentity), key + ': duplicate normalised task description in location'); taskDescriptions.add(descriptionIdentity);
    enumValue(row, 'applicability', ['applicable', 'not_applicable', 'unconfirmed'], key); enumValue(row, 'bc_classification', ['required', 'not_required', 'review'], key);
    enumValue(row, 'progress_knowledge', ['recorded', 'unfinished_unknown', 'unconfirmed', 'not_applicable'], key); enumValue(row, 'completion_kind', ['none', 'exact', 'inferred_window', 'known_by', 'unknown'], key);
    const p = row.progress_percent, k = row.progress_knowledge, app = row.applicability, kind = row.completion_kind;
    check((k === 'recorded' && app === 'applicable' && percentages.has(p)) || (k === 'unfinished_unknown' && app === 'applicable' && !p) || (k === 'unconfirmed' && ['applicable', 'unconfirmed'].includes(app) && !p) || (k === 'not_applicable' && app === 'not_applicable' && !p), key + ': inconsistent applicability/progress');
    check((p === '100' && kind !== 'none') || (p !== '100' && kind === 'none'), key + ': inconsistent completion kind');
    const after = row.completed_after_date, by = row.completed_by_date, exact = row.completed_at, actor = row.completed_by_actor_key;
    if (after) check(isoDay(after), key + ': invalid after date'); if (by) check(isoDay(by) && by <= manifest.baseline_as_of, key + ': invalid by date');
    const exactValid = exact && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(exact) && Number.isFinite(Date.parse(exact)) && isoDay(exact.slice(0, 10));
    if (exact) check(exactValid && londonDay(exact) <= manifest.baseline_as_of, key + ': invalid exact timestamp or after baseline');
    if (kind === 'inferred_window') check(after && by && after < by && !exact && !actor, key + ': window must preserve exclusive lower/inclusive upper bounds');
    if (kind === 'known_by') check(by && !after && !exact && !actor, key + ': known-by must have only an upper bound');
    if (kind === 'exact') check(exactValid && !after && !by, key + ': exact completion requires a timezone timestamp');
    if (['none', 'unknown'].includes(kind)) check(!after && !by && !exact && !actor, key + ': unknown completion cannot invent metadata');
    const observation = observations.get(row.baseline_observation_key);
    if (observation) {
      check(observation.location_key === row.location_key && observation.progress_percent === p, key + ': baseline location/percentage mismatch');
      const state = observation.normalized_state;
      check((state === 'complete' && k === 'recorded' && app === 'applicable' && p === '100') || (state === 'unfinished' && k === (observation.progress_percent ? 'recorded' : 'unfinished_unknown') && app === 'applicable') || (state === 'not_applicable' && k === 'not_applicable' && app === 'not_applicable') || (state === 'unconfirmed' && k === 'unconfirmed' && (app === 'unconfirmed' || (app === 'applicable' && manifest.catalogue_approved && manifest.approval_ref))), key + ': baseline state does not support projection');
      const baselineMappings = tables.mappings.filter(m => m.source_key === observation.source_key && m.source_task_key === observation.source_task_key && m.location_key === row.location_key && m.review_status === 'approved');
      check(baselineMappings.length === 1 && baselineMappings[0].target_type === 'task' && baselineMappings[0].target_key === key && ['equivalent', 'renamed', 'new_scope'].includes(baselineMappings[0].relationship), key + ': baseline requires one unambiguous reviewed exact task scope, not a split/merge inference');
      if (observation.evidence_basis === 'legacy_assumed_or_reported_complete') check(['known_by', 'unknown'].includes(kind), key + ': ambiguous C cannot establish an exact completion');
    }
    if (row.bc_classification === 'review') warnings.push(key + ': BC classification unresolved');
  }
  for (const observation of tables.observations.filter(o => o.evidence_basis === 'inferred_omission')) {
    const mappings = tables.mappings.filter(m => m.source_key === observation.source_key && m.source_task_key === observation.source_task_key && m.location_key === observation.location_key && m.review_status === 'approved' && ['equivalent', 'renamed'].includes(m.relationship));
    const groupKeys = mappings.map(m => m.target_type === 'group' ? m.target_key : tasks.get(m.target_key)?.group_key);
    check(mappings.length && observation.normalized_state === 'complete' && tables.coverage.some(c => c.source_key === observation.source_key && c.location_key === observation.location_key && groupKeys.includes(c.group_key) && c.coverage_status === 'complete_comparable' && c.review_status === 'approved' && c.omission_implies_complete === 'true'), observation.observation_key + ': omission lacks reviewed comparable coverage');
    check(mappings.every(m => m.target_type !== 'task' || tasks.get(m.target_key)?.applicability === 'applicable'), observation.observation_key + ': omission has unknown applicability');
  }
  const digest = sha256(stableJSON(Object.fromEntries(Object.keys(bytes).sort().map(name => [name, sha256(bytes[name])]))));
  return { valid: errors.length === 0, errors, warnings, manifest, tables, digest, parserVersion: PARSER_VERSION, counts: Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, rows.length])), input };
}
