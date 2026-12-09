import { readFile, realpath, lstat, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { HEADERS, MAX_PACKET_BYTES, MAX_ROWS, safeRelativePath, parseCSV, csvText, sha256, validatePacket } from '../../src/lib/works/import-contract.mjs';

export async function readPacketDirectory(directory) {
  const root = await realpath(directory);
  let total = 0;
  const read = async name => {
    if (!safeRelativePath(name)) throw Error('Unsafe packet path: ' + name);
    const file = path.join(root, name), resolved = await realpath(file), stat = await lstat(file);
    if (!resolved.startsWith(root + path.sep) || !stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_PACKET_BYTES || total + stat.size > MAX_PACKET_BYTES) throw Error('Unsafe or oversized packet file: ' + name);
    const bytes = await readFile(file); total += bytes.length;
    if (total > MAX_PACKET_BYTES) throw Error('Packet exceeds 3 MiB; split reviewed source batches');
    return bytes;
  };
  const manifest = await read('manifest.json'), parsed = JSON.parse(manifest.toString('utf8'));
  if (!parsed.files || Object.keys(parsed.files).some(name => !Object.hasOwn(HEADERS, name))) throw Error('Unknown canonical file');
  const files = { 'manifest.json': manifest.toString('base64') };
  for (const name of Object.keys(HEADERS)) { const file = await read(name); files[name] = file.toString('base64'); }
  const sources = parseCSV(Buffer.from(files['sources.csv'], 'base64').toString('utf8')).rows;
  for (const source of sources) if (!Object.hasOwn(files, source.file_path)) { if (Object.keys(files).length >= 300) throw Error('Too many packet files'); const file = await read(source.file_path); files[source.file_path] = file.toString('base64'); }
  if (total > MAX_PACKET_BYTES) throw Error('Packet exceeds 3 MiB; split reviewed source batches');
  return { files };
}

/** Configurable modern final-list adapter. Never evaluates formulas or macros. */
export async function adaptBenchmarkFile(filename, configuration, destination) {
  const bytes = await readFile(filename);
  if (bytes.length > MAX_PACKET_BYTES) throw Error('Benchmark source exceeds 3 MiB');
  let rows, actualSheetName = 'CSV logical record';
  const extension = path.extname(filename).toLowerCase();
  if (extension === '.csv') rows = parseCSV(new TextDecoder('utf-8', { fatal: true }).decode(bytes), { preserveCells: true }).rows.map((data, index) => ({ data, sourceRow: index + 2 }));
  else if (extension === '.xlsx') {
    const { default: JSZip } = await import('jszip');
    const zip = await JSZip.loadAsync(bytes, { checkCRC32: false });
    let expanded = 0;
    for (const [name, entry] of Object.entries(zip.files)) {
      if (!safeRelativePath(name.replace(/\/$/, '')) || (entry.unsafeOriginalName && !safeRelativePath(entry.unsafeOriginalName.replace(/\/$/, ''))) || /vbaProject|externalLinks/i.test(name)) throw Error('Macros, external links or unsafe XLSX entries are unsupported');
      expanded += entry._data?.uncompressedSize || 0;
    }
    if (expanded > 32 * 1024 * 1024 || Object.keys(zip.files).length > 500) throw Error('XLSX expansion limit exceeded');
    const { default: ExcelJS } = await import('exceljs'); const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(bytes);
    const sheet = configuration.sheet ? workbook.getWorksheet(configuration.sheet) : workbook.worksheets[0];
    if (!sheet) throw Error('Configured workbook sheet is unavailable');
    actualSheetName = sheet.name;
    const value = cell => {
      if (cell.formula || cell.value?.formula || cell.value?.sharedFormula) throw Error('Spreadsheet formulas are not accepted; export reviewed values');
      if (cell.value instanceof Date) return cell.value.toISOString().slice(0, 10);
      if (cell.value && typeof cell.value === 'object') {
        if (cell.value.richText) return cell.value.richText.map(item => item.text).join('');
        if (typeof cell.value.text === 'string') return cell.value.text;
        throw Error('Unsupported spreadsheet cell value');
      }
      return cell.value == null ? '' : String(cell.value);
    };
    const headerRow = Number(configuration.header_row || 1), headers = [];
    if (!Number.isSafeInteger(headerRow) || headerRow < 1 || headerRow > 1000 || sheet.rowCount > MAX_ROWS + headerRow) throw Error('Worksheet row/header limit exceeded');
    sheet.getRow(headerRow).eachCell({ includeEmpty: true }, cell => headers.push(value(cell)));
    if (new Set(headers).size !== headers.length || headers.some(header => !header)) throw Error('Spreadsheet headers must be unique and nonblank');
    rows = [];
    sheet.eachRow((row, number) => { if (number > headerRow) rows.push({ data: Object.fromEntries(headers.map((header, i) => [header, value(row.getCell(i + 1))])), sourceRow: number }); });
  } else throw Error('Only CSV and .xlsx final lists are supported; macros are not accepted');
  const config = configuration;
  for (const key of ['source_namespace', 'building_external_key', 'packet_id', 'review_ref']) if (!config[key]) throw Error('Adapter configuration requires ' + key);
  const columns = { task_reference: 'task_reference', location_type: 'location_type', location_code: 'location_code', task_description: 'task_description', progress_percent: 'progress_percent', building_control: 'building_control', applicability: 'applicability', as_of_date: 'as_of_date', ...config.columns };
  const tables = Object.fromEntries(Object.keys(HEADERS).map(name => [name.slice(0, -4), []]));
  const locations = new Map(), groups = new Map(), sources = new Map(), tasks = new Map(), observations = new Set();
  const sourcePath = 'sources/benchmark-final-list' + extension;
  for (const { data: source, sourceRow } of rows) {
    const row = Object.fromEntries(Object.entries(columns).map(([key, column]) => [key, String(source[column] ?? '').trim()]));
    if (Object.values(row).every(value => !value)) continue;
    const reference = row.task_reference || config.identity_assignments?.find(entry => entry.location_code === row.location_code && entry.description === row.task_description)?.task_reference;
    if (!reference || !row.location_code) throw Error('Row ' + sourceRow + ' needs a reviewed stable task reference and location');
    const prefix = row.location_type === 'flat' ? 'flat' : row.location_type === 'communal_floor' ? 'communal' : row.location_type === 'whole_building' ? 'whole' : null;
    if (!prefix) throw Error('Row ' + sourceRow + ': invalid location_type');
    const locationKey = prefix + ':' + row.location_code, taskKey = 'task:' + locationKey + ':' + reference;
    const floor = row.location_type === 'whole_building' ? '' : config.location_floors?.[locationKey];
    if (floor === undefined) throw Error(locationKey + ': reviewed floor mapping required');
    locations.set(locationKey, { location_key: locationKey, location_type: row.location_type, source_label: row.location_code, floor_key: floor });
    const group = config.groups?.[reference] || { group_key: 'group:' + reference, title: row.task_description, comparison_basis: 'Reviewed task scope ' + reference, comparison_version: '1' };
    groups.set(group.group_key, group);
    const sourceKey = 'benchmark:' + row.as_of_date;
    sources.set(sourceKey, { source_key: sourceKey, file_path: sourcePath, sha256: sha256(bytes), observed_on: row.as_of_date, source_type: 'benchmark_final_list', evidence_note: 'Reviewed values; raw file retained. ' + config.review_ref });
    const observationKey = 'obs:' + sourceKey + ':' + taskKey;
    if (observations.has(observationKey)) throw Error('Duplicate task/date row: ' + taskKey);
    observations.add(observationKey);
    const applicability = { yes: 'applicable', no: 'not_applicable', unconfirmed: 'unconfirmed' }[row.applicability.toLowerCase()];
    const bc = { yes: 'required', no: 'not_required', review: 'review' }[row.building_control.toLowerCase()];
    if (!applicability || !bc) throw Error(taskKey + ': applicability and BC must be explicitly reviewed');
    const p = row.progress_percent.replace(/%$/, '');
    if (p && !['0', '25', '50', '75', '100'].includes(p)) throw Error(taskKey + ': invalid modern percentage; legacy tokens need reviewed historical preparation');
    if (p && applicability !== 'applicable') throw Error(taskKey + ': percentage cannot establish unknown/N/A applicability');
    const state = applicability === 'not_applicable' ? 'not_applicable' : !p ? 'unconfirmed' : p === '100' ? 'complete' : 'unfinished';
    const observation = { observation_key: observationKey, source_key: sourceKey, location_key: locationKey, source_task_key: reference, raw_description: String(source[columns.task_description] ?? ''), raw_status: String(source[columns.progress_percent] ?? ''), raw_bc: String(source[columns.building_control] ?? ''), normalized_state: state, progress_percent: p, evidence_basis: p ? 'reported_progress' : state === 'not_applicable' ? 'not_applicable' : 'no_status', source_locator: actualSheetName + '!row:' + sourceRow };
    tables.observations.push(observation);
    tables.mappings.push({ mapping_key: 'map:' + observationKey, source_key: sourceKey, source_task_key: reference, location_key: locationKey, target_type: 'task', target_key: taskKey, relationship: 'equivalent', review_status: 'approved', decision_ref: config.review_ref });
    const task = { task_key: taskKey, location_key: locationKey, group_key: group.group_key, title: row.task_description, applicability, progress_percent: p, progress_knowledge: applicability === 'not_applicable' ? 'not_applicable' : p ? 'recorded' : 'unconfirmed', bc_classification: bc, baseline_observation_key: observationKey, completion_kind: p === '100' ? 'known_by' : 'none', completed_at: '', completed_after_date: '', completed_by_date: p === '100' ? row.as_of_date : '', completed_by_actor_key: '', observed_on: row.as_of_date };
    if (!tasks.has(taskKey) || tasks.get(taskKey).observed_on < row.as_of_date) tasks.set(taskKey, task);
  }
  tables.locations = [...locations.values()]; tables.groups = [...groups.values()]; tables.sources = [...sources.values()]; tables.tasks = [...tasks.values()];
  const manifest = { schema_version: 'forum-works-import/v2', source_namespace: config.source_namespace, building_external_key: config.building_external_key, packet_id: config.packet_id, timezone: 'Europe/London', mode: config.mode || 'initialize_current', baseline_as_of: config.baseline_as_of || [...sources.values()].map(s => s.observed_on).sort().at(-1), sample_only: config.sample_only === true, catalogue_approved: config.catalogue_approved === true, approval_ref: config.approval_ref || '', files: {} };
  const files = { [sourcePath]: bytes.toString('base64') };
  for (const [name, header] of Object.entries(HEADERS)) { const csv = Buffer.from(csvText(header.split(','), tables[name.slice(0, -4)])); files[name] = csv.toString('base64'); manifest.files[name] = { sha256: sha256(csv) }; }
  files['manifest.json'] = Buffer.from(JSON.stringify(manifest, null, 2) + '\n').toString('base64');
  const result = validatePacket({ files }, { fixture: manifest.sample_only });
  if (!result.valid) throw Error('Prepared packet is invalid: ' + result.errors.join('; '));
  await mkdir(destination, { recursive: true });
  for (const [name, encoded] of Object.entries(files)) { await mkdir(path.dirname(path.join(destination, name)), { recursive: true }); await writeFile(path.join(destination, name), Buffer.from(encoded, 'base64'), { flag: 'wx' }); }
  return { packet_id: manifest.packet_id, digest: result.digest, counts: result.counts, warnings: result.warnings, note: 'Coverage remains unconfirmed until separately reviewed; this adapter does not infer completion from absent rows.' };
}
