import { WorkerEntrypoint } from 'cloudflare:workers';
import { createTeacherPreviewAuthority } from './teacher-preview-authority.js';

// No HTTP surface, even on a mistakenly assigned route. Bind only the named
// entrypoint to the isolated relay/independent reviewer; no mutation RPC.
export default { fetch(){return new Response(null,{status:404});} };
export class TeacherPreviewAuthority extends WorkerEntrypoint {
  getTeacherEpoch(){return createTeacherPreviewAuthority({env:this.env}).getTeacherEpoch();}
  authorizeTeacherPrivate(input){return createTeacherPreviewAuthority({env:this.env}).authorizeTeacherPrivate(input);}
  fetch(){return new Response(null,{status:404});}
}
