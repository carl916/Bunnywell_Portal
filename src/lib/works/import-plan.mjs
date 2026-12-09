import { sha256, stableJSON, PARSER_VERSION } from './import-contract.mjs';

export const MAPPING_VERSION = 'works-target-map/v1';
export function prepareImportPlan(validated, mapping, context, options = {}) {
  if (!validated.valid) throw Error('Invalid packet: ' + validated.errors.join('; '));
  const { manifest: m, tables: t } = validated;
  const errors = [], warnings = [...validated.warnings], changes = [], evidence = [];
  const check = (ok, message) => { if (!ok) errors.push(message); return ok; };
  check(context.building_id === options.buildingId && context.environment === options.environment, 'Target environment/building mismatch');
  check(Array.isArray(mapping) && mapping.length === t.locations.length, 'Exactly one reviewed mapping is required per location');
  const targetLocations = new Map((context.locations || []).map(location => [location.id, location]));
  const mappings = new Map(); const destinations = new Set();
  for (const row of mapping || []) {
    const expectedKeys = ['environment', 'organization_key', 'building_external_key', 'portal_building_id', 'location_key', 'portal_location_id', 'mapping_review_ref'];
    check(expectedKeys.every(key => typeof row[key] === 'string' && row[key].trim()), 'Mapping row is incomplete');
    check(row.environment === options.environment && row.portal_building_id === options.buildingId && row.building_external_key === m.building_external_key, row.location_key + ': environment or building mismatch');
    check(!mappings.has(row.location_key) && !destinations.has(row.portal_location_id), row.location_key + ': ambiguous/duplicate destination');
    const location = targetLocations.get(row.portal_location_id), source = t.locations.find(l => l.location_key === row.location_key);
    check(location && source, row.location_key + ': unknown existing location');
    if (location && source) check(location.type === source.location_type, row.location_key + ': target location type mismatch');
    mappings.set(row.location_key, row); destinations.add(row.portal_location_id);
  }
  if (options.fixture) check(m.sample_only && context.fixture_permitted === true, 'Synthetic packet requires an explicitly registered isolated fixture building');
  else { check(!m.sample_only, 'Synthetic packet rejected in business-import mode'); check(!context.fixture_permitted, 'Registered synthetic test scope cannot receive business imports'); if (m.mode !== 'history_only') check(m.catalogue_approved && m.approval_ref, 'Current catalogue/applicability approval is required'); }
  const packet = (context.batches || []).find(b => b.source_namespace === m.source_namespace && b.packet_id === m.packet_id);
  if (packet) {
    check(packet.packet_digest === validated.digest, 'Packet ID already exists with different bytes; use a new reviewed correction packet');
    check(!packet.reversed, 'Packet was reversed; a new reviewed packet identity is required');
    check(packet.receipt?.mapping_digest === sha256(stableJSON(mapping)), 'Repeated packet requires its original reviewed environment mapping');
    // Replaying an accepted packet is a receipt lookup, never a reconciliation
    // with progress entered subsequently by contractors.
    if (!errors.length) return {
      valid: true, errors, warnings, environment: options.environment, building_id: options.buildingId,
      source_namespace: m.source_namespace, packet_id: m.packet_id, packet_digest: validated.digest,
      mapping_digest: packet.receipt.mapping_digest, plan_digest: packet.receipt.plan_digest,
      expected_target_revision: context.target_revision, fixture: Boolean(options.fixture),
      summary: packet.receipt.summary, changes: [], baseline_changes: [], record_plans: [], evidence: [],
      repeat_receipt: packet.receipt, input: validated.input, mapping,
    };
  }
  const current = new Map((context.tasks || []).filter(task => task.source_namespace === m.source_namespace).map(task => [task.task_key, task]));
  const sourceObservations = new Map(t.observations.map(o => [o.observation_key, o]));
  const sources = new Map(t.sources.map(s => [s.source_key, s]));
  const groups = new Map(t.groups.map(g => [g.group_key, g]));
  const byLocation = new Map(t.locations.map(l => [l.location_key, { location_key: l.location_key, portal_location_id: mappings.get(l.location_key)?.portal_location_id, floor_key: l.floor_key, tasks: 0, applicable: 0, unknown_applicability: 0, unrecorded: 0, fully_complete: 0, bc_review: 0, excluded: 0 }]));
  const correctionRef = typeof options.correctionRef === 'string' ? options.correctionRef.trim() : '';
  for (const task of t.tasks) {
    const observation = sourceObservations.get(task.baseline_observation_key), target = mappings.get(task.location_key)?.portal_location_id;
    const previous = current.get(task.task_key), summary = byLocation.get(task.location_key);
    const completion = task.progress_percent === '100' ? { kind: task.completion_kind, completed_at: task.completed_at || null, completed_after_date: task.completed_after_date || null, completed_by_date: task.completed_by_date || null, performer_key: task.completed_by_actor_key || null, source_namespace: m.source_namespace, source_key: observation.source_key, observation_key: observation.observation_key, evidence_basis: observation.evidence_basis } : {};
    const next = { location_id: target, source_namespace: m.source_namespace, task_key: task.task_key, group_key: task.group_key, title: task.title, applicability: task.applicability, progress_percent: task.progress_percent === '' ? null : Number(task.progress_percent), progress_knowledge: task.progress_knowledge, bc_classification: task.bc_classification, completion_evidence: completion, percentage_basis: observation.evidence_basis === 'reported_progress' ? 'reported_progress' : task.progress_percent === '100' ? 'legacy_complete' : 'none' };
    if (task.completed_by_actor_key) warnings.push(task.task_key + ': original performer key retained as provenance only; no user identity is invented');
    summary.tasks++; summary.applicable += Number(task.applicability === 'applicable'); summary.unknown_applicability += Number(task.applicability === 'unconfirmed'); summary.excluded += Number(task.applicability === 'not_applicable'); summary.unrecorded += Number(task.applicability === 'applicable' && task.progress_percent === ''); summary.fully_complete += Number(task.progress_percent === '100'); summary.bc_review += Number(task.bc_classification === 'review');
    const same = previous && Object.keys(next).every(key => stableJSON(previous[key] ?? null) === stableJSON(next[key] ?? null));
    let action = m.mode === 'history_only' ? 'history_only' : !previous ? 'create' : same ? 'skip' : 'change';
    if (previous && previous.location_id !== target) { check(false, task.task_key + ': stable identity cannot move to another location'); action = 'conflict'; }
    if (action === 'change') {
      if (m.mode !== 'reconcile_current') { check(false, task.task_key + ': initialize_current cannot overwrite an existing task'); action = 'conflict'; }
      else if (!correctionRef) { check(false, task.task_key + ': reconciliation needs an explicit correction decision reference'); action = 'conflict'; }
    }
    if (action === 'create') {
      const normalized = task.title.trim().replace(/\s+/g, ' ').toLowerCase();
      const collision = (context.tasks || []).find(existing => existing.location_id === target && existing.applicability !== 'not_applicable' && existing.title.trim().replace(/\s+/g, ' ').toLowerCase() === normalized);
      if (collision) { check(false, task.task_key + ': existing title has a different stable identity; review mapping instead of duplicating'); action = 'conflict'; }
    }
    changes.push({ action, task_key: task.task_key, expected_revision: previous?.revision ?? null, previous: previous || null, next });
  }
  const recordPlans = [];
  const records = new Map((context.records || []).filter(r => r.source_namespace === m.source_namespace).map(r => [r.record_type + ':' + r.record_key, r]));
  for (const type of ['locations', 'groups', 'sources', 'observations', 'coverage', 'mappings']) {
    for (const row of t[type]) {
      const key = row[Object.keys(row)[0]], digest = sha256(stableJSON(row)), previous = records.get(type + ':' + key);
      const correction = options.recordCorrections?.[type + ':' + key];
      let action = !previous ? 'create' : previous.digest === digest ? 'skip' : 'correct';
      if (action === 'correct' && !(correction?.expected_digest === previous.digest && typeof correction.decision_ref === 'string' && correction.decision_ref.trim())) { check(false, type + ':' + key + ': changed immutable evidence needs its expected digest and reviewed correction decision'); action = 'conflict'; }
      recordPlans.push({ record_type: type, record_key: key, digest, data: row, action, previous_record_id: previous?.id ?? null, decision_ref: correction?.decision_ref || null });
    }
  }
  // Historical points are source observations, never import-time progress events.
  // Split/merge mappings remain retained raw evidence unless represented once by
  // an approved comparable group; they never clone one completion into children.
  let retained = 0, excluded = 0;
  for (const observation of t.observations) {
    const candidates = t.mappings.filter(map => map.source_key === observation.source_key && map.source_task_key === observation.source_task_key && map.location_key === observation.location_key && map.review_status === 'approved');
    const safe = candidates.filter(map => ['equivalent', 'renamed', 'new_scope'].includes(map.relationship));
    if (candidates.length !== 1 || safe.length !== 1) { excluded++; continue; }
    const map = safe[0], task = map.target_type === 'task' ? t.tasks.find(task => task.task_key === map.target_key) : null;
    const group = groups.get(map.target_type === 'group' ? map.target_key : task?.group_key);
    const comparison = [map.target_key, group?.comparison_version || 'unreviewed'].join('@');
    const sameScope = t.mappings.filter(other => other.source_key === map.source_key && other.location_key === map.location_key && other.target_type === map.target_type && other.target_key === map.target_key && other.review_status === 'approved');
    if (sameScope.length !== 1) { excluded++; continue; }
    const applicable = ['complete', 'unfinished'].includes(observation.normalized_state) ? 1 : 0;
    const actual = observation.evidence_basis === 'reported_progress' && observation.progress_percent !== '' && applicable === 1;
    evidence.push({ source_namespace: m.source_namespace, source_key: observation.source_key, observed_on: sources.get(observation.source_key).observed_on, location_id: mappings.get(observation.location_key)?.portal_location_id, comparison_key: comparison, basis: map.target_type, applicable, fully_complete: observation.normalized_state === 'complete' ? 1 : 0, recorded: actual ? 1 : 0, progress_sum: actual ? Number(observation.progress_percent) : 0, bc_required: task?.bc_classification === 'review' || !task ? null : task.bc_classification === 'required', comparable: t.coverage.some(c => c.source_key === observation.source_key && c.location_key === observation.location_key && c.group_key === group?.group_key && c.review_status === 'approved' && c.coverage_status === 'complete_comparable'), notes: observation.evidence_basis === 'reported_progress' ? 'Observed percentage; coverage is shown separately.' : 'Binary/date evidence only; no historical percentage is inferred.' });
    retained++;
  }
  const baselineChanges = m.mode === 'history_only' ? [] : t.locations.map(location => {
    const summary = byLocation.get(location.location_key);
    const locationTasks = t.tasks.filter(task => task.location_key === location.location_key);
    // Every expected group must have comparable coverage on the baseline date.
    // One covered group cannot establish a complete flat baseline.
    const confirmed = m.catalogue_approved && locationTasks.length > 0 && locationTasks.every(task => {
      const sourceKey = sourceObservations.get(task.baseline_observation_key)?.source_key;
      return sources.get(sourceKey)?.observed_on === m.baseline_as_of && t.coverage.some(c => c.location_key === location.location_key && c.group_key === task.group_key && c.source_key === sourceKey && c.coverage_status === 'complete_comparable' && c.review_status === 'approved' && c.decision_ref);
    });
    return { location_id: summary.portal_location_id, state: confirmed && summary.unknown_applicability === 0 ? 'confirmed' : summary.tasks > 0 ? 'partial' : 'awaiting' };
  });
  // Explicit evidence corrections replace only their derived historical points;
  // the previous raw records and exact bytes remain immutable and reversible.
  const correctedSources = new Set();
  for (const record of recordPlans.filter(record => record.action === 'correct')) {
    const prior = records.get(record.record_type + ':' + record.record_key);
    if (['sources', 'observations', 'coverage', 'mappings'].includes(record.record_type)) {
      if (record.data.source_key) correctedSources.add(record.data.source_key);
      if (prior?.data?.source_key) correctedSources.add(prior.data.source_key);
    }
    if (record.record_type === 'groups') {
      for (const map of t.mappings) if ((map.target_type === 'group' && map.target_key === record.record_key) || (map.target_type === 'task' && t.tasks.find(task => task.task_key === map.target_key)?.group_key === record.record_key)) correctedSources.add(map.source_key);
    }
  }
  const replacedEvidence = (context.history_evidence || []).filter(row => row.source_namespace === m.source_namespace && correctedSources.has(row.source_key));
  // A correction packet must include the full reviewed source population that it
  // replaces; otherwise unaffected points could disappear from reporting.
  for (const prior of replacedEvidence) check(evidence.some(row => row.source_key === prior.source_key && row.location_id === prior.location_id && row.basis === prior.basis && row.comparison_key.split('@')[0] === prior.comparison_key.split('@')[0]), 'Evidence correction requires the full reviewed source population: ' + prior.source_key);
  const resultingTasks = new Map((context.tasks || []).map(task => [task.source_namespace + ':' + task.task_key, task]));
  for (const change of changes.filter(change => ['create', 'change'].includes(change.action))) resultingTasks.set(change.next.source_namespace + ':' + change.task_key, change.next);
  const resultingLocations = (context.locations || []).map(location => {
    const population = [...resultingTasks.values()].filter(task => task.location_id === location.id);
    const applicable = population.filter(task => task.applicability === 'applicable'), recorded = applicable.filter(task => task.progress_percent != null);
    return { location_id: location.id, label: location.label, applicable: applicable.length, fully_complete: applicable.filter(task => task.progress_percent === 100).length, remaining: applicable.filter(task => task.progress_percent !== 100).length, recorded: recorded.length, progress: recorded.length ? recorded.reduce((sum, task) => sum + Number(task.progress_percent), 0) / recorded.length : null, unknown_applicability: population.filter(task => task.applicability === 'unconfirmed').length, bc_review: population.filter(task => task.applicability !== 'not_applicable' && task.bc_classification === 'review').length, baseline: baselineChanges.find(b => b.location_id === location.id)?.state || (context.baselines || []).find(b => b.location_id === location.id)?.state || 'awaiting' };
  });
  const plan = {
    valid: errors.length === 0, errors, warnings, parser_version: PARSER_VERSION, mapping_version: MAPPING_VERSION,
    environment: options.environment, building_id: options.buildingId, source_namespace: m.source_namespace, building_external_key: m.building_external_key,
    packet_id: m.packet_id, packet_digest: validated.digest, mapping_digest: sha256(stableJSON(mapping)), mode: m.mode,
    fixture: Boolean(options.fixture), catalogue_approval_ref: m.approval_ref || null, correction_ref: correctionRef || null,
    expected_target_revision: context.target_revision, changes, record_plans: recordPlans, evidence, replaced_evidence_ids: replacedEvidence.map(row => row.id), baseline_changes: baselineChanges, resulting_locations: resultingLocations,
    summary: { creates: changes.filter(c => c.action === 'create').length, changes: changes.filter(c => c.action === 'change').length, skips: changes.filter(c => c.action === 'skip').length, conflicts: changes.filter(c => c.action === 'conflict').length, history_only: changes.filter(c => c.action === 'history_only').length, retained_observations: retained, excluded_from_comparisons: excluded, raw_observations: t.observations.length, sources: t.sources.length, pending_mappings: t.mappings.filter(m => m.review_status === 'pending').length, bc_review: t.tasks.filter(t => t.bc_classification === 'review').length, unknown_applicability: t.tasks.filter(t => t.applicability === 'unconfirmed').length, by_location: [...byLocation.values()] },
    repeat_receipt: packet && packet.packet_digest === validated.digest && !packet.reversed ? packet.receipt : null,
  };
  return { ...plan, plan_digest: sha256(stableJSON(plan)), input: validated.input, mapping };
}
