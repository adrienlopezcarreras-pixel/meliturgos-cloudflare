// VIA ONE — native Node password hashing, not a qualified Workers adapter.
// Developed by Adrien Lopez. Host must enforce attempt limits before calling.
import {randomBytes,scrypt,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
const derive=promisify(scrypt);
const params=Object.freeze({N:131072,r:8,p:1,maxmem:160*1024*1024});
const scheme='scrypt-v1-n131072-r8-p1';
const validHex=(s,n)=>typeof s==='string'&&s.length===n&&!/[^a-f0-9]/.test(s);
function passwordBytes(password){
 if(typeof password!=='string'||password.length<1||password.length>1024)throw Error('VIA_PASSWORD_INVALID');
 const bytes=Buffer.from(password,'utf8');if(bytes.length>4096)throw Error('VIA_PASSWORD_INVALID');return bytes;
}
async function calculate(password,salt){const bytes=passwordBytes(password);try{return await derive(bytes,salt,32,params);}finally{bytes.fill(0);}}
export async function hashPassword(password){
 const salt=randomBytes(16),digest=await calculate(password,salt);
 try{return Object.freeze({scheme,salt:salt.toString('hex'),digest:digest.toString('hex')});}finally{digest.fill(0);}
}
export async function verifyPassword(password,record){
 // Unknown or malformed records receive the same KDF cost as real records.
 // Only the exact supported policy is accepted; no weaker fallback.
 const valid=record?.scheme===scheme&&validHex(record.salt,32)&&validHex(record.digest,64);
 try{
  const actual=await calculate(password,valid?Buffer.from(record.salt,'hex'):Buffer.alloc(16));
  try{const same=timingSafeEqual(actual,valid?Buffer.from(record.digest,'hex'):Buffer.alloc(32));return valid&&same;}finally{actual.fill(0);}
 }catch{return false;}
}
