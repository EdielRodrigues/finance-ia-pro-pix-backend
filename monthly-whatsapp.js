'use strict';
// Standalone Render cron job. No changes to the existing web server.
const admin = require('firebase-admin');
const env = process.env;
const simulation = String(env.MONTHLY_SIMULATION_DATE || '').trim();
const dry = Boolean(simulation) || env.MONTHLY_WHATSAPP_ENABLED !== 'true';
if (simulation && (!/^\d{4}-\d{2}-\d{2}$/.test(simulation) || !Number.isFinite(Date.parse(simulation)) || new Date(simulation).toISOString().slice(0,10)!==simulation)) throw Error('Data de simulação inválida');
const uid = env.MONTHLY_OWNER_UID;
if (!uid || /[.#$\[\]/]/.test(uid)) throw Error('Configure MONTHLY_OWNER_UID');
const iso = d => d.toISOString().slice(0,10);
const today = simulation || new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const add = (s,n) => { const d=new Date(s+'T12:00:00Z'); d.setUTCDate(d.getUTCDate()+n); return iso(d); };
const closing = s => { const [y,m]=s.split('-').map(Number); return `${y}-${String(m).padStart(2,'0')}-${Math.min(30,new Date(Date.UTC(y,m,0)).getUTCDate())}`; };
const entries = c => Object.values(c.entries||{}).filter(e=>e && e.id && /^\d{4}-\d{2}-\d{2}$/.test(e.date||'') && Number.isFinite(Number(e.value)) && Number(e.value)>0);
const cents = es => es.reduce((n,e)=>n+Math.round(Number(e.value)*100),0);
const money = n => (n/100).toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2});
const pixKey = String(env.MONTHLY_PIX_KEY || '').trim();
const pixName = String(env.MONTHLY_PIX_NAME || '').trim();
const validPix = Boolean(pixKey && pixName && pixKey.length<=140 && pixName.length<=100 && !/[\r\n\t]/.test(pixKey+pixName));
const dateBR = s => s.split('-').reverse().join('/');
async function send(phone,name,params){
 const response=await fetch(`https://graph.facebook.com/${env.WHATSAPP_GRAPH_VERSION||'v23.0'}/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`,{method:'POST',headers:{Authorization:`Bearer ${env.WHATSAPP_TOKEN}`,'Content-Type':'application/json'},body:JSON.stringify({messaging_product:'whatsapp',to:phone,type:'template',template:{name,language:{code:'pt_BR'},components:[{type:'body',parameters:params.map(text=>({type:'text',text:String(text)}))}]}}),signal:AbortSignal.timeout(20000)});
 const data=await response.json(); if(!response.ok||!data.messages?.[0]?.id) throw Error('Meta '+(data.error?.code||response.status)); return data.messages[0].id;
}
async function main(){
 const raw=env.FIREBASE_SERVICE_ACCOUNT||env.FIREBASE_SERVICE_ACCOUNT_JSON;
 const sa=JSON.parse(raw); sa.private_key=sa.private_key.replace(/\\n/g,'\n');
 admin.initializeApp({credential:admin.credential.cert(sa),databaseURL:env.FIREBASE_DATABASE_URL});
 const db=admin.database(), base=db.ref(`finance/${uid}/v10/monthlyClients`), ledger=db.ref(`monthlyWhatsApp/${uid}`);
 if(!dry&&!validPix)throw Error('Configure MONTHLY_PIX_KEY e MONTHLY_PIX_NAME');
 if(!dry&&(!env.WHATSAPP_TOKEN||!/^\d+$/.test(env.WHATSAPP_PHONE_NUMBER_ID||'')))throw Error('WhatsApp não configurado');
 const phase=today===closing(today)?'closing':add(today,-5)===closing(add(today,-5))?'reminder':null;
 if(!phase){console.log('Sem disparos previstos hoje');return;}
 const cycle=phase==='closing'?today:add(today,-5);
 const clients=(await base.get()).val()||{};
 let eligible=0, total=0;
 console.log('Data: '+today+'; modo: '+(dry?'SIMULAÇÃO SEM ENVIO':'REAL')+'; clientes consultados: '+Object.keys(clients).length);
 for(const id of Object.keys(clients)){
  const c=(await base.child(id).get()).val();
  if(!c||c.status!=='active'||c.whatsappConsent!==true)continue;
  let phone=String(c.phone||'').replace(/\D/g,''); if(phone.length===10||phone.length===11)phone='55'+phone;
  if(!/^55\d{10,11}$/.test(phone)||!String(c.name||'').trim())continue;
  const ref=ledger.child(`${cycle}/${id}`); const old=(await ref.get()).val()||{};
  let es=entries(c).filter(e=>e.date<=cycle);
  if(phase==='reminder'){if(old.closing?.state!=='accepted')continue;const ids=new Set(Object.values(old.closing.entryIds||{}));es=es.filter(e=>ids.has(String(e.id)));}
  if(!es.length||cents(es)<=0||old[phase])continue;
  if(dry){eligible++; total+=cents(es); console.log('Simulação: '+phase+'; '+es.length+' notinhas; R$ '+money(cents(es)));continue;}
  const claim=ref.child(phase); const lock=await claim.transaction(v=>v===null?{state:'sending',at:Date.now(),entryIds:es.map(e=>String(e.id)),amountCents:cents(es)}:undefined);
  if(!lock.committed)continue;
  try{const params=phase==='closing'?[c.name,dateBR(cycle),String(es.length),money(cents(es))]:[c.name,dateBR(cycle),money(cents(es))];const messageId=await send(phone,phase==='closing'?'fechamento_mensal_pix':'lembrete_fechamento_5_dias_pix',[...params,pixKey,pixName]);await claim.update({state:'accepted',messageId});}catch(e){await claim.update({state:'review',error:String(e.message).slice(0,120)});console.error('Envio requer revisão; sem repetição automática');}
 }
 if(dry) console.log('Pix configurado: '+(validPix?'sim':'não')+'; sem envio.');
 if(dry) console.log('Resumo: '+eligible+' cobranças elegíveis; total R$ '+money(total)+'; nenhuma mensagem enviada.');
}
main().catch(e=>{console.error('Falha na execução:',e.message);process.exitCode=1;}).finally(async()=>{await Promise.all(admin.apps.map(a=>a.delete()));});
