// The canonical entry is also imported by the ordinary Node HTTP tests.
// Workerd resolves the real builtin; only the exact Node unsupported-scheme
// error may use an inert, uninstantiable placeholder. No runtime RPC fallback.
let WorkerEntrypoint;
try {
  ({WorkerEntrypoint}=await import('cloudflare:workers'));
} catch (error) {
  if(error?.code!=='ERR_UNSUPPORTED_ESM_URL_SCHEME'||globalThis.process?.release?.name!=='node')throw error;
  WorkerEntrypoint=class {constructor(){throw new Error('TEACHER_GLOBAL_STOP_WORKER_RUNTIME_REQUIRED');}};
}
import {readTeacherGlobalStop} from './teacher-global-stop.js';

// Export on the canonical MEL Worker. Only a private named service binding
// may consume this projection. No production DB binding on the Preview Worker.
export class TeacherGlobalStop extends WorkerEntrypoint {
  readTeacherStop(){return readTeacherGlobalStop(this.env.DB);}
  fetch(){return new Response(null,{status:404});}
}
