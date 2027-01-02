import assert from 'node:assert/strict';
import test from 'node:test';

import {
  D1OpenLoopStore,
  MemoryOpenLoopStore,
  OpenLoopService,
  openLoopId,
} from '../../src/conversations/open-loop-service.js';
import { sqliteD1 } from '../helpers/sqlite-d1.mjs';

test('openLoopId requires and links conversation + task', () => {
  assert.equal(openLoopId({ conversationId: 'conv-1', taskId: 'task-9' }), 'conv-1::task-9');
  assert.throws(() => openLoopId({ conversationId: 'conv-1' }), /taskId required/);
  assert.throws(() => openLoopId({ taskId: 'task-9' }), /conversationId required/);
});

test('capture is idempotent for the same source event and preserves the link', async () => {
  let now = 1000;
  const store = new MemoryOpenLoopStore();
  const service = new OpenLoopService(store, { now: () => now, id: () => 'lease-1' });

  const first = await service.capture({
    conversationId: 'conv-a',
    taskId: 'task-a',
    owner: 'adrien',
    sourceEventId: 'event-1',
    nextAction: 'continue roadmap',
    checkpoint: { step: 3 },
  });

  now = 2000;
  const duplicate = await service.capture({
    conversationId: 'conv-a',
    taskId: 'task-a',
    owner: 'adrien',
    sourceEventId: 'event-1',
    nextAction: 'must not replace',
  });

  assert.equal(first.id, 'conv-a::task-a');
  assert.equal(duplicate.updatedAt, 1000);
  assert.equal(duplicate.nextAction, 'continue roadmap');
  assert.deepEqual(duplicate.checkpoint, { step: 3 });
});

test('events move an open loop between waiting, resumable and completed', async () => {
  let now = 1000;
  const store = new MemoryOpenLoopStore();
  const service = new OpenLoopService(store, { now: () => now, id: () => 'lease-2' });

  await service.capture({ conversationId: 'conv-b', taskId: 'task-b', status: 'open' });

  now = 2000;
  const waiting = await service.recordEvent({
    conversationId: 'conv-b',
    taskId: 'task-b',
    type: 'work.waiting',
    payload: { eventId: 'event-w', resumeAt: 5000, nextAction: 'wait for dependency' },
  });
  assert.equal(waiting.status, 'waiting');
  assert.equal(waiting.resumeAt, 5000);

  now = 3000;
  const resumable = await service.recordEvent({
    conversationId: 'conv-b',
    taskId: 'task-b',
    type: 'checkpoint.ready',
    payload: { eventId: 'event-r', resumeAt: 3000, checkpoint: { ready: true } },
  });
  assert.equal(resumable.status, 'resumable');
  assert.deepEqual(resumable.checkpoint, { ready: true });

  now = 4000;
  const completed = await service.recordEvent({
    conversationId: 'conv-b',
    taskId: 'task-b',
    type: 'work.completed',
    payload: { eventId: 'event-done' },
  });
  assert.equal(completed.status, 'completed');
  assert.equal(completed.completedAt, 4000);
  assert.deepEqual(await store.listDue({ now: 10_000 }), []);
});

test('resumeDue respects due time and priority, leases once, and persists completion', async () => {
  let now = 10_000;
  let lease = 0;
  const store = new MemoryOpenLoopStore();
  const service = new OpenLoopService(store, {
    now: () => now,
    id: () => `lease-${++lease}`,
  });

  await service.capture({ conversationId: 'conv-c', taskId: 'low', priority: 1, resumeAt: 5000 });
  await service.capture({ conversationId: 'conv-c', taskId: 'high', priority: 9, resumeAt: 9000 });
  await service.capture({ conversationId: 'conv-c', taskId: 'future', priority: 99, resumeAt: 20_000 });

  const executionOrder = [];
  const outcomes = await service.resumeDue({
    execute: async (loop) => {
      executionOrder.push(loop.taskId);
      return loop.taskId === 'high'
        ? { completed: true, metadata: { proof: 'ok' } }
        : { status: 'resumable', resumeAt: 15_000, nextAction: 'second pass' };
    },
  });

  assert.deepEqual(executionOrder, ['high', 'low']);
  assert.equal(outcomes.length, 2);
  assert.equal((await store.get('conv-c::high')).status, 'completed');
  assert.equal((await store.get('conv-c::high')).metadata.proof, 'ok');
  assert.equal((await store.get('conv-c::low')).status, 'resumable');
  assert.equal((await store.get('conv-c::low')).resumeAt, 15_000);
  assert.equal((await store.get('conv-c::future')).status, 'open');
});

test('resumeDue records failures and schedules a safe retry without losing checkpoint', async () => {
  const now = 50_000;
  const store = new MemoryOpenLoopStore();
  const service = new OpenLoopService(store, { now: () => now, id: () => 'lease-failure' });

  await service.capture({
    conversationId: 'conv-d',
    taskId: 'task-d',
    checkpoint: { cursor: 42 },
    resumeAt: 0,
  });

  const outcomes = await service.resumeDue({
    retryDelayMs: 30_000,
    execute: async () => { throw new Error('temporary provider outage'); },
  });

  assert.equal(outcomes[0].ok, false);
  const saved = await store.get('conv-d::task-d');
  assert.equal(saved.status, 'failed');
  assert.equal(saved.resumeAt, 80_000);
  assert.deepEqual(saved.checkpoint, { cursor: 42 });
  assert.equal(saved.metadata.lastError, 'temporary provider outage');
  assert.equal(saved.leaseToken, null);
});


for (const kind of ['memory', 'd1']) {
  test(`expired ${kind} resume leases recover and a stale success cannot overwrite a newer worker`, async () => {
    const DB = kind === 'd1' ? sqliteD1() : null;
    const store = kind === 'd1' ? new D1OpenLoopStore(DB) : new MemoryOpenLoopStore();
    let now = 1000;
    let seq = 0;
    const service = new OpenLoopService(store, { now: () => now, id: () => `lease-${++seq}` });
    let entered;
    const firstEntered = new Promise(resolve => { entered = resolve; });
    let unblock;
    const oldBlocked = new Promise(resolve => { unblock = resolve; });
    try {
      await service.capture({
        conversationId: 'conv', taskId: 'task', status: 'resumable',
        resumeAt: 0, metadata: { version: 'before' },
      });
      const first = service.resumeDue({
        leaseMs: 1000,
        execute: async () => {
          entered();
          await oldBlocked;
          return { completed: true, metadata: { version: 'stale' } };
        },
      });
      await firstEntered;
      now = 1500;
      const busy = await service.resumeDue({
        leaseMs: 1000,
        execute: async () => { throw Error('LIVE_LEASE_WAS_STOLEN'); },
      });
      assert.equal(busy.length, 0, 'an unexpired claim cannot be stolen');

      now = 2001;
      const recovered = await service.resumeDue({
        leaseMs: 1000,
        execute: async () => ({ completed: true, metadata: { version: 'new-worker' } }),
      });
      assert.equal(recovered.length, 1, 'expired resuming row must become runnable');
      assert.equal(recovered[0].ok, true);
      assert.equal(recovered[0].loop.metadata.version, 'new-worker');

      unblock();
      const stale = await first;
      assert.equal(stale.length, 1);
      assert.equal(stale[0].ok, false);
      assert.equal(stale[0].deferred, true);
      assert.equal(stale[0].error, 'OPEN_LOOP_CLAIM_SUPERSEDED');

      const final = await store.get('conv::task');
      assert.equal(final.status, 'completed');
      assert.equal(final.metadata.version, 'new-worker');
      assert.equal(final.leaseToken, null);
    } finally {
      unblock?.();
      DB?.close();
    }
  });

  test(`expired ${kind} failed worker cannot reset successor checkpoint`, async () => {
    const DB = kind === 'd1' ? sqliteD1() : null;
    const store = kind === 'd1' ? new D1OpenLoopStore(DB) : new MemoryOpenLoopStore();
    let now = 4000;
    let seq = 0;
    const service = new OpenLoopService(store, { now: () => now, id: () => `lease-${++seq}` });
    let entered;
    const started = new Promise(resolve => { entered = resolve; });
    let unblock;
    const blocked = new Promise(resolve => { unblock = resolve; });
    try {
      await service.capture({ conversationId: 'conv', taskId: 'retry', status: 'resumable', resumeAt: 0 });
      const first = service.resumeDue({
        leaseMs: 1000, execute: async () => { entered(); await blocked; throw Error('stale failure'); },
      });
      await started;
      now = 5001;
      const next = await service.resumeDue({
        leaseMs: 1000,
        execute: async () => ({
          status: 'resumable', resumeAt: 9000,
          checkpoint: { cursor: 2 }, metadata: { version: 'newer' },
        }),
      });
      assert.equal(next[0].ok, true);
      unblock();
      const stale = await first;
      assert.equal(stale[0].deferred, true);
      const saved = await store.get('conv::retry');
      assert.equal(saved.status, 'resumable');
      assert.equal(saved.resumeAt, 9000);
      assert.deepEqual(saved.checkpoint, { cursor: 2 });
      assert.equal(saved.metadata.version, 'newer');
      assert.equal(saved.metadata.lastError, undefined);
    } finally {
      unblock?.();
      DB?.close();
    }
  });
}

for (const kind of ['memory','d1']) {
  test(`expired ${kind} claim cannot commit even without a replacement worker`, async () => {
    const DB=kind==='d1'?sqliteD1():null;
    const store=DB?new D1OpenLoopStore(DB):new MemoryOpenLoopStore();
    let now=1000, seq=0;
    const service=new OpenLoopService(store,{now:()=>now,id:()=>`lease-${++seq}`});
    try {
      await service.capture({conversationId:'expiry',taskId:'task',resumeAt:0,checkpoint:{cursor:1}});
      const first=await service.resumeDue({leaseMs:1000,execute:async()=>{
        now=2000;
        return {completed:true,checkpoint:{cursor:99}};
      }});
      assert.equal(first[0].ok,false);
      assert.equal(first[0].deferred,true);
      assert.deepEqual((await store.get('expiry::task')).checkpoint,{cursor:1});
      now=2001;
      const next=await service.resumeDue({leaseMs:1000,execute:async()=>({completed:true,checkpoint:{cursor:2}})});
      assert.equal(next[0].ok,true);
      assert.equal(next[0].loop.completedAt,2001);
      assert.deepEqual(next[0].loop.checkpoint,{cursor:2});
    } finally {DB?.close();}
  });
  test(`${kind} batch gives each mission a fresh lease and uses settlement time`, async()=>{
    const DB=kind==='d1'?sqliteD1():null;
    const store=DB?new D1OpenLoopStore(DB):new MemoryOpenLoopStore();
    let now=1000,seq=0;
    const service=new OpenLoopService(store,{now:()=>now,id:()=>`lease-${++seq}`});
    try {
      await service.capture({conversationId:'batch',taskId:'first',priority:2,resumeAt:0});
      await service.capture({conversationId:'batch',taskId:'second',priority:1,resumeAt:0});
      const outcomes=await service.resumeDue({leaseMs:1000,retryDelayMs:1000,execute:async loop=>{
        if(loop.taskId==='first'){assert.equal(loop.leaseUntil,2000);now=1900;return {completed:true};}
        assert.equal(loop.leaseUntil,2900);
        now=2500;
        throw Error('temporary outage');
      }});
      assert.equal(outcomes[0].loop.completedAt,1900);
      assert.equal(outcomes[1].loop.resumeAt,3500);
      assert.equal(outcomes[1].loop.updatedAt,2500);
    } finally {DB?.close();}
  });
}

function claimHeartbeatTestScheduler() {
  let seq=0;
  const pending=new Map();
  return {
    schedule(fn){const id=++seq;pending.set(id,fn);return id;},
    cancel(id){pending.delete(id);},
    async tick(){const all=[...pending];pending.clear();for(const [,fn] of all)await fn();},
    get size(){return pending.size;},
  };
}

for(const kind of ['memory','d1']){
  test(`${kind} active scheduler heartbeat extends claim beyond original expiry without duplicate execution`,async()=>{
    const DB=kind==='d1'?sqliteD1():null;
    const store=DB?new D1OpenLoopStore(DB):new MemoryOpenLoopStore();
    const otherStore=DB?new D1OpenLoopStore(DB):store;
    let now=1000, entered, unblock, active, calls=0;
    const started=new Promise(resolve=>entered=resolve);
    const hold=new Promise(resolve=>unblock=resolve);
    const timers=claimHeartbeatTestScheduler();
    const service=new OpenLoopService(store,{now:()=>now,id:()=> 'first',schedule:timers.schedule,cancel:timers.cancel});
    const other=new OpenLoopService(otherStore,{now:()=>now,id:()=> 'second',schedule:timers.schedule,cancel:timers.cancel});
    try{
      await service.capture({conversationId:'heartbeat',taskId:'long',owner:'owner',resumeAt:0});
      active=service.resumeDue({owner:'owner',leaseMs:1000,execute:async()=>{
        calls++;entered();await hold;return {completed:true,checkpoint:{step:1}};
      }});
      await started;
      now=1500;await timers.tick();
      now=2001;
      const competitor=await other.resumeDue({owner:'owner',leaseMs:1000,execute:async()=>{
        calls++;return {completed:true,checkpoint:{step:999}};
      }});
      assert.equal(competitor.length,0);
      unblock();
      assert.equal((await active)[0].ok,true);
      assert.equal((await store.get('heartbeat::long')).checkpoint.step,1);
      assert.equal(calls,1);
      assert.equal(timers.size,0);
    }finally{unblock();await active?.catch(()=>{});DB?.close();}
  });

  test(`${kind} scheduler heartbeat cannot renew expired or superseded claims`,async()=>{
    const DB=kind==='d1'?sqliteD1():null;
    const store=DB?new D1OpenLoopStore(DB):new MemoryOpenLoopStore();
    const service=new OpenLoopService(store,{now:()=>1000});
    try{
      const loop=await service.capture({conversationId:'heartbeat',taskId:'crash',resumeAt:0});
      await store.claim(loop.id,{token:'old',now:1000,leaseMs:1000});
      assert.equal(await store.renewClaim(loop.id,{token:'old',now:2000,leaseMs:1000}),false);
      await store.claim(loop.id,{token:'new',now:2001,leaseMs:1000});
      assert.equal(await store.renewClaim(loop.id,{token:'old',now:2100,leaseMs:1000}),false);
      assert.equal(await store.renewClaim(loop.id,{token:'new',now:2100,leaseMs:1000}),true);
      assert.equal((await store.get(loop.id)).leaseUntil,3100);
    }finally{DB?.close();}
  });
}

test('scheduler heartbeat renewal outage preserves checkpoint and defers the result',async()=>{
  let now=1000,entered,unblock,active;
  const store=new MemoryOpenLoopStore(),timers=claimHeartbeatTestScheduler();
  const service=new OpenLoopService(store,{now:()=>now,id:()=> 'first',schedule:timers.schedule,cancel:timers.cancel});
  const started=new Promise(resolve=>entered=resolve);
  const hold=new Promise(resolve=>unblock=resolve);
  try{
    await service.capture({conversationId:'outage',taskId:'task',checkpoint:{step:1},resumeAt:0});
    active=service.resumeDue({leaseMs:1000,execute:async()=>{
      entered();await hold;return {completed:true,checkpoint:{step:2}};
    }});
    await started;
    store.renewClaim=async()=>{throw Error('D1 unavailable');};
    now=1300;await timers.tick();
    unblock();
    const result=await active;
    assert.equal(result[0].ok,false);
    assert.equal(result[0].deferred,true);
    assert.deepEqual((await store.get('outage::task')).checkpoint,{step:1});
    assert.equal(timers.size,0);
  }finally{unblock();await active?.catch(()=>{});}
});

for (const kind of ['memory', 'd1']) {
  test(`${kind} capture and events reject conflicting owners without disclosing or overwriting existing mission`, async () => {
    const DB = kind === 'd1' ? sqliteD1() : null;
    const store = DB ? new D1OpenLoopStore(DB) : new MemoryOpenLoopStore();
    const service = new OpenLoopService(store, { now: () => 1000 });
    const input = { conversationId: 'owner-scope', taskId: 'mission', owner: 'owner-a',
      sourceEventId: 'event-1', checkpoint: { step: 1 } };
    try {
      const first = await service.capture(input);
      for (const owner of ['owner-b', '']) {
        await assert.rejects(service.capture({ ...input, owner }), { code: 'OPEN_LOOP_IDENTITY_MISMATCH' });
        await assert.rejects(service.capture({ ...input, owner, sourceEventId: 'event-2',
          checkpoint: { step: 999 } }), { code: 'OPEN_LOOP_IDENTITY_MISMATCH' });
        await assert.rejects(service.recordEvent({ id: first.id, owner, type: 'work.completed',
          payload: { eventId: 'event-1' } }), { code: 'OPEN_LOOP_IDENTITY_MISMATCH' });
        await assert.rejects(store.upsert({ ...first, owner }), { code: 'OPEN_LOOP_IDENTITY_MISMATCH' });
      }
      assert.deepEqual(await store.get(first.id), first);
      const event = await service.recordEvent({ id: first.id, owner: input.owner, type: 'checkpoint.ready',
        payload: { eventId: 'event-2', checkpoint: { step: 2 } } });
      assert.equal(event.status, 'resumable');
      assert.deepEqual(event.checkpoint, { step: 2 });
    } finally { DB?.close(); }
  });

  test(`${kind} identity collisions cannot replace a different conversation-task pair`, async () => {
    const DB = kind === 'd1' ? sqliteD1() : null;
    const store = DB ? new D1OpenLoopStore(DB) : new MemoryOpenLoopStore();
    const service = new OpenLoopService(store, { now: () => 1000 });
    try {
      const first = await service.capture({ owner: 'owner-a', conversationId: 'a::b', taskId: 'c',
        sourceEventId: 'same', checkpoint: { step: 1 } });
      const second = await service.capture({ owner: 'owner-a', conversationId: 'a', taskId: 'b::c',
        sourceEventId: 'same' });
      assert.notEqual(first.id, second.id);
      await assert.rejects(service.capture({ id:first.id, owner:'owner-a', conversationId:'a', taskId:'b::c' }),
        { code: 'OPEN_LOOP_IDENTITY_MISMATCH' });
      await assert.rejects(store.upsert({ ...first, taskId: 'different' }), { code: 'OPEN_LOOP_IDENTITY_MISMATCH' });
      assert.deepEqual(await store.get(first.id), first);
    } finally { DB?.close(); }
  });
}

test('concurrent D1 captures cannot transfer ownership after both observe an empty registry', async () => {
  const DB = sqliteD1();
  const firstStore = new D1OpenLoopStore(DB), secondStore = new D1OpenLoopStore(DB);
  let reads = 0, release;
  const barrier = new Promise(resolve => { release = resolve; });
  for (const store of [firstStore, secondStore]) {
    const original = store.get.bind(store);
    store.get = async id => {
      const row = await original(id);
      if (reads < 2) {
        if (++reads === 2) release();
        await barrier;
      }
      return row;
    };
  }
  try {
    const input = { conversationId: 'race', taskId: 'mission', sourceEventId: 'event' };
    const results = await Promise.allSettled([
      new OpenLoopService(firstStore).capture({ ...input, owner: 'owner-a', checkpoint: { owner: 'a' } }),
      new OpenLoopService(secondStore).capture({ ...input, owner: 'owner-b', checkpoint: { owner: 'b' } }),
    ]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    const rejected = results.find(r => r.status === 'rejected');
    assert.equal(rejected.reason.code, 'OPEN_LOOP_IDENTITY_MISMATCH');
    const winner = results.find(r => r.status === 'fulfilled').value;
    assert.deepEqual(await firstStore.get(winner.id), winner);
  } finally { DB.close(); }
});

for (const kind of ['memory', 'd1']) {
  test(`${kind} ordinary updates cannot clear a claimed mission`, async () => {
    const DB = kind === 'd1' ? sqliteD1() : null;
    const store = DB ? new D1OpenLoopStore(DB) : new MemoryOpenLoopStore();
    const otherStore = DB ? new D1OpenLoopStore(DB) : store;
    const service = new OpenLoopService(store, { now: () => 1000 });
    const other = new OpenLoopService(otherStore, { now: () => 1100 });
    const input = { owner: 'owner-a', conversationId: 'claim-fence', taskId: 'mission',
      sourceEventId: 'event-a', checkpoint: { step: 1 } };
    try {
      const initial = await service.capture(input);
      const claimed = await store.claim(initial.id, { token: 'claim', now: 1000, leaseMs: 1000 });
      assert.equal((await other.capture(input)).leaseToken, 'claim');
      await assert.rejects(other.capture({ ...input, sourceEventId: 'event-b', checkpoint: { step: 99 } }),
        { code: 'OPEN_LOOP_CLAIM_ACTIVE' });
      await assert.rejects(other.recordEvent({ id: initial.id, owner: input.owner, type: 'work.completed',
        payload: { eventId: 'event-c' } }), { code: 'OPEN_LOOP_CLAIM_ACTIVE' });
      await assert.rejects(otherStore.upsert({ ...initial, checkpoint: { step: 99 } }),
        { code: 'OPEN_LOOP_CLAIM_ACTIVE' });
      assert.deepEqual(await store.get(initial.id), claimed);
      assert.equal(await otherStore.claim(initial.id, { token: 'second', now: 1100, leaseMs: 1000 }), null);
      const done = await store.commitClaim({ ...claimed, status: 'completed', checkpoint: { step: 2 } },
        'claim', { now: 1200 });
      assert.equal(done.status, 'completed');
      assert.deepEqual(done.checkpoint, { step: 2 });
    } finally { DB?.close(); }
  });

  test(`${kind} expired claims can only be recovered through the claim protocol`, async () => {
    const DB = kind === 'd1' ? sqliteD1() : null;
    const store = DB ? new D1OpenLoopStore(DB) : new MemoryOpenLoopStore();
    const service = new OpenLoopService(store, { now: () => 1000 });
    const other = new OpenLoopService(store, { now: () => 2001 });
    const input = { owner: 'owner-a', conversationId: 'claim-expiry-fence', taskId: 'mission',
      sourceEventId: 'event-a', checkpoint: { step: 1 } };
    try {
      const initial = await service.capture(input);
      await store.claim(initial.id, { token: 'old', now: 1000, leaseMs: 1000 });
      await assert.rejects(other.capture({ ...input, sourceEventId: 'next' }), { code: 'OPEN_LOOP_CLAIM_ACTIVE' });
      const next = await store.claim(initial.id, { token: 'new', now: 2001, leaseMs: 1000 });
      assert.equal(next.leaseToken, 'new');
      assert.equal(await store.commitClaim({ ...initial, status: 'completed' }, 'old', { now: 2002 }), null);
    } finally { DB?.close(); }
  });
}

test('D1 stale capture read cannot clear a concurrently acquired claim', async () => {
  const DB = sqliteD1();
  const firstStore = new D1OpenLoopStore(DB);
  const secondStore = new D1OpenLoopStore(DB);
  const service = new OpenLoopService(firstStore, { now: () => 1000 });
  const input = { owner: 'owner-a', conversationId: 'claim-race', taskId: 'mission',
    sourceEventId: 'event-a', checkpoint: { step: 1 } };
  try {
    const initial = await service.capture(input);
    const original = secondStore.get.bind(secondStore);
    let armed = true;
    secondStore.get = async id => {
      const row = await original(id);
      if (armed) {
        armed = false;
        await firstStore.claim(id, { token: 'race', now: 1100, leaseMs: 1000 });
      }
      return row;
    };
    const other = new OpenLoopService(secondStore, { now: () => 1100 });
    await assert.rejects(other.capture({ ...input, sourceEventId: 'stale' }), { code: 'OPEN_LOOP_CLAIM_ACTIVE' });
    const saved = await firstStore.get(initial.id);
    assert.equal(saved.leaseToken, 'race');
    assert.deepEqual(saved.checkpoint, { step: 1 });
  } finally { DB.close(); }
});

for (const kind of ['memory', 'd1']) {
  test(`${kind} stale same-millisecond snapshot cannot overwrite a newer checkpoint`, async () => {
    const DB = kind === 'd1' ? sqliteD1() : null;
    const store = DB ? new D1OpenLoopStore(DB) : new MemoryOpenLoopStore();
    const other = DB ? new D1OpenLoopStore(DB) : store;
    const service = new OpenLoopService(store, { now: () => 1000 });
    try {
      const first = await service.capture({ owner: 'owner-a', conversationId: 'snapshot', taskId: 'mission',
        checkpoint: { step: 1 }, sourceEventId: 'event-1' });
      const stale = await other.get(first.id);
      const newer = await service.capture({ owner: first.owner, conversationId: first.conversationId,
        taskId: first.taskId, checkpoint: { step: 2 }, sourceEventId: 'event-2' });
      assert.equal(newer.updatedAt, stale.updatedAt);
      await assert.rejects(other.upsert({ ...stale, checkpoint: { step: 0 } }, { expected: stale }),
        { code: 'OPEN_LOOP_WRITE_CONFLICT' });
      await assert.rejects(other.upsert({ ...newer, checkpoint: { step: 99 } }),
        { code: 'OPEN_LOOP_WRITE_CONFLICT' });
      assert.deepEqual(await store.get(first.id), newer);
    } finally { DB?.close(); }
  });

  test(`${kind} ordinary stale snapshot cannot overwrite completed claim`, async () => {
    const DB = kind === 'd1' ? sqliteD1() : null;
    const store = DB ? new D1OpenLoopStore(DB) : new MemoryOpenLoopStore();
    const service = new OpenLoopService(store, { now: () => 1000 });
    try {
      const first = await service.capture({ conversationId: 'snapshot-completion', taskId: 'mission',
        checkpoint: { step: 1 }, resumeAt: 0 });
      const claim = await store.claim(first.id, { token: 'worker', now: 1000, leaseMs: 1000 });
      const done = await store.commitClaim({ ...claim, status: 'completed', checkpoint: { step: 2 },
        leaseToken: null, leaseUntil: null }, 'worker', { now: 1100 });
      await assert.rejects(store.upsert({ ...first, checkpoint: { step: 0 } }, { expected: first }),
        { code: 'OPEN_LOOP_WRITE_CONFLICT' });
      assert.deepEqual(await store.get(first.id), done);
    } finally { DB?.close(); }
  });
}

test('D1 concurrent same-owner event and capture preserve the winning snapshot', async () => {
  const DB = sqliteD1();
  const first = new D1OpenLoopStore(DB), second = new D1OpenLoopStore(DB);
  try {
    const service = new OpenLoopService(first, { now: () => 1000 });
    const input = { owner: 'owner-a', conversationId: 'snapshot-race', taskId: 'mission',
      sourceEventId: 'initial', checkpoint: { step: 1 } };
    const original = await service.capture(input);
    const get = second.get.bind(second);
    let armed = true;
    second.get = async id => {
      const previous = await get(id);
      if (armed) {
        armed = false;
        await service.recordEvent({ id, owner: input.owner, type: 'checkpoint.ready',
          payload: { eventId: 'winner', checkpoint: { step: 2 }, metadata: { proof: true } } });
      }
      return previous;
    };
    await assert.rejects(new OpenLoopService(second, { now: () => 1000 }).capture({
      ...input, sourceEventId: 'loser', checkpoint: { step: 0 },
    }), { code: 'OPEN_LOOP_WRITE_CONFLICT' });
    const saved = await first.get(original.id);
    assert.deepEqual(saved.checkpoint, { step: 2 });
    assert.equal(saved.metadata.proof, true);
    assert.equal(saved.sourceEventId, 'winner');
  } finally { DB.close(); }
});
