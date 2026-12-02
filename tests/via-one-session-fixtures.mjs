import {createD1IdentityAccounts} from '../src/via-one/d1-identity-accounts.js';
import {createD1PasskeyCredentials} from '../src/via-one/d1-passkey-credentials.js';
import {createD1TotpReplay} from '../src/via-one/d1-totp-replay.js';
// Non-secret synthetic verifier for tests that exercise session storage, not password hashing.
export const fixtureRecord={scheme:'scrypt-v1-n131072-r8-p1',salt:'0'.repeat(32),digest:'0'.repeat(64)};
export async function provisionSessionFixture(db,c,{factor='factor',handle='A'.repeat(43),at=0}={}){
 const accounts=createD1IdentityAccounts(db),replay=createD1TotpReplay(db),keys=createD1PasskeyCredentials(db,{rpID:'example.invalid'});
 await accounts.provision(c,{record:fixtureRecord,user_handle:handle},at);
 if(factor===null)await replay.consume(c,'fixture-missing',0);else await replay.activate(c,factor);
 await keys.find(c,'fixture-missing');
 return {accounts,replay};
}
