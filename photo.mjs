// In-memory, binary photo frames carried ONLY by the ordered DataChannel.
export const PHOTO_MAX=2*1024*1024;
export const PHOTO_SIDE=1600;
export const PHOTO_CHUNK=16*1024-5;
const MAGIC=0x50485031, START=1, CHUNK=2, END=3, ABORT=4;
const HEADER=5;
function frame(kind,body=new Uint8Array(0)){
 const out=new Uint8Array(HEADER+body.length);new DataView(out.buffer).setUint32(0,MAGIC);out[4]=kind;out.set(body,HEADER);return out.buffer;
}
function lengthBytes(n){const b=new Uint8Array(4);new DataView(b.buffer).setUint32(0,n);return b;}
// Parse JPEG marker headers before the scan. Reject non-JPEG and excessive dimensions.
export function jpegDimensions(bytes){
 if(!(bytes instanceof Uint8Array)||bytes.length<12||bytes.length>PHOTO_MAX||bytes[0]!==255||bytes[1]!==216||bytes.at(-2)!==255||bytes.at(-1)!==217)throw Error('Некоректне JPEG');
 let pos=2, dims=null;
 while(pos<bytes.length-2){
  if(bytes[pos++]!==255)throw Error('Некоректний JPEG header');
  while(bytes[pos]===255)pos++;
  const marker=bytes[pos++];
  if(pos+2>bytes.length||marker===0||marker===216||marker===217)throw Error('Некоректний JPEG marker');
  const len=(bytes[pos]<<8)|bytes[pos+1];
  if(len<2||pos+len>bytes.length)throw Error('Некоректний JPEG segment');
  if([0xc0,0xc1,0xc2].includes(marker)){
   if(len<8||dims)throw Error('Некоректний JPEG frame');
   const h=(bytes[pos+3]<<8)|bytes[pos+4],w=(bytes[pos+5]<<8)|bytes[pos+6];
   if(!w||!h||w>PHOTO_SIDE||h>PHOTO_SIDE)throw Error('Зображення завелике');
   dims={width:w,height:h};
  }
  if(marker===0xda){if(!dims)throw Error('Немає JPEG frame');return dims;}
  pos+=len;
 }
 throw Error('Немає JPEG scan');
}
// Canvas re-encoding creates a new JPEG, not an original-file transfer.
export async function preparePhoto(file){
 if(!file||file.size<1||file.size>25*1024*1024||
   !/^image\/(jpeg|png|webp|heic|heif|avif|gif)$/i.test(file.type))throw Error('Обери фото до 25 МБ (JPEG, PNG, WebP, HEIC, AVIF або GIF).');
 const url=URL.createObjectURL(file);
 let canvas;
 try{
  const img=new Image();
  await new Promise((ok,no)=>{img.onload=ok;img.onerror=()=>no(Error('Не вдалося відкрити фото'));img.src=url;});
  const w=img.naturalWidth,h=img.naturalHeight;
  if(!w||!h||w*h>60_000_000)throw Error('Зображення завелике');
  const scale=Math.min(1,PHOTO_SIDE/Math.max(w,h));
  canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(w*scale));canvas.height=Math.max(1,Math.round(h*scale));
  const ctx=canvas.getContext('2d');if(!ctx)throw Error('Не вдалося обробити фото');
  ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height);
  for(const quality of [0.84,0.65,0.45]){
   const blob=await new Promise(ok=>canvas.toBlob(ok,'image/jpeg',quality));
   if(blob&&blob.type==='image/jpeg'&&blob.size<=PHOTO_MAX){
    const bytes=new Uint8Array(await blob.arrayBuffer());jpegDimensions(bytes);return bytes;
   }
  }
  throw Error('Фото не вдалося стиснути до 2 МБ');
 }finally{URL.revokeObjectURL(url);if(canvas){canvas.width=1;canvas.height=1;}}
}
export async function sendPhoto(channel,bytes,live=()=>true,progress=()=>{}){
 jpegDimensions(bytes);
 const deadline=Date.now()+90_000;
 const check=()=>{if(!live()||channel.readyState!=='open')throw Error('P2P-канал закрито');if(Date.now()>deadline)throw Error('Час передачі минув');};
 const send=async packet=>{
  check();
  while(channel.bufferedAmount>256*1024){await new Promise(ok=>setTimeout(ok,25));check();}
  channel.send(packet);
 };
 try{
  await send(frame(START,lengthBytes(bytes.length)));
  for(let at=0;at<bytes.length;at+=PHOTO_CHUNK){
   const chunk=bytes.subarray(at,at+PHOTO_CHUNK);await send(frame(CHUNK,chunk));progress(Math.min(100,Math.floor((at+chunk.length)/bytes.length*100)));
  }
  await send(frame(END));
 }catch(e){try{if(live()&&channel.readyState==='open')channel.send(frame(ABORT));}catch{}throw e;}
}
export class PhotoReceiver{
 constructor(onPhoto,onError=()=>{},onProgress=()=>{}){this.onPhoto=onPhoto;this.onError=onError;this.onProgress=onProgress;this.reset();}
 reset(){clearTimeout(this.timer);this.timer=null;this.bytes=null;this.at=0;}
 feed(data){
  try{
   if(!(data instanceof ArrayBuffer)||data.byteLength<HEADER||data.byteLength>HEADER+PHOTO_CHUNK)throw Error('Некоректний кадр фото');
   const view=new DataView(data),raw=new Uint8Array(data);
   if(view.getUint32(0)!==MAGIC)throw Error('Невідомий формат фото');
   const kind=raw[4],body=raw.subarray(HEADER);
   if(kind===START){
    if(this.bytes||body.length!==4)throw Error('Некоректний початок фото');
    const size=view.getUint32(HEADER);
    if(size<12||size>PHOTO_MAX)throw Error('Фото завелике або порожнє');
    this.bytes=new Uint8Array(size);this.at=0;
    this.timer=setTimeout(()=>{this.reset();this.onError('Час прийому фото минув');},90_000);
   }else if(kind===CHUNK){
    if(!this.bytes||!body.length||this.at+body.length>this.bytes.length)throw Error('Некоректна довжина фото');
    this.bytes.set(body,this.at);this.at+=body.length;
    this.onProgress(Math.floor(this.at/this.bytes.length*100));
   }else if(kind===END){
    if(body.length||!this.bytes||this.at!==this.bytes.length)throw Error('Фото неповне');
    const bytes=this.bytes;jpegDimensions(bytes);this.reset();this.onPhoto(bytes);
   }else if(kind===ABORT&&body.length===0){this.reset();this.onError('Передачу фото скасовано');}
   else throw Error('Невідомий кадр фото');
  }catch(e){this.reset();this.onError(e.message);}
 }
}
