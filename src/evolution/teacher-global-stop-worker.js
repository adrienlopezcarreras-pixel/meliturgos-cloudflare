import {WorkerEntrypoint} from 'cloudflare:workers';
import {readTeacherGlobalStop} from './teacher-global-stop.js';

// Export on the canonical MEL Worker. Only a private named service binding
// may consume this projection. No production DB binding on the Preview Worker.
export class TeacherGlobalStop extends WorkerEntrypoint {
  readTeacherStop(){return readTeacherGlobalStop(this.env.DB);}
  fetch(){return new Response(null,{status:404});}
}
