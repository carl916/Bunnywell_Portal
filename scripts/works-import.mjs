#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { readPacketDirectory, adaptBenchmarkFile } from './lib/works-import-files.mjs';
import { validatePacket, parseCSV, csvText } from '../src/lib/works/import-contract.mjs';

const argv = process.argv.slice(2), command = argv.shift();
const options = {};
for (let i = 0; i < argv.length; i++) {
  if (!argv[i].startsWith('--')) throw Error('Unexpected argument: ' + argv[i]);
  const key = argv[i].slice(2); options[key] = !argv[i + 1] || argv[i + 1].startsWith('--') ? true : argv[++i];
}
const requireOption = key => { if (typeof options[key] !== 'string') throw Error('--' + key + ' is required'); return options[key]; };
const jsonFile = async key => JSON.parse(await readFile(requireOption(key), 'utf8'));
async function output(value) {
  const text = JSON.stringify(value, null, 2) + '\n';
  if (options.out) await writeFile(requireOption('out'), text, { mode: 0o600 });
  else process.stdout.write(text);
}
try {
  if (command === 'prepare') {
    await output(await adaptBenchmarkFile(requireOption('source'), await jsonFile('config'), requireOption('packet')));
  } else if (command === 'validate') {
    const result = validatePacket(await readPacketDirectory(requireOption('packet')), { fixture: options.fixture === true });
    await output({ valid: result.valid, errors: result.errors, warnings: result.warnings, counts: result.counts, digest: result.digest, parser_version: result.parserVersion });
    if (!result.valid) process.exitCode = 1;
  } else if (['context', 'dry-run', 'apply', 'reverse'].includes(command)) {
    const url = new URL(requireOption('url'));
    if (!(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))) throw Error('HTTPS staging URL required');
    if (url.username || url.password || url.search || url.hash || !['', '/'].includes(url.pathname)) throw Error('Use the staging origin only');
    // Never accept a service role token. This is the same short-lived user session
    // used by the portal; credentials are read from the environment, never printed.
    const token = process.env.WORKS_USER_ACCESS_TOKEN;
    if (!token) throw Error('WORKS_USER_ACCESS_TOKEN must contain an authorised user session token');
    try { const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url')); if (claims.role === 'service_role') throw Error('Service role tokens are forbidden in this CLI'); } catch (error) { if (/forbidden/.test(error.message)) throw error; }
    const call = async (route, body) => {
      const response = await fetch(new URL(route, url), { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), redirect: 'error' });
      const text = await response.text(); let result; try { result = JSON.parse(text); } catch { throw Error('Expected JSON from staging; check authentication and deployment protection'); }
      if (!response.ok) throw Error(result.error || 'HTTP ' + response.status);
      return result;
    };
    const catalog = await call('/workspace/read?kind=catalog');
    const accessRevision = catalog.access?.accessRevision;
    if (!accessRevision) throw Error('Authenticated workspace access revision unavailable');
    const body = { action: command, buildingId: requireOption('building'), accessRevision };
    if (command === 'dry-run') {
      body.packet = await readPacketDirectory(requireOption('packet'));
      body.mapping = parseCSV(await readFile(requireOption('mapping'), 'utf8')).rows;
      body.fixture = options.fixture === true;
      if (options['correction-ref']) body.correctionRef = requireOption('correction-ref');
      if (options['record-corrections']) body.recordCorrections = await jsonFile('record-corrections');
    }
    if (command === 'apply') {
      const plan = await jsonFile('plan');
      if (requireOption('approve') !== plan.plan_digest) throw Error('--approve must exactly match the reviewed plan digest');
      body.planId = plan.plan_id; body.planDigest = plan.plan_digest; body.decisionRef = requireOption('decision');
    }
    if (command === 'reverse') { body.batchId = requireOption('batch'); body.decisionRef = requireOption('decision'); }
    const result = await call('/workspace/works-import', body); await output(result);
    if (result.valid === false) process.exitCode = 1;
    if (options['review-csv'] && result.changes) await writeFile(requireOption('review-csv'), csvText(['task_key', 'action', 'location_id', 'title', 'previous_percentage', 'new_percentage', 'bc_classification'], result.changes.map(change => ({ task_key: change.task_key, action: change.action, location_id: change.next.location_id, title: change.next.title, previous_percentage: change.previous?.progress_percent, new_percentage: change.next.progress_percent, bc_classification: change.next.bc_classification })), true));
  } else {
    process.stdout.write('Works import: prepare | validate | context | dry-run | apply | reverse\nSee docs/works/import-runbook.md. All database operations require a verified developer/admin user session.\n');
    if (command && command !== 'help') process.exitCode = 1;
  }
} catch (error) { process.stderr.write('Works import: ' + error.message + '\n'); process.exitCode = 1; }
