// Nicknames are public rendezvous names, not verified identities.
import {validRound,validatedCandidates} from "./ice.mjs?v=1.4";
const enc=new TextEncoder(), dec=new TextDecoder();
export const MAX_AGE=120_000;
export const randomID=()=>b64(crypto.getRandomValues(new Uint8Array(24)));
export function b64(bytes){let s='';for(const b of new Uint8Array(bytes))s+=String.fromCharCode(b);return btoa(s).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');}
export function unb64(s){if(typeof s!=='string'||!/^[A-Za-z0-9_-]+$/.test(s))throw Error('Некоректне кодування');return Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));}
export function normalizeNick(s){
  if(typeof s!=='string')throw Error('Некоректний нік');
  const n=s.trim().replace(/^@/,'').toLowerCase();
  if(!/^[a-z0-9_][a-z0-9_.-]{2,23}$/.test(n))throw Error('Нік: 3–24 символи a-z, 0-9, _, . або -');
  return n;
}
export function validID(id){return typeof id==='string'&&/^[A-Za-z0-9_-]{32}$/.test(id);}
export const nativeIdentityAvailable=()=>!!globalThis.window?.webkit?.messageHandlers?.p2pIdentity;
async function nativeCall(body){return window.webkit.messageHandlers.p2pIdentity.postMessage(body);}
async function checkedNativeIdentity(value){
  if(!value||value.native!==true||normalizeNick(value.nick)!==value.nick)throw Error('Некоректна ідентичність iPhone');
  await validatePeer(value);
  return {native:true,nick:value.nick,box:value.box,pub:value.pub};
}
export async function loadNativeIdentity(){
  const value=await nativeCall({op:'get'});
  return value===null?null:checkedNativeIdentity(value);
}
export async function makeIdentity(nick){
  if(nativeIdentityAvailable())return checkedNativeIdentity(await nativeCall({op:'save',nick:normalizeNick(nick)}));
  const keys=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},false,['deriveBits']);
  return {nick:normalizeNick(nick),box:randomID(),pub:b64(await crypto.subtle.exportKey('raw',keys.publicKey)),privateKey:keys.privateKey};
}
export const card=i=>({v:2,nick:i.nick,box:i.box,pub:i.pub});
async function importPub(pub){
  if(typeof pub!=='string'||pub.length!==87)throw Error('Некоректний ключ');
  return crypto.subtle.importKey('raw',unb64(pub),{name:'ECDH',namedCurve:'P-256'},false,[]);
}
export async function validatePeer(p){
  if(!p||!validID(p.box))throw Error('Некоректна адреса');
  await importPub(p.pub);return {box:p.box,pub:p.pub};
}
export async function validateCard(c){
  if(!c||c.v!==2||normalizeNick(c.nick)!==c.nick)throw Error('Некоректний контакт');
  await validatePeer(c);return card(c);
}
export async function fingerprint(c){
  const d=new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(JSON.stringify(card(c)))));
  return Array.from(d,b=>b.toString(16).padStart(2,'0')).join('').toUpperCase().match(/.{4}/g).join(' ');
}
async function aesKey(me,peer){
  const pub=await importPub(peer.pub);
  const bits=me.native
    ? unb64(await nativeCall({op:'derive',pub:peer.pub}))
    : await crypto.subtle.deriveBits({name:'ECDH',public:pub},me.privateKey,256);
  if(bits.byteLength!==32)throw Error('Некоректний спільний ключ');
  const root=await crypto.subtle.importKey('raw',bits,'HKDF',false,['deriveKey']);
  const pair=[me.box+':'+me.pub,peer.box+':'+peer.pub].sort().join('|');
  return crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:enc.encode(pair),info:enc.encode('P2P-nick-signal-v2')},root,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
const aad=(a,b)=>enc.encode(JSON.stringify([2,a.box,a.pub,b.box,b.pub]));
export async function seal(me,peer,body){
  const iv=crypto.getRandomValues(new Uint8Array(12)), key=await aesKey(me,peer);
  const bytes=enc.encode(JSON.stringify({...body,id:randomID(),ts:Date.now()}));
  const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(me,peer)},key,bytes);
  return JSON.stringify({v:2,from:me.box,pub:me.pub,iv:b64(iv),data:b64(data)});
}
export async function openPacket(me,peer,p,now=Date.now()){
  if(!p||p.v!==2||p.from!==peer.box||p.pub!==peer.pub||typeof p.data!=='string'||p.data.length>100000)throw Error('Некоректний пакет');
  const iv=unb64(p.iv);if(iv.length!==12)throw Error('Некоректний IV');
  const key=await aesKey(me,peer), bytes=await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:aad(peer,me)},key,unb64(p.data));
  const b=JSON.parse(dec.decode(bytes));
  if(!validID(b.id)||!validID(b.sid)||!Number.isSafeInteger(b.ts)||Math.abs(now-b.ts)>MAX_AGE||!['found','offer','answer','hangup','busy','decline','ice','ice-retry','restart-offer','restart-answer'].includes(b.type))throw Error('Прострочений або некоректний пакет');
  if(['offer','answer','restart-offer','restart-answer'].includes(b.type)){
    const restart=b.type.startsWith('restart-');
    if(typeof b.sdp!=='string'||b.sdp.length>64000||!/^v=0\r?\n/.test(b.sdp)||(!/^a=candidate:/m.test(b.sdp)&&b.ice!==1))throw Error('SDP без ICE-кандидатів');
    if(/\btyp relay(?:\s|$)/m.test(b.sdp))throw Error('TURN не дозволено');
    if(restart&&(!validRound(b.round)||b.round===0||b.ice!==1))throw Error('Некоректне повторне підключення');
  }
  if(b.type==='ice'||b.type==='ice-retry'){
    if(!validRound(b.round))throw Error('Некоректна генерація ICE');
    if(b.type==='ice')b.items=validatedCandidates(b.items);
  }
  if(['found','offer'].includes(b.type)){
    b.card=await validateCard(b.card);
    if(b.card.box!==peer.box||b.card.pub!==peer.pub)throw Error('Підміна ключа');
  }
  return b;
}
export function lookup(me,sid){return JSON.stringify({v:2,type:'lookup',sid,from:me.box,pub:me.pub,ts:Date.now()});}
export async function parseLookup(raw,now=Date.now()){
  const p=JSON.parse(raw);
  if(!p||p.v!==2||p.type!=='lookup'||!validID(p.sid)||!Number.isSafeInteger(p.ts)||Math.abs(now-p.ts)>MAX_AGE)throw Error('Некоректний пошук');
  return {...await validatePeer({box:p.from,pub:p.pub}),sid:p.sid};
}
export const inbox=box=>'p2p-messenger-v2/in/'+box;
export const rendezvous=nick=>'p2p-messenger-v2/find/'+normalizeNick(nick);
export function pinnedMatch(pinned,peer){return !pinned||(pinned.nick===peer.nick&&pinned.box===peer.box&&pinned.pub===peer.pub);}


