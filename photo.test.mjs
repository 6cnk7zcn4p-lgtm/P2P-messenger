import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PHOTO_MAX,PHOTO_CHUNK,jpegDimensions,PhotoReceiver,sendPhoto} from './photo.mjs';
// Minimal synthetic JPEG framing for parser/wire tests (not a decodable photograph).
function jpeg(w=16,h=16,n=PHOTO_CHUNK+50){
 const header=Uint8Array.from([255,216,255,192,0,11,8,h>>8,h&255,w>>8,w&255,1,1,17,0,255,218,0,8,1,1,0,0,63,0]);
 const bytes=new Uint8Array(n);bytes.set(header);bytes.set([255,217],n-2);return bytes;
}
const collect=async bytes=>{const packets=[];await sendPhoto({readyState:'open',bufferedAmount:0,send:x=>packets.push(x)},bytes);return packets;};
test('binary photo is split, transported and reconstructed exactly',async()=>{
 const image=jpeg(),frames=await collect(image),out=[],errors=[];
 const receiver=new PhotoReceiver(b=>out.push(b),e=>errors.push(e));
 for(const frame of frames){assert.ok(frame.byteLength<=PHOTO_CHUNK+5);receiver.feed(frame);}
 assert.deepEqual(out,[image]);assert.deepEqual(errors,[]);assert.equal(receiver.bytes,null);
});
test('reject oversized dimensions and non-JPEG',()=>{
 assert.throws(()=>jpegDimensions(jpeg(1601,2)),/завелике/);
 assert.throws(()=>jpegDimensions(new Uint8Array(100)),/JPEG/);
});
test('reject malformed or oversize frames, truncated image, reset on abort',async()=>{
 const frames=await collect(jpeg()),out=[],errors=[],r=new PhotoReceiver(b=>out.push(b),e=>errors.push(e));
 const oversized=frames[0].slice(0);new DataView(oversized).setUint32(5,PHOTO_MAX+1);r.feed(oversized);assert.equal(r.bytes,null);
 r.feed(frames[0]);r.feed(frames.at(-1));assert.equal(r.bytes,null);assert.equal(out.length,0);
 r.feed(new ArrayBuffer(PHOTO_CHUNK+6));assert.equal(r.bytes,null);
 r.feed(frames[0]);r.reset();assert.equal(r.bytes,null);assert.equal(r.timer,null);
 assert.equal(errors.length,3);
});
test('closed session prevents sending',async()=>{
 let count=0;await assert.rejects(()=>sendPhoto({readyState:'closed',bufferedAmount:0,send:()=>count++},jpeg()),/закрито/);assert.equal(count,0);
});
