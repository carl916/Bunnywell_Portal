import test from 'node:test';
import assert from 'node:assert/strict';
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

test('current baseline rejects an approved equivalent mapping that also declares split scope',async()=>{
 const input=await packet();edit(input,'mappings',rows=>{
  const exact=rows.find(row=>row.target_key.endsWith(':hot-water'));
  rows.push({...exact,mapping_key:exact.mapping_key+'-split',target_key:'task:flat:EX01:shower',relationship:'split'});
 });
 const validated=validatePacket(input,{fixture:true});assert.equal(validated.valid,false);assert.match(validated.errors.join('; '),/mapping|scope|ambiguous/i);
});
