import test from 'node:test';
import assert from 'node:assert/strict';
import { acquireD1WorkRunLease, renewD1WorkRunLease, releaseD1WorkRunLease, startD1WorkRunHeartbeat, WORK_RUN_LEASE_TTL_MS } from '../src/work/d1-work-run-lease.js';

function fakeD1() {
  const leases = new Map();
  return {
    leases,
    paused: false,
    prepare(sql) {
      const db = this;
      const statement = String(sql).trim().replace(/\s+/g, ' ').toUpperCase();
      const run = async (params = []) => {
        if (statement.startsWith('CREATE TABLE')) return { meta: { changes: 0 } };
        if (statement.startsWith('INSERT INTO WORK_DAG_RUN_LEASES')) {
          const [id, token, until, _maintenanceFenceId, now] = params;
          const old = leases.get(id);
          if (old && old.until > now) return { meta: { changes: 0 } };
          leases.set(id, { token, until });
          return { meta: { changes: 1 } };
        }
        if (statement.startsWith('UPDATE WORK_DAG_RUN_LEASES')) {
          const [until,id,token,now] = params;
          const old = leases.get(id);
          if (!old || old.token !== token || old.until <= now || db.paused) return {meta:{changes:0}};
          old.until = Math.max(old.until,until);
          return {meta:{changes:1}};
        }
        if (statement.startsWith('DELETE FROM WORK_DAG_RUN_LEASES')) {
          const [id, token] = params;
          if (leases.get(id)?.token !== token) return { meta: { changes: 0 } };
          leases.delete(id);
          return { meta: { changes: 1 } };
        }
        throw Error('Unexpected SQL: ' + statement);
      };
      return {
        run: () => run(),
        bind: (...params) => ({ run: () => run(params) }),
      };
    },
  };
}

test('one D1 work-run lease wins when manual and cron resume race', async () => {
  const db = fakeD1();
  const [a, b] = await Promise.all([
    acquireD1WorkRunLease(db, 'job-1', { now: 1000, ttlMs: 5000, token: 'manual' }),
    acquireD1WorkRunLease(db, 'job-1', { now: 1000, ttlMs: 5000, token: 'cron' }),
  ]);
  assert.equal([a,b].filter(Boolean).length,1);
  assert.equal(db.leases.size,1);
  assert.equal(db.leases.get('job-1').token, a?.token || b?.token);
  assert.equal(await releaseD1WorkRunLease(db, a || b), true);
  assert.equal(db.leases.size,0);
});

test('a crashed runner expires, but its late release cannot unlock the new worker', async () => {
  const db = fakeD1();
  const stale = await acquireD1WorkRunLease(db, 'job-2', {now:1000,ttlMs:5000,token:'old'});
  assert.ok(stale);
  assert.equal(await acquireD1WorkRunLease(db, 'job-2', {now:5999,ttlMs:5000,token:'early'}),null);
  const newLease = await acquireD1WorkRunLease(db, 'job-2', {now:6000,ttlMs:5000,token:'new'});
  assert.equal(newLease.token,'new');
  assert.equal(await releaseD1WorkRunLease(db,stale),false);
  assert.equal(db.leases.get('job-2').token,'new');
  assert.equal(await releaseD1WorkRunLease(db,newLease),true);
});

test('different jobs use independent atomic leases', async () => {
  const db=fakeD1();
  const a=await acquireD1WorkRunLease(db,'a',{now:20,ttlMs:1000,token:'a-token'});
  const b=await acquireD1WorkRunLease(db,'b',{now:20,ttlMs:1000,token:'b-token'});
  assert.ok(a);
  assert.ok(b);
  assert.equal(db.leases.size,2);
});

test('lease acquisition fails closed on invalid TTL or unverifiable database write', async () => {
  const db=fakeD1();
  await assert.rejects(acquireD1WorkRunLease(db,'job',{now:0,ttlMs:WORK_RUN_LEASE_TTL_MS+1,token:'x'}),{code:'WORK_DAG_LEASE_TIME_INVALID'});
  await assert.rejects(acquireD1WorkRunLease(db,'job',{now:0,ttlMs:0,token:'x'}),{code:'WORK_DAG_LEASE_TIME_INVALID'});
  const unverified={prepare:()=>({run:async()=>({}),bind:()=>({run:async()=>({})})})};
  await assert.rejects(acquireD1WorkRunLease(unverified,'job',{now:0,ttlMs:1000,token:'x'}),{code:'WORK_DAG_LEASE_WRITE_UNVERIFIED'});
});

test('heartbeat extends live ownership without shortening it on delayed renewals', async () => {
  const db=fakeD1();
  const lease=await acquireD1WorkRunLease(db,'heartbeat',{now:1000,ttlMs:5000,token:'live'});
  assert.equal(await renewD1WorkRunLease(db,lease,{now:5000,ttlMs:5000}),true);
  assert.equal(db.leases.get('heartbeat').until,10000);
  assert.equal(await renewD1WorkRunLease(db,lease,{now:4000,ttlMs:5000}),true);
  assert.equal(db.leases.get('heartbeat').until,10000);
  assert.equal(await acquireD1WorkRunLease(db,'heartbeat',{now:6000,ttlMs:5000,token:'other'}),null);
});

test('heartbeat cannot revive expired or replaced ownership', async () => {
  const db=fakeD1();
  const old=await acquireD1WorkRunLease(db,'expired',{now:1000,ttlMs:1000,token:'old'});
  assert.equal(await renewD1WorkRunLease(db,old,{now:2000,ttlMs:1000}),false);
  const next=await acquireD1WorkRunLease(db,'expired',{now:2000,ttlMs:1000,token:'next'});
  assert.equal(await renewD1WorkRunLease(db,old,{now:2100,ttlMs:1000}),false);
  assert.equal(db.leases.get('expired').token,next.token);
  assert.equal(db.leases.get('expired').until,3000);
});

test('heartbeat respects maintenance and rejects unverified writes', async () => {
  const db=fakeD1();
  const lease=await acquireD1WorkRunLease(db,'paused',{now:1000,ttlMs:5000,token:'live'});
  db.paused=true;
  assert.equal(await renewD1WorkRunLease(db,lease,{now:2000,ttlMs:5000}),false);
  assert.equal(db.leases.get('paused').until,6000);
  await assert.rejects(renewD1WorkRunLease(db,lease,{now:2000,ttlMs:0}),{code:'WORK_DAG_LEASE_TIME_INVALID'});
  const unverified={prepare:()=>({bind:()=>({run:async()=>({})})})};
  await assert.rejects(renewD1WorkRunLease(unverified,lease,{now:2000,ttlMs:5000}),{code:'WORK_DAG_LEASE_RENEW_UNVERIFIED'});
});

test('heartbeat lifecycle renews, stops on lost ownership, and cancels pending timer', async () => {
  const db=fakeD1();
  let now=1000;
  let callback=null;
  const lease=await acquireD1WorkRunLease(db,'supervised',{now,token:'live'});
  const heartbeat=startD1WorkRunHeartbeat(db,lease,{
    clock:()=>now,intervalMs:1000,
    schedule:fn=>{assert.equal(callback,null);callback=fn;return 1;},
    cancel:()=>{callback=null;},
  });
  async function fire() { const fn=callback;callback=null;await fn(); }
  now=2000;
  await fire();
  assert.equal(db.leases.get('supervised').until,now+WORK_RUN_LEASE_TTL_MS);
  heartbeat.assertActive();
  db.paused=true;
  now=3000;
  await fire();
  assert.throws(()=>heartbeat.assertActive(),{code:'WORK_DAG_LEASE_LOST'});
  assert.equal(callback,null);
  await heartbeat.stop();
  db.paused=false;
  const second=await acquireD1WorkRunLease(db,'another',{now,token:'second'});
  const stopped=startD1WorkRunHeartbeat(db,second,{
    clock:()=>now,intervalMs:1000,schedule:fn=>{callback=fn;return 2;},cancel:()=>{callback=null;},
  });
  await stopped.stop();
  assert.equal(callback,null);
  assert.throws(()=>stopped.assertActive(),{code:'WORK_DAG_LEASE_LOST'});
});
