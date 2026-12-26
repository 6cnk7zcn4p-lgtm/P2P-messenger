import test from 'node:test';import assert from 'node:assert/strict';
import {makeIdentity,card,validateCard,fingerprint,seal,openPacket,lookup,parseLookup,rendezvous,inbox,normalizeNick,randomID,pinnedMatch,MAX_AGE} from './protocol.mjs';
const a=await makeIdentity('user123'),b=await makeIdentity('user456'),c=await makeIdentity('user456');
const sdp='v=0\r\na=candidate:1 1 UDP 123 127.0.0.1 9090 typ host\r\n';
test('nick normalization, topic injection rejection and private identity',async()=>{
 assert.equal(normalizeNick(' @USER123 '),'user123');assert.throws(()=>normalizeNick('x/#'));assert.throws(()=>normalizeNick('a+bc'));
 assert.equal(a.privateKey.extractable,false);assert.deepEqual(await validateCard(card(a)),card(a));assert.equal(rendezvous('USER123'),rendezvous('user123'));assert.ok(!inbox(a.box).includes('user123'));
});
test('lookup and encrypted discovery reply',async()=>{
 const sid=randomID(),q=await parseLookup(lookup(a,sid));assert.equal(q.box,a.box);assert.equal(q.sid,sid);
 const packet=JSON.parse(await seal(b,q,{type:'found',sid,card:card(b)}));
 const found=await openPacket(a,b,packet);assert.equal(found.card.nick,'user456');assert.equal(found.sid,sid);
 assert.equal(await fingerprint(found.card),await fingerprint(b));assert.ok(!JSON.stringify(packet).includes('user456'));
});
test('encrypted offer includes caller nickname and answer',async()=>{
 const sid=randomID(),packet=JSON.parse(await seal(a,b,{type:'offer',sid,sdp,card:card(a),target:'user456'}));
 const offer=await openPacket(b,a,packet);assert.equal(offer.card.nick,'user123');assert.equal(offer.sdp,sdp);assert.equal(offer.target,'user456');
 assert.ok(!JSON.stringify(packet).includes('candidate'));
 const answer=JSON.parse(await seal(b,a,{type:'answer',sid,sdp}));assert.equal((await openPacket(a,b,answer)).type,'answer');
});
test('reject changed key, tamper, invalid sender card, expiry and missing ICE',async()=>{
 assert.equal(pinnedMatch(card(b),card(c)),false);
 const sid=randomID(),p=JSON.parse(await seal(a,b,{type:'offer',sid,sdp,card:card(a),target:'user456'}));
 await assert.rejects(()=>openPacket(c,a,p));
 await assert.rejects(()=>openPacket(b,a,{...p,data:(p.data[0]==='A'?'B':'A')+p.data.slice(1)}));
 await assert.rejects(()=>openPacket(b,a,p,Date.now()+MAX_AGE+2000));
 const fake=JSON.parse(await seal(a,b,{type:'offer',sid,sdp,card:card(c)}));await assert.rejects(()=>openPacket(b,a,fake),/Підміна/);
 const none=JSON.parse(await seal(a,b,{type:'offer',sid,sdp:'v=0\r\n',card:card(a)}));await assert.rejects(()=>openPacket(b,a,none),/ICE/);
 await assert.rejects(()=>parseLookup(lookup(a,sid),Date.now()+MAX_AGE+2000));
});
