// A separate DTLS-SRTP media peer, signaled over the already authenticated
// and encrypted chat DataChannel. Never sends media or media SDP through MQTT.
export const AV_PREFIX='\x00p2p-av1:';
const MAX_FRAME=15_000;
const MODES=['audio','video'];
const TYPES=['invite','accept','decline','busy','offer','answer','end'];
export function avFrame(message){
 const s=AV_PREFIX+JSON.stringify(message);
 if(s.length>MAX_FRAME)throw Error('SDP завеликий');return s;
}
export function parseAV(s){
 if(typeof s!=='string'||!s.startsWith(AV_PREFIX)||s.length>MAX_FRAME)return null;
 try{
  const p=JSON.parse(s.slice(AV_PREFIX.length));
  if(!p||!TYPES.includes(p.type)||typeof p.id!=='string'||!/^[A-Za-z0-9_-]{32}$/.test(p.id))return null;
  if(p.type==='invite'&&!MODES.includes(p.mode))return null;
  if(['offer','answer'].includes(p.type)&&(typeof p.sdp!=='string'||!/^v=0\r?\n/.test(p.sdp)||!/^a=candidate:/m.test(p.sdp)))return null;
  return p;
 }catch{return null;}
}
const stopTracks=s=>{for(const t of s?.getTracks?.()||[])try{t.stop()}catch{}};
function waitICE(pc){
 return new Promise((resolve,reject)=>{
  let timer,done=false;
  const finish=()=>{if(done)return;done=true;clearTimeout(timer);pc.removeEventListener('icegatheringstatechange',change);const sdp=pc.localDescription?.sdp||'';if(!/^a=candidate:/m.test(sdp))reject(Error('Немає ICE-кандидатів для дзвінка'));else resolve(sdp);};
  const change=()=>{if(pc.iceGatheringState==='complete')finish()};
  timer=setTimeout(finish,15000);pc.addEventListener('icegatheringstatechange',change);change();
 });
}
export class AVCall{
 constructor({send,render,notify=()=>{},randomID,ice,media=()=>globalThis.navigator.mediaDevices,createPeer=cfg=>new RTCPeerConnection(cfg),createStream=()=>new MediaStream()}){
  Object.assign(this,{send,render,notify,randomID,ice,media,createPeer,createStream});
  this.current=null;this.status='';this.disposed=false;
 }
 view(){const c=this.current;return {phase:c?.phase||'idle',mode:c?.mode||null,status:this.status,local:c?.local||null,remote:c?.remote||null,mic:c?.local?.getAudioTracks().some(t=>t.enabled)||false,camera:c?.local?.getVideoTracks().some(t=>t.enabled)||false};}
 update(){if(!this.disposed)this.render(this.view());}
 set(c,phase,status){if(this.current!==c)return;c.phase=phase;this.status=status;this.update();}
 wire(type,c,extra={}){this.send(avFrame({type,id:c.id,...extra}));}
 timer(c,ms){clearTimeout(c.timer);c.timer=setTimeout(()=>{if(this.current===c)this.end('Час дзвінка минув');},ms);}
 newCall(id,mode,role,phase){const c={id,mode,role,phase,local:null,remote:null,pc:null,timer:null,disconnect:null};this.current=c;this.timer(c,45000);return c;}
 live(c){if(this.current!==c||this.disposed)throw Error('Дзвінок завершено');}
 start(mode){
  if(this.disposed||this.current||!MODES.includes(mode))return;
  const c=this.newCall(this.randomID(),mode,'caller','outgoing');
  this.set(c,'outgoing','Очікую на прийняття дзвінка...');
  try{this.wire('invite',c,{mode});}catch(e){this.end('Не вдалося надіслати виклик',false);}
 }
 async accept(){
  const c=this.current;if(!c||c.phase!=='incoming')return;
  this.set(c,'connecting','Доступ до мікрофона / камери...');this.timer(c,90000);
  try{
   await this.prepare(c);this.live(c);
   this.set(c,'wait-offer','Встановлюю прямий медіаканал...');
   this.wire('accept',c);
  }catch(e){this.failed(c,e);}
 }
 decline(){const c=this.current;if(!c||c.phase!=='incoming')return;try{this.wire('decline',c)}catch{}this.end('Дзвінок відхилено',false);}
 async prepare(c){
  const devices=this.media();if(!devices?.getUserMedia)throw Error('Браузер не підтримує мікрофон і камеру');
  const stream=await devices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true},video:c.mode==='video'?{width:{ideal:640,max:1280},height:{ideal:480,max:720},frameRate:{ideal:20,max:30},facingMode:'user'}:false});
  if(this.current!==c||this.disposed){stopTracks(stream);throw Error('Дзвінок завершено');}
  c.local=stream;
  if(!stream.getAudioTracks().length||(c.mode==='video'&&!stream.getVideoTracks().length))throw Error('Не вдалося відкрити мікрофон або камеру');
  const pc=this.createPeer(this.ice);c.pc=pc;c.remote=this.createStream();
  pc.ontrack=e=>{if(this.current!==c)return;if(e.track.kind!=='audio'&&(c.mode!=='video'||e.track.kind!=='video'))return;if(!c.remote.getTracks().includes(e.track))c.remote.addTrack(e.track);this.update();};
  pc.onconnectionstatechange=()=>{
   if(this.current!==c)return;
   if(pc.connectionState==='connected'){clearTimeout(c.timer);clearTimeout(c.disconnect);this.set(c,'active','Прямий '+(c.mode==='video'?'відео':'аудіо')+'дзвінок');}
   else if(pc.connectionState==='failed'||pc.connectionState==='closed')this.end('Не вдалося підтримати медіаз’єднання');
   else if(pc.connectionState==='disconnected'){clearTimeout(c.disconnect);this.set(c,'reconnecting','Зв’язок перервано...');c.disconnect=setTimeout(()=>{if(this.current===c)this.end('Медіазв’язок втрачено');},12000);}
  };
  for(const track of stream.getTracks())pc.addTrack(track,stream);
  this.update();
 }
 async receive(raw){
  const p=parseAV(raw);if(!p||this.disposed)return;
  if(p.type==='invite'){
   const old=this.current;
   if(old){
    if(old.id===p.id)return;
    if(old.role==='caller'&&old.phase==='outgoing'&&p.id<old.id)this.end('Одночасний виклик',false);
    else{try{this.wire('busy',{id:p.id})}catch{}return;}
   }
   const c=this.newCall(p.id,p.mode,'callee','incoming');this.set(c,'incoming',p.mode==='video'?'Вхідний відеодзвінок':'Вхідний аудіодзвінок');this.notify();return;
  }
  const c=this.current;if(!c||p.id!==c.id)return;
  try{
   if(p.type==='end'||p.type==='decline'||p.type==='busy'){
    this.end(p.type==='busy'?'Співрозмовник зайнятий':p.type==='decline'?'Дзвінок відхилено':'Співрозмовник завершив дзвінок',false);return;
   }
   if(p.type==='accept'&&c.role==='caller'&&c.phase==='outgoing'){
    this.set(c,'connecting','Доступ до мікрофона / камери...');this.timer(c,90000);
    await this.prepare(c);this.live(c);
    await c.pc.setLocalDescription(await c.pc.createOffer());this.live(c);
    const sdp=await waitICE(c.pc);this.live(c);
    this.set(c,'wait-answer','Встановлюю прямий медіаканал...');this.wire('offer',c,{sdp});return;
   }
   if(p.type==='offer'&&c.role==='callee'&&c.phase==='wait-offer'){
    this.set(c,'negotiating','Встановлюю прямий медіаканал...');
    await c.pc.setRemoteDescription({type:'offer',sdp:p.sdp});this.live(c);
    await c.pc.setLocalDescription(await c.pc.createAnswer());this.live(c);
    const sdp=await waitICE(c.pc);this.live(c);
    this.wire('answer',c,{sdp});return;
   }
   if(p.type==='answer'&&c.role==='caller'&&c.phase==='wait-answer'){
    this.set(c,'negotiating','Встановлюю прямий медіаканал...');
    await c.pc.setRemoteDescription({type:'answer',sdp:p.sdp});this.live(c);return;
   }
  }catch(e){this.failed(c,e);}
 }
 failed(c,e){if(this.current!==c)return;const message=e?.name==='NotAllowedError'?'Доступ до мікрофона або камери заборонено':String(e?.message||'Помилка медіазв’язку');this.end(message);}
 toggleMic(){const tracks=this.current?.local?.getAudioTracks()||[];const next=!tracks.some(t=>t.enabled);for(const t of tracks)t.enabled=next;this.update();}
 toggleCamera(){const tracks=this.current?.local?.getVideoTracks()||[];const next=!tracks.some(t=>t.enabled);for(const t of tracks)t.enabled=next;this.update();}
 end(message='Дзвінок завершено',send=true){
  const c=this.current;this.current=null;this.status=message;
  if(c){clearTimeout(c.timer);clearTimeout(c.disconnect);if(send)try{this.wire('end',c)}catch{}
   stopTracks(c.local);stopTracks(c.remote);if(c.pc){c.pc.ontrack=null;c.pc.onconnectionstatechange=null;try{c.pc.close()}catch{}}
   c.local=null;c.remote=null;
  }this.update();
 }
 dispose(){this.end('',false);this.disposed=true;}
}
