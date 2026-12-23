import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './index.js';
const token='fictitious-test-only-token-1234567890';
const env={FINANCES_CRON_MODE:'dry',FINANCES_BACKEND_URL:'https://finance-ia-pro-pix-backend.onrender.com',FINANCES_CRON_TOKEN:token};
test('dry trigger sends request only to the configured backend',async t=>{
  const mock=t.mock.method(globalThis,'fetch',async (url,opts)=>{
    assert.equal(url.href,'https://finance-ia-pro-pix-backend.onrender.com/internal/finances/monthly-cron');
    assert.equal(opts.method,'POST');
    assert.equal(opts.redirect,'error');
    assert.deepEqual(JSON.parse(opts.body),{mode:'dry'});
    assert.equal(opts.headers.authorization,'Bearer '+token);
    return new Response(JSON.stringify({ok:true,mode:'dry',summary:{accepted:0}}),{status:200});
  });
  await worker.scheduled({},env);
  assert.equal(mock.mock.callCount(),1);
});
test('does not send when mode, token or backend are invalid',async t=>{
  const mock=t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected request')});
  await assert.rejects(worker.scheduled({}, {...env,FINANCES_CRON_MODE:'test'}),/invalid_mode/);
  await assert.rejects(worker.scheduled({}, {...env,FINANCES_CRON_TOKEN:'invalid'}),/scheduler_not_configured/);
  await assert.rejects(worker.scheduled({}, {...env,FINANCES_BACKEND_URL:'https://example.com'}),/invalid_backend/);
  assert.equal(mock.mock.callCount(),0);
});
test('reports backend failure and never retries a request',async t=>{
  const mock=t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify({ok:false}),{status:502}));
  await assert.rejects(worker.scheduled({},env),/backend_job_failed/);
  assert.equal(mock.mock.callCount(),1);
});
