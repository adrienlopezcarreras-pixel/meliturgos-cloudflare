// Disposable hosted fixture only: never load or use a real owner key.
import {generateKeyPairSync,sign,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {recoveryTranscript} from './max3-lab-journal-recovery.mjs';
const a=JSON.parse(readFileSync(0,'utf8'));
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const ownerPublicKeyPem=publicKey.export({format:'pem',type:'spki'}).toString();
a.owner_public_key_sha256=createHash('sha256').update(publicKey.export({format:'der',type:'spki'})).digest('hex');
a.signature=sign(null,recoveryTranscript(a),privateKey).toString('hex');
console.log(JSON.stringify({approval:a,ownerPublicKeyPem}));
