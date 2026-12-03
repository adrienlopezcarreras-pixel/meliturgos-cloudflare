// Node-only bounded canonical hashing. Preserve the existing V1 stableStringify bytes.
// The full exported object still lives in memory; no complete JSON string is assembled.
import { createHash } from 'node:crypto';
const CHUNK_CHARS = 256 * 1024;

function* fragments(value) {
  if (Array.isArray(value)) {
    yield '[';
    for (let i=0;i<value.length;i++) {
      if(i) yield ',';
      yield* fragments(value[i]);
    }
    yield ']';
  } else if (value && typeof value === 'object') {
    yield '{';
    let first=true;
    for (const key of Object.keys(value).sort()) {
      if(!first) yield ',';
      first=false;
      yield JSON.stringify(key);
      yield ':';
      const child=value[key];
      // stableStringify interpolates undefined primitive results in objects.
      if(child===undefined||typeof child==='function'||typeof child==='symbol') yield 'undefined';
      else yield* fragments(child);
    }
    yield '}';
  } else {
    yield JSON.stringify(value) ?? '';
  }
}

export function digestCanonicalSnapshot(value) {
  const hash=createHash('sha256');
  let bytes=0, size=0, pending=[];
  function flush() {
    if(!size) return;
    const buffer=Buffer.from(pending.join(''),'utf8');
    hash.update(buffer);
    bytes+=buffer.length;
    pending=[];size=0;
  }
  for(const fragment of fragments(value)) {
    if(size+fragment.length>CHUNK_CHARS) flush();
    if(fragment.length>CHUNK_CHARS) {
      let start=0;
      while(start<fragment.length) {
        let end=Math.min(start+CHUNK_CHARS,fragment.length);
        const last=fragment.charCodeAt(end-1);
        if(end<fragment.length&&last>=0xd800&&last<=0xdbff) end--;
        const buffer=Buffer.from(fragment.slice(start,end),'utf8');
        hash.update(buffer);bytes+=buffer.length;start=end;
      }
    } else if(fragment.length) {pending.push(fragment);size+=fragment.length;}
  }
  flush();
  return {sha256:hash.digest('hex'),bytes};
}
