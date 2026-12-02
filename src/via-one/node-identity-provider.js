// VIA ONE — compose identity services on Node. Developed by Adrien Lopez.
// Host must bootstrap the account/factor tables and supply real WebAuthn, key custody
// and trusted source resolution. No public account, device or binding provisioning.
import {createD1LoginContext} from './d1-login-context.js';
import {createD1IdentityAccounts} from './d1-identity-accounts.js';
import {createD1IdentityStore} from './d1-identity-store.js';
import {createD1AuthAttempts} from './d1-auth-attempts.js';
import {createD1PasskeyChallenges} from './d1-passkey-challenges.js';
import {createD1PasskeyCredentials} from './d1-passkey-credentials.js';
import {createD1TotpReplay} from './d1-totp-replay.js';
import {createD1TotpSecretStore,createTotpSecretVault} from './totp-secret-vault.js';
import {createNodeAccountAuthentication} from './node-account-authentication.js';
import {createPasswordTotpAuthentication} from './totp-authentication.js';
import {createPasskeyAuthentication} from './passkey-authentication.js';
import {createIdentityBrowserRuntime} from './identity-http.js';
import {createPermissionCenterHttp} from './permission-center-http.js';
import {createMappingConsentHttp,mappingSessionToken} from './mapping-consent-http.js';
import {createMappingConsent} from './mapping-consent.js';
import {createD1BrokerMappings} from './d1-broker-mappings.js';
import {createNativeHandoffIssuer} from './native-handoff-issuer.js';
import {createIdentitySessions} from './identity-sessions.js';
import {createTrustedDeviceEnrollmentHttp} from './trusted-device-enrollment-http.mjs';
import {createTrustedDeviceRevocationHttp} from './trusted-device-revocation-http.mjs';
import {createDeviceBrowserBindingHttp} from './device-browser-binding-http.mjs';
function binding(request){const cookies=(request.headers.get('cookie')||'').split(';').map(s=>s.trim()).filter(s=>s.startsWith('__Host-via_binding='));return cookies.length===1&&/^__Host-via_binding=[a-f0-9]{64}$/.test(cookies[0])?cookies[0].slice('__Host-via_binding='.length):null;}
export function createNodeIdentityProvider({db,origin,rpID,webAuthn,activeKeyId,resolveKey,resolveSource,permissionMappings,mappingFounder,enableMappingRevocation=false,enableMappingCreation=false,enableNativeHandoffIssue=false,enableTrustedDeviceEnrollment=false,enableTrustedDeviceRevocation=false,enableDeviceBrowserBinding=false,cryptoProvider=globalThis.crypto,now=()=>Date.now()}={}){
 if(typeof resolveSource!=='function')throw Error('VIA_PROVIDER_SOURCE_REQUIRED');
 const contexts=createD1LoginContext(db,{cryptoProvider,now}),accounts=createD1IdentityAccounts(db),replay=createD1TotpReplay(db),budget=createD1AuthAttempts(db,{now});
 const resolveContext=request=>contexts.resolve(binding(request));
 const reserveAttempt=async request=>{const c=await resolveContext(request);if(!c)return false;const source_id=await resolveSource(request);return budget.reserve({...c,account_id:c.owner_id,source_id});};
 const accountAuth=createNodeAccountAuthentication({accounts,resolveContext,now});
 const vault=createTotpSecretVault({store:createD1TotpSecretStore(db),activeKeyId,resolveKey,cryptoProvider});
 const loadFactor=async c=>{
  const r=await db.prepare('SELECT MIN(factor_id) AS factor_id,COUNT(*) AS n FROM via_totp_replay WHERE tenant_id=? AND owner_id=? AND edition=? AND revoked=0').bind(c.tenant_id,c.owner_id,c.edition).first();
  return r?.n===1?await vault.load(c,r.factor_id):null;
 };
 const totp=createPasswordTotpAuthentication({reserveAttempt,verifyPassword:accountAuth.verifyPassword,loadFactor,consumeStep:replay.consume,cryptoProvider,now});
 const passwordTotp={async verify(request,evidence){const before=await resolveContext(request);if(!before)throw Error('VIA_PROVIDER_CONTEXT_DENIED');const proof=await totp.verify(request,evidence);const after=await resolveContext(request);if(JSON.stringify(before)!==JSON.stringify(after))throw Error('VIA_PROVIDER_CONTEXT_DENIED');return {...proof,temporary:true};}};
 const passkeys=createPasskeyAuthentication({rpID,origin,webAuthn,challenges:createD1PasskeyChallenges(db),credentials:createD1PasskeyCredentials(db,{rpID}),resolveContext,cryptoProvider,now});
 const store=createD1IdentityStore(db);
 const reader=createIdentitySessions({store,checkMembership:contexts.checkMembership,cryptoProvider,now,verifyAuthentication:async()=>{throw Error('VIA_PROVIDER_READ_ONLY');}});
 const identityFetch=createIdentityBrowserRuntime({origin,store,passkeys,passwordTotp,checkMembership:contexts.checkMembership,reservePasskeyAttempt:reserveAttempt,cryptoProvider,now});
 const consentEnabled=enableMappingRevocation===true||enableMappingCreation===true;
 if(consentEnabled&&!mappingFounder)throw Error('VIA_PROVIDER_CONSENT_CONFIG_REQUIRED');
 const resolveConsentSession=async request=>{const token=mappingSessionToken(request);return token?reader.resolve(token):null;};
 const reserveSessionAttempt=async request=>{const c=await resolveConsentSession(request);return c?budget.reserve({...c,account_id:c.owner_id,source_id:await resolveSource(request)}):false;};
 const deviceEnrollment=enableTrustedDeviceEnrollment===true?createTrustedDeviceEnrollmentHttp({db,origin,rpID,webAuthn,challenges:createD1PasskeyChallenges(db),credentials:createD1PasskeyCredentials(db,{rpID}),resolveSession:resolveConsentSession,reserveAttempt:reserveSessionAttempt,cryptoProvider,now}):null;
 const deviceRevocation=enableTrustedDeviceRevocation===true?createTrustedDeviceRevocationHttp({db,origin,rpID,webAuthn,challenges:createD1PasskeyChallenges(db),credentials:createD1PasskeyCredentials(db,{rpID}),resolveSession:resolveConsentSession,reserveAttempt:reserveSessionAttempt,cryptoProvider,now}):null;
 const deviceBrowserBinding=enableDeviceBrowserBinding===true?createDeviceBrowserBindingHttp({db,origin,cryptoProvider,now,reserveAttempt:async(request,token)=>{const c=await contexts.resolve(token);return c&&c.temporary===false?budget.reserve({...c,account_id:c.owner_id,source_id:await resolveSource(request)}):false;}}):null;
 const handoff=enableNativeHandoffIssue===true?createNativeHandoffIssuer({db,origin,rpID,webAuthn,challenges:createD1PasskeyChallenges(db),credentials:createD1PasskeyCredentials(db,{rpID}),resolveSession:reader.resolve,reserveAttempt:reserveSessionAttempt,cryptoProvider,now}):null;
 const consent=consentEnabled?createMappingConsent({origin,rpID,webAuthn,challenges:createD1PasskeyChallenges(db),credentials:createD1PasskeyCredentials(db,{rpID}),resolveSession:resolveConsentSession,reserveAttempt:reserveSessionAttempt,cryptoProvider,now}):null;
 const mappings=consent?createD1BrokerMappings(db,{founder:mappingFounder,authorizeChange:consent.authorizeChange,cryptoProvider,now}):permissionMappings;
 const consentHttp=consent?createMappingConsentHttp({origin,founder:mappingFounder,resolveSession:reader.resolve,consent,mappings,enableCreation:enableMappingCreation,enableRevocation:enableMappingRevocation,cryptoProvider,now}):null;
 const permissions=typeof mappings?.list==='function'?createPermissionCenterHttp({origin,resolveSession:reader.resolve,listMappings:mappings.list,consentCreation:!!consentHttp&&enableMappingCreation===true,consentRevocation:!!consentHttp&&enableMappingRevocation===true,cryptoProvider,now}):null;
 const unavailable=()=>Response.json({ok:false,error:'PERMISSION_VIEW_UNAVAILABLE'},{status:503,headers:{'cache-control':'no-store'}});
 const fetch=async request=>{const path=new URL(request.url).pathname;if(path==='/api/via-one/identity/v1/device-binding/exchange')return deviceBrowserBinding?deviceBrowserBinding(request):unavailable();if(path.startsWith('/api/via-one/identity/v1/devices/revocation/'))return deviceRevocation?deviceRevocation(request):unavailable();if(path.startsWith('/api/via-one/identity/v1/devices/enrollment/'))return deviceEnrollment?deviceEnrollment(request):unavailable();if(path.startsWith('/api/via-one/identity/v1/handoff/'))return handoff?handoff(request):unavailable();if(path.startsWith('/api/via-one/identity/v1/permissions/consent/'))return consentHttp?consentHttp(request):unavailable();if(['/api/via-one/identity/v1/permissions','/api/via-one/identity/v1/permissions/revoke','/api/via-one/identity/v1/permissions/create'].includes(path))return permissions?permissions(request):unavailable();return identityFetch(request);};
 return Object.freeze({fetch,contexts,resolveSession:reader.resolve});
}
