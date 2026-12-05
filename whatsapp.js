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
  // Cobrança manual: somente a conta proprietária configurada, dados lidos do Firebase.
  app.post('/whatsapp/monthly/charge', authenticateAdmin, async (req,res)=>{
    const uid=process.env.MONTHLY_OWNER_UID;
    const id=req.body?.clientId;
    if(!uid || req.user.uid!==uid)return res.status(403).json({error:'Conta não autorizada para cobranças.'});
    if(typeof id!=='string'||! /^[\w-]{1,128}$/.test(id)||req.body?.consentConfirmed!==true)return res.status(400).json({error:'Cliente ou autorização inválida.'});
    const key=String(process.env.MONTHLY_PIX_KEY||'').trim(), name=String(process.env.MONTHLY_PIX_NAME||'').trim();
    if(!key||!name||key.length>140||name.length>100||/[\r\n\t]/.test(key+name))return res.status(503).json({error:'Configure o Pix no Render.'});
    const base=db.ref(`finance/${uid}/v10/monthlyClients/${id}`);
    const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    function snapshot(c){
      if(!c||c.status!=='active'||!String(c.name||'').trim())return null;
      let phone=String(c.phone||'').replace(/\D/g,'');if(phone.length===10||phone.length===11)phone='55'+phone;
      if(!/^55\d{10,11}$/.test(phone))return null;
      let due=c.nextClosingDate;
      if(typeof due!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(due)||!Number.isFinite(Date.parse(due))||new Date(due).toISOString().slice(0,10)!==due){
        const [y,m]=today.split('-').map(Number);due=today.slice(0,8)+String(Math.min(new Date(Date.UTC(y,m,0)).getUTCDate(),Math.max(1,Math.min(31,Number(c.closingDay)||30)))).padStart(2,'0');
      }
      const entries=Object.values(c.entries||{}).filter(e=>e&&e.id&&Number.isFinite(Number(e.value))&&Number(e.value)>0&&!['received','removed','paid'].includes(e.status));
      const amount=entries.reduce((n,e)=>n+Math.round(Number(e.value)*100),0);
      if(!Number.isSafeInteger(amount)||amount<=0)return null;
      return {phone,due,amount,entryIds:entries.map(e=>String(e.id)).sort(),name:String(c.name).trim().replace(/\s+/g,' ')};
    }
    let claim,locked=false;
    try{
      const c=snapshot((await base.get()).val());
      if(!c)return res.status(400).json({error:'Cliente sem saldo pendente, inativo ou telefone inválido.'});
      // Compartilha o registro da cobrança inicial com o agendamento para evitar duplicação.
      claim=db.ref(`monthlyWhatsApp/${uid}/${c.due}/${id}/closing`);
      const lock=await claim.transaction(v=>v===null?{state:'sending',at:Date.now(),entryIds:c.entryIds,amountCents:c.amount,phone:c.phone,source:'manual'}:undefined);
      if(!lock.committed){
        const previous=lock.snapshot.val();
        if(previous?.state!=='accepted')return res.status(409).json({error:'Existe um envio em andamento ou pendente de revisão. Confira o WhatsApp.'});
        if(req.body?.resendConfirmed!==true)return res.status(409).json({error:'Já existe cobrança neste vencimento. Confirme o reenvio.'});
        // Reenvio separado: preserva o registro original usado pelo agendamento.
        claim=db.ref(`monthlyWhatsApp/${uid}/${c.due}/${id}/manualResends`);
        const retry=await claim.transaction(v=>{
          const old=v||{};
          if(old.state==='sending'||old.state==='review'||Date.now()-Number(old.at||0)<30000)return undefined;
          return {state:'sending',at:Date.now(),entryIds:c.entryIds,amountCents:c.amount,phone:c.phone,source:'manual-resend'};
        });
        if(!retry.committed)return res.status(409).json({error:'Aguarde 30 segundos entre reenvios ou confira o envio pendente.'});
      }
      locked=true;
      const fresh=snapshot((await base.get()).val());
      if(JSON.stringify(fresh)!==JSON.stringify(c)){await claim.remove();locked=false;return res.status(409).json({error:'Cadastro ou saldo mudou. Abra o cliente novamente.'});}
      const params=[c.name,c.due.split('-').reverse().join('/'),String(c.entryIds.length),(c.amount/100).toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2}),key,name];
      const data=await graph('/messages',{messaging_product:'whatsapp',to:c.phone,type:'template',template:{name:'fechamento_mensal_pix',language:{code:'pt_BR'},components:[{type:'body',parameters:params.map(text=>({type:'text',text}))}]}});
      const messageId=data.messages?.[0]?.id;if(!messageId)throw Error('Envio não confirmado');
      await claim.update({state:'accepted',messageId});
      res.json({success:true,accepted:true,messageId});
    }catch(e){if(locked)await claim.update({state:'review',error:'Envio manual requer revisão'}).catch(()=>{});return res.status(502).json({error:'Não foi possível confirmar a cobrança. Confira o WhatsApp antes de tentar novamente.'});}
  });

};
