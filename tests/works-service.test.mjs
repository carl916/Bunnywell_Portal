import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTypescriptModule } from './helpers/load-typescript-module.mjs';
const building=crypto.randomUUID(),actor=crypto.randomUUID(),task=crypto.randomUUID();
class ReadError extends Error {constructor(message,status=403){super(message);this.status=status;}}
const snapshot={buildingId:building,canImport:true,units:[],floors:[],baselines:[],tasks:[],history:[]};
function harness({write=true,response,checkError,viewerError}={}) {
 const calls=[];const checks=[];
 const v={token:'verified-token',profile:{id:actor,role:'developer'},revision:'verified-access'};
 const modules={
  '@/lib/workspace/server':{ReadError,viewer:async()=>{if(viewerError)throw viewerError;return v;},check:async()=>{checks.push(1);if(checkError)throw checkError;}},
  '@/lib/workspace/staging':{stagingEnabled:()=>true,stagingOrigin:'https://example.supabase.co',worksWritesEnabled:()=>write},
  '@supabase/supabase-js':{createClient:(_url,_key,options)=>({rpc:async(name,args)=>{calls.push({name,args,options});return response?.(name,args)||{data:name==='workspace_works_snapshot'?snapshot:{ok:true,eventId:crypto.randomUUID()},error:null};}})},
  '@/lib/workspace/operations-fetch':{operationsFetch:(derivedActor,scope)=>{assert.equal(derivedActor,actor);assert.equal(scope.buildingId,building);return()=>{};}},
 };
 const service=loadTypescriptModule('src/lib/works/service.ts',{overrides:modules});
 const route=loadTypescriptModule('src/app/workspace/works/route.ts',{overrides:{...modules,'@/lib/works/service':service}});
 return {...service,route,calls,checks};
}
const request=(body={},options={})=>new Request('https://portal.test/workspace/works',{method:'POST',headers:{origin:'https://portal.test','content-type':'application/json',...options.headers},body:JSON.stringify({buildingId:building,requestId:crypto.randomUUID(),accessRevision:'verified-access',action:'progress',taskId:task,expectedRevision:1,progressPercent:25,...body})});
test('Works route binds verified JWT actor, strips client actor/time fields, checks access and returns persisted snapshot',async()=>{
 const h=harness();const response=await h.route.POST(request({actorId:crypto.randomUUID(),occurredAt:'1900-01-01'}));assert.equal(response.status,200);
 assert.equal(h.calls[0].name,'workspace_works_operation');assert.equal(h.calls[0].options.global.headers.Authorization,'Bearer verified-token');
 assert.deepEqual(Object.keys(h.calls[0].args.p_payload).sort(),['expectedRevision','progressPercent','taskId']);assert.equal(h.calls[1].name,'workspace_works_snapshot');assert.equal(h.checks.length,2);
 const result=await response.json();assert.equal(result.snapshot.accessRevision,'verified-access');assert.equal(result.snapshot.canWrite,true);
});
test('Works route refuses stale access, unavailable flag, forged origin and invalid progress before writes',async()=>{
 for(const [h,req,status] of [[harness(),request({accessRevision:'old'}),409],[harness({write:false}),request(),404],[harness(),request({}, {headers:{origin:'https://attacker.test'}}),403],[harness(),request({progressPercent:35}),400]]) {
  const response=await h.route.POST(req);assert.equal(response.status,status);assert.equal(h.calls.length,0);
 }
});
test('Works API returns current snapshot on revision conflict; database/verification denial and save failure never claim success',async()=>{
 const conflict=harness({response:(name)=>name==='workspace_works_operation'?{data:{ok:false,conflict:true,message:'Changed',task:{id:task,progress_percent:75,revision:3}},error:null}:undefined});
 let response=await conflict.route.POST(request());assert.equal(response.status,409);let body=await response.json();assert.equal(body.task.progress_percent,75);assert.equal(body.ok,false);assert.ok(body.snapshot);
 const denied=harness({response:()=>({data:null,error:{code:'42501',message:'Building unavailable'}})});response=await denied.route.POST(request());assert.equal(response.status,403);assert.equal(denied.calls.length,1);
 const failed=harness({response:()=>({data:null,error:{code:'08006',message:'Save disconnected'}})});response=await failed.route.POST(request());assert.equal(response.status,503);body=await response.json();assert.equal(body.ok,undefined);assert.equal(body.snapshot,undefined);
 const revoked=harness({checkError:new ReadError('Access changed',403)});response=await revoked.route.POST(request());assert.equal(response.status,403);assert.equal(revoked.calls.length,0);
 const unauth=harness({viewerError:new ReadError('Sign in',401)});response=await unauth.route.GET(new Request('https://portal.test/workspace/works?building='+building));assert.equal(response.status,401);
});
test('Works registry projection uses configured floor then natural unit ordering without creating units',()=>{
 const h=harness();const ground=crypto.randomUUID(),lg=crypto.randomUUID();
 const data={...snapshot,floors:[{id:ground,building_id:building,name:'G',sort_order:1},{id:lg,building_id:building,name:'LG',sort_order:0}],units:[{id:'a',building_id:building,unit_number:'10',floor:'G'},{id:'b',building_id:building,unit_number:'2',floor:'G'},{id:'c',building_id:building,unit_number:'99',floor:'LG'},{id:'d',building_id:building,unit_number:'1',floor:'Unknown'}]};
 const s=h.projectWorksSnapshot(data,'r',true);assert.deepEqual(s.locations.filter(x=>x.type==='flat').map(x=>x.label),['Flat 99','Flat 2','Flat 10','Flat 1']);assert.equal(s.locations.length,7);assert.equal(s.locations.at(-1).type,'whole_building');assert.ok(s.locations.every(x=>x.baselineState==='awaiting'));
});

test('Works transport permits only scoped RPCs and never exposes detailed history tables',async()=>{
 const {operationsFetch}=loadTypescriptModule('src/lib/workspace/operations-fetch.ts',{overrides:{'./staging':{stagingProject:'test-project'}}});
 const {allowedHostedRead}=loadTypescriptModule('src/lib/workspace/hosted-fetch.ts',{overrides:{'./staging':{stagingProject:'test-project'}}});
 assert.equal(allowedHostedRead('https://test-project.supabase.co/rest/v1/works_events'),false);
 assert.equal(allowedHostedRead('https://test-project.supabase.co/rest/v1/works_tasks'),false);
 assert.equal(allowedHostedRead('https://test-project.supabase.co/rest/v1/rpc/workspace_works_snapshot','POST'),true);
 const original=globalThis.fetch;const calls=[];globalThis.fetch=async(...args)=>{calls.push(args);return new Response('{}');};
 try {
  const write=operationsFetch(actor,{buildingId:building});
  await write('https://test-project.supabase.co/rest/v1/rpc/workspace_works_operation',{method:'POST',body:JSON.stringify({p_building:building})});
  await assert.rejects(write('https://test-project.supabase.co/rest/v1/rpc/workspace_works_operation',{method:'POST',body:JSON.stringify({p_building:crypto.randomUUID()})}),/rejected/);
  await assert.rejects(write('https://test-project.supabase.co/rest/v1/works_events',{method:'GET'}),/rejected/);
  const imports=operationsFetch(actor,{buildingId:building},true);
  await imports('https://test-project.supabase.co/rest/v1/rpc/works_import_apply',{method:'POST',body:JSON.stringify({p_building:building,p_actor:actor})});
  await assert.rejects(imports('https://test-project.supabase.co/rest/v1/rpc/works_import_apply',{method:'POST',body:JSON.stringify({p_building:building,p_actor:crypto.randomUUID()})}),/rejected/);
  assert.equal(calls.length,2);
 } finally {globalThis.fetch=original;}
});
