import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTypescriptModule } from './helpers/load-typescript-module.mjs';

const building = crypto.randomUUID(), actor = crypto.randomUUID(), planId = crypto.randomUUID();
class ReadError extends Error {
  constructor(message, status = 403) { super(message); this.status = status; }
}
function harness({ role = 'developer', enabled = true, integration = false, authError, checkError, validation, plan, response } = {}) {
  const calls = [], checks = [], clients = [], validations = [];
  const context = { building_id: building, environment: integration ? 'integration' : 'staging', tasks: [], target_revision: 'r1' };
  const viewer = { profile: { id: actor, role }, revision: 'current-access', token: 'verified-user-token' };
  const overrides = {
    'server-only': {},
    '@/lib/workspace/server': {
      ReadError, viewer: async () => { if (authError) throw authError; return viewer; },
      check: async v => { assert.equal(v, viewer); checks.push(1); if (checkError) throw checkError; },
    },
    '@/lib/workspace/staging': { worksWritesEnabled: () => enabled, hostedIntegration: integration },
    '@/lib/workspace/operations-fetch': { operationsFetch: (id, scope, service) => {
      assert.equal(id, actor); assert.equal(scope.buildingId, building); assert.equal(service, true); return 'scoped-transport';
    } },
    '@/lib/supabase/admin': { createSupabaseServiceRoleClient: (transport, verifiedActor) => {
      clients.push({ transport, verifiedActor });
      assert.equal(transport, 'scoped-transport'); assert.equal(verifiedActor, actor);
      return { rpc: async (name, args) => {
        calls.push({ name, args });
        return response?.(name, args) || { data: name === 'works_import_context' ? context : { plan_id: planId, plan_digest: 'b'.repeat(64) }, error: null };
      } };
    } },
    './import-contract.mjs': { MAX_PACKET_BYTES: 3 * 1024 * 1024, validatePacket: (packet, options) => {
      validations.push({ packet, options }); return validation || { valid: true, tables: {}, input: packet };
    } },
    './import-plan.mjs': { prepareImportPlan: (packet, mapping, state, options) => {
      assert.equal(state, context); assert.equal(options.buildingId, building);
      assert.equal(options.environment, integration ? 'integration' : 'staging');
      return plan || { valid: true, packet_digest: 'a'.repeat(64), plan_digest: 'b'.repeat(64), summary: { creates: 1 }, errors: [] };
    } },
  };
  const service = loadTypescriptModule('src/lib/works/import-service.ts', { overrides });
  const route = loadTypescriptModule('src/app/workspace/works-import/route.ts', { overrides: { ...overrides, '@/lib/works/import-service': service } });
  return { route, calls, checks, clients, validations };
}
const request = (body = {}, headers = {}) => new Request('https://staging.bunnywell.co.uk/workspace/works-import', {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify({ action: 'context', buildingId: building, accessRevision: 'current-access', ...body }),
});

test('Works import HTTP boundary rejects unavailable environment, missing login, contractor role and stale access before any privileged client', async () => {
  for (const [h, req, status] of [
    [harness({ enabled: false }), request(), 403],
    [harness({ authError: new ReadError('Sign in', 401) }), request(), 401],
    [harness({ role: 'contractor' }), request(), 403],
    [harness({ role: 'sales_agent' }), request(), 403],
    [harness(), request({ accessRevision: 'old-access' }), 409],
  ]) {
    const r = await h.route.POST(req); assert.equal(r.status, status); assert.equal(h.clients.length, 0); assert.equal(h.calls.length, 0);
  }
});

test('Works import actor and target environment come from verified server context, never caller fields', async () => {
  const h = harness();
  const r = await h.route.POST(request({ actorId: crypto.randomUUID(), p_actor: crypto.randomUUID(), environment: 'production' }));
  assert.equal(r.status, 200);
  assert.deepEqual(h.calls, [{ name: 'works_import_context', args: { p_actor: actor, p_building: building, p_environment: 'staging' } }]);
  assert.equal(h.checks.length, 1);
  assert.equal(r.headers.get('cache-control'), 'private, no-store');
  const revoked = harness({ checkError: new ReadError('Building access revoked', 403) });
  assert.equal((await revoked.route.POST(request())).status, 403); assert.equal(revoked.calls.length, 0);
});

test('Works dry run validates exact packet and fixture opt-in before requesting any stored application plan', async () => {
  const packet = { files: { 'manifest.json': 'eyJzYW1wbGVfb25seSI6dHJ1ZX0=' } }, h = harness();
  const r = await h.route.POST(request({ action: 'dry-run', packet, mapping: [], fixture: true, actorId: 'forged' }));
  assert.equal(r.status, 200); assert.equal((await r.json()).valid, true);
  assert.deepEqual(h.validations, [{ packet, options: { fixture: true } }]);
  assert.deepEqual(h.calls.map(c => c.name), ['works_import_context', 'works_import_plan']);
  assert.ok(h.calls.every(c => c.args.p_actor === actor));
  const invalid = harness({ validation: { valid: false, errors: ['Synthetic packet rejected in business-import mode'] } });
  const denied = await invalid.route.POST(request({ action: 'dry-run', packet, fixture: false }));
  assert.equal(denied.status, 400); assert.equal(invalid.calls.length, 0);
  const conflict = harness({ plan: { valid: false, errors: ['Cross-building target'], summary: { conflicts: 1 }, changes: [], warnings: [] } });
  const review = await conflict.route.POST(request({ action: 'dry-run', packet, mapping: [] }));
  assert.equal((await review.json()).valid, false);
  assert.deepEqual(conflict.calls.map(c => c.name), ['works_import_context']);
});

test('Works apply and reversal forward exact reviewed identities and surface database conflicts without a success receipt', async () => {
  const h = harness();
  let r = await h.route.POST(request({ action: 'apply', planId, planDigest: 'b'.repeat(64), decisionRef: 'reviewed synthetic plan' }));
  assert.equal(r.status, 200);
  assert.deepEqual(h.calls[0], { name: 'works_import_apply', args: { p_actor: actor, p_building: building, p_plan: planId, p_digest: 'b'.repeat(64), p_decision_ref: 'reviewed synthetic plan' } });
  const bad = harness(); r = await bad.route.POST(request({ action: 'apply', planId, planDigest: 'incorrect', decisionRef: 'review' }));
  assert.equal(r.status, 400); assert.equal(bad.calls.length, 0);
  for (const code of ['PT409', '40001']) {
    const stale = harness({ response: () => ({ data: null, error: { code, message: 'Dry run is stale; later live progress' } }) });
    r = await stale.route.POST(request({ action: 'apply', planId, planDigest: 'b'.repeat(64), decisionRef: 'review' }));
    assert.equal(r.status, 409); assert.equal((await r.json()).batch_id, undefined);
  }
  const reverse = harness(); r = await reverse.route.POST(request({ action: 'reverse', batchId: planId, decisionRef: 'reviewed reversal' }));
  assert.equal(r.status, 200); assert.equal(reverse.calls[0].name, 'works_import_reverse'); assert.equal(reverse.calls[0].args.p_actor, actor);
});

test('Oversized import requests stop before parsing or opening privileged transport', async () => {
  const h = harness(), r = await h.route.POST(request({}, { 'Content-Length': '99999999' }));
  assert.equal(r.status, 413); assert.equal(h.clients.length, 0); assert.equal(h.calls.length, 0);
});
