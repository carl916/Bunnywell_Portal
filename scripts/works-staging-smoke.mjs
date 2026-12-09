#!/usr/bin/env node
/**
 * Authenticated staging smoke. Root provisions and registers the isolated scope.
 * This command never creates a building, unit, user, service key, or real project import.
 * Required ignored JSON shape:
 * {baseUrl:'https://staging.bunnywell.co.uk', authorizedFixture:true,
 *  fixture:{buildingId,unitId,secondUnitId,floorId,otherBuildingId?,otherUnitId?},
 *  users:{developer:{email,password},contractor:{email,password},salesAgent:{email,password}}}
 */
import { readFile,writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { readPacketDirectory } from './lib/works-import-files.mjs';

const STAGING_ORIGIN='https://staging.bunnywell.co.uk';
const STAGING_PROJECT='vxkpvdtrldwwqiddoyof';
function requireValue(condition,message){if(!condition)throw Error(message);}
async function responseJSON(response,path){
 const text=await response.text();
 try{return JSON.parse(text);}catch{throw Error(`${path} returned HTTP ${response.status} with a non-JSON response (${response.headers.get('content-type')||'unknown content type'}).`);}
}
function changedManifest(packet,change){const result=structuredClone(packet);const m=JSON.parse(Buffer.from(result.files['manifest.json'],'base64'));change(m);result.files['manifest.json']=Buffer.from(JSON.stringify(m,null,2)+'\n').toString('base64');return result;}

export async function runWorksStagingSmoke(configuration,{onCheckpoint=async()=>{}}={}){
 requireValue(configuration.authorizedFixture===true,'Explicit isolated staging-fixture authorization is required.');
 const origin=new URL(configuration.baseUrl).origin;
 requireValue(origin===STAGING_ORIGIN&&configuration.baseUrl.replace(/\/$/,'')===origin,'This smoke command accepts only the existing staging alias.');
 const fixture=configuration.fixture||{},users=configuration.users||{};
 for(const name of ['buildingId','unitId','secondUnitId','floorId'])requireValue(/^[a-f\d-]{36}$/.test(fixture[name]||''),'Missing synthetic fixture '+name);
 const report={environment:'staging',origin,project:STAGING_PROJECT,fixtureBuilding:fixture.buildingId,startedAt:new Date().toISOString(),checks:[],receipts:[]};
 const sessions={};
 const checkpoint=()=>onCheckpoint(structuredClone(report));
 const note=async(name,details={})=>{report.checks.push({name,passed:true,...details});await checkpoint();};
 await checkpoint();
 try{
 async function publicGet(path){const response=await fetch(origin+path,{cache:'no-store',redirect:'error'});const data=await responseJSON(response,path);requireValue(response.ok,data.error||'Staging configuration unavailable');return data;}
 const config=await publicGet('/workspace/read?kind=config');
 requireValue(config.projectId===STAGING_PROJECT&&config.apiOrigin==='https://'+STAGING_PROJECT+'.supabase.co','Verified staging environment mismatch.');
 requireValue(typeof config.anonKey==='string'&&config.anonKey,'Staging public authentication configuration unavailable.');
 for(const role of ['developer','contractor','salesAgent']){
  requireValue(users[role]?.email&&users[role]?.password,'Dedicated synthetic '+role+' credentials are required.');
  const response=await fetch(config.apiOrigin+'/auth/v1/token?grant_type=password',{method:'POST',headers:{apikey:config.anonKey,'content-type':'application/json'},body:JSON.stringify(users[role]),redirect:'error'});
  const result=await responseJSON(response,'/auth/v1/token?grant_type=password');requireValue(response.ok&&result.access_token,'Dedicated synthetic '+role+' sign-in failed.');
  sessions[role]={token:result.access_token};
 }
 await note('Verified staging target and authenticated dedicated synthetic users');
 async function api(role,path,{body,expected=200}={}){
  const response=await fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{authorization:'Bearer '+sessions[role].token,...(body===undefined?{}:{origin,'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)}),cache:'no-store',redirect:'error'});
  const data=await responseJSON(response,path);
  requireValue(response.status===expected,`${role} ${path} returned ${response.status}; expected ${expected}: ${data.error||data.message||'unexpected response'}`);
  return data;
 }
 const read=role=>api(role,'/workspace/works?building='+fixture.buildingId);
 for(const role of ['developer','contractor','salesAgent']){
  const catalog=await api(role,'/workspace/read?kind=catalog');
  sessions[role].revision=catalog.access.accessRevision;
 }
 const write=(role,fields,expected=200)=>api(role,'/workspace/works',{body:{buildingId:fixture.buildingId,accessRevision:sessions[role].revision,requestId:randomUUID(),...fields},expected});
 const imp=(action,fields={},expected=200,role='developer')=>api(role,'/workspace/works-import',{body:{action,buildingId:fixture.buildingId,accessRevision:sessions[role].revision,...fields},expected});
 const context=await imp('context');
 requireValue(context.fixture_permitted===true,'Target building is not registered as an isolated synthetic import scope.');
 requireValue(context.tasks.length===0&&context.batches.length===0,'Use a freshly provisioned synthetic fixture. Existing Works records must be preserved.');
 await read('developer');await read('contractor');
 await api('salesAgent','/workspace/works?building='+fixture.buildingId,{expected:403});
 await imp('context',{},403,'contractor');await imp('context',{},403,'salesAgent');
 if(fixture.otherBuildingId)await api('contractor','/workspace/works?building='+fixture.otherBuildingId,{expected:403});
 await note('Exact building access and import capabilities enforced');
 const run=randomUUID();const namespace='synthetic-smoke-'+run;
 const base=await readPacketDirectory('tests/fixtures/works-import/packet');
 const mapping=[{location_key:'flat:EX01',portal_location_id:'flat:'+fixture.unitId},{location_key:'communal:G',portal_location_id:'floor:'+fixture.floorId}].map(row=>({environment:'staging',organization_key:'synthetic-smoke',building_external_key:'demo:building',portal_building_id:fixture.buildingId,mapping_review_ref:'SYNTHETIC-SMOKE-'+run,...row}));
 const prepare=packet=>imp('dry-run',{fixture:true,packet,mapping});
 const apply=plan=>imp('apply',{planId:plan.plan_id,planDigest:plan.plan_digest,decisionRef:'SYNTHETIC-SMOKE-'+run});
 const reverse=(receipt,expected=200)=>imp('reverse',{batchId:receipt.batch_id,decisionRef:'SYNTHETIC-REVERSAL-'+run},expected);
 const roundtrip=changedManifest(base,m=>{m.source_namespace=namespace+'-roundtrip';m.packet_id='roundtrip-'+run;});
 await imp('dry-run',{fixture:false,packet:roundtrip,mapping},400);
 const plan=await prepare(roundtrip);requireValue(plan.valid&&plan.summary.creates===4,'Synthetic dry run did not produce the expected four tasks.');
 requireValue((await read('developer')).tasks.length===0,'Dry run wrote task data.');
 const receipt=await apply(plan);report.receipts.push({batchId:receipt.batch_id,planId:receipt.plan_id,purpose:'reversal validation'});
 const repeat=await apply(plan);requireValue(repeat.batch_id===receipt.batch_id,'Exact apply retry duplicated the import.');
 const replay=await prepare(roundtrip);requireValue(replay.repeat&&replay.receipt.batch_id===receipt.batch_id,'Exact packet replay did not return the existing receipt.');
 requireValue((await read('developer')).tasks.length===4,'Imported instance count differs from reviewed plan.');
 await reverse(receipt);
 requireValue((await read('developer')).tasks.every(task=>task.applicability==='not_applicable'),'Reversal did not preserve imported identities as excluded scope.');
 await imp('apply',{planId:plan.plan_id,planDigest:plan.plan_digest,decisionRef:'REPLAY-REVERSED'},400);
 await note('Synthetic dry run/apply/repeat/reversal preserves task identities and rejects business mode');
 const active=changedManifest(base,m=>{m.source_namespace=namespace+'-live';m.packet_id='live-'+run;});
 const liveReceipt=await apply(await prepare(active));report.receipts.push({batchId:liveReceipt.batch_id,planId:liveReceipt.plan_id,purpose:'daily and backfill validation'});
 let snapshot=await read('developer');let task=snapshot.tasks.find(row=>row.source_namespace===namespace+'-live'&&row.task_key.endsWith(':hot-water'));
 requireValue(task?.progress_percent===75,'Reviewed percentage fixture was not retained.');
 const requestId=randomUUID();const progressCommand={action:'progress',taskId:task.id,expectedRevision:task.revision,progressPercent:100,requestId};
 const completed=await write('developer',progressCommand);requireValue(completed.task.progress_percent===100,'Saved progress did not reach100.');
 const repeated=await write('developer',progressCommand);requireValue(repeated.task.revision===completed.task.revision&&repeated.eventId===completed.eventId,'Progress retry appended another change.');
 const noop=await write('developer',{action:'progress',taskId:task.id,expectedRevision:completed.task.revision,progressPercent:100});requireValue(noop.noop&&noop.task.revision===completed.task.revision,'Same value must not create a revision.');
 const undone=await write('developer',{action:'undo',taskId:task.id,expectedRevision:completed.task.revision,eventId:completed.eventId});requireValue(undone.task.progress_percent===75,'Undo did not restore exact75 percent.');
 const stale=await write('developer',{action:'progress',taskId:task.id,expectedRevision:task.revision,progressPercent:25},409);requireValue(stale.snapshot&&stale.task.progress_percent===75,'Conflict did not return current saved state.');
 const moved=await write('contractor',{action:'progress',taskId:task.id,expectedRevision:undone.task.revision,progressPercent:50});task=moved.task;
 await write('developer',{action:'undo',taskId:task.id,expectedRevision:task.revision,eventId:completed.eventId},409);
 requireValue((await read('developer')).tasks.find(row=>row.id===task.id).progress_percent===50,'Saved progress did not persist into the other session.');
 await write('salesAgent',{action:'progress',taskId:task.id,expectedRevision:task.revision,progressPercent:100,actorId:'forged-developer'},403);
 await note('Persisted percentages, same-value no-op, request retry, exact Undo and stale conflicts validated');
 const title='Synthetic independent bulk task '+run,locationIds=['flat:'+fixture.unitId,'flat:'+fixture.secondUnitId];
 const created=await write('developer',{action:'add',title,requiredForBc:true,locationIds});requireValue(created.created===2&&created.skipped===0,'Bulk creation did not create two independent tasks.');
 const bulk=created.snapshot.tasks.filter(row=>row.title===title);requireValue(bulk.length===2&&bulk.every(row=>row.progress_percent===0),'New task instances must start at0.');
 const first=bulk[0];await write('contractor',{action:'progress',taskId:first.id,expectedRevision:first.revision,progressPercent:25});
 const duplicate=await write('developer',{action:'add',title:'  '+title.toUpperCase()+'  ',requiredForBc:false,locationIds});requireValue(duplicate.created===0&&duplicate.skipped===2,'Duplicate bulk request did not skip matches.');
 const afterBulk=duplicate.snapshot.tasks.filter(row=>row.title===title);requireValue(afterBulk.every(row=>row.bc_classification==='required')&&afterBulk.find(row=>row.id===first.id).progress_percent===25&&afterBulk.find(row=>row.id!==first.id).progress_percent===0,'Duplicate add modified task progress or BC classification.');
 if(fixture.otherUnitId){const before=duplicate.snapshot.tasks.length;await write('developer',{action:'add',title:'Synthetic invalid cross-building '+run,requiredForBc:false,locationIds:[locationIds[0],'flat:'+fixture.otherUnitId]},403);requireValue((await read('developer')).tasks.length===before,'Cross-building rejection partially created tasks.');}
 await note('Atomic bulk creation and normalized duplicate skips preserve independent progress and BC');
 const history=changedManifest(active,m=>{m.packet_id='history-'+run;m.mode='history_only';});
 const prior=(await read('developer')).tasks.find(row=>row.id===task.id);
 const backfill=await apply(await prepare(history));report.receipts.push({batchId:backfill.batch_id,planId:backfill.plan_id,purpose:'history-only backfill'});
 const after=(await read('developer')).tasks.find(row=>row.id===task.id);requireValue(after.progress_percent===prior.progress_percent&&after.revision===prior.revision,'Historical backfill overwrote later live progress.');
 await reverse(liveReceipt,400);await reverse(backfill);await reverse(liveReceipt,409);
 await note('History-only backfill is silent and preserves live progress; dependent/live-change reversals conflict');
 snapshot=await read('developer');
 requireValue(snapshot.history.some(point=>point.basis==='binary'&&point.progressPercent===null),'Binary evidence incorrectly manufactured a percentage trajectory.');
 requireValue(snapshot.tasks.every(row=>!('completion_evidence' in row)&&!('actor_id' in row)),'Detailed task audit leaked into daily snapshot.');
 report.final={tasks:snapshot.tasks.length,applicable:snapshot.tasks.filter(row=>row.applicability==='applicable').length,historyPoints:snapshot.history.length,remainingSyntheticScope:true};
 await note('Historical binary guard and private task-evidence boundary checked');
 report.finishedAt=new Date().toISOString();report.passed=true;
 await checkpoint();return report;
 }catch(error){report.failedAt=new Date().toISOString();report.passed=false;report.error=error.message;await checkpoint();throw error;}
}

async function main(){
 const args=process.argv.slice(2),option=name=>args[args.indexOf(name)+1];
 requireValue(args.includes('--execute-staging-fixture'),'Use --execute-staging-fixture only for a registered, dedicated staging fixture.');
 const filename=option('--config'),output=option('--output');requireValue(args.includes('--config')&&filename&&args.includes('--output')&&output,'Supply --config <ignored credential JSON> --output <safe report JSON>.');
 const configuration=JSON.parse(await readFile(filename,'utf8'));
 const report=await runWorksStagingSmoke(configuration,{onCheckpoint:report=>writeFile(output,JSON.stringify(report,null,2)+'\n',{mode:0o600})});
 process.stdout.write(JSON.stringify({passed:report.passed,checks:report.checks.length,output,fixtureBuilding:report.fixtureBuilding})+'\n');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(error=>{process.stderr.write('Works staging smoke failed: '+error.message+'\n');process.exitCode=1;});
