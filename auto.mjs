import {card,makeIdentity,fingerprint,seal,openPacket,lookup,parseLookup,inbox,rendezvous,randomID,normalizeNick,validatePeer,pinnedMatch,MAX_AGE,nativeIdentityAvailable,loadNativeIdentity} from './protocol.mjs?v=1.4';
import {preparePhoto,sendPhoto,PhotoReceiver} from './photo.mjs?v=1.2';
import {AVCall,AV_PREFIX} from './av.mjs?v=1.3';
const $=id=>document.getElementById(id);
if(nativeIdentityAvailable())window.__p2pNativeIdentityV1=true;
const BROKER='wss://broker.emqx.io:8084/mqtt';
import {ICE,IceExchange,MAX_ROUND} from './ice.mjs?v=1.4';
const CONTACTS='p2p-nick-contacts-v2';
let me,contacts=[],client=null,ready=false,search=null,pending=null,session=null,seen=new Map(),ended=new Map(),lookups=new Map(),queue=Promise.resolve(),queued=0;
const fail=e=>{$('notice').textContent=String(e?.message||e);};
const clearNotice=()=>{$('notice').textContent='';};
// Procedural notification click, with Web Audio and an in-memory WAV fallback.
let audioContext=null,clickBuffer=null,audioMaster=null,soundEnabled=true,lastClick=0;
let audioElement=null,audioPattern='',preferElement=false,audioAllowed=false,audioGeneration=0;
const clickGain=()=>nativeIdentityAvailable()?0.12:0.26;
const clickDuration=0.075;
function clickSample(t){
  if(t<0||t>=clickDuration)return 0;
  const env=Math.min(1,t/0.0015)*Math.exp(-t/0.017);
  return env*(0.68*Math.sin(2*Math.PI*980*t)+0.25*Math.sin(2*Math.PI*1720*t)+0.07*Math.sin(2*Math.PI*2470*t));
}
function soundUI(){
  const b=$('soundToggle');if(!b)return;
  b.textContent=!soundEnabled?'🔕 Звук: вимк.':preferElement||audioContext?.state==='running'?'🔔 Звук: увімк.':'🔔 Звук: активувати';
  b.setAttribute('aria-pressed',String(soundEnabled));
}
async function unlockAudio(){
  if(!soundEnabled)return;
  audioAllowed=true;
  try{
    if(!audioContext){
      const Audio=window.AudioContext||window.webkitAudioContext;if(!Audio)return;
      audioContext=new Audio();audioMaster=audioContext.createGain();audioMaster.gain.value=clickGain();audioMaster.connect(audioContext.destination);
      const rate=audioContext.sampleRate,n=Math.ceil(rate*clickDuration);
      clickBuffer=audioContext.createBuffer(1,n,rate);const samples=clickBuffer.getChannelData(0);
      for(let i=0;i<n;i++)samples[i]=clickSample(i/rate);
    }
    if(audioContext.state!=='running')await audioContext.resume();
    soundUI();
  }catch{/* Sound is optional; messaging never depends on it. */}
}
function wavData(kind){
  const rate=24000,offset=0.115,total=clickDuration+(kind==='call'?offset:0),n=Math.ceil(rate*total);
  const data=new Uint8Array(44+n*2),v=new DataView(data.buffer);
  const four=(at,str)=>{for(let i=0;i<4;i++)data[at+i]=str.charCodeAt(i)};
  four(0,'RIFF');v.setUint32(4,data.length-8,true);four(8,'WAVE');four(12,'fmt ');v.setUint32(16,16,true);
  v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,rate,true);v.setUint32(28,rate*2,true);
  v.setUint16(32,2,true);v.setUint16(34,16,true);four(36,'data');v.setUint32(40,n*2,true);
  for(let i=0;i<n;i++){const t=i/rate,w=clickSample(t)+(kind==='call'?clickSample(t-offset):0);v.setInt16(44+i*2,Math.round(32767*clickGain()*w),true)}
  let raw='';for(const byte of data)raw+=String.fromCharCode(byte);
  return 'data:audio/wav;base64,'+btoa(raw);
}
async function playElement(kind){
  const generation=audioGeneration;
  try{
    if(!soundEnabled||!window.Audio)return false;
    if(!audioElement){audioElement=new window.Audio();audioElement.preload='auto';}
    if(audioPattern!==kind){audioElement.src=wavData(kind);audioPattern=kind;}
    try{audioElement.currentTime=0}catch{}
    await audioElement.play();
    if(generation!==audioGeneration||!soundEnabled)return false;
    preferElement=true;soundUI();return true;
  }catch{return false}
}
function playWeb(kind){
  if(!soundEnabled||audioContext?.state!=='running'||!clickBuffer||!audioMaster)return false;
  try{
    const at=audioContext.currentTime+0.005;
    for(const delay of kind==='call'?[0,0.115]:[0]){
      const node=audioContext.createBufferSource();node.buffer=clickBuffer;node.connect(audioMaster);
      node.onended=()=>node.disconnect();node.start(at+delay);
    }
    return true;
  }catch{return false}
}
function playNotice(kind='message',preview=false){
  if(!soundEnabled||!audioAllowed)return;
  if(!preview&&kind!=='call'&&Date.now()-lastClick<180)return;
  lastClick=Date.now();
  if(preferElement||audioContext?.state!=='running'){
    void playElement(kind).then(ok=>{if(!ok)playWeb(kind)});
  }else if(!playWeb(kind)){void playElement(kind);}
}
function audioGesture(e){if(e.target!==$('soundToggle'))void unlockAudio();}
for(const event of ['pointerup','touchend','click','keydown'])window.addEventListener(event,audioGesture,{passive:true});
if($('soundToggle'))$('soundToggle').onclick=async()=>{
  if(soundEnabled&&(preferElement||audioContext?.state==='running')){
    soundEnabled=false;if(audioMaster)audioMaster.gain.value=0;audioElement?.pause();
  }else{
    soundEnabled=true;if(audioMaster)audioMaster.gain.value=clickGain();
    await unlockAudio();playNotice('message',true);
  }
  soundUI();
};
function closeAudio(){
  audioGeneration++;audioAllowed=false;preferElement=false;
  const ctx=audioContext;audioContext=null;clickBuffer=null;audioMaster=null;
  if(ctx)try{ctx.close().catch(()=>{});}catch{}
  if(audioElement){audioElement.pause();audioElement.removeAttribute('src');audioElement.load();audioElement=null;audioPattern='';}
}
function state(text,online=false){$('rtcStatus').textContent='P2P: '+text;$('rtcStatus').classList.toggle('online',online);}
function log(s,type='system'){const d=document.createElement('div');d.className='message '+type;d.textContent=s;$('messages').append(d);trimMessages();$('messages').scrollTop=$('messages').scrollHeight;}
function trimMessages(){const list=$('messages');while(list.children.length>120){const first=list.children[0];if(first.dataset?.photoUrl&&session){URL.revokeObjectURL(first.dataset.photoUrl);session.photos=session.photos.filter(x=>x.node!==first);}first.remove();}}
function photoStatus(text){$('photoStatus').textContent=text;}
function dropPhotos(s){s.receiver?.reset();for(const p of s.photos){URL.revokeObjectURL(p.url);p.node.remove();}s.photos=[];photoStatus('');$('photoInput').value='';}
function showPhoto(s,bytes,mine){
  if(session!==s)return;
  while(s.photos.length>=6){const old=s.photos.shift();URL.revokeObjectURL(old.url);old.node.remove();}
  const url=URL.createObjectURL(new Blob([bytes],{type:'image/jpeg'})), wrapper=document.createElement('div');
  wrapper.className='message photo '+(mine?'me':'peer');wrapper.dataset.photoUrl=url;
  const title=document.createElement('small');title.textContent=mine?'→ Фото':'← Фото';
  const image=document.createElement('img');image.src=url;image.alt=mine?'Надіслане фото':'Отримане фото';image.draggable=false;
  image.oncontextmenu=e=>e.preventDefault();image.onerror=()=>{if(session===s){URL.revokeObjectURL(url);wrapper.remove();s.photos=s.photos.filter(x=>x.url!==url);photoStatus('Фото не вдалося відкрити');}};wrapper.append(title,image);$('messages').append(wrapper);
  s.photos.push({node:wrapper,url});trimMessages();$('messages').scrollTop=$('messages').scrollHeight;
}
function targetNick(){try{return normalizeNick($('target').value)}catch{return null}}
// Media controls exist only inside an established, mutually capable chat.
const AV_IDLE={phase:'idle',mode:null,status:'',local:null,remote:null,mic:false,camera:false};
function mediaView(view=AV_IDLE){
  const panel=$('avPanel');if(!panel)return;
  const can=!!(session?.peerAV&&session.channel?.readyState==='open');
  const busy=view.phase!=='idle',incoming=view.phase==='incoming',hasLocal=!!view.local;
  $('avAudio').disabled=!can||busy;$('avVideo').disabled=!can||busy;
  panel.hidden=!busy&&!view.status;$('avStatus').textContent=view.status;
  $('avAccept').hidden=!incoming;$('avDecline').hidden=!incoming;
  $('avEnd').hidden=!busy||incoming;$('avMic').hidden=!hasLocal;
  $('avCamera').hidden=!hasLocal||view.mode!=='video';
  $('avMic').textContent=view.mic?'Мікрофон: увімк.':'Мікрофон: вимк.';
  $('avCamera').textContent=view.camera?'Камера: увімк.':'Камера: вимк.';
  const video=$('avRemote'),audio=$('avRemoteAudio'),local=$('avLocal');
  const remote=view.mode==='video'?video:audio,other=remote===video?audio:video;
  if(other.srcObject){other.pause?.();other.srcObject=null;}
  video.hidden=!view.remote||view.mode!=='video';local.hidden=!view.local||view.mode!=='video';
  if(local.srcObject!==view.local){local.srcObject=view.local;if(view.local)Promise.resolve(local.play?.()).catch(()=>{});}
  if(remote.srcObject!==view.remote){
    remote.srcObject=view.remote;$('avPlayback').hidden=!view.remote;
  }
  // ontrack may populate an initially empty stream after srcObject is assigned.
  if(view.remote?.getTracks().length&&remote.paused!==false){
    Promise.resolve(remote.play?.()).then(()=>{if(remote.srcObject===view.remote)$('avPlayback').hidden=true;},()=>{if(remote.srcObject===view.remote)$('avPlayback').hidden=false;});
  }
  if(!view.remote)$('avPlayback').hidden=true;
}
function setupAV(s){
  if(!s.av)s.av=new AVCall({send:frame=>{checkLive(s);if(!s.peerAV||s.channel?.readyState!=='open')throw Error('P2P-канал закрито');s.channel.send(frame);},
    render:view=>{if(session===s)mediaView(view);},notify:()=>playNotice('call'),randomID,ice:ICE});
}
function controls(){
  const busy=!!(session||search||pending);
  $('call').disabled=!ready||busy||!targetNick();
  $('target').disabled=busy;$('forget').disabled=busy||!contacts.some(c=>c.nick===targetNick());
  $('changeNick').disabled=busy;$('hangup').disabled=!session;
  const online=session?.channel?.readyState==='open'&&!session?.recovering;
  $('photoButton').disabled=!online||!session?.peerPhotos||session?.sendingPhoto;
  $('message').disabled=!online;$('send').disabled=!online;mediaView(session?.av?.view()||AV_IDLE);
}
function relayState(connected,label){ready=connected;$('relayStatus').textContent='сигналінг: '+label;$('relayStatus').classList.toggle('online',connected);controls();}
function openDB(){return new Promise((ok,no)=>{const r=indexedDB.open('p2p-nick-identity-v2',1);r.onupgradeneeded=()=>r.result.createObjectStore('data');r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);});}
async function identityStore(value){
  // Native identity has already been saved atomically by makeIdentity.
  // Never fall back to ephemeral identity if the native bridge fails.
  if(nativeIdentityAvailable())return value||loadNativeIdentity();
  const db=await openDB();
  return new Promise((ok,no)=>{const tx=db.transaction('data',value?'readwrite':'readonly'),st=tx.objectStore('data'),r=value?st.put(value,'identity'):st.get('identity');let result;r.onsuccess=()=>result=r.result;tx.oncomplete=()=>{db.close();ok(result)};tx.onerror=tx.onabort=()=>{db.close();no(tx.error||Error('IndexedDB error'))};});
}
function loadContacts(){try{const c=JSON.parse(localStorage.getItem(CONTACTS)||'[]');contacts=Array.isArray(c)?c:[]}catch{contacts=[]}}
function showContacts(){
  const list=$('knownNicks');list.replaceChildren();
  for(const c of contacts){const opt=document.createElement('option');opt.value=c.nick;list.append(opt)}
}
function pinned(nick){return contacts.find(c=>c.nick===nick);}
function remember(c){
  if(!pinnedMatch(pinned(c.nick),c))throw Error('Ключ @'+c.nick+' змінився або нік зайнятий іншим пристроєм. З’єднання заблоковано.');
  const next=contacts.filter(x=>x.nick!==c.nick).concat(c);
  localStorage.setItem(CONTACTS,JSON.stringify(next));contacts=next;showContacts();
}
async function profile(){
  $('setup').hidden=true;$('profile').hidden=false;$('dial').hidden=false;$('myNick').textContent='@'+me.nick;
  $('myFingerprint').textContent=await fingerprint(me);loadContacts();showContacts();startRelay();
}
function startRelay(){
  if(!window.mqtt){relayState(false,'бібліотека недоступна');fail('Не завантажено MQTT. Перевір інтернет.');return;}
  relayState(false,'підключення...');
  const c=window.mqtt.connect(BROKER,{clientId:'p2p_'+randomID(),forceNativeWebSocket:true,clean:true,reconnectPeriod:3000,connectTimeout:10000,keepalive:25,resubscribe:false,queueQoSZero:false});
  client=c;
  c.on('connect',()=>{if(client!==c)return;relayState(false,'підписка...');c.subscribe([inbox(me.box),rendezvous(me.nick)],{qos:1},(err,g)=>{
    if(client!==c)return;
    if(err||!g||g.length!==2||g.some(x=>x.qos>=128)){relayState(false,'відмова');fail('Ретранслятор відхилив підписку');return;}
    relayState(true,'online');
  });});
  c.on('reconnect',()=>{if(client===c)relayState(false,'перепідключення...')});
  c.on('offline',()=>{if(client===c)relayState(false,'offline')});
  c.on('close',()=>{if(client===c)relayState(false,'offline')});
  c.on('error',e=>{if(client===c){relayState(false,'помилка');console.warn('MQTT:',e.message)}});
  c.on('message',(t,bytes)=>{
    if(client!==c||bytes.length>110000||queued>=32)return;
    const raw=bytes.toString();queued++;
    queue=queue.then(()=>{if(client!==c)return;return t===rendezvous(me.nick)?respondLookup(raw):t===inbox(me.box)?receive(raw):undefined;})
      .catch(e=>console.warn('Signal rejected:',e.message)).finally(()=>queued--);
  });
}
function publish(topic,payload){
  if(!ready||!client?.connected)return Promise.reject(Error('Ретранслятор ще не підключений'));
  return new Promise((ok,no)=>{const timer=setTimeout(()=>no(Error('Ретранслятор не підтвердив прийом')),7000);client.publish(topic,payload,{qos:1,retain:false},e=>{clearTimeout(timer);e?no(e):ok()});});
}
async function signal(peer,body){await publish(inbox(peer.box),await seal(me,peer,body));}
function prune(map,age=MAX_AGE*3){const now=Date.now();for(const [k,t] of map)if(now-t>age)map.delete(k);while(map.size>2000)map.delete(map.keys().next().value);}
async function respondLookup(raw){
  if(raw.length>1024)return;
  const peer=await parseLookup(raw);if(peer.box===me.box)return;
  prune(lookups,30000);const k=peer.box+':'+peer.sid,now=Date.now();
  if(lookups.has(k)&&now-lookups.get(k)<2500)return;
  if(!lookups.has(k)&&lookups.size>=30)return;
  lookups.set(k,now);
  await signal(peer,{type:'found',sid:peer.sid,card:card(me),ice:1});
}
function stopSearch(message=''){
  if(search){clearInterval(search.retry);clearTimeout(search.deadline);clearTimeout(search.collect);search=null;}
  $('verify').hidden=true;$('dialStatus').textContent=message;controls();
}
function startSearch(){
  clearNotice();if(!ready||session||pending||search)return;
  let nick;try{nick=normalizeNick($('target').value);if(nick===me.nick)throw Error('Обери інший нік');}catch(e){fail(e);return;}
  $('target').value=nick;
  const s={nick,sid:randomID(),found:new Map(),retry:null,deadline:null,collect:null,peer:null};
  search=s;$('dialStatus').textContent='Шукаю @'+nick+'...';controls();
  const send=()=>{if(search===s)publish(rendezvous(nick),lookup(me,s.sid)).catch(e=>{if(search===s)fail(e)});};
  s.retry=setInterval(send,3000);s.deadline=setTimeout(()=>{if(search===s){stopSearch('Нік не знайдено. Співрозмовник має відкрити сайт і бути online.');}},15000);send();
}
async function finishSearch(s){
  if(search!==s)return;
  clearInterval(s.retry);clearTimeout(s.deadline);
  const peers=[...s.found.values()],previous=pinned(s.nick);
  if(peers.length>1&&!previous){stopSearch('Кілька пристроїв мають такий нік. Оберіть інший унікальний нік.');return;}
  const peer=previous?peers.find(p=>pinnedMatch(previous,p)):peers[0];
  if(!peer){stopSearch('Ключ @'+s.nick+' змінився. Перевір співрозмовника та окремо забудь старий ключ.');return;}
  s.peer=peer;
  if(previous){stopSearch('');await call(peer);return;}
  $('verifyNick').textContent='Знайдено @'+peer.nick;
  $('verifyFingerprint').textContent=await fingerprint(peer);
  if(search!==s)return;
  $('verify').hidden=false;$('dialStatus').textContent='Нік знайдено. Потрібне перше підтвердження ключа.';
  s.deadline=setTimeout(()=>{if(search===s)stopSearch('Час підтвердження минув. Спробуй ще раз.');},60000);
}
function checkLive(s){if(session!==s)throw Error('Сесію завершено');}
function iceStatus(s,extra=''){
  if(session!==s||!$('iceDiag'))return;
  const d=s.iceWire.summary(),pc=s.pc;
  $('iceDiag').textContent='ICE: '+(pc.iceConnectionState||pc.connectionState)+' · збір: '+pc.iceGatheringState+' · спроба '+(s.round+1)+'/'+(s.peerIce?MAX_ROUND+1:1)+'\nЛокальні: '+d.local+'\nВіддалені: '+d.remote+' · відхилено: '+d.errors+(s.stunErrors?' · помилки STUN: '+s.stunErrors:'')+(extra?'\n'+extra:'');
}
async function inspectPair(s){
  try{
    const stats=await s.pc.getStats();if(session!==s)return;
    let pair;
    stats.forEach(r=>{if(r.type==='transport'&&r.selectedCandidatePairId)pair=stats.get(r.selectedCandidatePairId);});
    if(!pair)stats.forEach(r=>{if(r.type==='candidate-pair'&&r.nominated&&r.state==='succeeded')pair=r;});
    if(pair){const l=stats.get(pair.localCandidateId),r=stats.get(pair.remoteCandidateId);
      const safe=t=>['host','srflx','prflx','relay'].includes(t)?t:'?';
      iceStatus(s,'Прямий маршрут: '+safe(l?.candidateType)+' ↔ '+safe(r?.candidateType)+' · '+(l?.protocol==='tcp'?'TCP':'UDP'));
    }
  }catch{}
}
function connected(s){
  if(session!==s||s.negotiating||s.applying||!s.remoteReady)return;
  clearTimeout(s.timeout);clearTimeout(s.disconnectTimer);clearTimeout(s.attemptTimer);clearInterval(s.retry);
  s.recovering=false;s.negotiating=false;s.iceWire.stopSending();state('online',true);iceStatus(s);void inspectPair(s);controls();
}
function armAttempt(s,ms=24000){
  clearTimeout(s.attemptTimer);
  s.attemptTimer=setTimeout(()=>{if(session===s&&s.channel?.readyState==='open'&&s.pc.connectionState==='connected'&&!s.negotiating)connected(s);
    else if(session===s)recover(s);},ms);
}
function recover(s){
  if(session!==s)return;
  if(!s.peerIce||!s.remoteReady||!ready||s.round>=MAX_ROUND){stop(s,'Прямий ICE не встановлено. Спробуй іншу мережу.');return;}
  if(s.negotiating){stop(s,'Повторний ICE Offer/Answer не отримано.');return;}
  if(s.role==='caller'){void restartCaller(s);return;}
  if(s.requestedRound===s.round)return;
  s.requestedRound=s.round;s.recovering=true;state('reconnecting...');controls();
  signal(s.peer,{type:'ice-retry',sid:s.sid,round:s.round}).catch(()=>{});
  clearTimeout(s.attemptTimer);s.attemptTimer=setTimeout(()=>{if(session===s)stop(s,'Повторний ICE-запит без відповіді');},26000);iceStatus(s,'Очікую повторний Offer');
}
function beginRound(s,round){
  s.round=round;s.iceWire.reset(round);s.remoteReady=false;s.negotiating=true;s.recovering=true;
  s.answer=null;s.stunErrors=0;clearTimeout(s.timeout);clearTimeout(s.disconnectTimer);clearTimeout(s.attemptTimer);clearInterval(s.retry);
  state('reconnecting...');iceStatus(s);controls();
}
function sendOffer(s,body){
  s.offer=body;
  const send=()=>{
    if(session!==s||!s.negotiating)return;
    signal(s.peer,body).then(()=>{if(session===s&&s.round===(body.round??0)&&s.pc.connectionState!=='connected'){if(s.peerIce)s.iceWire.startSending();}}).catch(e=>{if(session===s)fail(e)});
    if(s.peerIce)s.iceWire.resend();
  };
  send();clearInterval(s.retry);s.retry=setInterval(send,5000);
}
async function restartCaller(s){
  if(session!==s||s.negotiating||s.role!=='caller'||s.round>=MAX_ROUND)return;
  beginRound(s,s.round+1);log('Повторний прямий ICE: спроба '+(s.round+1));
  try{
    await s.pc.setLocalDescription(await s.pc.createOffer({iceRestart:true}));checkLive(s);
    sendOffer(s,{type:'restart-offer',sid:s.sid,round:s.round,ice:1,sdp:s.pc.localDescription.sdp});
    armAttempt(s,30000);
  }catch(e){if(session===s){fail(e);stop(s,'Не вдалося повторити ICE');}}
}
async function setRemote(s,type,sdp){
  await s.pc.setRemoteDescription({type,sdp});checkLive(s);s.remoteReady=true;await s.iceWire.setRemoteReady(sdp);
}
async function sendAnswer(s,type){
  const sdp=s.peerIce?s.pc.localDescription.sdp:await waitICE(s.pc);checkLive(s);
  s.answer={type,sid:s.sid,sdp,ice:s.peerIce?1:0,photos:1,av:$('avPanel')?1:0};
  if(type==='restart-answer')s.answer.round=s.round;
  await signal(s.peer,s.answer);checkLive(s);
  if(s.peerIce)s.iceWire.startSending();
  s.negotiating=false;if(s.pc.connectionState==='connected'&&s.channel?.readyState==='open')connected(s);else armAttempt(s);
}
async function restartCallee(s,b){
  if(!s.peerIce||s.role!=='callee')return;
  if(b.round===s.round){if(s.answer){await signal(s.peer,s.answer);s.iceWire.resend();}return;}
  if(b.round!==s.round+1||s.negotiating||b.round>MAX_ROUND)return;
  beginRound(s,b.round);log('Повторний прямий ICE: спроба '+(s.round+1));
  try{await setRemote(s,'offer',b.sdp);await s.pc.setLocalDescription(await s.pc.createAnswer());checkLive(s);await sendAnswer(s,'restart-answer');}
  catch(e){if(session===s){fail(e);stop(s,'Не вдалося повторити ICE');}}
}
function waitICE(pc){
  return new Promise((ok,no)=>{
    let timer,finished=false;
    const done=()=>{if(finished)return;finished=true;clearTimeout(timer);pc.removeEventListener('icegatheringstatechange',change);const sdp=pc.localDescription?.sdp||'';if(!/^a=candidate:/m.test(sdp))no(Error('Немає ICE-кандидатів. Перевір мережу.'));else ok(sdp);};
    const change=()=>{if(pc.iceGatheringState==='complete')done()};
    timer=setTimeout(done,15000);pc.addEventListener('icegatheringstatechange',change);change();
  });
}
function stop(s,reason='З’єднання завершено'){
  if(session!==s)return;s.av?.dispose();dropPhotos(s);session=null;ended.set(s.sid,Date.now());prune(ended);
  clearInterval(s.retry);clearTimeout(s.timeout);clearTimeout(s.disconnectTimer);clearTimeout(s.attemptTimer);s.iceWire.dispose();
  if($('iceDiag'))$('iceDiag').textContent+='\n'+reason;
  try{s.channel?.close();s.pc.close()}catch{}
  $('messages').replaceChildren();$('message').value='';state('offline');log(reason);controls();
}
function setupChannel(s,ch){
  if(session!==s){ch.close();return;}
  if(s.channel&&s.channel!==ch){ch.close();return;}
  s.channel=ch;ch.binaryType='arraybuffer';setupAV(s);
  s.receiver=new PhotoReceiver(bytes=>{if(session===s){showPhoto(s,bytes,false);photoStatus('Фото отримано');playNotice();}},()=>{if(session===s)photoStatus('Фото не прийнято');},pct=>{if(session===s)photoStatus('Отримання: '+pct+'%');});
  const online=()=>{if(session!==s)return;connected(s);log('Прямий P2P-канал відкрито');};
  ch.onopen=online;ch.onclose=()=>stop(s,'Канал закрито');ch.onerror=()=>{if(session===s)log('Помилка DataChannel')};
  ch.onmessage=e=>{if(session!==s)return;if(typeof e.data==='string'){if(e.data.startsWith(AV_PREFIX)){if(s.peerAV)void s.av.receive(e.data);return;}if(e.data.length>0&&e.data.length<=4000){log('← '+e.data,'peer');playNotice();}}else if(s.peerPhotos)s.receiver.feed(e.data);};
  if(ch.readyState==='open')online();
}
function newSession(peer,sid,role){
  const pc=new RTCPeerConnection(ICE),s={peer,sid,role,pc,channel:null,answer:null,applying:false,retry:null,timeout:null,disconnectTimer:null,peerPhotos:false,peerAV:false,av:null,sendingPhoto:false,photos:[],receiver:null,peerIce:peer.ice===1,round:0,negotiating:true,remoteReady:false,recovering:false,stunErrors:0,attemptTimer:null,requestedRound:-1};
  s.iceWire=new IceExchange(pc,{send:packet=>signal(s.peer,{type:'ice',sid:s.sid,...packet}),onUpdate:()=>iceStatus(s)});
  pc.onicecandidate=e=>s.iceWire.localCandidate(e);
  pc.onicegatheringstatechange=()=>iceStatus(s);
  pc.onicecandidateerror=()=>{s.stunErrors++;iceStatus(s);};
  pc.oniceconnectionstatechange=()=>{if(session!==s)return;iceStatus(s);if(pc.iceConnectionState==='failed'&&s.remoteReady&&!s.negotiating)recover(s);};
  session=s;$('chat').hidden=false;$('chatTitle').textContent='@'+peer.nick;$('messages').replaceChildren();state('connecting...');log('Встановлення прямого з’єднання...');
  s.timeout=setTimeout(()=>{if(session===s){if(s.remoteReady&&!s.negotiating)recover(s);else stop(s,'Не вдалося підключитися. Перевір мережу або чи прийнято виклик.');}},90000);iceStatus(s);
  pc.ondatachannel=e=>{if(e.channel.label&&e.channel.label!=='chat'){e.channel.close();return;}setupChannel(s,e.channel);};
  pc.onconnectionstatechange=()=>{
    if(session!==s)return;
    iceStatus(s);
    if(pc.connectionState==='closed'){stop(s,'З’єднання закрито');return;}
    if(pc.connectionState==='failed'&&s.remoteReady&&!s.negotiating){recover(s);return;}
    if(pc.connectionState==='disconnected'&&!s.negotiating){state('disconnected');s.recovering=true;controls();clearTimeout(s.disconnectTimer);s.disconnectTimer=setTimeout(()=>recover(s),6000);}
    if(pc.connectionState==='connected'&&s.channel?.readyState==='open')connected(s);
  };controls();return s;
}
async function call(peer){
  if(!ready||session||pending)return;
  const s=newSession(peer,randomID(),'caller');
  try{
    setupChannel(s,s.pc.createDataChannel('chat',{ordered:true}));
    await s.pc.setLocalDescription(await s.pc.createOffer());checkLive(s);
    const sdp=s.peerIce?s.pc.localDescription.sdp:await waitICE(s.pc);checkLive(s);
    const body={type:'offer',sid:s.sid,sdp,ice:s.peerIce?1:0,card:card(me),target:peer.nick,photos:1,av:$('avPanel')?1:0};
    sendOffer(s,body);log('Запит до @'+peer.nick+' надіслано. Очікую прийняття...');
  }catch(e){if(session===s){fail(e);stop(s,'Не вдалося створити Offer');}}
}
function closePending(markEnded=false){
  const p=pending;pending=null;$('incoming').hidden=true;
  if(p){clearTimeout(p.timer);if(markEnded)ended.set(p.body.sid,Date.now())}
  controls();return p;
}
async function incoming(peer,body){
  if(body.target!==me.nick||peer.nick===me.nick)return;
  if(!pinnedMatch(pinned(peer.nick),peer)){fail('Вхідний запит @'+peer.nick+' з іншим ключем заблоковано.');await signal(peer,{type:'decline',sid:body.sid});return;}
  if(pending){
    if(pending.body.sid===body.sid&&pending.peer.box===peer.box)return;
    await signal(peer,{type:'busy',sid:body.sid});return;
  }
  if(search){
    if(search.nick===peer.nick)stopSearch('');
    else{await signal(peer,{type:'busy',sid:body.sid});return;}
  }
  if(session){
    const s=session;
    if(s.sid===body.sid&&s.peer.box===peer.box){
      if(s.round===0&&s.answer){await signal(peer,s.answer);s.iceWire.resend();}return;
    }
    if(s.peer.box===peer.box&&s.role==='caller'&&s.channel?.readyState!=='open'&&peer.box<me.box){stop(s,'Одночасний виклик: приймаю запит співрозмовника');}
    else{await signal(peer,{type:'busy',sid:body.sid});return;}
  }
  const p={peer,body,timer:null,iceItems:[]};pending=p;
  $('incomingNick').textContent='@'+peer.nick+' хоче підключитися';
  $('incomingTrust').textContent=pinned(peer.nick)?'Збережений ключ збігається.':'Новий контакт. Нік не підтверджений; за потреби звір відбиток.';
  $('incomingFingerprint').textContent=await fingerprint(peer);
  if(pending!==p)return;
  $('incoming').hidden=false;$('incoming').scrollIntoView({block:'nearest'});controls();playNotice('call');
  p.timer=setTimeout(()=>{if(pending===p){closePending(true);fail('Час вхідного виклику минув');}},75000);
}
async function accept(){
  if(!pending)return;const p=pending;
  try{remember(p.peer);}catch(e){fail(e);closePending(true);return;}
  closePending();$('target').value=p.peer.nick;
  const s=newSession(p.peer,p.body.sid,'callee');s.peerPhotos=p.body.photos===1;s.peerAV=p.body.av===1&&!!$('avPanel');s.peerIce=p.body.ice===1;await s.iceWire.receive(p.iceItems);
  try{
    await setRemote(s,'offer',p.body.sdp);
    await s.pc.setLocalDescription(await s.pc.createAnswer());checkLive(s);
    await sendAnswer(s,'answer');
    log('Answer створено автоматично');
  }catch(e){if(session===s){fail(e);stop(s,'Не вдалося створити Answer');}}
}
async function receive(raw){
  const env=JSON.parse(raw);if(!env||env.from===me.box)return;
  const peer=await validatePeer({box:env.from,pub:env.pub});
  const b=await openPacket(me,peer,env);prune(seen);prune(ended);
  if(seen.has(b.id)||ended.has(b.sid))return;seen.set(b.id,Date.now());
  if(b.type==='found'){
    const s=search;if(!s||s.sid!==b.sid||b.card.nick!==s.nick||s.peer)return;
    s.found.set(b.card.box+':'+b.card.pub,{...b.card,ice:b.ice===1?1:0});
    if(!s.collect){s.collect=setTimeout(()=>finishSearch(s).catch(e=>{fail(e);stopSearch('Пошук завершився помилкою');}),1400);}
    return;
  }
  if(b.type==='offer'){await incoming(b.card,b);return;}
  if(pending&&b.type==='ice'&&b.round===0&&pending.body.ice===1&&pending.body.sid===b.sid&&pending.peer.box===peer.box&&pending.peer.pub===peer.pub){if(b.items.length>=pending.iceItems.length)pending.iceItems=b.items;return;}
  if(pending&&b.type==='hangup'&&pending.body.sid===b.sid&&pending.peer.box===peer.box&&pending.peer.pub===peer.pub){closePending(true);return;}
  const s=session;
  if(!s||s.peer.box!==peer.box||s.peer.pub!==peer.pub||s.sid!==b.sid)return;
  if(b.type==='ice'&&s.peerIce&&b.round===s.round){await s.iceWire.receive(b.items);return;}
  if(b.type==='ice-retry'&&s.peerIce&&s.role==='caller'&&b.round===s.round&&!s.negotiating&&s.remoteReady){recover(s);return;}
  if(b.type==='restart-offer'){await restartCallee(s,b);return;}
  if((b.type==='answer'&&s.round===0||b.type==='restart-answer'&&b.round===s.round&&s.round>0)&&s.role==='caller'&&!s.applying&&s.negotiating&&s.pc.signalingState==='have-local-offer'){
    s.applying=true;clearInterval(s.retry);
    if(s.round===0){s.peerPhotos=b.photos===1;s.peerAV=b.av===1&&!!$('avPanel');s.peerIce=s.peerIce&&b.ice===1;}
    try{await setRemote(s,'answer',b.sdp);checkLive(s);s.negotiating=false;s.applying=false;log('Answer отримано. ICE підключається...');if(s.pc.connectionState==='connected'&&s.channel?.readyState==='open')connected(s);else armAttempt(s);}
    catch(e){if(session===s){fail(e);stop(s,'Не вдалося застосувати Answer');}}
  }else if(b.type==='hangup')stop(s,'Співрозмовник завершив з’єднання');
  else if(b.type==='busy'&&s.role==='caller'&&s.channel?.readyState!=='open')stop(s,'Співрозмовник зайнятий');
  else if(b.type==='decline'&&s.role==='caller'&&s.channel?.readyState!=='open')stop(s,'Співрозмовник відхилив запит');
}
$('start').onclick=async()=>{
  clearNotice();$('start').disabled=true;
  try{const id=await makeIdentity($('nickname').value);await identityStore(id);me=id;await profile();}
  catch(e){fail(e);}finally{$('start').disabled=false;}
};
$('changeNick').onclick=()=>{
  if(session||search||pending||!confirm(nativeIdentityAvailable()?'Змінити нік? Ключ iPhone залишиться, але новий нік потрібно підтвердити.':'Змінити нік? Буде створено новий ключ. Співрозмовники мають підтвердити його заново.'))return;
  const old=client;client=null;old?.end(true);relayState(false,'offline');$('profile').hidden=true;$('dial').hidden=true;$('chat').hidden=true;$('setup').hidden=false;$('nickname').value=me.nick;$('start').disabled=false;$('nickname').focus();
};
$('target').oninput=controls;$('dialForm').onsubmit=e=>{e.preventDefault();startSearch()};
$('confirmKey').onclick=()=>{
  const s=search;if(!s?.peer)return;
  try{remember(s.peer);const peer=s.peer;stopSearch('');call(peer).catch(fail)}catch(e){fail(e);stopSearch('');}
};
$('cancelKey').onclick=()=>stopSearch('Скасовано');
$('accept').onclick=()=>accept().catch(fail);
$('decline').onclick=()=>{if(pending){const p=closePending(true);signal(p.peer,{type:'decline',sid:p.body.sid}).catch(fail)}};
$('forget').onclick=()=>{
  const nick=targetNick();if(!nick||!pinned(nick)||session||pending||search||!confirm('Забути довірений ключ @'+nick+'? Наступного разу потрібно перевірити його заново.'))return;
  try{const next=contacts.filter(c=>c.nick!==nick);localStorage.setItem(CONTACTS,JSON.stringify(next));contacts=next;showContacts();controls();}catch(e){fail(e)}
};
$('hangup').onclick=()=>{const s=session;if(s){signal(s.peer,{type:'hangup',sid:s.sid}).catch(()=>{});stop(s)}};
if($('avAudio')){
 $('avAudio').onclick=()=>{if(session?.peerAV)session.av?.start('audio');};
 $('avVideo').onclick=()=>{if(session?.peerAV)session.av?.start('video');};
 $('avAccept').onclick=()=>session?.av?.accept();
 $('avDecline').onclick=()=>session?.av?.decline();
 $('avEnd').onclick=()=>session?.av?.end();
 $('avMic').onclick=()=>session?.av?.toggleMic();
 $('avCamera').onclick=()=>session?.av?.toggleCamera();
 $('avPlayback').onclick=()=>{const remote=session?.av?.view().mode==='video'?$('avRemote'):$('avRemoteAudio');Promise.resolve(remote.play()).then(()=>$('avPlayback').hidden=true,()=>{});};
}
$('photoButton').onclick=()=>{if(session?.peerPhotos&&session.channel?.readyState==='open'&&!session.sendingPhoto)$('photoInput').click();};
$('photoInput').onchange=async()=>{
  const input=$('photoInput'),file=input.files?.[0],s=session;input.value='';
  if(!file||!s?.peerPhotos||s.channel?.readyState!=='open'||s.sendingPhoto)return;
  s.sendingPhoto=true;controls();photoStatus('Обробка фото...');
  try{
    const bytes=await preparePhoto(file);checkLive(s);
    await sendPhoto(s.channel,bytes,()=>session===s,pct=>photoStatus('Надсилання: '+pct+'%'));
    checkLive(s);showPhoto(s,bytes,true);photoStatus('Фото передано в канал');
  }catch(e){if(session===s)photoStatus(e.message||'Помилка фото');}
  finally{if(session===s){s.sendingPhoto=false;controls();}}
};
$('messageForm').onsubmit=e=>{e.preventDefault();const text=$('message').value.trim(),s=session;if(!text||text.startsWith(AV_PREFIX)||s?.channel?.readyState!=='open'||s.recovering)return;try{s.channel.send(text);log('→ '+text,'me');$('message').value=''}catch(e){fail(e)}};
window.addEventListener('pagehide',()=>{closeAudio();stopSearch();closePending();if(session)stop(session);$('messages').replaceChildren();$('message').value='';const old=client;client=null;old?.end(true)});
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()});
(async()=>{try{if(!window.isSecureContext||!crypto.subtle)throw Error('Потрібен HTTPS та сучасний браузер');me=await identityStore();if(me)await profile();else $('start').disabled=false;}catch(e){fail(e)}})();



