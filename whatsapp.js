'use strict';

module.exports = function registerWhatsApp(app, authenticateAdmin, db) {
  const crypto=require('node:crypto');
  app.get('/whatsapp/webhook',(req,res)=>{
    const token=process.env.WHATSAPP_VERIFY_TOKEN;
    if(token && req.query['hub.mode']==='subscribe' && req.query['hub.verify_token']===token)return res.status(200).send(String(req.query['hub.challenge']||''));
    res.sendStatus(403);
  });
  app.post('/whatsapp/webhook',async(req,res)=>{
    const secret=process.env.WHATSAPP_APP_SECRET, uid=process.env.MONTHLY_OWNER_UID, phoneId=process.env.WHATSAPP_PHONE_NUMBER_ID;
    if(!secret||!uid||!phoneId||/[.#$\[\]/]/.test(uid)||!req.rawBody)return res.sendStatus(503);
    const expected='sha256='+crypto.createHmac('sha256',secret).update(req.rawBody).digest('hex');
    const supplied=String(req.headers['x-hub-signature-256']||'');
    if(supplied.length!==expected.length||!crypto.timingSafeEqual(Buffer.from(supplied),Buffer.from(expected)))return res.sendStatus(403);
    try{
      for(const entry of req.body?.entry||[])for(const change of entry.changes||[]){
        const v=change.value;if(change.field!=='messages'||String(v?.metadata?.phone_number_id)!==phoneId)continue;
        for(const m of v.messages||[]){const phone=String(m.from||''),at=Number(m.timestamp)*1000;
          if(!/^55\d{10,11}$/.test(phone)||!Number.isFinite(at)||at<=0||at>Date.now()+60000)continue;
          await db.ref(`monthlyWhatsAppReplies/${uid}/${phone}`).transaction(old=>Math.max(Number(old)||0,at));
        }
      }
      res.sendStatus(200);
    }catch(e){res.sendStatus(500);}
  });
  async function graph(path, body) {
    const token = (process.env.WHATSAPP_TOKEN || '').trim();
    const id = (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
    const version = (process.env.WHATSAPP_GRAPH_VERSION || 'v23.0').trim();
    if (!token || !/^\d+$/.test(id) || !/^v\d+\.\d+$/.test(version)) {
      throw Object.assign(new Error('Configuração WhatsApp incompleta ou inválida.'), { status: 503 });
    }
    const response = await fetch(`https://graph.facebook.com/${version}/${id}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const e = data.error || {};
      const clean = value => typeof value === 'string' ? value.split(token).join('[oculto]').replace(/Bearer\s+\S+/gi, 'Bearer [oculto]').replace(/(access_token=)[^&\s]+/gi, '$1[oculto]').replace(/\bEAA[A-Za-z0-9_-]+\b/g, '[oculto]').replace(/\+?\d{8,16}/g, '[número oculto]').slice(0, 1500) : undefined;
      const details = clean(e.error_data?.details);
      const message = clean(e.message) || 'A Meta recusou a solicitação.';
      const trace = typeof e.fbtrace_id === 'string' && /^[\w-]{1,128}$/.test(e.fbtrace_id) ? e.fbtrace_id : undefined;
      throw Object.assign(new Error([message, details, trace && `Trace: ${trace}`].filter(Boolean).join(' | ')), {
        status: 502, metaCode: e.code, metaSubcode: e.error_subcode, metaDetails: details, metaTraceId: trace, metaHttpStatus: response.status
      });
    }
    return data;
  }
  function fail(res, error) {
    return res.status(error.status || 502).json({ success: false,
      error: error.status ? error.message : 'Falha na comunicação com a Meta.',
      metaCode: error.metaCode, metaSubcode: error.metaSubcode,
      metaDetails: error.metaDetails, metaTraceId: error.metaTraceId, metaHttpStatus: error.metaHttpStatus });
  }
  app.get('/whatsapp/status', authenticateAdmin, async (req, res) => {
    try {
      const data = await graph('?fields=id,display_phone_number,verified_name,quality_rating');
      res.json({ success: true, phone: data });
    } catch (error) { fail(res, error); }
  });
  app.post('/whatsapp/send', authenticateAdmin, async (req, res) => {
    const to = String(req.body?.to || '').replace(/\D/g, '');
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!/^[1-9]\d{7,14}$/.test(to) || !text || text.length > 4096) {
      return res.status(400).json({ error: 'Informe telefone internacional e texto de até 4096 caracteres.' });
    }
    try {
      const data = await graph('/messages', { messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { body: text } });
      res.json({ success: true, accepted: true, messageId: data.messages?.[0]?.id });
    } catch (error) { fail(res, error); }
  });
};
