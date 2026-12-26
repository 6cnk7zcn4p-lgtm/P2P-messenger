import {test} from 'node:test';
import assert from 'node:assert/strict';
import {AVCall,AV_PREFIX,avFrame,parseAV} from './av.mjs';
const id='A'.repeat(32),id2='B'.repeat(32),sdp='v=0\r\na=candidate:1 1 UDP 123 127.0.0.1 9999 typ host\r\n';
const sleep=()=>new Promise(r=>setTimeout(r,1));
async function until(f){for(let i=0;i<100;i++){if(f())return;await sleep();}assert.fail('timeout')}
class Track{constructor(kind){this.kind=kind;this.enabled=true;this.stopped=false}stop(){this.stopped=true;}}
class Stream{constructor(tracks=[]){this.tracks=tracks}getTracks(){return this.tracks}getAudioTracks(){return this.tracks.filter(x=>x.kind==='audio')}getVideoTracks(){return this.tracks.filter(x=>x.kind==='video')}addTrack(t){this.tracks.push(t)}}
class PC{
 constructor(){this.iceGatheringState='complete';this.connectionState='new';this.tracks=[];this.closed=false;}
 addTrack(track){this.tracks.push(track);}
 addEventListener(){}removeEventListener(){}
 async createOffer(){return{type:'offer',sdp}}
 async createAnswer(){return{type:'answer',sdp}}
 async setLocalDescription(d){this.localDescription=d;if(d.type==='answer')this.connected()}
 async setRemoteDescription(d){this.remoteDescription=d;if(d.type==='answer')this.connected()}
 connected(){this.connectionState='connected';this.onconnectionstatechange?.()}
 close(){this.closed=true}
}
function pair({deny=false}={}){
 const sent=[],streams=[],pcs=[],alerts=[];const get=who=>({getUserMedia:async constraints=>{if(deny&&who==='b')throw Object.assign(Error('denied'),{name:'NotAllowedError'});const s=new Stream([new Track('audio'),...(constraints.video?[new Track('video')]:[])]);streams.push({who,s,constraints});return s}});
 let a,b;
 const make=(who,remote,randomID)=>new AVCall({send:msg=>{sent.push({who,msg});queueMicrotask(()=>remote().receive(msg));},render:()=>{},notify:()=>alerts.push(who),randomID,ice:{iceServers:[]},media:()=>get(who),createPeer:()=>{const p=new PC();pcs.push(p);return p},createStream:()=>new Stream()});
 a=make('a',()=>b,()=>id);b=make('b',()=>a,()=>id2);return{a,b,sent,streams,pcs,alerts};
}
test('audio and video both require acceptance then negotiate over existing channel, mute, end releases tracks',async()=>{
 for(const mode of ['audio','video']){
  const {a,b,sent,streams,pcs,alerts}=pair();a.start(mode);await until(()=>b.view().phase==='incoming');
  assert.equal(streams.length,0);assert.deepEqual(alerts,['b']);
  await b.accept();await until(()=>a.view().phase==='active'&&b.view().phase==='active');
  assert.equal(streams.length,2);assert.equal(!!streams[0].constraints.video,mode==='video');
  assert.deepEqual(sent.map(x=>parseAV(x.msg).type),['invite','accept','offer','answer']);
  a.toggleMic();assert.equal(a.view().mic,false);a.toggleMic();assert.equal(a.view().mic,true);
  if(mode==='video'){a.toggleCamera();assert.equal(a.view().camera,false);a.toggleCamera();assert.equal(a.view().camera,true);}
  const remote=new Track('audio');pcs[0].ontrack({track:remote});assert.equal(b.view().remote.getAudioTracks()[0],remote);
  a.end();await until(()=>b.view().phase==='idle');assert.equal(a.view().phase,'idle');assert.ok(streams.every(x=>x.s.getTracks().every(t=>t.stopped)));assert.ok(pcs.every(p=>p.closed));assert.ok(remote.stopped);a.dispose();b.dispose();
 }
});
test('declining never activates microphone or camera',async()=>{const {a,b,streams}=pair();a.start('video');await until(()=>b.view().phase==='incoming');b.decline();await until(()=>a.view().phase==='idle');assert.equal(streams.length,0);a.dispose();b.dispose();});
test('permission denied closes call, no media gets captured on the initiating device',async()=>{const {a,b,streams}=pair({deny:true});a.start('video');await until(()=>b.view().phase==='incoming');await b.accept();await until(()=>a.view().phase==='idle');assert.equal(streams.length,0);assert.match(b.view().status,/заборонено/);a.dispose();b.dispose();});
test('cancel while permission dialog pending stops a late stream',async()=>{
 let resolve;const stream=new Stream([new Track('audio')]);const a=new AVCall({send(){},render(){},randomID:()=>id,ice:{},media:()=>({getUserMedia:()=>new Promise(r=>resolve=r)}),createPeer:()=>{throw Error('must not create peer')}});
 await a.receive(avFrame({type:'invite',id,mode:'audio'}));const pending=a.accept();await until(()=>!!resolve);a.end();resolve(stream);await pending;assert.ok(stream.getAudioTracks()[0].stopped);a.dispose();
});
test('unmatched, malformed, oversized or unsolicited SDP cannot activate capture',async()=>{const {a,b,streams}=pair();assert.equal(parseAV(AV_PREFIX+'{}'),null);assert.equal(parseAV(AV_PREFIX+'x'.repeat(16000)),null);await a.receive(avFrame({type:'offer',id,sdp}));assert.equal(streams.length,0);assert.equal(a.view().phase,'idle');a.dispose();b.dispose();});
test('simultaneous invites converge to one incoming call without capture',async()=>{const {a,b,streams}=pair();a.start('audio');b.start('video');await until(()=>b.view().phase==='incoming');assert.equal(a.view().phase,'outgoing');assert.equal(b.view().mode,'audio');assert.equal(streams.length,0);b.decline();await until(()=>a.view().phase==='idle');a.dispose();b.dispose();});
