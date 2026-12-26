import test from 'node:test';import assert from 'node:assert/strict';
import {IceExchange,validatedCandidates,ICE,MAX_CANDIDATES} from './ice.mjs';
import {makeIdentity,seal,openPacket,randomID} from './protocol.mjs';
const c={candidate:'candidate:1 1 UDP 123 192.0.2.1 12345 typ srflx',sdpMid:'0',sdpMLineIndex:0,usernameFragment:'abcdefgh'};
test('direct STUN only; reject relay, malformed and oversized candidates',()=>{
 assert(ICE.iceServers.every(s=>[].concat(s.urls).every(u=>u.startsWith('stun:'))));
 assert.deepEqual(validatedCandidates([c]),[c]);
 assert.throws(()=>validatedCandidates([{...c,candidate:c.candidate.replace('srflx','relay')}]));
 assert.throws(()=>validatedCandidates([{...c,candidate:c.candidate+'\ninvalid'}]));
 assert.throws(()=>validatedCandidates(Array(MAX_CANDIDATES+1).fill(c)));
});
test('queue remote ICE before SDP, append once and discard previous round',async()=>{
 const applied=[],wire=new IceExchange({addIceCandidate:async c=>applied.push(c)},{send:()=>{}});
 await wire.receive([c]);assert.equal(applied.length,0);
 await wire.setRemoteReady('v=0\r\n');assert.equal(applied.length,1);
 await wire.receive([c]);assert.equal(applied.length,1);
 wire.reset(1);assert.equal(wire.remote.size,0);await wire.receive([c]);await wire.setRemoteReady('v=0\r\na='+c.candidate+'\r\n');
 assert.equal(applied.length,1,'candidate already in SDP should not be duplicated');wire.dispose();
});
test('sealed early SDP and ICE frames validate; no candidates remains mandatory for legacy SDP',async()=>{
 const a=await makeIdentity('alice'),b=await makeIdentity('bob'),sid=randomID();
 const send=async body=>openPacket(b,a,JSON.parse(await seal(a,b,{sid,...body})));
 assert.equal((await send({type:'restart-offer',round:1,ice:1,sdp:'v=0\r\n'})).round,1);
 assert.deepEqual((await send({type:'ice',round:0,items:[c]})).items,[c]);
 await assert.rejects(()=>send({type:'ice',round:3,items:[c]}));
 await assert.rejects(()=>send({type:'ice',round:0,items:[{...c,candidate:c.candidate.replace('srflx','relay')}]}));
 await assert.rejects(()=>send({type:'answer',sdp:'v=0\r\n'}));
});
