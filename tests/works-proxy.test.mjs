import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { loadTypescriptModule } from './helpers/load-typescript-module.mjs';
const { NextRequest } = createRequire(import.meta.url)('next/server');

function run(path, method='GET', flags={}) {
 const settings={hosted:true,enabled:true,works:false,sales:false,operations:false,...flags};
 const {proxy}=loadTypescriptModule('src/proxy.ts',{overrides:{
  './lib/workspace/staging':{
   hostedWorkspace:settings.hosted,hostedStaging:true,stagingProject:'isolated-test',stagingOrigin:'https://isolated-test.supabase.co',
   stagingEnabled:()=>settings.enabled,worksWritesEnabled:()=>settings.works,
   completionWritesEnabled:()=>settings.sales,coreSalesEnabled:()=>settings.sales,operationsWritesEnabled:()=>settings.operations,
  },
 }});
 return proxy(new NextRequest('https://staging.bunnywell.co.uk'+path,{method}));
}
function allowed(response){assert.equal(response.status,200);assert.equal(response.headers.get('x-middleware-next'),'1');}

test('Hosted proxy permits the exact Works read route while preserving its response security headers',()=>{
 for(const method of ['GET','HEAD']){
  const response=run('/workspace/works?building=isolated-fixture',method);
  allowed(response);assert.equal(response.headers.get('x-robots-tag'),'noindex, nofollow');
  assert.match(response.headers.get('content-security-policy'),/default-src 'self'/);
 }
 assert.equal(run('/workspace/works-import','GET').status,404);
});

test('Hosted Works mutation routes require their own flag independently of Sales and Setup',()=>{
 for(const path of ['/workspace/works','/workspace/works-import']){
  allowed(run(path,'POST',{works:true}));
  assert.equal(run(path,'POST').status,403);
  assert.equal(run(path,'POST',{sales:true,operations:true}).status,403);
  for(const method of ['PUT','PATCH','DELETE'])assert.equal(run(path,method,{works:true}).status,403);
 }
});

test('Works allowlist does not admit neighboring paths or change existing staging operation gates',()=>{
 for(const path of ['/workspace/works-extra','/workspace/works-import/admin','/workspace/works/anything']){
  assert.equal(run(path,'GET',{works:true}).status,404);
  assert.equal(run(path,'POST',{works:true}).status,403);
 }
 assert.equal(run('/workspace/command','POST',{works:true}).status,403);
 assert.equal(run('/workspace/operations','POST',{works:true}).status,403);
 allowed(run('/workspace/command','POST',{sales:true}));
 allowed(run('/workspace/operations','POST',{operations:true}));
 allowed(run('/workspace/notification-dispatch','POST'));
});

test('Unavailable hosted environment still denies Works before routes and non-hosted routing is unchanged',()=>{
 const original=console.error;console.error=()=>{};
 try{
  assert.equal(run('/workspace/works','GET',{enabled:false,works:true}).status,503);
  assert.equal(run('/workspace/works-import','POST',{enabled:false,works:true}).status,503);
 }finally{console.error=original;}
 allowed(run('/workspace/works','POST',{hosted:false,enabled:false}));
});
