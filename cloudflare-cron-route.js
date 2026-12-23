'use strict';

const { createHash, timingSafeEqual } = require('node:crypto');
const { execFile } = require('node:child_process');
const path = require('node:path');

const jobPath = path.join(__dirname, 'monthly-whatsapp.js');
const allowedEnv = [
  'FIREBASE_SERVICE_ACCOUNT', 'FIREBASE_SERVICE_ACCOUNT_JSON', 'FIREBASE_DATABASE_URL',
  'MONTHLY_OWNER_UID', 'MONTHLY_PIX_KEY', 'MONTHLY_PIX_NAME',
  'WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_GRAPH_VERSION',
  'MONTHLY_REPLY_WEBHOOK_READY', 'FINANCES_DAILY_REMINDER_READY', 'NODE_EXTRA_CA_CERTS', 'PATH', 'HOME'
];
const hash = value => createHash('sha256').update(value).digest();

function validToken(auth, expected) {
  if (typeof expected !== 'string' || expected.length < 32 || typeof auth !== 'string' || auth.length > 512) return false;
  return timingSafeEqual(hash(auth), hash('Bearer ' + expected));
}

function readSummary(stdout) {
  const match = String(stdout).match(/^Resumo: (\d+) cobranças elegíveis; total R\$ ([\d.,]+); (\d+) aceitas pela Meta; (\d+) requerem revisão; (\d+) aguardam autorização diária\.$/m);
  if (!match) return null;
  const waiting = String(stdout).match(/^Modelo diário aguardando aprovação: (\d+)$/m);
  return { eligible: Number(match[1]), totalBRL: match[2], accepted: Number(match[3]), review: Number(match[4]), awaitingConsent: Number(match[5]), ...(waiting && Number(waiting[1]) > 0 ? { pendingTemplate: Number(waiting[1]) } : {}) };
}

function runMonthly(mode, env) {
  const childEnv = {};
  for (const key of allowedEnv) if (typeof env[key] === 'string') childEnv[key] = env[key];
  // Do not inherit test modes, date overrides or live flags.
  childEnv.MONTHLY_MODE = 'normal';
  childEnv.MONTHLY_WHATSAPP_ENABLED = mode === 'live' ? 'true' : 'false';
  return new Promise(resolve => {
    execFile(process.execPath, [jobPath], { cwd: __dirname, env: childEnv, timeout: 240000, maxBuffer: 65536, windowsHide: true }, (err, stdout) => {
      const summary = readSummary(stdout);
      resolve({ ok: !err && !!summary, summary });
    });
  });
}

function createHandler({ env = process.env, run = runMonthly } = {}) {
  let running = false;
  return async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const key = env.FINANCES_CRON_TOKEN;
    if (!key || key.length < 32) return res.status(503).json({ ok: false, error: 'scheduler_not_configured' });
    if (!validToken(req.get('authorization'), key)) return res.status(401).json({ ok: false, error: 'unauthorized' });
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || !['dry', 'live'].includes(body.mode)) {
      return res.status(400).json({ ok: false, error: 'invalid_mode' });
    }
    if (body.mode === 'live' && env.FINANCES_CF_LIVE !== 'true') return res.status(409).json({ ok: false, error: 'live_disabled' });
    if (running) return res.status(409).json({ ok: false, error: 'already_running' });
    running = true;
    try {
      const { ok, summary } = await run(body.mode, env);
      // Never return raw process logs, individual customer data or secrets.
      const result = { ok: ok === true && !!summary, mode: body.mode, summary: summary || null };
      console.info('FINANCES_CRON_RESULT', JSON.stringify(result));
      return res.status(result.ok ? 200 : 502).json(result);
    } catch {
      console.error('FINANCES_CRON_RESULT', JSON.stringify({ ok: false, mode: body.mode, error: 'job_failed' }));
      return res.status(502).json({ ok: false, mode: body.mode, error: 'job_failed' });
    } finally {
      running = false;
    }
  };
}

module.exports = { createHandler, readSummary, validToken };
