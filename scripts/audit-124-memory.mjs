// Run each mode in a fresh node --expose-gc process. Synthetic data only.
import {resourceUsage, memoryUsage} from 'node:process';
import {numericAudio} from '../src/api/voice-transcribe.js';
const mode = process.argv[2];
if (!global.gc || !['legacy','voice','file'].includes(mode)) throw new Error('node --expose-gc scripts/audit-124-memory.mjs legacy|voice|file');
const bytes = mode === 'file' ? 25_000_000 : 5_000_000;
const form = new FormData();
form.set('file', new Blob([new Uint8Array(bytes)]), 'synthetic.bin');
const request = new Request('https://localhost/', {method:'POST', body:form});
function record(stage) {
  console.log(JSON.stringify({mode,bytes,stage,rss:memoryUsage().rss,maxRSSKiB:resourceUsage().maxRSS}));
}
global.gc();
record('before');
const parsed = await request.formData();
record('parsed');
const data = new Uint8Array(await parsed.get('file').arrayBuffer());
record('buffer');
if (mode !== 'file') {
  const values = mode === 'legacy' ? Array.from(data) : numericAudio(data);
  record('array');
  if (values.length!==bytes || values[bytes-1]!==0) throw new Error('conversion');
}
