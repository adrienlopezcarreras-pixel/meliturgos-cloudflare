import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {runViaEnrollmentMaintenance} from '../src/via-one/enrollment-maintenance.mjs';
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(`CREATE TABLE via_device_enrollment_challenges(challenge_id TEXT PRIMARY KEY,expires_at INTEGER);
 CREATE TABLE via_device_enrollment_commits(challenge_id TEXT PRIMARY KEY);
 CREATE TABLE via_device_profile_reservations(device_id TEXT PRIMARY KEY,expires_at INTEGER);
 CREATE TABLE via_device_confirmation_challenges(challenge_id TEXT PRIMARY KEY,expires_at INTEGER);
 CREATE INDEX via_enrollment_expiry_idx ON via_device_enrollment_challenges(expires_at,challenge_id);
 CREATE INDEX via_profile_reservation_expiry_idx ON via_device_profile_reservations(expires_at,device_id);
 CREATE INDEX via_confirmation_expiry_idx ON via_device_confirmation_challenges(expires_at,challenge_id);
 CREATE TABLE via_trusted_device_keys(key_id TEXT PRIMARY KEY); INSERT INTO via_trusted_device_keys VALUES('untouched');
 INSERT INTO via_device_enrollment_commits VALUES('audit'); INSERT INTO via_device_enrollment_challenges VALUES('audit',0),('live',101);`);
 const tables=['via_device_enrollment_challenges','via_device_profile_reservations','via_device_confirmation_challenges'];
 for(const table of tables){const stmt=db.prepare(`INSERT INTO ${table} VALUES (?,?)`);for(let n=0;n<40;n++)stmt.run(String(n),100);}
 const sql=[];const adapter={prepare(q){sql.push(q);const s=db.prepare(q);return {async first(){return s.get()??null},bind(...args){return {async first(){return s.get(...args)??null},async run(){return {meta:{changes:Number(s.run(...args).changes)}}}}}}}};
 const env={VIA_IDENTITY_ENABLED:'true',VIA_DEVICE_MAINTENANCE_ENABLED:'true',VIA_IDENTITY_ORIGIN:'https://identity.invalid',MEL_PUBLIC_ORIGIN:'https://mel.invalid',VIA_IDENTITY_MAINTENANCE_DB:adapter,DB:{prepare(){throw Error('legacy accessed')}}};
 return {db,env,tables,sql};
}
test('bounded autonomous purge preserves active challenges, keys and committed audit',async t=>{const f=fixture(t),a=await runViaEnrollmentMaintenance(f.env,{now:100});assert.equal(a.status,'COMPLETE');assert.deepEqual(Object.values(a.changed),[32,32,32]);const b=await runViaEnrollmentMaintenance(f.env,{now:100});assert.deepEqual(Object.values(b.changed),[8,8,8]);const c=await runViaEnrollmentMaintenance(f.env,{now:100});assert.deepEqual(Object.values(c.changed),[0,0,0]);assert.deepEqual(f.db.prepare('SELECT challenge_id FROM via_device_enrollment_challenges ORDER BY challenge_id').all().map(r=>r.challenge_id),['audit','live']);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_device_enrollment_commits').get().n,1);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_trusted_device_keys').get().n,1);});
test('disabled, missing or legacy database and invalid clock do not access DB',async t=>{const f=fixture(t);for(const [e,now,expected] of [[{...f.env,VIA_DEVICE_MAINTENANCE_ENABLED:'false'},100,'DISABLED'],[{...f.env,VIA_IDENTITY_MAINTENANCE_DB:undefined},100,'UNCONFIGURED'],[{...f.env,DB:f.env.VIA_IDENTITY_MAINTENANCE_DB},100,'UNCONFIGURED'],[{...f.env,VIA_IDENTITY_ORIGIN:f.env.MEL_PUBLIC_ORIGIN},100,'UNCONFIGURED'],[f.env,-1,'INVALID_CLOCK']])assert.equal((await runViaEnrollmentMaintenance(e,{now})).status,expected);assert.equal(f.sql.length,0);});
test('missing audit table or index fails closed while independent tables progress',async t=>{const f=fixture(t);f.db.exec('DROP TABLE via_device_enrollment_commits; DROP INDEX via_profile_reservation_expiry_idx');const r=await runViaEnrollmentMaintenance(f.env,{now:100});assert.equal(r.status,'DEGRADED');assert.deepEqual(r.skipped,f.tables.slice(0,2));assert.equal(r.changed[f.tables[2]],32);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_device_enrollment_challenges').get().n,42);assert.equal(f.db.prepare('SELECT COUNT(*) n FROM via_device_profile_reservations').get().n,40);});
