import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTypescriptModule } from './helpers/load-typescript-module.mjs';
const { summarizeWorks,formatWorksPercent,filterWorksTasks,filterWorksLocations,filterWorksHistory }=loadTypescriptModule('src/lib/works/model.ts');
const task=(progress,overrides={})=>({id:crypto.randomUUID(),building_id:'building',location_id:'flat:a',task_key:'task',source_namespace:'test',group_key:null,title:'Synthetic',applicability:'applicable',progress_percent:progress,progress_knowledge:progress===null?'unfinished_unknown':'recorded',bc_classification:'required',revision:1,...overrides});
const location=(id='flat:a',overrides={})=>({id,type:'flat',label:'Flat A',floorId:'ground',floorName:'Ground',unitId:'a',sortOrder:0,baselineState:'confirmed',...overrides});
test('Works reports task-weighted percentages, exact completion boundaries and filters',()=>{
 const tasks=[0,25,50,75,100].map(p=>task(p));const summary=summarizeWorks(tasks,[location()]);
 assert.equal(summary.progressPercent,50);assert.equal(summary.fullyComplete,1);assert.equal(summary.remaining,4);assert.equal(summary.bcRemaining,4);
 const weighted=summarizeWorks([task(100,{location_id:'flat:a'}),...Array.from({length:9},()=>task(0,{location_id:'flat:b'}))]);assert.equal(weighted.progressPercent,10);
 const locations=[location(),location('flat:b',{floorId:'first'}),location('shared:b',{type:'whole_building',floorId:null}),location('floor:ground',{type:'communal_floor'})];
 const snapshot={locations,tasks:[...tasks,task(0,{location_id:'flat:b',bc_classification:'not_required'}),task(100,{location_id:'shared:b'}),task(25,{location_id:'floor:ground'})]};
 assert.equal(filterWorksTasks(snapshot,{mode:'flats',floorId:'ground'}).length,5);assert.equal(filterWorksTasks(snapshot,{mode:'communal',bcOnly:true}).length,2);
 assert.equal(filterWorksLocations(locations,{mode:'communal',floorId:'ground'}).length,1);
});
test('Works unknown/empty/baseline coverage stays distinct and incomplete means never round to 100',()=>{
 let summary=summarizeWorks([task(null),task(100),task(null,{applicability:'unconfirmed'}),task(null,{applicability:'not_applicable',progress_knowledge:'not_applicable'})],[location('flat:a',{baselineState:'partial'})]);
 assert.equal(summary.label,'Recorded task progress');assert.equal(summary.progressPercent,100);assert.equal(summary.recorded,1);assert.equal(summary.unrecorded,1);assert.equal(summary.unconfirmed,1);assert.equal(summary.excluded,1);assert.equal(summary.missingLocations,1);assert.equal(summary.remaining,1);
 assert.equal(summarizeWorks([task(null)]).progressPercent,null);assert.equal(summarizeWorks([],[location('flat:a',{baselineState:'awaiting'})]).emptyConfirmed,false);
 assert.equal(summarizeWorks([],[location()]).emptyConfirmed,true);assert.equal(formatWorksPercent(99.999),'99.9%');assert.equal(formatWorksPercent(null),'Not recorded');
});
test('Works historical scoping preserves binary gaps and comparison populations',()=>{
 const points=[{date:'2026-12-01',mode:'flats',floorId:null,bcOnly:false,progressPercent:null,basis:'binary',comparabilityKey:'historic'},
 {date:'2026-12-02',mode:'flats',floorId:null,bcOnly:false,progressPercent:50,basis:'live',comparabilityKey:'live'},
 {date:'2026-12-02',mode:'communal',floorId:null,bcOnly:false,progressPercent:75}];
 const filtered=filterWorksHistory(points,{mode:'flats'});assert.equal(filtered.length,2);assert.equal(filtered[0].progressPercent,null);assert.notEqual(filtered[0].comparabilityKey,filtered[1].comparabilityKey);
});
