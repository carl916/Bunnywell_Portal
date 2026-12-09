import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, symlink, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { worksDatabase } from './helpers/works-database.mjs';
import { readPacketDirectory, adaptBenchmarkFile } from '../scripts/lib/works-import-files.mjs';
import { validatePacket, parseCSV, csvText, sha256 } from '../src/lib/works/import-contract.mjs';
import { prepareImportPlan } from '../src/lib/works/import-plan.mjs';

const fixturePath = 'tests/fixtures/works-import/packet';
async function packet() { return readPacketDirectory(fixturePath); }
function manifest(p, change) { const m = JSON.parse(Buffer.from(p.files['manifest.json'], 'base64')); change(m); p.files['manifest.json'] = Buffer.from(JSON.stringify(m)).toString('base64'); return p; }
function edit(p, table, change) {
  const name = table + '.csv', parsed = parseCSV(Buffer.from(p.files[name], 'base64').toString('utf8'));
  change(parsed.rows);
  const content = Buffer.from(csvText(parsed.headers, parsed.rows)); p.files[name] = content.toString('base64'); manifest(p, m => { m.files[name].sha256 = sha256(content); }); return p;
}
function mapping(f) { return [{ location_key: 'flat:EX01', portal_location_id: 'flat:' + f.ids.unit }, { location_key: 'communal:G', portal_location_id: 'floor:' + f.ids.ground }].map(row => ({ environment: 'staging', organization_key: 'synthetic-org', building_external_key: 'demo:building', portal_building_id: f.ids.building, mapping_review_ref: 'SYNTHETIC-REVIEW', ...row })); }
async function database(t) {
  const f = await worksDatabase({ imports: true }); t.after(() => f.db.close());
  await f.rows('insert into works_import_test_scopes(building_id,fixture_ref) values($1,$2)', [f.ids.building, 'SYNTHETIC-ISOLATED']);
  f.rpc = async (name, args, actor = 'developer') => {
    await f.as(actor, 'service_role');
    const all = { p_actor: f.ids[actor], p_building: f.ids.building, ...args }, keys = Object.keys(all);
    return (await f.db.query('select public.' + name + '(' + keys.map((key, i) => key + ' => $' + (i + 1)).join(',') + ') as value', Object.values(all))).rows[0].value;
  };
  f.context = () => f.rpc('works_import_context', { p_environment: 'staging' });
  f.prepare = async (p, options = {}) => prepareImportPlan(validatePacket(p, { fixture: true }), mapping(f), await f.context(), { buildingId: f.ids.building, environment: 'staging', fixture: true, ...options });
  f.dry = async (p, options) => { const plan = await f.prepare(p, options); assert.equal(plan.valid, true, plan.errors.join('; ')); return f.rpc('works_import_plan', { p_payload: plan }); };
  f.apply = plan => f.rpc('works_import_apply', { p_plan: plan.plan_id, p_digest: plan.plan_digest, p_decision_ref: 'SYNTHETIC-APPROVED' });
  f.reverse = batch => f.rpc('works_import_reverse', { p_batch: batch.batch_id, p_decision_ref: 'SYNTHETIC-CORRECTION' });
  return f;
}

test('v2 contract preserves percentages, legacy unknown and raw bytes; rejects unsafe/corrupt inputs and business fixtures', async () => {
  const p = await packet(), valid = validatePacket(p, { fixture: true }); assert.equal(valid.valid, true, valid.errors.join('; '));
  assert.equal(valid.tables.tasks[0].progress_percent, '75'); assert.equal(valid.tables.tasks[2].progress_percent, '');
  assert.match(validatePacket(p).errors.join('; '), /Synthetic packet rejected/);
  const corrupted = structuredClone(p); corrupted.files['tasks.csv'] += 'AAAA'; assert.equal(validatePacket(corrupted, { fixture: true }).valid, false);
  const unsafe = structuredClone(p); unsafe.files['../escape'] = ''; assert.match(validatePacket(unsafe, { fixture: true }).errors.join('; '), /Unsafe/);
  const bad = edit(structuredClone(p), 'observations', rows => { rows.find(r => r.raw_status === 'O').progress_percent = '0'; }); assert.match(validatePacket(bad, { fixture: true }).errors.join('; '), /legacy open/);
  const invalid = edit(structuredClone(p), 'tasks', rows => { rows[0].progress_percent = '90'; }); assert.equal(validatePacket(invalid, { fixture: true }).valid, false);
  const duplicate = edit(structuredClone(p), 'tasks', rows => rows.push({ ...rows[0] })); assert.match(validatePacket(duplicate, { fixture: true }).errors.join('; '), /duplicate identity/);
  const tooLong = edit(structuredClone(p), 'tasks', rows => { rows[0].title = 'x'.repeat(301); }); assert.match(validatePacket(tooLong, { fixture: true }).errors.join('; '), /300 characters/);
  const disguised = manifest(structuredClone(p), m => { m.sample_only = false; m.catalogue_approved = true; }); assert.match(validatePacket(disguised).errors.join('; '), /Synthetic identity/);
  const noCoverage = edit(structuredClone(p), 'coverage', rows => { for (const row of rows) row.omission_implies_complete = 'false'; }); assert.match(validatePacket(noCoverage, { fixture: true }).errors.join('; '), /omission/);
  assert.throws(() => parseCSV('a,b\n"bad"junk,x\n'), /after CSV quote/);
  assert.equal(parseCSV('a,b\r\n"quoted, cell","line\nnext"\r\n').rows[0].b, 'line\nnext');
  assert.match(csvText(['title'], [{ title: '=HYPERLINK("bad")' }], true), /'=HYPERLINK/);
});

test('dry run binds environment, location ownership, sample registration and reviewed current scope', async t => {
  const f = await database(t), p = await packet(), context = await f.context(), validated = validatePacket(p, { fixture: true });
  const options = { buildingId: f.ids.building, environment: 'staging', fixture: true };
  const plan = prepareImportPlan(validated, mapping(f), context, options); assert.equal(plan.valid, true, plan.errors.join('; ')); assert.equal(plan.summary.creates, 4); assert.equal(plan.summary.bc_review, 1); assert.equal(plan.summary.unknown_applicability, 1);
  const badMap = mapping(f); badMap[0].portal_location_id = 'flat:' + f.ids.otherUnit; assert.equal(prepareImportPlan(validated, badMap, context, options).valid, false);
  const prodMap = mapping(f); prodMap[0].environment = 'production'; assert.equal(prepareImportPlan(validated, prodMap, context, options).valid, false);
  const duplicateMap = mapping(f); duplicateMap[1].portal_location_id = duplicateMap[0].portal_location_id; assert.equal(prepareImportPlan(validated, duplicateMap, context, options).valid, false);
  assert.equal(prepareImportPlan(validated, mapping(f), { ...context, fixture_permitted: false }, options).valid, false);
  assert.equal(prepareImportPlan(validated, mapping(f), context, { ...options, fixture: false }).valid, false);
  for (const actor of ['contractor', 'representative', 'salesAgent', 'conveyancer', 'resident', 'inactive']) await assert.rejects(f.rpc('works_import_context', { p_environment: 'staging' }, actor), /access denied/);
  await f.as('developer'); await assert.rejects(f.db.query('select works_import_context($1,$2,$3)', [f.ids.developer, f.ids.building, 'staging']), /permission denied/);
});

test('transactional reviewed apply, immutable source retention, receipt repeat and hidden audit', async t => {
  const f = await database(t), p = await packet(), plan = await f.dry(p);
  assert.equal((await f.rows('select count(*)::int n from works_tasks'))[0].n, 0);
  await assert.rejects(f.rpc('works_import_apply', { p_plan: plan.plan_id, p_digest: '0'.repeat(64), p_decision_ref: 'review' }), /Exact reviewed/);
  const receipt = await f.apply(plan); assert.equal(receipt.summary.creates, 4);
  assert.deepEqual(await f.apply(plan), receipt);
  const repeat = await f.dry(p); assert.equal(repeat.repeat, true); assert.deepEqual(repeat.receipt, receipt);
  assert.equal((await f.rows('select count(*)::int n from works_events'))[0].n, 4);
  assert.equal((await f.rows('select count(*)::int n from audit_events'))[0].n, 0);
  const tasks = await f.rows('select * from works_tasks order by task_key');
  assert.equal(tasks.find(r => r.task_key.endsWith(':light')).progress_percent, null);
  assert.equal(tasks.find(r => r.task_key.endsWith(':shower')).completion_evidence.kind, 'inferred_window');
  assert.equal(tasks.find(r => r.task_key.endsWith(':shower')).completion_evidence.completed_after_date, '2026-12-04');
  assert.equal(tasks.find(r => r.task_key.endsWith(':shower')).completion_evidence.completed_at, null);
  assert.equal((await f.rows('select payload from works_import_plans'))[0].payload.input.files['manifest.json'], p.files['manifest.json']);
  await assert.rejects(f.rows('update works_import_records set data=$1', [{}]), /immutable/);
  await f.as('developer'); await assert.rejects(f.db.query('select * from works_import_records'), /permission denied/);
  assert.equal((await f.rows('select count(*)::int n from units'))[0].n, 3);
});

test('stale plans reject later live changes; history-only backfill cannot overwrite progress', async t => {
  const f = await database(t), p = await packet(), plan = await f.dry(p);
  await f.add('Separate live task'); await assert.rejects(f.apply(plan), /stale/);
  const receipt = await f.apply(await f.dry(p));
  const task = (await f.rows("select * from works_tasks where task_key like '%hot-water'"))[0];
  await f.command('progress', { taskId: task.id, expectedRevision: task.revision, progressPercent: 100 });
  const repeat = await f.dry(p); assert.deepEqual(repeat.receipt, receipt, 'exact replay after later live changes returns the original receipt');
  const remapped = mapping(f); remapped[0].portal_location_id = 'flat:' + f.ids.secondUnit;
  assert.match(prepareImportPlan(validatePacket(p, { fixture: true }), remapped, await f.context(), { buildingId: f.ids.building, environment: 'staging', fixture: true }).errors.join('; '), /original reviewed environment mapping/);
  const history = manifest(structuredClone(p), m => { m.packet_id = 'history-002'; m.mode = 'history_only'; });
  const backfill = await f.apply(await f.dry(history)); assert.equal(backfill.summary.history_only, 4);
  const after = (await f.rows('select * from works_tasks where id=$1', [task.id]))[0]; assert.equal(after.progress_percent, 100); assert.equal(after.revision, 2);
  assert.equal((await f.rows('select count(*)::int n from works_history_evidence where active'))[0].n, 5, 'same observations not duplicated by another packet');
  await assert.rejects(f.reverse(receipt), /later import batch/);
  await f.reverse(backfill); await assert.rejects(f.reverse(receipt), /Later live progress/);
});

test('reworded identity reconciles explicitly, stale reconciliation conflicts, immutable evidence needs correction review', async t => {
  const f = await database(t), p = await packet(); await f.apply(await f.dry(p));
  const updated = manifest(edit(structuredClone(p), 'tasks', rows => { rows[0].title = 'Install and commission hot water cylinder (reviewed wording)'; }), m => { m.packet_id = 'reconcile-002'; m.mode = 'reconcile_current'; });
  assert.equal((await f.prepare(updated)).valid, false);
  const plan = await f.dry(updated, { correctionRef: 'RENAME-APPROVED' }), before = (await f.rows("select * from works_tasks where task_key like '%hot-water'"))[0];
  const receipt = await f.apply(plan), after = (await f.rows('select * from works_tasks where id=$1', [before.id]))[0];
  assert.equal(before.id, after.id); assert.equal(after.revision, before.revision + 1); assert.equal(receipt.summary.changes, 1); assert.equal(after.progress_percent, 75);
  assert.equal((await f.rows('select kind from works_events where task_id=$1 order by task_revision desc limit 1', [after.id]))[0].kind, 'metadata');
  await f.reverse(receipt); const restored = (await f.rows('select * from works_tasks where id=$1', [before.id]))[0]; assert.equal(restored.title, before.title); assert.equal(restored.progress_percent, 75);
  const alteredEvidence = manifest(edit(structuredClone(p), 'observations', rows => { rows[0].raw_description += ' corrected'; }), m => { m.packet_id = 'history-correction'; m.mode = 'history_only'; });
  assert.match((await f.prepare(alteredEvidence)).errors.join('; '), /immutable evidence/);
  const context = await f.context(), observation = parseCSV(Buffer.from(alteredEvidence.files['observations.csv'], 'base64').toString()).rows[0];
  const record = context.records.find(r => r.record_type === 'observations' && r.record_key === observation.observation_key);
  const correction = await f.dry(alteredEvidence, { recordCorrections: { ['observations:' + observation.observation_key]: { expected_digest: record.digest, decision_ref: 'SOURCE-CORRECTION' } } });
  const correctedReceipt = await f.apply(correction); assert.equal((await f.rows('select count(*)::int n from works_import_records where previous_record_id is not null'))[0].n, 1);
  assert.equal((await f.rows('select count(*)::int n from works_history_evidence where active=false'))[0].n, 1);
  assert.equal((await f.rows('select count(*)::int n from works_history_evidence where active=true'))[0].n, 5);
  await f.reverse(correctedReceipt);
  assert.equal((await f.rows('select count(*)::int n from works_history_evidence where active=true'))[0].n, 5, 'reversal restores original derived points without deleting raw correction');
});

test('safe reversal appends correction, preserves exact evidence and raw inputs; changed packet identity is rejected', async t => {
  const f = await database(t), p = await packet(), receipt = await f.apply(await f.dry(p));
  const changed = edit(structuredClone(p), 'tasks', rows => { rows[0].title += ' changed'; });
  assert.match((await f.prepare(changed)).errors.join('; '), /Packet ID already exists with different bytes/);
  const reversal = await f.reverse(receipt); assert.equal(reversal.preserved_raw_evidence, true); assert.deepEqual(await f.reverse(receipt), reversal);
  assert.equal((await f.rows("select count(*)::int n from works_tasks where applicability='not_applicable'"))[0].n, 4);
  assert.equal((await f.rows('select count(*)::int n from works_events'))[0].n, 8);
  assert.equal((await f.rows('select count(*)::int n from works_history_evidence where active'))[0].n, 0);
  assert.equal((await f.rows('select count(*)::int n from works_import_records'))[0].n > 0, true);
  await assert.rejects(f.apply({ plan_id: receipt.plan_id, plan_digest: receipt.plan_digest }), /reversed/);
});

test('binary-only historical snapshots have no percentage; split mappings never clone completion credit', async t => {
  const f = await database(t), p = await packet();
  const plan = await f.prepare(p);
  const binary = plan.evidence.filter(e => e.observed_on < '2026-12-09'); assert.equal(binary.length, 2); assert.equal(binary.reduce((n, e) => n + e.recorded, 0), 0); assert.equal(binary.reduce((n, e) => n + e.progress_sum, 0), 0);
  assert.equal(plan.evidence.find(e => e.observed_on === '2026-12-09' && e.comparison_key.includes('hot-water')).progress_sum, 75);
  const split = edit(structuredClone(p), 'mappings', rows => { rows[0].relationship = 'split'; });
  const splitPlan = await f.prepare(split); assert.equal(splitPlan.valid, true, splitPlan.errors.join('; ')); assert.equal(splitPlan.summary.excluded_from_comparisons, 1);
  assert.equal(splitPlan.evidence.some(e => e.observed_on === '2026-12-04'), false);
  const merged = edit(structuredClone(p), 'mappings', rows => { rows[0].target_type = 'group'; rows[0].target_key = 'group:shower'; rows[0].relationship = 'merge'; });
  assert.equal((await f.prepare(merged)).evidence.some(e => e.observed_on === '2026-12-04'), false, 'group merge is not treated as one complete group without reconciled aggregate evidence');
  const partlyCovered = manifest(structuredClone(p), m => { m.catalogue_approved = true; });
  const coveragePlan = await f.prepare(partlyCovered);
  assert.equal(coveragePlan.baseline_changes.find(b => b.location_id === 'flat:' + f.ids.unit).state, 'partial', 'one covered group is not an entire confirmed baseline');
});

test('CSV/XLSX adapters share canonical validation, support mapped columns, reject formulas and path escapes', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'works-import-')); t.after(() => rm(directory, { recursive: true, force: true }));
  const source = path.join(directory, 'list.csv');
  await writeFile(source, 'Ref,Kind,Flat,Description,Progress,BC,Applies,Date\nfinish-a,flat,X1,Test task,75,Yes,Yes,2026-12-09\n');
  const config = { source_namespace: 'SYNTHETIC-ADAPTER', building_external_key: 'test:building', packet_id: 'adapter-1', review_ref: 'SYNTHETIC-REVIEW', sample_only: true, catalogue_approved: true, approval_ref: 'SYNTHETIC-REVIEW', location_floors: { 'flat:X1': 'G' }, columns: { task_reference: 'Ref', location_type: 'Kind', location_code: 'Flat', task_description: 'Description', progress_percent: 'Progress', building_control: 'BC', applicability: 'Applies', as_of_date: 'Date' } };
  const result = await adaptBenchmarkFile(source, config, path.join(directory, 'packet')); assert.equal(result.counts.tasks, 1);
  const loaded = validatePacket(await readPacketDirectory(path.join(directory, 'packet')), { fixture: true }); assert.equal(loaded.valid, true); assert.equal(loaded.tables.tasks[0].progress_percent, '75'); assert.equal(loaded.tables.coverage.length, 0);
  const { default: ExcelJS } = await import('exceljs'); const workbook = new ExcelJS.Workbook(), sheet = workbook.addWorksheet('Tasks');
  sheet.addRow(['Ref','Kind','Flat','Description','Progress','BC','Applies','Date']); sheet.addRow(['finish-a','flat','X1','Test task',75,'Yes','Yes','2026-12-09']);
  const xlsx = path.join(directory, 'list.xlsx'); await workbook.xlsx.writeFile(xlsx);
  assert.equal((await adaptBenchmarkFile(xlsx, config, path.join(directory, 'xlsx-packet'))).counts.tasks, 1);
  const delayedWorkbook = new ExcelJS.Workbook(), delayedSheet = delayedWorkbook.addWorksheet('Final revised');
  delayedSheet.getRow(3).values = ['Ref','Kind','Flat','Description','Progress','BC','Applies','Date'];
  delayedSheet.getRow(6).values = ['finish-a','flat','X1','Test task',75,'Yes','Yes','2026-12-09'];
  const delayed = path.join(directory, 'delayed.xlsx'); await delayedWorkbook.xlsx.writeFile(delayed);
  await adaptBenchmarkFile(delayed, { ...config, header_row: 3 }, path.join(directory, 'delayed-packet'));
  const delayedPacket = validatePacket(await readPacketDirectory(path.join(directory, 'delayed-packet')), { fixture: true });
  assert.equal(delayedPacket.tables.observations[0].source_locator, 'Final revised!row:6');
  sheet.getCell('E2').value = { formula: '50+25', result: 75 }; await workbook.xlsx.writeFile(xlsx);
  await assert.rejects(adaptBenchmarkFile(xlsx, config, path.join(directory, 'formula-packet')), /formulas/);
  const outside = path.join(directory, 'outside.txt'); await writeFile(outside, 'private'); await mkdir(path.join(directory, 'escape')); await symlink(outside, path.join(directory, 'escape', 'manifest.json'));
  await assert.rejects(readPacketDirectory(path.join(directory, 'escape')), /Unsafe/);
});
