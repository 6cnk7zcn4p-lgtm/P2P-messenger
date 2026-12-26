// Local identities and authenticated, encrypted signaling. No phone number in a relay topic.
const enc = new TextEncoder(), dec = new TextDecoder();
export const MAX_AGE = 120_000;
export const randomID = () => b64(crypto.getRandomValues(new Uint8Array(24)));
export function b64(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function unb64(s) {
  if (typeof s !== 'string' || !/^[\w-]+$/.test(s)) throw Error('Некоректне кодування');
  return Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
}
export function normalizePhone(s) {
  const p = s.trim().replace(/[\s()-]/g, '');
  if (!/^\+[1-9]\d{6,14}$/.test(p)) throw Error('Вкажи номер у міжнародному форматі, наприклад +380...');
  return p;
}
export function validID(id) { return typeof id === 'string' && /^[A-Za-z0-9_-]{32}$/.test(id); }
export async function makeIdentity(phone) {
  const keys = await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'}, false, ['deriveBits']);
  const pub = b64(await crypto.subtle.exportKey('raw', keys.publicKey));
  return {phone:normalizePhone(phone), box:randomID(), pub, privateKey:keys.privateKey};
}
export function card(identity) {
  return {v:1, phone:identity.phone, box:identity.box, pub:identity.pub};
}
export function exportCard(identity) { return 'P2PC1.' + b64(enc.encode(JSON.stringify(card(identity)))); }
async function importPub(pub) {
  if (typeof pub !== 'string' || pub.length !== 87) throw Error('Некоректний публічний ключ');
  return crypto.subtle.importKey('raw',unb64(pub),{name:'ECDH',namedCurve:'P-256'},false,[]);
}
export async function parseCard(value) {
  const s=value.trim();
  if (!s.startsWith('P2PC1.') || s.length > 1024) throw Error('Потрібен код контакту P2PC1');
  const c=JSON.parse(dec.decode(unb64(s.slice(6))));
  if (c.v!==1 || !validID(c.box) || normalizePhone(c.phone)!==c.phone) throw Error('Некоректний контакт');
  await importPub(c.pub);
  return card(c);
}
export async function fingerprint(c) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(JSON.stringify(card(c)))));
  return Array.from(bytes, b=>b.toString(16).padStart(2,'0')).join('').toUpperCase().match(/.{4}/g).join(' ');
}
async function aesKey(identity, peer) {
  const publicKey=await importPub(peer.pub);
  const bits=await crypto.subtle.deriveBits({name:'ECDH',public:publicKey},identity.privateKey,256);
  const base=await crypto.subtle.importKey('raw',bits,'HKDF',false,['deriveKey']);
  const pair=[identity.box,peer.box].sort().join(':');
  return crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:enc.encode(pair),info:enc.encode('P2P-signal-v1')},base,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
function aad(from,to) { return enc.encode(JSON.stringify([1,from,to])); }
export async function seal(identity, peer, body) {
  const iv=crypto.getRandomValues(new Uint8Array(12)), key=await aesKey(identity,peer);
  const content=enc.encode(JSON.stringify({...body,id:randomID(),ts:Date.now()}));
  const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(identity.box,peer.box)},key,content);
  return JSON.stringify({v:1,from:identity.box,iv:b64(iv),data:b64(data)});
}
export async function openPacket(identity, peer, packet, now=Date.now()) {
  if (!packet || packet.v!==1 || packet.from!==peer.box || typeof packet.data!=='string' || packet.data.length>100_000) throw Error('Невідомий пакет');
  const iv=unb64(packet.iv);
  if (iv.length!==12) throw Error('Некоректний IV');
  const key=await aesKey(identity,peer);
  const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:aad(peer.box,identity.box)},key,unb64(packet.data));
  const b=JSON.parse(dec.decode(plain));
  if (!validID(b.id) || !validID(b.sid) || !Number.isSafeInteger(b.ts) || Math.abs(now-b.ts)>MAX_AGE || !['offer','answer','hangup','busy'].includes(b.type)) throw Error('Прострочений або некоректний пакет');
  if (['offer','answer'].includes(b.type) && (typeof b.sdp!=='string' || b.sdp.length>64_000 || !/^v=0\r?\n/.test(b.sdp) || !/^a=candidate:/m.test(b.sdp))) throw Error('SDP без ICE-кандидатів');
  return b;
}
export const topic = box => 'p2p-messenger-v1/in/' + box;
