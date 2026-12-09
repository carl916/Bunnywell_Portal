import test from 'node:test';
import assert from 'node:assert/strict';
import { worksDatabase } from './helpers/works-database.mjs';

test('Works SQL: percentage transitions, exact Undo, no-op/retry and stale conflict are transactional',async t=>{
 const f=await worksDatabase();t.after(()=>f.db.close());
 await f.add();let task=(await f.snapshot()).tasks[0];
 const progress=async(value,request=crypto.randomUUID())=>{const r=await f.command('progress',{taskId:task.id,expectedRevision:task.revision,progressPercent:value},{request});if(r.ok)task=r.task;return r;};
 for(const value of [25,75]) {await progress(value);assert.equal(task.progress_percent,value);}
 const to100=await progress(100);assert.equal(task.progress_percent,100);
 const undone=await f.command('undo',{taskId:task.id,expectedRevision:task.revision,eventId:to100.eventId});task=undone.task;
 assert.equal(task.progress_percent,75);
 const latest=(await f.rows('select * from works_events order by task_revision desc limit 1'))[0];
 assert.equal(latest.kind,'undo');assert.equal(latest.reverses_event_id,to100.eventId);
 const before=(await f.rows('select count(*)::int n from works_events'))[0].n;
 const noop=await progress(75);assert.equal(noop.noop,true);
 assert.equal((await f.rows('select count(*)::int n from works_events'))[0].n,before);
 const req=crypto.randomUUID();const payload={taskId:task.id,expectedRevision:task.revision,progressPercent:100};
 const accepted=await f.command('progress',payload,{request:req});const retry=await f.command('progress',payload,{request:req});assert.deepEqual(retry,accepted);task=accepted.task;
 await assert.rejects(f.command('progress',{...payload,progressPercent:25},{request:req}),/different fields/);
 const stale=await f.command('progress',payload);assert.equal(stale.conflict,true);assert.equal(stale.task.revision,task.revision);
 await progress(50);assert.equal(task.progress_percent,50);
 const staleUndo=await f.command('undo',{taskId:task.id,expectedRevision:task.revision,eventId:accepted.eventId});assert.equal(staleUndo.conflict,true);
 const s=await f.snapshot();const live=s.history.find(p=>p.mode==='flats'&&p.floorId===null&&!p.bcOnly);
 assert.equal(live.reopenings,1);assert.equal(live.completions,1);assert.equal(live.corrections,1);
 assert.equal((await f.rows('select count(*)::int n from audit_events'))[0].n,0);
});

test('Works SQL: roles, inactive memberships, cross-building scope and hidden audit permissions',async t=>{
 const f=await worksDatabase();t.after(()=>f.db.close());await f.add();
 for(const user of ['contractor','representative']) assert.equal((await f.snapshot({user})).tasks.length,1);
 for(const user of ['salesAgent','conveyancer','resident','legacyUser','supportingTrade','inactive']) await assert.rejects(f.snapshot({user}),/unavailable/);
 await assert.rejects(f.snapshot({user:'contractor',building:f.ids.otherBuilding}),/unavailable/);
 await f.rows('update building_organisations set active=false where organisation_id=$1',[f.ids.repOrg]);
 assert.equal((await f.snapshot({user:'representative'})).tasks.length,1); // explicit assignment remains authorised
 await assert.rejects(f.snapshot({user:'representative',building:f.ids.otherBuilding}),/unavailable/);
 await f.rows('delete from user_building_access where user_id=$1',[f.ids.representative]);
 await assert.rejects(f.snapshot({user:'representative'}),/unavailable/);
 await f.rows('update building_organisations set active=false where organisation_id=$1',[f.ids.org]);
 await assert.rejects(f.snapshot({user:'contractor'}),/unavailable/);
 await f.as();await assert.rejects(f.db.query('select * from works_events'),/permission denied/);
 await assert.rejects(f.db.query('select * from works_tasks'),/permission denied/);
 await assert.rejects(f.db.query('select public.works_report_history($1)',[f.ids.building]),/permission denied/);
 await f.as('developer','anon');await assert.rejects(f.db.query('select public.workspace_works_snapshot($1)',[f.ids.building]),/permission denied/);
});

test('Works SQL: bulk independent creation, normalized duplicates, forged location rejection and atomic rollback',async t=>{
 const f=await worksDatabase();t.after(()=>f.db.close());const locs=[`flat:${f.ids.unit}`,`flat:${f.ids.secondUnit}`];
 assert.deepEqual(await f.add('  Test  task ',locs,true),{ok:true,created:2,skipped:0});
 let tasks=(await f.snapshot()).tasks;const first=tasks[0];
 await f.command('progress',{taskId:first.id,expectedRevision:first.revision,progressPercent:75});
 assert.deepEqual(await f.add('\ttest\ttask\t',locs,false),{ok:true,created:0,skipped:2});
 tasks=(await f.snapshot()).tasks;assert.equal(tasks.find(x=>x.id===first.id).progress_percent,75);assert.ok(tasks.every(x=>x.bc_classification==='required'));
 const other=tasks.find(x=>x.id!==first.id);assert.equal(other.progress_percent,0);
 await assert.rejects(f.add('Bad scope',[...locs,`flat:${f.ids.otherUnit}`]),/outside/);
 assert.equal((await f.snapshot()).tasks.length,2);
 await assert.rejects(f.command('progress',{taskId:first.id,expectedRevision:2,progressPercent:35}),/Choose/);
 await f.rows('update works_tasks set progress_percent=35 where id=$1',[first.id]).then(()=>assert.fail('database accepted invalid value'),e=>assert.match(e.message,/check constraint/));
});

test('Works SQL: legacy unknown, completion evidence and exact reversal preserve imported meaning',async t=>{
 const f=await worksDatabase();t.after(()=>f.db.close());await f.add();const task=(await f.snapshot()).tasks[0];
 await f.rows("update works_tasks set progress_percent=null,progress_knowledge='unfinished_unknown',percentage_basis='none' where id=$1",[task.id]);
 const move=await f.command('progress',{taskId:task.id,expectedRevision:1,progressPercent:100});
 await f.command('undo',{taskId:task.id,expectedRevision:2,eventId:move.eventId});
 let row=(await f.rows('select * from works_tasks where id=$1',[task.id]))[0];assert.equal(row.progress_percent,null);assert.deepEqual(row.completion_evidence,{});
 const evidence={kind:'known_by',completed_by_date:'2026-11-01',basis:'legacy_assumed_or_reported_complete'};
 await f.rows("update works_tasks set progress_percent=100,progress_knowledge='recorded',percentage_basis='legacy_complete',completion_evidence=$2 where id=$1",[task.id,evidence]);
 const reopen=await f.command('progress',{taskId:task.id,expectedRevision:3,progressPercent:25});
 await f.command('undo',{taskId:task.id,expectedRevision:4,eventId:reopen.eventId});
 row=(await f.rows('select * from works_tasks where id=$1',[task.id]))[0];assert.deepEqual(row.completion_evidence,evidence);assert.equal(row.percentage_basis,'legacy_complete');
 const publicTask=(await f.snapshot()).tasks[0];assert.equal(publicTask.completion_evidence,undefined);assert.equal(publicTask.percentage_basis,undefined);
});

test('Works SQL: binary history does not manufacture a percentage and group evidence stays separate',async t=>{
 const f=await worksDatabase();t.after(()=>f.db.close());
 for(const [key,complete] of [['open',0],['complete',10]]) await f.rows(`insert into works_history_evidence(building_id,batch_id,source_namespace,source_key,observed_on,location_id,comparison_key,basis,applicable,fully_complete,recorded,progress_sum,bc_required,comparable)
 values($1,$2,'test','report','2026-11-01',$3,$4,'task',10,$5,0,0,true,true)`,[f.ids.building,crypto.randomUUID(),`flat:${f.ids.unit}`,key,complete]);
 let history=(await f.snapshot()).history;let p=history.find(x=>x.mode==='flats'&&x.floorId===null&&!x.bcOnly);
 assert.equal(p.progressPercent,null);assert.equal(p.fullyComplete,10);assert.equal(p.remaining,10);assert.equal(p.applicable,20);assert.equal(p.basis,'binary');
 await f.rows(`insert into works_history_evidence(building_id,batch_id,source_namespace,source_key,observed_on,location_id,comparison_key,basis,applicable,fully_complete,recorded,progress_sum,comparable)
 values($1,$2,'test','coarse','2026-11-01',$3,'coarse','group',1,1,0,0,true)`,[f.ids.building,crypto.randomUUID(),`flat:${f.ids.unit}`]);
 history=(await f.snapshot()).history.filter(x=>x.mode==='flats'&&x.floorId===null&&!x.bcOnly);
 assert.equal(history.length,2);assert.notEqual(history[0].comparabilityKey,history[1].comparabilityKey);assert.ok(history.some(x=>x.basis==='group'&&x.fullyComplete===1));
});

test('Works SQL: added population and classification-only dates are separate from physical progress',async t=>{
 const f=await worksDatabase();t.after(()=>f.db.close());await f.add('First');
 let task=(await f.snapshot()).tasks[0];await f.command('progress',{taskId:task.id,expectedRevision:1,progressPercent:100});
 await f.rows("update works_events set occurred_at='2026-12-01T10:00:00Z' where building_id=$1",[f.ids.building]);
 const first=(await f.snapshot()).history.find(p=>p.date==='2026-12-01'&&p.mode==='flats'&&!p.floorId&&!p.bcOnly);
 await f.add('Scope addition');
 await f.rows("update works_events set occurred_at='2026-12-02T10:00:00Z' where building_id=$1 and occurred_at<>'2026-12-01T10:00:00Z'",[f.ids.building]);
 const second=(await f.snapshot()).history.find(p=>p.date==='2026-12-02'&&p.mode==='flats'&&!p.floorId&&!p.bcOnly);
 assert.equal(first.progressPercent,100);assert.equal(second.progressPercent,50);assert.equal(second.additions,1);assert.equal(second.reopenings,0);assert.notEqual(first.comparabilityKey,second.comparabilityKey);
 await f.rows(`with before as (select * from works_tasks where id=$1), changed as (
 update works_tasks set bc_classification='required',revision=revision+1 where id=$1 returning *)
 insert into works_events(building_id,task_id,location_id,kind,previous_percent,new_percent,before_state,after_state,actor_id,request_id,task_revision,occurred_at)
 select c.building_id,c.id,c.location_id,'metadata',b.progress_percent,c.progress_percent,to_jsonb(b),to_jsonb(c),$2,$3,c.revision,'2026-12-03T10:00:00Z' from changed c cross join before b`,[task.id,f.ids.developer,crypto.randomUUID()]);
 const third=(await f.snapshot()).history.find(p=>p.date==='2026-12-03'&&p.mode==='flats'&&!p.floorId&&!p.bcOnly);
 assert.ok(third);assert.equal(third.progressPercent,50);assert.equal(third.completions,0);assert.equal(third.reopenings,0);assert.equal(third.scopeAdjustments,1);assert.notEqual(second.comparabilityKey,third.comparabilityKey);
});
