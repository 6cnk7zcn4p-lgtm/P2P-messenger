import {makeIdentity,exportCard,parseCard,fingerprint,seal,openPacket,topic,randomID,normalizePhone,MAX_AGE} from './protocol.mjs';
const $=id=>document.getElementById(id);
const BROKER='wss://broker.emqx.io:8084/mqtt';
const ICE={iceServers:[{urls:['stun:stun.l.google.com:19302','stun:stun1.l.google.com:19302']}]};
let me, contacts=[], pendingContact, mqttClient, relayReady=false, session=null, seen=new Map(), ended=new Map();
let incomingQueue=Promise.resolve(), queued=0, scanToken=0, scanStream=null, scanFrame=0;
const CONTACTS='p2p-auto-contacts-v1';
const fail=e=>{$('notice').textContent=String(e?.message||e);};
const clearNotice=()=>{$('notice').textContent='';};
function rtcStatus(s,online=false){$('rtcStatus').textContent='P2P: '+s;$('rtcStatus').classList.toggle('online',online);}
function log(s,type='system'){const d=document.createElement('div');d.className='message '+type;d.textContent=s;$('messages').append(d);$('messages').scrollTop=$('messages').scrollHeight;}
function controls(){
  $('call').disabled=!relayReady||!$('contact').value||!!session;
  $('hangup').disabled=!session;
  $('removeContact').disabled=!!session||!$('contact').value;
  const isOpen=session?.channel?.readyState==='open';
  $('send').disabled=!isOpen;$('message').disabled=!isOpen;
}
function relayState(ready,label){relayReady=ready;$('relayStatus').textContent='сигналінг: '+label;$('relayStatus').classList.toggle('online',ready);controls();}
function db(){
  return new Promise((resolve,reject)=>{
    const r=indexedDB.open('p2p-identity-v1',1);
    r.onupgradeneeded=()=>r.result.createObjectStore('data');
    r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
  });
}
async function identityStore(value){
  const d=await db();
  return new Promise((resolve,reject)=>{
    const tx=d.transaction('data',value?'readwrite':'readonly'), st=tx.objectStore('data'), r=value?st.put(value,'identity'):st.get('identity');
    let result;r.onsuccess=()=>{result=r.result;};tx.oncomplete=()=>{d.close();resolve(result);};
    tx.onerror=tx.onabort=()=>{d.close();reject(tx.error||Error('IndexedDB error'));};
  });
}
function saveContacts(){localStorage.setItem(CONTACTS,JSON.stringify(contacts));}
function listContacts(){
  const selected=$('contact').value;
  $('contact').replaceChildren(new Option(contacts.length?'Обери номер':'Немає контактів',''));
  for(const c of contacts)$('contact').append(new Option(c.phone,c.box));
  $('contact').value=contacts.some(c=>c.box===selected)?selected:(contacts.length===1?contacts[0].box:'');
  controls();
}
async function profile(){
  $('setup').hidden=true;$('profile').hidden=false;$('contacts').hidden=false;
  $('myPhone').textContent=me.phone;$('myCard').value=exportCard(me);$('myFingerprint').textContent=await fingerprint(me);
  try { const list=JSON.parse(localStorage.getItem(CONTACTS)||'[]');contacts=Array.isArray(list)?list:[]; }catch{contacts=[];}
  listContacts();startRelay();
}
function startRelay(){
  if(!window.mqtt){relayState(false,'бібліотека недоступна');fail('Не завантажено MQTT. Перевір інтернет і перезавантаж сторінку.');return;}
  relayState(false,'підключення...');
  mqttClient=window.mqtt.connect(BROKER,{clientId:'p2p_'+randomID(),forceNativeWebSocket:true,clean:true,reconnectPeriod:3000,connectTimeout:10000,keepalive:25,resubscribe:false,queueQoSZero:false});
  mqttClient.on('connect',()=>{relayState(false,'підписка...');mqttClient.subscribe(topic(me.box),{qos:1},(err,granted)=>{
    if(err||!granted?.length||granted[0].qos===128){relayState(false,'відмова');fail('Ретранслятор відхилив підписку');return;}
    relayState(true,'online');
  });});
  mqttClient.on('reconnect',()=>relayState(false,'перепідключення...'));
  mqttClient.on('offline',()=>relayState(false,'offline'));
  mqttClient.on('close',()=>relayState(false,'offline'));
  mqttClient.on('error',e=>{relayState(false,'помилка');console.warn('MQTT:',e.message);});
  mqttClient.on('message',(t,payload)=>{
    if(t!==topic(me.box)||payload.length>110000||queued>=32)return;
    const raw=payload.toString();queued++;
    incomingQueue=incomingQueue.then(()=>receive(raw)).catch(e=>console.warn('Signal rejected:',e.message)).finally(()=>queued--);
  });
}
function publish(to,payload){
  if(!relayReady||!mqttClient?.connected)return Promise.reject(Error('Ретранслятор ще не підключений'));
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Ретранслятор не підтвердив прийом')),7000);
    mqttClient.publish(topic(to),payload,{qos:1,retain:false},e=>{clearTimeout(timer);e?reject(e):resolve();});
  });
}
async function signalPeer(peer,body){const payload=await seal(me,peer,body);await publish(peer.box,payload);}
function prune(map){const now=Date.now();for(const [k,t] of map)if(now-t>MAX_AGE*3)map.delete(k);while(map.size>2000)map.delete(map.keys().next().value);}
function checkLive(s){if(session!==s)throw Error('Сесію завершено');}
function waitICE(pc){
  return new Promise((resolve,reject)=>{
    let timer;
    const done=()=>{clearTimeout(timer);pc.removeEventListener('icegatheringstatechange',change);const sdp=pc.localDescription?.sdp||'';if(!/^a=candidate:/m.test(sdp))reject(Error('Немає ICE-кандидатів. Перевір мережу.'));else resolve(sdp);};
    const change=()=>{if(pc.iceGatheringState==='complete')done();};
    timer=setTimeout(done,15000);pc.addEventListener('icegatheringstatechange',change);change();
  });
}
function stopOfferRetry(s){clearInterval(s.retry);s.retry=null;}
function stop(s,reason='З’єднання завершено'){
  if(session!==s)return;
  session=null;ended.set(s.sid,Date.now());prune(ended);
  stopOfferRetry(s);clearTimeout(s.timeout);clearTimeout(s.disconnectTimer);
  try{s.channel?.close();s.pc.close();}catch{}
  rtcStatus('offline');log(reason);controls();
}
function setupChannel(s,ch){
  if(session!==s){ch.close();return;}
  s.channel=ch;
  const online=()=>{if(session!==s)return;clearTimeout(s.timeout);clearTimeout(s.disconnectTimer);stopOfferRetry(s);rtcStatus('online',true);log('Захищений P2P-канал відкрито');controls();};
  ch.onopen=online;ch.onclose=()=>stop(s,'Канал закрито');ch.onerror=()=>{if(session===s)log('Помилка DataChannel');};
  ch.onmessage=e=>{if(session===s&&typeof e.data==='string'&&e.data.length<=4000)log('← '+e.data,'peer');};
  if(ch.readyState==='open')online();
}
function newSession(peer,sid,role){
  const pc=new RTCPeerConnection(ICE);
  const s={peer,sid,role,pc,channel:null,answer:null,retry:null,timeout:null,disconnectTimer:null,applying:false};
  session=s;$('chat').hidden=false;$('chatTitle').textContent=peer.phone;$('messages').replaceChildren();rtcStatus('connecting...');
  log('Встановлення прямого з’єднання...');
  s.timeout=setTimeout(()=>stop(s,'Не вдалося підключитися. Перевір, чи співрозмовник онлайн та чи мережа дозволяє WebRTC.'),65000);
  pc.ondatachannel=e=>setupChannel(s,e.channel);
  pc.onconnectionstatechange=()=>{
    if(session!==s)return;
    if(pc.connectionState==='failed'||pc.connectionState==='closed'){stop(s,'ICE не встановлено. Спробуй повторити або іншу мережу.');}
    if(pc.connectionState==='disconnected'){rtcStatus('disconnected');clearTimeout(s.disconnectTimer);s.disconnectTimer=setTimeout(()=>stop(s,'Зв’язок втрачено'),12000);}
    if(pc.connectionState==='connected'){clearTimeout(s.disconnectTimer);if(s.channel?.readyState==='open')rtcStatus('online',true);}
  };
  controls();return s;
}
async function call(){
  clearNotice();const peer=contacts.find(c=>c.box===$('contact').value);
  if(!peer||!relayReady||session)return;
  const s=newSession(peer,randomID(),'caller');
  try{
    setupChannel(s,s.pc.createDataChannel('chat',{ordered:true}));
    await s.pc.setLocalDescription(await s.pc.createOffer());checkLive(s);
    const sdp=await waitICE(s.pc);checkLive(s);s.offer={type:'offer',sid:s.sid,sdp};
    const transmit=()=>{if(session!==s||s.applying)return;signalPeer(peer,s.offer).catch(e=>{if(session===s)fail(e);});};
    transmit();s.retry=setInterval(transmit,5000);
    log('Offer надсилається автоматично. Очікування Answer...');
  }catch(e){if(session===s){fail(e);stop(s,'Не вдалося створити Offer');}}
}
async function receive(raw){
  const envelope=JSON.parse(raw),peer=contacts.find(c=>c.box===envelope.from);
  if(!peer)return;
  const b=await openPacket(me,peer,envelope);
  prune(seen);prune(ended);
  if(seen.has(b.id)||ended.has(b.sid))return;seen.set(b.id,Date.now());
  let s=session;
  if(b.type==='offer'){
    if(s&&s.sid===b.sid&&s.peer.box===peer.box){
      if(s.answer)await signalPeer(peer,s.answer);
      return;
    }
    if(s){
      // Simultaneous offers: the smaller mailbox ID is the caller.
      if(s.peer.box===peer.box&&s.role==='caller'&&s.channel?.readyState!=='open'&&peer.box<me.box){
        stop(s,'Одночасний виклик: приймаю Offer співрозмовника');
      }else{await signalPeer(peer,{type:'busy',sid:b.sid});return;}
    }
    clearNotice();$('contact').value=peer.box;
    s=newSession(peer,b.sid,'callee');
    try{
      await s.pc.setRemoteDescription({type:'offer',sdp:b.sdp});checkLive(s);
      await s.pc.setLocalDescription(await s.pc.createAnswer());checkLive(s);
      const sdp=await waitICE(s.pc);checkLive(s);
      s.answer={type:'answer',sid:s.sid,sdp};await signalPeer(peer,s.answer);
      log('Answer надіслано автоматично');
    }catch(e){if(session===s){fail(e);stop(s,'Не вдалося створити Answer');}}
    return;
  }
  if(!s||s.peer.box!==peer.box||s.sid!==b.sid)return;
  if(b.type==='answer'&&s.role==='caller'&&!s.applying&&s.pc.signalingState==='have-local-offer'){
    s.applying=true;stopOfferRetry(s);
    try{await s.pc.setRemoteDescription({type:'answer',sdp:b.sdp});checkLive(s);log('Answer отримано. ICE підключається...');}
    catch(e){if(session===s){fail(e);stop(s,'Не вдалося застосувати Answer');}}
  }else if(b.type==='hangup')stop(s,'Співрозмовник завершив з’єднання');
  else if(b.type==='busy'&&s.role==='caller'&&s.channel?.readyState!=='open'){
    stop(s,'Співрозмовник зайнятий');
  }
}
$('start').onclick=async()=>{
  clearNotice();$('start').disabled=true;
  try{const phone=normalizePhone($('phone').value);me=await makeIdentity(phone);await identityStore(me);await profile();}
  catch(e){fail(e);$('start').disabled=false;}
};
$('copyCard').onclick=async()=>{try{await navigator.clipboard.writeText($('myCard').value);$('notice').textContent='Код скопійовано';}catch{$('myCard').select();fail('Скопіюй виділений код вручну');}};
$('showQR').onclick=()=>{
  const p=$('qrPanel');if(!p.hidden){p.hidden=true;return;}
  try{if(typeof window.qrcode!=='function')throw Error('QR-бібліотека недоступна');const q=window.qrcode(0,'M');q.addData($('myCard').value);q.make();p.innerHTML=q.createImgTag(4,12);p.hidden=false;}catch(e){fail(e);}
};
$('importContact').onclick=async()=>{
  clearNotice();pendingContact=null;$('verifyPanel').hidden=true;
  try{
    const c=await parseCard($('remoteCard').value);
    if(c.box===me.box||c.pub===me.pub||c.phone===me.phone)throw Error('Не можна додати власний контакт');
    const existing=contacts.find(x=>x.phone===c.phone||x.box===c.box);
    if(existing&&(existing.pub!==c.pub||existing.box!==c.box||existing.phone!==c.phone))throw Error('Увага! Контакт уже має інший ключ. Заміна заблокована. Після незалежної перевірки видали старий контакт і додай новий.');
    pendingContact=c;$('verifyPhone').textContent=c.phone;$('verifyFingerprint').textContent=await fingerprint(c);$('verifyPanel').hidden=false;
  }catch(e){fail(e);}
};
$('confirmContact').onclick=()=>{
  if(!pendingContact)return;
  const c=pendingContact;
  try{contacts=contacts.filter(x=>x.box!==c.box).concat(c);saveContacts();listContacts();$('contact').value=c.box;controls();$('verifyPanel').hidden=true;$('remoteCard').value='';$('addDetails').open=false;pendingContact=null;}
  catch(e){fail(e);}
};
function stopScan(){
  scanToken++;cancelAnimationFrame(scanFrame);scanFrame=0;
  if(scanStream){scanStream.getTracks().forEach(t=>t.stop());scanStream=null;}
  $('scanVideo').srcObject=null;$('scanner').hidden=true;$('scanCard').disabled=false;
}
$('cancelScan').onclick=stopScan;
$('scanCard').onclick=async()=>{
  clearNotice();stopScan();const token=scanToken;$('scanCard').disabled=true;
  try{
    if(typeof window.jsQR!=='function'||!navigator.mediaDevices?.getUserMedia)throw Error('Камера або QR-сканер недоступні. Встав код вручну.');
    $('scanner').hidden=false;
    const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false});
    if(token!==scanToken){stream.getTracks().forEach(t=>t.stop());return;}
    scanStream=stream;const video=$('scanVideo');video.srcObject=stream;await video.play();
    if(token!==scanToken)return;
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d',{willReadFrequently:true});
    const tick=()=>{
      if(token!==scanToken)return;
      if(video.readyState>=2&&video.videoWidth){
        const scale=Math.min(1,800/video.videoWidth);
        canvas.width=Math.round(video.videoWidth*scale);canvas.height=Math.round(video.videoHeight*scale);
        try{
          ctx.drawImage(video,0,0,canvas.width,canvas.height);
          const image=ctx.getImageData(0,0,canvas.width,canvas.height),qr=window.jsQR(image.data,image.width,image.height);
          if(qr){stopScan();$('remoteCard').value=qr.data;$('importContact').click();return;}
        }catch(e){stopScan();fail(e);return;}
      }
      scanFrame=requestAnimationFrame(tick);
    };tick();
  }catch(e){if(token===scanToken){stopScan();fail(e);}}
};
$('removeContact').onclick=()=>{
  const c=contacts.find(x=>x.box===$('contact').value);
  if(!c||session||!confirm('Видалити контакт '+c.phone+' та його довірений ключ?'))return;
  try{contacts=contacts.filter(x=>x.box!==c.box);saveContacts();listContacts();}catch(e){fail(e);}
};
$('cancelContact').onclick=()=>{pendingContact=null;$('verifyPanel').hidden=true;};
$('contact').onchange=controls;$('call').onclick=()=>call().catch(fail);
$('hangup').onclick=()=>{const s=session;if(s){signalPeer(s.peer,{type:'hangup',sid:s.sid}).catch(()=>{});stop(s);}};
$('messageForm').onsubmit=e=>{
  e.preventDefault();const text=$('message').value.trim(),s=session;
  if(!text||s?.channel?.readyState!=='open')return;
  try{s.channel.send(text);log('→ '+text,'me');$('message').value='';}catch(e){fail(e);}
};
window.addEventListener('pagehide',()=>{stopScan();if(session)stop(session);mqttClient?.end(true);});
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
(async()=>{try{if(!window.isSecureContext||!crypto.subtle)throw Error('Потрібен HTTPS та сучасний браузер');me=await identityStore();if(me)await profile();}catch(e){fail(e);}})();
