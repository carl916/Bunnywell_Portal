import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, globSync } from 'node:fs';
import { worksDatabase } from './helpers/works-database.mjs';
import { readPacketDirectory } from '../scripts/lib/works-import-files.mjs';
import { validatePacket,parseCSV,csvText,sha256,stableJSON } from '../src/lib/works/import-contract.mjs';
import { prepareImportPlan } from '../src/lib/works/import-plan.mjs';

async function packet() {return readPacketDirectory('tests/fixtures/works-import/packet');}
function edit(input,name,change) {
 const file=name+'.csv', parsed=parseCSV(Buffer.from(input.files[file],'base64').toString());change(parsed.rows);
 const contents=Buffer.from(csvText(parsed.headers,parsed.rows));input.files[file]=contents.toString('base64');
 const manifest=JSON.parse(Buffer.from(input.files['manifest.json'],'base64'));manifest.files[file].sha256=sha256(contents);input.files['manifest.json']=Buffer.from(JSON.stringify(manifest)).toString('base64');return input;
}
function mappings(f) {return [{location_key:'flat:EX01',portal_location_id:'flat:'+f.ids.unit},{location_key:'communal:G',portal_location_id:'floor:'+f.ids.ground}].map(row=>({environment:'staging',organization_key:'synthetic-org',building_external_key:'demo:building',portal_building_id:f.ids.building,mapping_review_ref:'SYNTHETIC-REVIEW',...row}));}
async function fixture(t) {
 const f=await worksDatabase({imports:true});t.after(()=>f.db.close());
 await f.rows('insert into works_import_test_scopes(building_id,fixture_ref) values($1,$2)',[f.ids.building,'ISOLATED-EDGE-FIXTURE']);
 f.rpc=async(name,args)=>{await f.as('developer','service_role');const fields={p_actor:f.ids.developer,p_building:f.ids.building,...args},keys=Object.keys(fields);return(await f.db.query('select public.'+name+'('+keys.map((key,i)=>key+'=>$'+(i+1)).join(',')+') value',Object.values(fields))).rows[0].value;};
 f.context=()=>f.rpc('works_import_context',{p_environment:'staging'});
 f.prepare=async(input,options={})=>prepareImportPlan(validatePacket(input,{fixture:true}),mappings(f),await f.context(),{buildingId:f.ids.building,environment:'staging',fixture:true,...options});
 f.plan=async(input)=>{const prepared=await f.prepare(input);assert.equal(prepared.valid,true,prepared.errors.join('; '));return f.rpc('works_import_plan',{p_payload:prepared});};
 f.apply=plan=>f.rpc('works_import_apply',{p_plan:plan.plan_id,p_digest:plan.plan_digest,p_decision_ref:'EDGE-APPROVED'});
 return f;
}
test('import evidence rejects conflicting observations under one source-item identity',async()=>{
 const input=await packet();edit(input,'observations',rows=>{const original=rows.find(row=>row.progress_percent==='75');rows.push({...original,observation_key:original.observation_key+'-conflict',progress_percent:'25',raw_status:'25'});});
 const validated=validatePacket(input,{fixture:true});assert.equal(validated.valid,false);assert.match(validated.errors.join('; '),/duplicate|source.item|source item|reconcil/i);
});
test('import transaction failure after task writes rolls back batch, tasks, events and evidence; exact plan then retries safely',async t=>{
 const f=await fixture(t),plan=await f.plan(await packet());
 await f.rows(`create function public.works_edge_abort() returns trigger language plpgsql as $$begin if new.record_type='sources' then raise exception 'Synthetic midway failure'; end if;return new;end$$`);
 await f.rows('create trigger works_edge_abort before insert on works_import_records for each row execute function works_edge_abort()');
 await assert.rejects(f.apply(plan),/Synthetic midway failure/);
 for(const table of ['works_tasks','works_events','works_import_batches','works_import_records','works_import_effects','works_history_evidence','works_location_baselines']) assert.equal((await f.rows('select count(*)::int n from '+table))[0].n,0,table+' must roll back');
 assert.equal((await f.rows('select count(*)::int n from works_import_plans'))[0].n,1);
 await f.rows('drop trigger works_edge_abort on works_import_records');
 const receipt=await f.apply(plan);assert.equal(receipt.summary.creates,4);assert.deepEqual(await f.apply(plan),receipt);
 assert.equal((await f.rows('select count(*)::int n from works_tasks'))[0].n,4);assert.equal((await f.rows('select count(*)::int n from works_events'))[0].n,4);
});
test('import dry run binds existing registry and exact mapping, rejects changed target and changed review input',async t=>{
 const f=await fixture(t),input=await packet(),context=await f.context(),mapping=mappings(f),validated=validatePacket(input,{fixture:true});
 const options={buildingId:f.ids.building,environment:'staging',fixture:true};
 const first=prepareImportPlan(validated,mapping,context,options),changed=mappings(f);changed[0].mapping_review_ref='DIFFERENT-REVIEW';
 const second=prepareImportPlan(validated,changed,context,options);assert.notEqual(first.plan_digest,second.plan_digest);assert.notEqual(first.mapping_digest,second.mapping_digest);
 assert.equal(first.packet_digest,second.packet_digest,'portable source content is unchanged by target review');
 const plan=await f.rpc('works_import_plan',{p_payload:first});await f.rows('update units set unit_number=$1 where id=$2',['Revised unit label',f.ids.unit]);
 await assert.rejects(f.apply(plan),/stale/);assert.equal((await f.rows('select count(*)::int n from works_tasks'))[0].n,0);
 const fresh=await f.prepare(input);assert.notEqual(fresh.expected_target_revision,first.expected_target_revision);assert.notEqual(fresh.plan_digest,first.plan_digest);
 assert.equal(sha256(stableJSON(mapping)),first.mapping_digest);
});

test('business-conflict migration changes exactly four error codes and preserves function identity, privileges and configuration',async t=>{
 const f=await worksDatabase({imports:true,importConflictResponse:false});t.after(()=>f.db.close());
 const metadata=()=>f.rows(`select oid::text,proname,proacl::text,proconfig,proowner::text,prosecdef,pg_get_functiondef(oid) as definition from pg_proc where pronamespace='public'::regnamespace and proname in ('works_import_plan','works_import_apply','works_import_reverse') order by proname`);
 const before=await metadata();assert.equal(before.length,3);
 const migration=readFileSync(globSync('supabase/migrations/*_works_import_conflict_response.sql')[0],'utf8');
 await f.db.exec(migration);
 const after=await metadata();let count=0;
 for(let i=0;i<before.length;i++){
  const {definition:oldDefinition,...oldMetadata}=before[i],{definition:newDefinition,...newMetadata}=after[i];
  assert.deepEqual(newMetadata,oldMetadata);
  count+=(oldDefinition.match(/using errcode='40001'/g)||[]).length;
  assert.equal(newDefinition,oldDefinition.replaceAll("using errcode='40001'","using errcode='PT409'"));
  assert.equal(newDefinition.includes("errcode='40001'"),false);
 }
 assert.equal(count,4);await f.db.exec(migration);assert.deepEqual(await metadata(),after,'safe migration replay preserves exact definitions');
});

test('actual stale dry-run, stale apply and later-live-change reversal use PT409 instead of retryable serialization errors',async t=>{
 const f=await fixture(t),input=await packet(),prepared=await f.prepare(input);
 await f.rows('update units set unit_number=$1 where id=$2',['Updated review label',f.ids.unit]);
 const conflict=pattern=>error=>{assert.equal(error.code,'PT409');assert.match(error.message,pattern);return true;};
 await assert.rejects(f.rpc('works_import_plan',{p_payload:prepared}),conflict(/Target changed during dry run/));
 const stale=await f.plan(input);await f.add('Separate new live task');
 await assert.rejects(f.apply(stale),conflict(/Dry run is stale/));
 const receipt=await f.apply(await f.plan(input));
 const task=(await f.rows("select * from works_tasks where task_key like '%hot-water'"))[0];
 await f.command('progress',{taskId:task.id,expectedRevision:task.revision,progressPercent:50});
 await assert.rejects(f.rpc('works_import_reverse',{p_batch:receipt.batch_id,p_decision_ref:'STALE-REVERSAL-TEST'}),conflict(/Later live progress/));
 assert.equal((await f.rows('select progress_percent from works_tasks where id=$1',[task.id]))[0].progress_percent,50);
 assert.equal((await f.rows('select count(*)::int n from works_import_reversals'))[0].n,0);

 // Exercise the additional per-task revision defence after the whole-building
 // check: a stale expected task revision in a trusted prepared plan still fails.
 const revised=structuredClone(input),manifest=JSON.parse(Buffer.from(revised.files['manifest.json'],'base64'));
 manifest.packet_id='revision-defence-packet';manifest.mode='reconcile_current';revised.files['manifest.json']=Buffer.from(JSON.stringify(manifest)).toString('base64');
 const changed=await f.prepare(revised,{correctionRef:'REVIEWED-CORRECTION'});assert.equal(changed.valid,true,changed.errors.join('; '));
 const proposal=changed.changes.find(change=>change.next.task_key.endsWith(':hot-water'));assert.equal(proposal.action,'change');proposal.expected_revision=0;
 const stage=await f.rpc('works_import_plan',{p_payload:changed});
 await assert.rejects(f.apply(stage),conflict(/Task changed since dry run/));
 assert.equal((await f.rows('select count(*)::int n from works_import_batches'))[0].n,1,'failed revision defence rolls back its batch');
});

test('current baseline rejects an approved equivalent mapping that also declares split scope',async()=>{
 const input=await packet();edit(input,'mappings',rows=>{
  const exact=rows.find(row=>row.target_key.endsWith(':hot-water'));
  rows.push({...exact,mapping_key:exact.mapping_key+'-split',target_key:'task:flat:EX01:shower',relationship:'split'});
 });
 const validated=validatePacket(input,{fixture:true});assert.equal(validated.valid,false);assert.match(validated.errors.join('; '),/mapping|scope|ambiguous/i);
});
