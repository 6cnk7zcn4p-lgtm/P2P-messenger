import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {makeIdentity,loadNativeIdentity,b64,unb64,card,seal,openPacket,randomID,pinnedMatch} from './protocol.mjs';
if(!globalThis.crypto)Object.defineProperty(globalThis,"crypto",{value:webcrypto});
test('native bridge persists identity, interoperates with web peer, and fails closed',async()=>{
  const browser=await makeIdentity('web_user');
  let native, pair;
  globalThis.window={webkit:{messageHandlers:{p2pIdentity:{async postMessage(body){
    if(body.op==='get')return native||null;
    if(body.op==='save'){
      if(!native){
        pair=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},false,['deriveBits']);
        native={native:true,box:randomID(),pub:b64(await crypto.subtle.exportKey('raw',pair.publicKey))};
      }
      native.nick=body.nick;
      return {...native};
    }
    if(body.op==='derive'){
      const pub=await crypto.subtle.importKey('raw',unb64(body.pub),{name:'ECDH',namedCurve:'P-256'},false,[]);
      return b64(await crypto.subtle.deriveBits({name:'ECDH',public:pub},pair.privateKey,256));
    }
    throw Error('unknown');
  }}}}};
  assert.equal(await loadNativeIdentity(),null);
  const phone=await makeIdentity('phone_user');
  assert.equal(phone.privateKey,undefined);
  assert.deepEqual(await loadNativeIdentity(),phone);
  const sid=randomID();
  let encrypted=JSON.parse(await seal(phone,browser,{type:'found',sid,card:card(phone)}));
  assert.equal((await openPacket(browser,phone,encrypted)).card.nick,'phone_user');
  encrypted=JSON.parse(await seal(browser,phone,{type:'found',sid,card:card(browser)}));
  assert.equal((await openPacket(phone,browser,encrypted)).card.nick,'web_user');
  const renamed=await makeIdentity('new_user');
  assert.equal(renamed.pub,phone.pub);assert.equal(renamed.box,phone.box);
  assert.ok(pinnedMatch(card(phone),await makeIdentity('phone_user')));
  window.webkit.messageHandlers.p2pIdentity.postMessage=async()=>{throw Error('Keychain unavailable')};
  await assert.rejects(()=>loadNativeIdentity(),/Keychain unavailable/);
  await assert.rejects(()=>makeIdentity('phone_user'),/Keychain unavailable/);
  await assert.rejects(()=>seal(phone,browser,{type:'found',sid,card:card(phone)}),/Keychain unavailable/);
  delete globalThis.window;
});
