// Direct candidates only, no TURN. Candidate snapshots are bounded and cumulative.
export const ICE={iceServers:[
 {urls:['stun:stun.l.google.com:19302','stun:stun1.l.google.com:19302']},
 {urls:'stun:stun.cloudflare.com:3478'}
]};
export const MAX_ROUND=2, MAX_CANDIDATES=36;
export function validRound(round){return Number.isInteger(round)&&round>=0&&round<=MAX_ROUND;}
export function candidateValue(c){
 if(!c||typeof c.candidate!=='string'||c.candidate.length>768||!/^candidate:[^\r\n]+$/.test(c.candidate))return null;
 // Relay candidates may not be used even if a remote client advertises them.
 if(!/\btyp (host|srflx|prflx)(?:\s|$)/.test(c.candidate))return null;
 const mid=c.sdpMid??null,index=c.sdpMLineIndex??null;
 if(mid!==null&&(typeof mid!=='string'||mid.length>64||/[\r\n]/.test(mid)))return null;
 if(index!==null&&(!Number.isInteger(index)||index<0||index>15))return null;
 if(mid===null&&index===null)return null;
 const u=c.usernameFragment??null;
 if(u!==null&&(typeof u!=='string'||u.length>256||!/^\S+$/.test(u)))return null;
 return {candidate:c.candidate,sdpMid:mid,sdpMLineIndex:index,usernameFragment:u};
}
const key=c=>JSON.stringify([c.candidate,c.sdpMid,c.sdpMLineIndex]);
export function validatedCandidates(items){
 if(!Array.isArray(items)||items.length>MAX_CANDIDATES)throw Error('Некоректні ICE-кандидати');
 return items.map(c=>{const v=candidateValue(c);if(!v)throw Error('Некоректний ICE-кандидат');return v;});
}
export class IceExchange{
 constructor(pc,{send,onUpdate=()=>{},onError=()=>{}}){
  Object.assign(this,{pc,send,onUpdate,onError});this.reset(0);
 }
 reset(round){
  clearTimeout(this.timer);clearTimeout(this.repeat);
  this.timer=null;this.repeat=null;this.round=round;this.local=new Map();this.remote=new Map();this.applied=new Set();this.remoteReady=false;this.enabled=false;this.closed=false;this.gathered=false;this.errors=0;this.localSdp='';this.remoteSdp='';this.flushing=Promise.resolve();
 }
 localCandidate(event){
  if(this.closed)return;
  const c=candidateValue(event.candidate);
  if(c){
   // A late candidate from a previous ICE generation must not be forwarded.
   const u=this.pc.localDescription?.sdp?.match(/^a=ice-ufrag:([^\r\n]+)/m)?.[1];
   if(u&&c.usernameFragment&&u!==c.usernameFragment)return;
   if(this.local.size<MAX_CANDIDATES)this.local.set(key(c),c);
  }else if(!event.candidate||event.candidate.candidate==='')this.gathered=true;
  this.onUpdate();this.schedule();
 }
 startSending(){this.enabled=true;this.schedule();}
 schedule(){
  if(!this.enabled||this.closed||this.timer||!this.local.size)return;
  const round=this.round;
  this.timer=setTimeout(()=>{this.timer=null;if(this.round!==round||!this.enabled||this.closed)return;this.resend();
   if(this.gathered){clearTimeout(this.repeat);this.repeat=setTimeout(()=>{if(this.round===round)this.resend();},900);}
  },180);
 }
 resend(){
  if(!this.enabled||this.closed||!this.local.size)return;
  Promise.resolve(this.send({round:this.round,items:[...this.local.values()]})).catch(()=>this.onError());
 }
 receive(items){
  if(this.closed)return Promise.resolve();
  for(const c of validatedCandidates(items))if(this.remote.size<MAX_CANDIDATES)this.remote.set(key(c),c);
  this.onUpdate();return this.flush();
 }
 setRemoteReady(sdp){this.remoteSdp=sdp||'';this.remoteReady=true;return this.flush();}
 flush(){
  if(!this.remoteReady||this.closed)return Promise.resolve();
  const round=this.round,applied=this.applied,remote=this.remote;
  this.flushing=this.flushing.then(async()=>{
   for(const [k,c] of remote){
    if(this.closed||this.round!==round||!this.remoteReady)return;
    if(applied.has(k))continue;applied.add(k);
    if(this.remoteSdp.includes('a='+c.candidate))continue;
    try{await this.pc.addIceCandidate(c);}catch{if(this.round===round){this.errors++;this.onUpdate();}}
   }
  });return this.flushing;
 }
 stopSending(){this.enabled=false;clearTimeout(this.timer);clearTimeout(this.repeat);this.timer=null;this.repeat=null;}
 dispose(){this.stopSending();this.closed=true;this.local.clear();this.remote.clear();}
 summary(){const counts=map=>{const n={host:0,srflx:0,prflx:0};for(const c of map.values()){const t=c.candidate.match(/\btyp (host|srflx|prflx)\b/)?.[1];if(t)n[t]++;}return 'host '+n.host+' / srflx '+n.srflx+' / prflx '+n.prflx;};return {local:counts(this.local),remote:counts(this.remote),errors:this.errors};}
}
