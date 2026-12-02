// VIA ONE — reuse the canonical MEL Broker, never replicate its permission rules.
import {assertPermissionGrant} from '../security/permission-broker.js';
import {createViaBrokerGate} from './via-broker-gate.js';
export function createViaLegacyBrokerAdapter({env,resolveSession,resolveMapping,now=()=>Date.now()}={}){
 if(typeof env?.DB?.prepare!=='function')throw Error('VIA_BROKER_DB_REQUIRED');
 return createViaBrokerGate({resolveSession,resolveMapping,now,assertGrant:(context,at)=>assertPermissionGrant(env,context,at)});
}
