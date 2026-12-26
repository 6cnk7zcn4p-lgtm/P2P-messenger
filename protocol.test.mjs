import test from 'node:test';
import assert from 'node:assert/strict';
import {makeIdentity,exportCard,parseCard,fingerprint,seal,openPacket,randomID,card,topic,normalizePhone,MAX_AGE} from './protocol.mjs';
const a=await makeIdentity('+380000000001'),b=await makeIdentity('+380000000002'),c=await makeIdentity('+380000000003');
const sdp='v=0\r\na=candidate:1 1 UDP 123 127.0.0.1 9090 typ host\r\n';
const body={type:'offer',sid:randomID(),sdp};
test('local identity and card round trip',async()=>{
  assert.equal(a.privateKey.extractable,false);
  assert.deepEqual(await parseCard(exportCard(a)),card(a));
  assert.equal(await fingerprint(await parseCard(exportCard(a))),await fingerprint(a));
  assert.notEqual(await fingerprint(a),await fingerprint(b));
  assert.equal(normalizePhone('+380 (00) 000-00-01'),a.phone);
  assert.throws(()=>normalizePhone('1234'));
});
test('encrypted offer and answer round trip',async()=>{
  const offer=await seal(a,b,body),packet=JSON.parse(offer);
  assert.equal(packet.from,a.box);
  assert.equal((await openPacket(b,a,packet)).sdp,sdp);
  const answer=await seal(b,a,{...body,type:'answer'});
  assert.equal((await openPacket(a,b,JSON.parse(answer))).type,'answer');
  assert.ok(!offer.includes(a.phone)&&!offer.includes(b.phone)&&!offer.includes('candidate'));
  assert.ok(!topic(a.box).includes(a.phone));
});
test('wrong key, modified ciphertext, wrong sender, expiry and missing ICE rejected',async()=>{
  const packet=JSON.parse(await seal(a,b,body));
  await assert.rejects(()=>openPacket(c,a,packet));
  await assert.rejects(()=>openPacket(b,c,packet));
  const corrupted={...packet,data:(packet.data[0]==='A'?'B':'A')+packet.data.slice(1)};
  await assert.rejects(()=>openPacket(b,a,corrupted));
  await assert.rejects(()=>openPacket(b,a,packet,Date.now()+MAX_AGE+2000));
  const noIce=JSON.parse(await seal(a,b,{...body,sdp:'v=0\r\n'}));
  await assert.rejects(()=>openPacket(b,a,noIce),/ICE/);
  await assert.rejects(()=>parseCard('P2PC1.invalid'));
});
test('randomized encryption IVs',async()=>{
  const p1=JSON.parse(await seal(a,b,body)),p2=JSON.parse(await seal(a,b,body));
  assert.notEqual(p1.iv,p2.iv);
  assert.notEqual(p1.data,p2.data);
});
