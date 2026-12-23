'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHandler,readSummary,validToken}=require('./cloudflare-cron-route');
const token='isolated-fictitious-token-not-production-12345';
const auth='Bearer '+token;
function request(handler,mode='dry',authorization=auth){
  const req={body:{mode},get:()=>authorization};
  const res={statusCode:0,headers:{},set(k,v){this.headers[k]=v;},status(n){this.statusCode=n;return this;},json(body){this.body=body;return this;}};
  return Promise.resolve(handler(req,res)).then(()=>res);
}
const summary={eligible:1,totalBRL:'1,00',accepted:0,review:0,awaitingConsent:0};
test('token missing or incorrect cannot launch',async()=>{let count=0;const run=async()=>{count++;return {ok:true,summary}};assert.equal((await request(createHandler({env:{},run}))).statusCode,503);assert.equal((await request(createHandler({env:{FINANCES_CRON_TOKEN:token},run}),'dry','Bearer wrong')).statusCode,401);assert.equal(count,0);assert.equal(validToken(auth,token),true);});
test('dry runs only with explicit mode and live defaults off',async()=>{const calls=[];const h=createHandler({env:{FINANCES_CRON_TOKEN:token},run:async m=>{calls.push(m);return{ok:true,summary}}});assert.equal((await request(h,'test_reminder')).statusCode,400);assert.equal((await request(h,'live')).statusCode,409);const r=await request(h);assert.equal(r.statusCode,200);assert.deepEqual(calls,['dry']);assert.deepEqual(r.body,{ok:true,mode:'dry',summary});});
test('live requires both request and server switch',async()=>{let mode;const h=createHandler({env:{FINANCES_CRON_TOKEN:token,FINANCES_CF_LIVE:'true'},run:async m=>{mode=m;return{ok:true,summary}}});assert.equal((await request(h,'dry')).statusCode,200);assert.equal(mode,'dry');assert.equal((await request(h,'live')).statusCode,200);assert.equal(mode,'live');});
test('rejects concurrent launch while a run is pending',async()=>{let resolve;const h=createHandler({env:{FINANCES_CRON_TOKEN:token},run:()=>new Promise(r=>{resolve=r})});const pending=request(h);assert.equal((await request(h)).statusCode,409);resolve({ok:true,summary});assert.equal((await pending).statusCode,200);});
test('job failure returns safe aggregate only and releases lock',async()=>{let calls=0;const h=createHandler({env:{FINANCES_CRON_TOKEN:token},run:async()=>{if(++calls===1)throw Error('private data');return{ok:false,summary}}});const a=await request(h);assert.equal(a.statusCode,502);assert.equal(JSON.stringify(a.body).includes('private data'),false);const b=await request(h);assert.equal(b.statusCode,502);assert.deepEqual(b.body.summary,summary);});
test('parses exact aggregate only',()=>{assert.deepEqual(readSummary('Dados omitidos\nResumo: 1 cobranças elegíveis; total R$ 1,00; 0 aceitas pela Meta; 0 requerem revisão; 0 aguardam autorização diária.\n'),summary);assert.equal(readSummary('Falha externa'),null)});

test('reports pending template separately from send failures',()=>{assert.deepEqual(readSummary('Modelo diário aguardando aprovação: 2\nResumo: 0 cobranças elegíveis; total R$ 0,00; 0 aceitas pela Meta; 0 requerem revisão; 0 aguardam autorização diária.\n'),{eligible:0,totalBRL:'0,00',accepted:0,review:0,awaitingConsent:0,pendingTemplate:2});});
