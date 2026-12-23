// This Worker is a timer only; it does not store Firebase/Pix/Meta credentials.
export default {
  async scheduled(_event, env) {
    const mode = env.FINANCES_CRON_MODE;
    if (mode !== 'dry' && mode !== 'live') throw Error('invalid_mode');
    if (typeof env.FINANCES_CRON_TOKEN !== 'string' || env.FINANCES_CRON_TOKEN.length < 32) throw Error('scheduler_not_configured');
    const endpoint = new URL('/internal/finances/monthly-cron', env.FINANCES_BACKEND_URL);
    if (endpoint.protocol !== 'https:' || endpoint.hostname !== 'finance-ia-pro-pix-backend.onrender.com' || endpoint.port) throw Error('invalid_backend');
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'authorization': 'Bearer ' + env.FINANCES_CRON_TOKEN, 'content-type': 'application/json' },
      body: JSON.stringify({ mode }),
      redirect: 'error',
      signal: AbortSignal.timeout(300000)
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || result?.ok !== true || result?.mode !== mode) {
      console.error('FINANCES CRON', { mode, status: response.status, summary: result?.summary || null });
      throw Error('backend_job_failed');
    }
    console.log('FINANCES CRON', { mode, status: response.status, summary: result.summary });
  }
};
