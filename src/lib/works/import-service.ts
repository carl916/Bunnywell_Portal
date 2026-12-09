import 'server-only';
import { viewer, check, ReadError } from '@/lib/workspace/server';
import { worksWritesEnabled, hostedIntegration } from '@/lib/workspace/staging';
import { operationsFetch } from '@/lib/workspace/operations-fetch';
import { createSupabaseServiceRoleClient } from '@/lib/supabase/admin';
import { validId } from '@/lib/experiments/building-contracts/contracts';
import { validatePacket, MAX_PACKET_BYTES } from './import-contract.mjs';
import { prepareImportPlan } from './import-plan.mjs';

export async function worksImportRequest(request: Request) {
  if (!worksWritesEnabled()) throw new ReadError('Works imports are unavailable in this environment.', 403);
  const v = await viewer(request);
  if (!['admin', 'developer'].includes(v.profile.role)) throw new ReadError('Works import requires developer or administrator access.', 403);
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > Math.ceil(MAX_PACKET_BYTES * 1.4) + 100000) throw new ReadError('Import request is too large. Split reviewed source batches.', 413);
  const raw = await request.text();
  if (Buffer.byteLength(raw) > Math.ceil(MAX_PACKET_BYTES * 1.4) + 100000) throw new ReadError('Import request is too large.', 413);
  const body = JSON.parse(raw);
  if (!body || typeof body !== 'object' || Array.isArray(body) || !validId(body.buildingId || '')) throw new ReadError('A valid target building is required.', 400);
  if (body.accessRevision !== v.revision) throw new ReadError('Access changed. Refresh the workspace before importing.', 409);
  const buildingId = String(body.buildingId), environment = hostedIntegration ? 'integration' : 'staging';
  const client = createSupabaseServiceRoleClient(operationsFetch(v.profile.id, { buildingId }, true), v.profile.id);
  const rpc = async (name: string, args: Record<string, unknown>) => {
    await check(v);
    const result = await client.rpc(name, { p_actor: v.profile.id, p_building: buildingId, ...args });
    if (result.error) throw new ReadError(result.error.message, ['PT409', '40001'].includes(result.error.code) ? 409 : 400);
    return result.data;
  };
  if (body.action === 'context') return rpc('works_import_context', { p_environment: environment });
  if (body.action === 'dry-run') {
    const fixture = body.fixture === true;
    const packet = validatePacket(body.packet, { fixture });
    if (!packet.valid) throw new ReadError('Packet validation failed: ' + packet.errors.join('; '), 400);
    const context = await rpc('works_import_context', { p_environment: environment });
    const plan = prepareImportPlan(packet, body.mapping, context, { buildingId, environment, fixture, correctionRef: body.correctionRef, recordCorrections: body.recordCorrections });
    if (!plan.valid) return { valid: false, errors: plan.errors, warnings: plan.warnings, summary: plan.summary, changes: plan.changes };
    return { valid: true, ...await rpc('works_import_plan', { p_payload: plan }) };
  }
  if (body.action === 'apply') {
    if (!validId(body.planId || '') || !/^[a-f0-9]{64}$/.test(body.planDigest || '') || typeof body.decisionRef !== 'string') throw new ReadError('Exact plan ID, approved digest and decision reference are required.', 400);
    return rpc('works_import_apply', { p_plan: body.planId, p_digest: body.planDigest, p_decision_ref: body.decisionRef });
  }
  if (body.action === 'reverse') {
    if (!validId(body.batchId || '') || typeof body.decisionRef !== 'string') throw new ReadError('Batch ID and reviewed reversal decision are required.', 400);
    return rpc('works_import_reverse', { p_batch: body.batchId, p_decision_ref: body.decisionRef });
  }
  throw new ReadError('Unsupported Works import action.', 400);
}
