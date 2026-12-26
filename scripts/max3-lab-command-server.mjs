// Composition root for an admitted laboratory command server.
// It does not bind a socket or load a credential on import or construction.
// The native supervisor must independently qualify the database/identity,
// executable provenance, private transport key and STOP callback.
import {createLabCommandDispatcher} from '../src/max3/lab-command-dispatch.js';
import {createLabCommandHttpServer} from './max3-lab-command-http.mjs';

export function createAuthorizedLabCommandServer({binding,secret,db,configuration,supervisorAdmitted}={}){
  const {isAdmitted,dispatchAuthorized}=createLabCommandDispatcher({binding,db,configuration,supervisorAdmitted});
  // No caller-supplied dispatch override; the canonical authority is wired to
  // the exact private database used by the nonce reservation.
  return createLabCommandHttpServer({binding,secret,db,isAdmitted,dispatchAuthorized});
}
