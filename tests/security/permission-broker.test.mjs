import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from '../helpers/sqlite-d1.mjs';
import { maybeHandlePermissionBroker, assertPermissionGrant } from '../../src/security/permission-broker.js';

class Statement {
  constructor(db, sql) { this.db = db; this.sql = sql; this.args = []; }
  bind(...args) { this.args = args; return this; }
  async run() {
    const s = this.sql;
    if (s.startsWith('CREATE TABLE') || s.startsWith('CREATE INDEX')) return { success: true };
    if (s.includes('INSERT INTO permission_grants')) {
      // ACTIVE and NULL are SQL literals in the production INSERT, not bound values.
      const [id, owner, scope, resource, device, actor, created, expires, idem, hash] = this.args;
      if (this.db.grants.some(x => x.owner_id === owner && x.idempotency_key === idem)) {
        throw new Error('UNIQUE constraint failed');
      }
      this.db.grants.push({ grant_id:id, owner_id:owner, scope, resource, device_id:device, status:'ACTIVE', issued_by:actor, created_at:created, expires_at:expires, revoked_at:null, idempotency_key:idem, request_hash:hash });
      return { success:true, meta:{changes:1} };
    }
    if (s.includes('INSERT INTO permission_audit')) {
      if (s.includes('WHERE NOT EXISTS')) {
        const [id, owner, actor, grant, at, guardedGrant] = this.args;
        if (this.db.audit.some(x => x.grant_id === guardedGrant && x.action === 'GRANT_REVOKED'))
          return { success:true, meta:{changes:0} };
        this.db.audit.push({ event_id:id, owner_id:owner, actor_id:actor, grant_id:grant, action:'GRANT_REVOKED', event_at:at, details_json:'{}' });
        return { success:true, meta:{changes:1} };
      }
      // The atomic creation INSERT uses a SQL literal for the action.
      const args = s.includes("'GRANT_CREATED'") ? [...this.args.slice(0,4), 'GRANT_CREATED', ...this.args.slice(4)] : this.args;
      const [id, owner, actor, grant, action, at, details] = args;
      this.db.audit.push({ event_id:id, owner_id:owner, actor_id:actor, grant_id:grant, action, event_at:at, details_json:details });
      return { success:true, meta:{changes:1} };
    }
    if (s.includes("UPDATE permission_grants SET status='REVOKED'")) {
      const [at, id, owner] = this.args;
      const row = this.db.grants.find(x => x.grant_id === id && x.owner_id === owner && x.status === 'ACTIVE');
      if (row) { row.status='REVOKED'; row.revoked_at=at; }
      return { success:true, meta:{changes:row?1:0} };
    }
    return { success:true, meta:{changes:0} };
  }
  async first() {
    const s=this.sql, a=this.args;
    if (s.includes('idempotency_key=?')) return this.db.grants.find(x=>x.owner_id===a[0]&&x.idempotency_key===a[1]) || null;
    if (s.includes('WHERE grant_id=? AND owner_id=?')) return this.db.grants.find(x=>x.grant_id===a[0]&&x.owner_id===a[1]) || null;
    if (s.includes('WHERE grant_id=?')) return this.db.grants.find(x=>x.grant_id===a[0]) || null;
    if (s.includes("status='ACTIVE'")) {
      const [owner,scope,now,resource,device,grantId]=a;
      const exactPowerShell = s.includes("resource=? AND device_id=?");
      return this.db.grants.find(x=>x.owner_id===owner&&x.scope===scope&&x.status==='ACTIVE'&&x.expires_at>now&&
        (exactPowerShell ? x.resource===resource&&x.device_id===device : (x.resource===resource||x.resource==='*')&&(!x.device_id||x.device_id===device))&&
        (grantId===undefined||grantId===null||x.grant_id===grantId)) || null;
    }
    return null;
  }
  async all() {
    if (this.sql.includes('FROM permission_grants')) return { results:this.db.grants.filter(x=>x.owner_id===this.args[0]&&(this.args.length===1||x.grant_id===this.args[1])).sort((a,b)=>b.created_at-a.created_at).slice(0,200) };
    if (this.sql.includes('FROM permission_audit')) return { results:this.db.audit.filter(x=>x.owner_id===this.args[0]&&(this.args.length===1||x.grant_id===this.args[1])).sort((a,b)=>b.event_at-a.event_at).slice(0,200) };
    return { results:[] };
  }
}
class FakeD1 {
  constructor(){ this.grants=[]; this.audit=[]; }
  prepare(sql){ return new Statement(this,sql); }
  async batch(statements){ const out=[]; for(const statement of statements) out.push(await statement.run()); return out; }
}
function env() { return { DB:new FakeD1(), MELITURGOS_USER:'adrien', MELITURGOS_PASSWORD:'secret' }; }
function request(path, method='GET', body, extra={}) {
  const headers = new Headers({ authorization:'Basic '+btoa('adrien:secret'), ...extra });
  if (body !== undefined) headers.set('content-type','application/json');
  return new Request('https://mel.test'+path,{ method, headers, ...(body===undefined?{}:{body:JSON.stringify(body)}) });
}

test('permission broker denies unauthenticated owners before touching D1', async()=>{
  const e=env();
  const r=await maybeHandlePermissionBroker(new Request('https://mel.test/api/permissions/v1/grants'),e);
  assert.equal(r.status,401);
  assert.equal(e.DB.grants.length,0);
});


test('release-smoke credentials never authenticate Permission Broker owner routes',async()=>{
  const e=env();
  e.MELITURGOS_PASSWORD='';
  e.MEL_LAUNCH_BOOTSTRAP_TOKEN='x'.repeat(48);
  const response=await maybeHandlePermissionBroker(new Request('https://mel.test/api/permissions/v1/grants',{
    method:'POST',
    headers:{
      'x-mel-release-smoke':'1',
      'x-mel-launch-bootstrap':e.MEL_LAUNCH_BOOTSTRAP_TOKEN,
      'content-type':'application/json',
      'idempotency-key':'broker-release-smoke-must-not-authorize-0001'
    },
    body:JSON.stringify({scope:'companion:powershell',resource:'pc-01',device_id:'pc-01',ttl_seconds:3600})
  }),e);
  assert.notEqual(response.status,201);
  assert.equal(e.DB.grants.length,0);
  assert.equal(e.DB.audit.length,0);
});

test('permission resources are explicit and PowerShell grants remain exact-device only',async()=>{
  const e=env();
  const missingCreate=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',{
    scope:'companion:control',ttl_seconds:3600
  },{'idempotency-key':'broker-resource-required-0001'}),e);
  assert.equal(missingCreate.status,501);
  assert.equal((await missingCreate.json()).code,'PERMISSION_SCOPE_NOT_IMPLEMENTED');

  const missingAuthorize=await maybeHandlePermissionBroker(request('/api/permissions/v1/authorize','POST',{
    scope:'companion:control'
  }),e);
  assert.equal(missingAuthorize.status,501);
  assert.equal((await missingAuthorize.json()).code,'PERMISSION_SCOPE_NOT_IMPLEMENTED');

  const wildcardPowerShell=await maybeHandlePermissionBroker(request('/api/permissions/v1/authorize','POST',{
    scope:'companion:powershell',resource:'*',device_id:'pc-01'
  }),e);
  assert.equal(wildcardPowerShell.status,400);
  assert.equal((await wildcardPowerShell.json()).code,'POWERSHELL_GRANT_REQUIRES_EXACT_DEVICE');

  // Defend existing installations with a legacy wildcard row: the public
  // authorize route must not use it to authorize an exact PowerShell target.
  e.DB.grants.push({
    grant_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    owner_id:'adrien',scope:'companion:powershell',resource:'*',device_id:null,
    status:'ACTIVE',expires_at:Date.now()+60_000,created_at:Date.now()
  });
  const legacyWildcard=await maybeHandlePermissionBroker(request('/api/permissions/v1/authorize','POST',{
    scope:'companion:powershell',resource:'pc-01',device_id:'pc-01'
  }),e);
  assert.equal(legacyWildcard.status,403);
  assert.equal((await legacyWildcard.json()).authorized,false);
  assert.equal((await assertPermissionGrant(e,{owner:'adrien',scope:'companion:powershell',resource:'pc-01',deviceId:'pc-01'})).ok,false);
});

test('permission owner and actor are derived from authenticated credentials, never request JSON',async()=>{
  const e=env();
  const response=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',{
    owner:'danielle',actor:'danielle',scope:'companion:powershell',
    resource:'pc-01',device_id:'pc-01',ttl_seconds:3600
  },{'idempotency-key':'broker-owner-spoof-denied-0001'}),e);
  assert.equal(response.status,201);
  const grant=(await response.json()).grant;
  assert.equal(grant.owner,'adrien');
  assert.equal(grant.issued_by,'adrien');
  assert.equal(e.DB.audit[0].owner_id,'adrien');
  assert.equal(e.DB.audit[0].actor_id,'adrien');
});

test('grant, list, authorize and revoke form one working permission lifecycle',async()=>{
  const e=env();
  const create=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',{
    scope:'companion:powershell',resource:'pc-01',device_id:'pc-01',ttl_seconds:3600
  },{'idempotency-key':'broker-test-grant-0001'}),e);
  assert.equal(create.status,201);
  const created=await create.json();
  assert.equal(created.grant.status,'ACTIVE');
  assert.equal(created.grant.owner,'adrien');
  assert.equal(e.DB.audit[0].action,'GRANT_CREATED');

  const listed=await (await maybeHandlePermissionBroker(request('/api/permissions/v1/grants'),e)).json();
  assert.equal(listed.grants.length,1);

  const allowed=await maybeHandlePermissionBroker(request('/api/permissions/v1/authorize','POST',{
    scope:'companion:powershell',resource:'pc-01',device_id:'pc-01'
  }),e);
  assert.equal(allowed.status,200);
  assert.equal((await allowed.json()).authorized,true);
  assert.equal((await assertPermissionGrant(e,{owner:'adrien',scope:'companion:powershell',resource:'pc-01',deviceId:'pc-01'})).ok,true);

  const revoked=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants/'+created.grant.id+'/revoke','POST',{}),e);
  assert.equal(revoked.status,200);
  assert.equal((await revoked.json()).grant.status,'REVOKED');
  assert.equal(e.DB.audit.at(-1).action,'GRANT_REVOKED');

  const denied=await maybeHandlePermissionBroker(request('/api/permissions/v1/authorize','POST',{
    scope:'companion:powershell',resource:'pc-01',device_id:'pc-01'
  }),e);
  assert.equal(denied.status,403);
  assert.equal((await denied.json()).authorized,false);
});

test('concurrent revocations transition once and append one audit event',async()=>{
  const e=env();
  const created=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',{
    scope:'companion:powershell',resource:'pc-01',device_id:'pc-01',ttl_seconds:3600
  },{'idempotency-key':'broker-concurrent-revoke-create-0001'}),e);
  assert.equal(created.status,201);
  const grant=(await created.json()).grant;
  const revoke=()=>maybeHandlePermissionBroker(request('/api/permissions/v1/grants/'+grant.id+'/revoke','POST',{}),e);
  const [a,b]=await Promise.all([revoke(),revoke()]);
  assert.equal(a.status,200);
  assert.equal(b.status,200);
  const row=e.DB.grants.find(x=>x.grant_id===grant.id);
  assert.equal(row.status,'REVOKED');
  assert.equal(e.DB.audit.filter(x=>x.grant_id===grant.id&&x.action==='GRANT_REVOKED').length,1);
});

test('unimplemented scopes cannot be granted or authorized before consumer enforcement exists',async()=>{
  const e=env();
  const unsupported=['companion:status','companion:control','browser:control','mel:execute','via:execute','media:read','files:read','files:write'];
  for(const scope of unsupported){
    const create=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',{
      scope,resource:'pc-01',device_id:'pc-01',ttl_seconds:3600
    },{'idempotency-key':'unsupported-'+scope.replace(/[^a-z0-9]/gi,'-')+'-0001'}),e);
    assert.equal(create.status,501,scope+' must remain non-grantable until enforced');
    assert.equal((await create.json()).code,'PERMISSION_SCOPE_NOT_IMPLEMENTED');
    const authorize=await maybeHandlePermissionBroker(request('/api/permissions/v1/authorize','POST',{
      scope,resource:'pc-01',device_id:'pc-01'
    }),e);
    assert.equal(authorize.status,501,scope+' must not report authorized without enforcement');
    assert.equal((await authorize.json()).code,'PERMISSION_SCOPE_NOT_IMPLEMENTED');
    assert.equal((await assertPermissionGrant(e,{owner:'adrien',scope,resource:'pc-01',deviceId:'pc-01'})).ok,false);
  }
  assert.equal(e.DB.grants.length,0);
  assert.equal(e.DB.audit.length,0);
});

test('permission broker fails closed when D1 is unavailable',async()=>{
  const response=await maybeHandlePermissionBroker(
    request('/api/permissions/v1/grants','POST',{
      scope:'companion:powershell',resource:'pc-01',device_id:'pc-01',ttl_seconds:3600
    },{'idempotency-key':'broker-no-d1-fail-closed-0001'}),
    {MELITURGOS_USER:'adrien',MELITURGOS_PASSWORD:'secret'}
  );
  assert.equal(response.status,503);
  assert.equal((await response.json()).code,'PERMISSION_BROKER_DB_REQUIRED');
});

test('PowerShell grant TTL rejects values outside the 60-second to 30-day window',async()=>{
  const e=env();
  for(const ttl of [59,60*60*24*30+1]){
    const response=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',{
      scope:'companion:powershell',resource:'pc-01',device_id:'pc-01',ttl_seconds:ttl
    },{'idempotency-key':'broker-ttl-boundary-'+String(ttl).padStart(8,'0')}),e);
    assert.equal(response.status,400);
    assert.equal((await response.json()).code,'PERMISSION_TTL_OUT_OF_RANGE');
  }
  assert.equal(e.DB.grants.length,0);
  assert.equal(e.DB.audit.length,0);
});

test('grant creation rejects unknown scopes and invalid idempotency keys',async()=>{
  const e=env();
  const badScope=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',{
    scope:'*',resource:'*',ttl_seconds:3600
  },{'idempotency-key':'broker-test-invalid-scope'}),e);
  assert.equal(badScope.status,403);
  const badKey=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',{
    scope:'companion:powershell',resource:'*',ttl_seconds:3600
  },{'idempotency-key':'x'}),e);
  assert.equal(badKey.status,400);
  assert.equal(e.DB.grants.length,0);
});

test('Permission Center is served only to an authenticated owner',async()=>{
  const e=env();
  const response=await maybeHandlePermissionBroker(request('/permission-center'),e);
  assert.equal(response.status,200);
  assert.match(await response.text(),/Permission Center/);
});

test('PowerShell grant form requires an exact PC id and rejects wildcard client-side',async()=>{
  const e=env();
  const response=await maybeHandlePermissionBroker(request('/permission-center'),e);
  assert.equal(response.status,200);
  const html=await response.text();
  assert.match(html,/Identifiant exact du PC/);
  assert.match(html,/Même identifiant exact que le périmètre/);
  assert.match(html,/resource==='\*'\|\|resource!==device/);
  assert.doesNotMatch(html,/Périmètre \(identifiant ou \*\)/);
  assert.doesNotMatch(html,/Identifiant exact du PC ou \* explicite/);
});

test('PowerShell grants cannot be wildcarded or detached from their device',async()=>{
  const e=env();
  const wildcard=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',{
    scope:'companion:powershell',resource:'*',ttl_seconds:3600
  },{'idempotency-key':'broker-powershell-wildcard-0001'}),e);
  assert.equal(wildcard.status,400);
  assert.equal((await wildcard.json()).code,'POWERSHELL_GRANT_REQUIRES_EXACT_DEVICE');
  const mismatched=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',{
    scope:'companion:powershell',resource:'pc-01',device_id:'pc-02',ttl_seconds:3600
  },{'idempotency-key':'broker-powershell-device-0001'}),e);
  assert.equal(mismatched.status,400);
  assert.equal(e.DB.grants.length,0);
});

test('grants are bound to owner, scope, device and expiry; idempotency is safe',async()=>{
  const e=env();
  const key='broker-test-device-binding-0001';
  const createRequest=()=>request('/api/permissions/v1/grants','POST',{
    scope:'companion:powershell',resource:'pc-01',device_id:'pc-01',ttl_seconds:3600
  },{'idempotency-key':key});
  const first=await maybeHandlePermissionBroker(createRequest(),e);
  assert.equal(first.status,201);
  const grant=(await first.json()).grant;

  const replay=await maybeHandlePermissionBroker(createRequest(),e);
  assert.equal(replay.status,200);
  assert.equal((await replay.json()).replayed,true);
  assert.equal(e.DB.grants.length,1);

  // Reuse the key with a different, otherwise valid implemented request.
  // Unsupported scopes are rejected before idempotency lookup by design.
  const mismatch=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',{
    scope:'companion:powershell',resource:'pc-02',device_id:'pc-02',ttl_seconds:3600
  },{'idempotency-key':key}),e);
  assert.equal(mismatch.status,409);

  assert.equal((await assertPermissionGrant(e,{owner:'other-owner',scope:'companion:powershell',resource:'pc-01',deviceId:'pc-01'})).ok,false);
  assert.equal((await assertPermissionGrant(e,{owner:'adrien',scope:'companion:control',resource:'pc-01',deviceId:'pc-01'})).ok,false);
  assert.equal((await assertPermissionGrant(e,{owner:'adrien',scope:'companion:powershell',resource:'pc-02',deviceId:'pc-02'})).ok,false);
  assert.equal((await assertPermissionGrant(e,{owner:'adrien',scope:'companion:powershell',resource:'pc-01',deviceId:'pc-01'},grant.expires_at+1)).ok,false);
});


test('permission center renders a valid revoke button and exposes expired state', async()=>{
  const response=await maybeHandlePermissionBroker(request('/permission-center'),env());
  assert.equal(response.status,200);
  const html=await response.text();
  assert.match(html,/el\('button',\s*'danger',\s*'Révoquer'\)/);
  assert.ok(!html.includes("el('button danger'"));
  assert.ok(html.includes("g.effective_status"));
  assert.ok(html.includes("Échec du chargement : "));
});

test('async authorization database failure returns a controlled JSON error', async()=>{
  const e=env();
  const prepare=e.DB.prepare.bind(e.DB);
  e.DB.prepare=(sql)=>{
    const statement=prepare(sql);
    if(sql.includes("status='ACTIVE'")) statement.first=async()=>{throw Object.assign(new Error('test failure'),{code:'TEST_DB_FAILURE',status:503});};
    return statement;
  };
  const response=await maybeHandlePermissionBroker(request('/api/permissions/v1/authorize','POST',{
    scope:'companion:powershell',resource:'pc-01',device_id:'pc-01'
  }),e);
  assert.equal(response.status,500);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual(await response.json(),{ok:false,code:'PERMISSION_BROKER_FAILED'});
});


test('Broker preserves authenticated UTF-8 operator identity for Basic and Bearer', async()=>{
  const e=env();
  e.MELITURGOS_USER='André';
  const basic='Basic '+Buffer.from('André:secret','utf8').toString('base64');
  for (const authorization of [basic,'Bearer secret']) {
    const response=await maybeHandlePermissionBroker(request('/api/permissions/v1/health','GET',undefined,{authorization,'x-owner-id':'other'}),e);
    assert.equal(response.status,200);
    assert.equal((await response.json()).owner,'André');
  }
  const denied=await maybeHandlePermissionBroker(request('/api/permissions/v1/health','GET',undefined,{authorization:'Basic '+btoa('other:secret')}),e);
  assert.equal(denied.status,401);
});


test('configured owner namespaces isolate grants, audit, idempotency and revocation', async()=>{
  const a=env();
  const b={...a,MELITURGOS_USER:'second-owner',MELITURGOS_PASSWORD:'second-secret'};
  const auth={authorization:'Basic '+btoa('second-owner:second-secret')};
  const payload={scope:'companion:powershell',resource:'pc-01',device_id:'pc-01',ttl_seconds:3600};
  const key='broker-owner-isolation-0001';
  const first=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',payload,{'idempotency-key':key}),a);
  assert.equal(first.status,201);
  const grant=(await first.json()).grant;
  const list=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','GET',undefined,auth),b);
  assert.equal(list.status,200);
  assert.deepEqual((await list.json()).grants,[]);
  const audit=await maybeHandlePermissionBroker(request('/api/permissions/v1/audit','GET',undefined,auth),b);
  assert.equal(audit.status,200);
  assert.deepEqual((await audit.json()).events,[]);
  const denied=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants/'+grant.id+'/revoke','POST',{},auth),b);
  assert.equal(denied.status,404);
  assert.equal(a.DB.grants[0].status,'ACTIVE');
  const second=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',payload,{...auth,'idempotency-key':key}),b);
  assert.equal(second.status,201);
  const other=(await second.json()).grant;
  assert.notEqual(other.id,grant.id);
  assert.equal(other.owner,'second-owner');
});


test('Broker-only secondary principal cannot authenticate general operator routes', async()=>{
  const {permissionBrokerPrincipal,authorized}=await import('../../src/core/security.js');
  const e={...env(),MEL_PERMISSION_SECONDARY_USER:'second-owner',MEL_PERMISSION_SECONDARY_OWNER_ID:'owner-two',MEL_PERMISSION_SECONDARY_PASSWORD:'secondary-test-secret-0123456789abcdef'};
  const secondary=request('/api/permissions/v1/health','GET',undefined,{authorization:'Basic '+btoa('second-owner:'+e.MEL_PERMISSION_SECONDARY_PASSWORD),'x-owner-id':'adrien'});
  assert.deepEqual(permissionBrokerPrincipal(secondary,e),{actor:'second-owner',owner:'owner-two'});
  assert.equal(authorized(secondary,e),false);
  assert.equal(permissionBrokerPrincipal(secondary,{...e,MEL_PERMISSION_SECONDARY_OWNER_ID:'adrien'}),null);
  assert.equal(permissionBrokerPrincipal(secondary,{...e,MEL_PERMISSION_SECONDARY_USER:'adrien'}),null);
  assert.equal(permissionBrokerPrincipal(secondary,{...e,MEL_PERMISSION_SECONDARY_PASSWORD:'short'}),null);
  assert.equal(permissionBrokerPrincipal(request('/api/permissions/v1/health','GET',undefined,{authorization:'Bearer '+e.MEL_PERMISSION_SECONDARY_PASSWORD}),e),null);
  assert.deepEqual(permissionBrokerPrincipal(request('/api/permissions/v1/health'),e),{actor:'adrien',owner:'adrien'});
});


test('secondary principal fails closed for shared password and incomplete configuration', async()=>{
  const {permissionBrokerPrincipal}=await import('../../src/core/security.js');
  const secret='shared-test-secret-0123456789abcdef';
  const e={...env(),MELITURGOS_PASSWORD:secret,MEL_PERMISSION_SECONDARY_USER:'second-owner',MEL_PERMISSION_SECONDARY_OWNER_ID:'owner-two',MEL_PERMISSION_SECONDARY_PASSWORD:secret};
  const req=request('/api/permissions/v1/health','GET',undefined,{authorization:'Basic '+btoa('second-owner:'+secret)});
  assert.equal(permissionBrokerPrincipal(req,e),null);
  const distinct={...e,MEL_PERMISSION_SECONDARY_PASSWORD:secret+'-distinct'};
  const req2=request('/api/permissions/v1/health','GET',undefined,{authorization:'Basic '+btoa('second-owner:'+distinct.MEL_PERMISSION_SECONDARY_PASSWORD)});
  for(const key of ['MEL_PERMISSION_SECONDARY_USER','MEL_PERMISSION_SECONDARY_OWNER_ID','MEL_PERMISSION_SECONDARY_PASSWORD','MELITURGOS_PASSWORD']) {
    assert.equal(permissionBrokerPrincipal(req2,{...distinct,[key]:''}),null,key);
  }
  assert.equal(permissionBrokerPrincipal(req2,{...distinct,MEL_PERMISSION_SECONDARY_OWNER_ID:'owner-two '}),null);
});


test('secondary Broker device binding requires an exact configured device', async()=>{
  const {permissionBrokerDeviceAllowed}=await import('../../src/core/security.js');
  const e={...env(),MEL_PERMISSION_SECONDARY_USER:'second-owner',MEL_PERMISSION_SECONDARY_OWNER_ID:'owner-two',MEL_PERMISSION_SECONDARY_PASSWORD:'secondary-test-secret-0123456789abcdef',MEL_PERMISSION_SECONDARY_DEVICE_IDS:'pc-02,pc-03'};
  const p={actor:'second-owner',owner:'owner-two'};
  assert.equal(permissionBrokerDeviceAllowed(e,p,'pc-02'),true);
  assert.equal(permissionBrokerDeviceAllowed(e,p,'pc-03'),true);
  for(const id of ['pc-01','*','pc-02 ','PC-02','',null]) assert.equal(permissionBrokerDeviceAllowed(e,p,id),false);
  for(const ids of ['', '*','pc-02,','pc-02, pc-03',Array(65).fill('pc-02').join(',')]) assert.equal(permissionBrokerDeviceAllowed({...e,MEL_PERMISSION_SECONDARY_DEVICE_IDS:ids},p,'pc-02'),false);
  assert.equal(permissionBrokerDeviceAllowed(e,{actor:'intruder',owner:'owner-two'},'pc-02'),false);
  assert.equal(permissionBrokerDeviceAllowed(e,{actor:'second-owner',owner:'adrien'},'pc-02'),false);
  assert.equal(permissionBrokerDeviceAllowed(e,{actor:'adrien',owner:'adrien'},'pc-01'),true);
});


test('secondary Broker owner completes exact-device grant, authorization and revocation without crossing namespaces',async()=>{
  const e={...env(),MEL_PERMISSION_SECONDARY_USER:'second-owner',MEL_PERMISSION_SECONDARY_OWNER_ID:'owner-two',MEL_PERMISSION_SECONDARY_PASSWORD:'secondary-test-secret-0123456789abcdef',MEL_PERMISSION_SECONDARY_DEVICE_IDS:'pc-02'};
  const secondary={authorization:'Basic '+btoa('second-owner:'+e.MEL_PERMISSION_SECONDARY_PASSWORD),'x-owner-id':'adrien'};
  const payload={scope:'companion:powershell',resource:'pc-02',device_id:'pc-02',ttl_seconds:3600};
  const create=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',payload,{...secondary,'idempotency-key':'secondary-owner-device-grant-0001'}),e);
  assert.equal(create.status,201);
  const grant=(await create.json()).grant;
  assert.equal(grant.owner,'owner-two');
  assert.equal(e.DB.grants[0].issued_by,'second-owner');
  const authorized=await maybeHandlePermissionBroker(request('/api/permissions/v1/authorize','POST',payload,secondary),e);
  assert.equal(authorized.status,200);
  assert.equal((await authorized.json()).authorized,true);
  const primaryList=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants'),e);
  assert.deepEqual((await primaryList.json()).grants,[]);
  const denied=await maybeHandlePermissionBroker(request('/api/permissions/v1/authorize','POST',{scope:'companion:powershell',resource:'pc-01',device_id:'pc-01'},secondary),e);
  assert.equal(denied.status,403);
  assert.equal((await denied.json()).code,'PERMISSION_DEVICE_NOT_ALLOWED');
  const outside=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',{scope:'companion:powershell',resource:'pc-01',device_id:'pc-01',ttl_seconds:3600},{...secondary,'idempotency-key':'secondary-owner-device-denied-0001'}),e);
  assert.equal(outside.status,403);
  assert.equal(e.DB.grants.length,1);
  const primaryRevoke=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants/'+grant.id+'/revoke','POST',{}),e);
  assert.equal(primaryRevoke.status,404);
  const revoke=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants/'+grant.id+'/revoke','POST',{},secondary),e);
  assert.equal(revoke.status,200);
  const after=await maybeHandlePermissionBroker(request('/api/permissions/v1/authorize','POST',payload,secondary),e);
  assert.equal(after.status,403);
  assert.equal((await after.json()).authorized,false);
});

test('secondary Broker identity cannot create grants without configured device binding',async()=>{
  const e={...env(),MEL_PERMISSION_SECONDARY_USER:'second-owner',MEL_PERMISSION_SECONDARY_OWNER_ID:'owner-two',MEL_PERMISSION_SECONDARY_PASSWORD:'secondary-test-secret-0123456789abcdef'};
  const secondary={authorization:'Basic '+btoa('second-owner:'+e.MEL_PERMISSION_SECONDARY_PASSWORD)};
  const denied=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',{scope:'companion:powershell',resource:'pc-02',device_id:'pc-02',ttl_seconds:3600},{...secondary,'idempotency-key':'secondary-without-device-0001'}),e);
  assert.equal(denied.status,403);
  assert.equal(e.DB.grants.length,0);
});

test('Broker routes reject noncanonical device identifiers without normalization',async()=>{
  const e=env();
  const exact='p'.repeat(128);
  const payload={scope:'companion:powershell',resource:exact,device_id:exact,ttl_seconds:3600};
  const created=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',payload,{'idempotency-key':'canonical-device-grant-0001'}),e);
  assert.equal(created.status,201);
  for(const id of [' '+exact,exact+' ',exact+'x',exact+'\n',null,123]){
    for(const path of ['/api/permissions/v1/grants','/api/permissions/v1/authorize']){
      const response=await maybeHandlePermissionBroker(request(path,'POST',{...payload,device_id:id},{'idempotency-key':'canonical-device-invalid-0001'}),e);
      assert.equal(response.status,400, path+' '+JSON.stringify(id));
    }
  }
  assert.equal(e.DB.grants.length,1);
  const allowed=await maybeHandlePermissionBroker(request('/api/permissions/v1/authorize','POST',payload),e);
  assert.equal(allowed.status,200);
});

test('execution grant is denied when secondary device binding is removed',async()=>{
  const e={...env(),MEL_PERMISSION_SECONDARY_USER:'second-owner',MEL_PERMISSION_SECONDARY_OWNER_ID:'owner-two',MEL_PERMISSION_SECONDARY_PASSWORD:'secondary-test-secret-0123456789abcdef',MEL_PERMISSION_SECONDARY_DEVICE_IDS:'pc-02'};
  const authorization='Basic '+btoa('second-owner:'+e.MEL_PERMISSION_SECONDARY_PASSWORD);
  const payload={scope:'companion:powershell',resource:'pc-02',device_id:'pc-02',ttl_seconds:3600};
  const created=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',payload,{authorization,'idempotency-key':'secondary-removal-execution-0001'}),e);
  assert.equal(created.status,201);
  const grant=(await created.json()).grant;
  const context={owner:'owner-two',scope:payload.scope,resource:'pc-02',deviceId:'pc-02',grantId:grant.id};
  assert.equal((await assertPermissionGrant(e,context)).ok,true);
  for(const ids of ['', 'pc-03', '*']){
    assert.equal((await assertPermissionGrant({...e,MEL_PERMISSION_SECONDARY_DEVICE_IDS:ids},context)).ok,false,JSON.stringify(ids));
  }
  assert.equal((await assertPermissionGrant({...e,MEL_PERMISSION_SECONDARY_OWNER_ID:''},context)).ok,false);
  assert.equal((await assertPermissionGrant({...e,MEL_PERMISSION_SECONDARY_PASSWORD:''},context)).ok,false);
  assert.equal((await assertPermissionGrant({...e,MEL_PERMISSION_SECONDARY_PASSWORD:e.MELITURGOS_PASSWORD},context)).ok,false);
});

test('permission center displays authenticated owner and guards duplicate submission',async()=>{
  const response=await maybeHandlePermissionBroker(request('/permission-center'),env());
  assert.equal(response.status,200);
  const html=await response.text();
  assert.ok(html.includes('id="identity"'));
  assert.ok(html.includes('id="submitGrant" disabled'));
  assert.ok(html.includes("await call('/health')"));
  assert.ok(html.includes("textContent='Propriétaire connecté : '+owner"));
  assert.ok(html.includes('if(button.disabled||submitting||!viewedOwner)return;submitting=true;button.disabled=true'));
  assert.ok(html.includes('finally{submitting=false;button.disabled=!viewedOwner}'));
  assert.ok(html.includes('await requireOwner(owner)'));
  assert.ok(html.includes('await completeRequest(slot,key)'));
  const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.doesNotThrow(()=>new Function(script));
});

test('audit endpoint returns only the authenticated owner events and expiry blocks execution',async()=>{
  const e=env();
  const created=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',{
    scope:'companion:powershell',resource:'pc-01',device_id:'pc-01',ttl_seconds:60
  },{'idempotency-key':'audit-expiry-lifecycle-00000001'}),e);
  assert.equal(created.status,201);
  const grant=(await created.json()).grant;
  const audit=await maybeHandlePermissionBroker(request('/api/permissions/v1/audit','GET'),e);
  assert.equal(audit.status,200);
  const events=(await audit.json()).events;
  assert.ok(events.some(event=>event.action==='GRANT_CREATED'&&event.grant_id===grant.id));
  const expired=await assertPermissionGrant(e,{owner:'adrien',scope:'companion:powershell',resource:'pc-01',deviceId:'pc-01'},grant.expires_at+1);
  assert.equal(expired.ok,false);
});

test('MEL execution grants require an exact authorized device and are revoked immediately', async () => {
  const e=env();
  const payload={scope:'mel:execute',resource:'pc-01',device_id:'pc-01',ttl_seconds:3600};
  const grant={id:'22222222-2222-4222-8222-222222222222'};
  e.DB.grants.push({grant_id:grant.id,owner_id:'adrien',scope:payload.scope,resource:payload.resource,device_id:payload.device_id,status:'ACTIVE',expires_at:Date.now()+3600000});
  const context={owner:'adrien',scope:'mel:execute',resource:'pc-01',deviceId:'pc-01',grantId:grant.id};
  assert.equal((await assertPermissionGrant(e,context)).ok,true);
  assert.equal((await assertPermissionGrant(e,{...context,resource:'*'})).ok,false);
  assert.equal((await assertPermissionGrant(e,{...context,deviceId:'pc-02'})).ok,false);
  const wildcard=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',{...payload,resource:'*'},{'idempotency-key':'mel-execute-wildcard-denied-0001'}),e);
  assert.equal(wildcard.status,501);
  assert.equal((await wildcard.json()).code,'PERMISSION_SCOPE_NOT_IMPLEMENTED');
  const revoked=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants/'+grant.id+'/revoke','POST',{}),e);
  assert.equal(revoked.status,200);
  assert.equal((await assertPermissionGrant(e,context)).ok,false);
});

test('MEL execution scope rejects an unconfigured secondary device', async () => {
  const e={...env(),MEL_PERMISSION_SECONDARY_USER:'second-owner',MEL_PERMISSION_SECONDARY_OWNER_ID:'owner-two',MEL_PERMISSION_SECONDARY_PASSWORD:'secondary-test-secret-0123456789abcdef'};
  const authorization='Basic '+btoa('second-owner:'+e.MEL_PERMISSION_SECONDARY_PASSWORD);
  const denied=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',{scope:'mel:execute',resource:'pc-02',device_id:'pc-02',ttl_seconds:3600},{authorization,'idempotency-key':'mel-execute-secondary-denied-0001'}),e);
  assert.equal(denied.status,501);
  assert.equal((await denied.json()).code,'PERMISSION_SCOPE_NOT_IMPLEMENTED');
  assert.equal(e.DB.grants.length,0);
});

test('MEL execution grant issuance stays disabled until device ownership integration is qualified', async()=>{
  const e=env();
  const response=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',{scope:'mel:execute',resource:'PC-01',device_id:'PC-01',ttl_seconds:300},{'idempotency-key':'mel-execution-disabled-01'}),e);
  assert.equal(response.status,501);
  assert.equal((await response.json()).code,'PERMISSION_SCOPE_NOT_IMPLEMENTED');
  assert.equal(e.DB.grants.length,0);
  assert.equal(e.DB.audit.length,0);
});

test('asynchronous permission storage failures return a safe no-store error', async()=>{
  const payload={scope:'companion:powershell',resource:'pc-01',device_id:'pc-01',ttl_seconds:3600};
  for (const [route,body] of [
    ['/grants',payload],
    ['/authorize',payload],
    ['/grants/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/revoke',{}],
  ]) {
    const e=env();
    const prepare=e.DB.prepare.bind(e.DB);
    e.DB.prepare=sql=>{
      const stmt=prepare(sql);
      if(sql.startsWith('SELECT * FROM permission_grants')) {
        stmt.first=async()=>{ throw new Error('internal database diagnostic'); };
      }
      return stmt;
    };
    const response=await maybeHandlePermissionBroker(request('/api/permissions/v1'+route,'POST',body,{'idempotency-key':'broker-storage-failure-0001'}),e);
    assert.equal(response.status,500,route);
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.deepEqual(await response.json(),{ok:false,code:'PERMISSION_BROKER_FAILED'});
    assert.equal(e.DB.grants.length,0);
    assert.equal(e.DB.audit.length,0);
  }
});

test('expired grants are presented as expired without changing stored state or extending a replay',async()=>{
  const e=env();
  const body={scope:'companion:powershell',resource:'pc-01',device_id:'pc-01',ttl_seconds:3600};
  const make=()=>request('/api/permissions/v1/grants','POST',body,{'idempotency-key':'broker-expired-display-0001'});
  const first=await maybeHandlePermissionBroker(make(),e);
  assert.equal(first.status,201);
  assert.equal((await first.json()).grant.effective_status,'ACTIVE');
  const row=e.DB.grants[0];
  row.expires_at=Date.now()-1;
  const listed=await (await maybeHandlePermissionBroker(request('/api/permissions/v1/grants'),e)).json();
  assert.equal(listed.grants[0].status,'ACTIVE');
  assert.equal(listed.grants[0].effective_status,'EXPIRED');
  const replay=await (await maybeHandlePermissionBroker(make(),e)).json();
  assert.equal(replay.replayed,true);
  assert.equal(replay.grant.effective_status,'EXPIRED');
  assert.equal(replay.grant.expires_at,row.expires_at);
  assert.equal(e.DB.grants.length,1);
  assert.equal((await assertPermissionGrant(e,{owner:'adrien',scope:body.scope,resource:body.resource,deviceId:body.device_id})).ok,false);
  const revoked=await (await maybeHandlePermissionBroker(request('/api/permissions/v1/grants/'+row.grant_id+'/revoke','POST',{}),e)).json();
  assert.equal(revoked.grant.effective_status,'REVOKED');
});


test('Broker rejects cross-site mutations before touching storage', async()=>{
  const e=env();
  e.DB.prepare=()=>{throw new Error('D1 must not be touched');};
  const payload={scope:'companion:powershell',resource:'pc-01',device_id:'pc-01',ttl_seconds:3600};
  for(const headers of [{origin:'https://other.test'},{'sec-fetch-site':'cross-site'}]){
    for(const route of ['/grants','/authorize','/grants/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/revoke']){
      const response=await maybeHandlePermissionBroker(request('/api/permissions/v1'+route,'POST',payload,{...headers,'idempotency-key':'broker-cross-site-denied-0001'}),e);
      assert.equal(response.status,403);
      assert.equal((await response.json()).code,'CROSS_SITE_MUTATION_FORBIDDEN');
    }
  }
});

test('overlong idempotency keys cannot alias a valid request key',async()=>{
  const e=env();
  const payload={scope:'companion:powershell',resource:'pc-01',device_id:'pc-01',ttl_seconds:3600};
  const key='a'.repeat(128);
  const make=k=>request('/api/permissions/v1/grants','POST',payload,{'idempotency-key':k});
  assert.equal((await maybeHandlePermissionBroker(make(key),e)).status,201);
  const response=await maybeHandlePermissionBroker(make(key+'b'),e);
  assert.equal(response.status,400);
  assert.equal((await response.json()).code,'IDEMPOTENCY_KEY_REQUIRED');
  assert.equal(e.DB.grants.length,1);
});

test('browser reuses lost request, verifies D1 readback and separates owner changes',async()=>{
  const e=env();
  const response=await maybeHandlePermissionBroker(request('/permission-center'),e);
  const script=(await response.text()).match(/<script>([\s\S]*?)<\/script>/)[1];
  const nodes=new Map();
  const values={scope:'companion:powershell',resource:'pc-01',device:'pc-01',ttl:'3600'};
  function node(){return {handlers:{},addEventListener(type,fn){this.handlers[type]=fn;},replaceChildren(){},append(){}}}
  const document={createElement:node,getElementById(id){
    if(!nodes.has(id))nodes.set(id,{...node(),value:values[id],disabled:id==='submitGrant'});
    return nodes.get(id);
  }};
  const keys=[];
  let counter=0,lose=true,ownerChanged=false,switchDuringAudit=false;
  const uuid={randomUUID:()=>('fixture-request-key-'+String(++counter)),subtle:globalThis.crypto.subtle};
  const data=new Map();
  const storage={get length(){return data.size},key(i){return [...data.keys()][i]??null},getItem(k){return data.get(k)??null},setItem(k,v){data.set(k,v)},removeItem(k){data.delete(k)}};
  let tail=Promise.resolve();
  const nav={locks:{request(_name,_opts,fn){const work=tail.then(fn);tail=work.catch(()=>{});return work}}};
  const fetch=async(path,opts)=>{
    const method=opts.method||'GET';
    if(ownerChanged&&path.endsWith('/health'))return Response.json({ok:true,schema:'mel.permission-broker/v1',storage:'D1',owner:'other'});
    const result=await maybeHandlePermissionBroker(request(path,method,opts.body===undefined?undefined:JSON.parse(opts.body),opts.headers),e);
    if(switchDuringAudit&&path.endsWith('/audit'))ownerChanged=true;
    if(method==='POST'){
      keys.push(opts.headers['idempotency-key']);
      if(lose){lose=false;throw Error('response lost')}
    }
    return result;
  };
  const openPage=()=>new Function('document','fetch','crypto','localStorage','navigator',script+'\nreturn {refresh};')(document,fetch,uuid,storage,nav);
  let page=openPage();
  await page.refresh();
  const submit=()=>document.getElementById('grant').handlers.submit({preventDefault(){}});
  await submit();assert.equal(e.DB.grants.length,1);
  assert.equal(data.size,1);
  assert.ok([...data.keys()].every(k=>/^mel\.permission\.pending\.v1\.[a-f0-9]{64}$/.test(k)));
  assert.ok([...data.keys()].every(k=>!k.includes('adrien')&&!k.includes('pc-01')));
  page=openPage();await page.refresh();
  ownerChanged=true;await submit();assert.equal(keys.length,1);
  assert.equal(document.getElementById('submitGrant').disabled,true);
  assert.equal(document.getElementById('identity').textContent,'Identité non vérifiée');
  ownerChanged=false;await page.refresh();await submit();
  assert.equal(e.DB.grants.length,1);
  assert.match(document.getElementById('message').textContent,/Droit attribué/);
  await submit();
  assert.deepEqual(keys,['fixture-request-key-1','fixture-request-key-1','fixture-request-key-2']);
  assert.equal(e.DB.grants.length,2);
  assert.equal(data.size,0);
  switchDuringAudit=true;
  await assert.rejects(page.refresh(),/PERMISSION_OWNER_CHANGED/);
  assert.equal(document.getElementById('identity').textContent,'Identité non vérifiée');
  assert.equal(document.getElementById('grants').textContent,'Données indisponibles.');
  assert.equal(document.getElementById('audit').textContent,'Données indisponibles.');
  assert.equal(document.getElementById('submitGrant').disabled,true);
  switchDuringAudit=false;ownerChanged=false;await page.refresh();
  storage.setItem=()=>{throw Error('storage unavailable')};
  await submit();assert.equal(keys.length,3);assert.equal(e.DB.grants.length,2);
  assert.equal(document.getElementById('submitGrant').disabled,false);
});

test('expected owner header refuses a stale browser identity before mutation',async()=>{
  const e=env(),body={scope:'companion:powershell',resource:'pc-01',device_id:'pc-01',ttl_seconds:3600};
  const denied=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',body,{'idempotency-key':'stale-browser-owner-0001','x-mel-expected-permission-owner':'other'}),e);
  assert.equal(denied.status,409);
  assert.equal((await denied.json()).code,'PERMISSION_OWNER_CHANGED');
  assert.equal(e.DB.grants.length,0);
  assert.equal(e.DB.audit.length,0);
});

test('full Worker admits secondary credentials only to exact Broker routes', async()=>{
  const {default:app}=await import('../../src/index.js');
  const {classifyHttpAuthSurface}=await import('../../src/security/http-auth-policy.js');
  const e={...env(),MEL_PERMISSION_SECONDARY_USER:'second-owner',
    MEL_PERMISSION_SECONDARY_OWNER_ID:'owner-two',
    MEL_PERMISSION_SECONDARY_PASSWORD:'secondary-test-secret-0123456789abcdef',
    MEL_PERMISSION_SECONDARY_DEVICE_IDS:'pc-02'};
  const authorization='Basic '+btoa('second-owner:'+e.MEL_PERMISSION_SECONDARY_PASSWORD);
  const secondary={authorization};
  const get=path=>request(path,'GET',undefined,secondary);
  assert.equal(classifyHttpAuthSurface(get('/api/permissions/v1/health')).kind,'BROKER_OWNER_AUTH');
  const health=await app.fetch(get('/api/permissions/v1/health'),e,{});
  assert.equal(health.status,200);
  assert.equal((await health.json()).owner,'owner-two');
  const page=await app.fetch(get('/permission-center'),e,{});
  assert.equal(page.status,200);
  const body={scope:'companion:powershell',resource:'pc-02',device_id:'pc-02',ttl_seconds:3600};
  const creation=await app.fetch(request('/api/permissions/v1/grants','POST',body,
    {...secondary,'idempotency-key':'worker-secondary-grant-0001'}),e,{});
  assert.equal(creation.status,201);
  const grant=(await creation.json()).grant;
  assert.equal(grant.owner,'owner-two');
  const primaryList=await app.fetch(request('/api/permissions/v1/grants'),e,{});
  assert.deepEqual((await primaryList.json()).grants,[]);
  const revocation=await app.fetch(request('/api/permissions/v1/grants/'+grant.id+'/revoke','POST',{},secondary),e,{});
  assert.equal(revocation.status,200);
  assert.equal((await revocation.json()).grant.status,'REVOKED');
  for(const path of ['/api/permissions/v1/unknown','/api/permissions/v10/health','/api/memory/status','/api/gen2/readiness']){
    assert.equal(classifyHttpAuthSurface(get(path)).kind,'OWNER_AUTH');
    assert.equal((await app.fetch(get(path),e,{})).status,401,path);
  }
  assert.equal(classifyHttpAuthSurface(request('/api/permissions/v1/health','POST',{},secondary)).kind,'OWNER_AUTH');
  assert.equal((await app.fetch(new Request('https://mel.test/api/permissions/v1/health'),e,{})).status,401);
  assert.equal((await app.fetch(request('/api/permissions/v1/grants','POST',body,
    {...secondary,origin:'https://other.test','idempotency-key':'worker-secondary-csrf-0001'}),e,{})).status,403);
  assert.equal(e.DB.grants.length,1);
});


test('a configured secondary device is reserved against primary grants and existing execution',async()=>{
  const e=env();
  const payload={scope:'companion:powershell',resource:'pc-02',device_id:'pc-02',ttl_seconds:3600};
  const key='primary-before-device-reservation-01';
  const create=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',payload,{'idempotency-key':key}),e);
  assert.equal(create.status,201);
  const grant=(await create.json()).grant;
  const reserved={...e,MEL_PERMISSION_SECONDARY_USER:'second-owner',
    MEL_PERMISSION_SECONDARY_OWNER_ID:'owner-two',
    MEL_PERMISSION_SECONDARY_PASSWORD:'secondary-test-secret-0123456789abcdef',
    MEL_PERMISSION_SECONDARY_DEVICE_IDS:'pc-02'};
  const primaryContext={owner:'adrien',scope:payload.scope,resource:'pc-02',deviceId:'pc-02',grantId:grant.id};
  assert.equal((await assertPermissionGrant(e,primaryContext)).ok,true);
  assert.equal((await assertPermissionGrant(reserved,primaryContext)).ok,false);
  for(const [route,body] of [['/grants',payload],['/authorize',payload]]){
    const denied=await maybeHandlePermissionBroker(request('/api/permissions/v1'+route,'POST',body,{'idempotency-key':'primary-after-reservation-01'}),reserved);
    assert.equal(denied.status,403);
    assert.equal((await denied.json()).code,'PERMISSION_DEVICE_NOT_ALLOWED');
  }
  assert.equal(e.DB.grants.length,1);
  const {permissionBrokerDeviceAllowed}=await import('../../src/core/security.js');
  const primary={actor:'adrien',owner:'adrien'};
  const secondary={actor:'second-owner',owner:'owner-two'};
  assert.equal(permissionBrokerDeviceAllowed(reserved,primary,'pc-01'),true);
  assert.equal(permissionBrokerDeviceAllowed(reserved,secondary,'pc-02'),true);
  assert.equal(permissionBrokerDeviceAllowed(reserved,secondary,'pc-01'),false);
  assert.equal(permissionBrokerDeviceAllowed({...reserved,MEL_PERMISSION_SECONDARY_PASSWORD:''},primary,'pc-02'),false);
  for(const bad of ['*','pc-02,','pc-02, pc-03']){
    assert.equal(permissionBrokerDeviceAllowed({...reserved,MEL_PERMISSION_SECONDARY_DEVICE_IDS:bad},primary,'pc-01'),false);
    assert.equal(permissionBrokerDeviceAllowed({...reserved,MEL_PERMISSION_SECONDARY_DEVICE_IDS:bad},secondary,'pc-02'),false);
  }
  // Existing owners retain the ability to revoke their own historical grants.
  const revoked=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants/'+grant.id+'/revoke','POST',{}),reserved);
  assert.equal(revoked.status,200);
  assert.equal((await revoked.json()).grant.status,'REVOKED');
});

test('receipt readback survives inventory truncation and never crosses owner boundaries',async()=>{
  const e=env(),body={scope:'companion:powershell',resource:'pc-01',device_id:'pc-01',ttl_seconds:3600};
  const created=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',body,{'idempotency-key':'old-receipt-filter-test-0001'}),e);
  assert.equal(created.status,201);
  const grant=(await created.json()).grant;
  const revoke=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants/'+grant.id+'/revoke','POST',{}),e);
  assert.equal(revoke.status,200);
  const latest=e.DB.grants[0].created_at+10000;
  for(let i=0;i<201;i++){
    const id=crypto.randomUUID();
    e.DB.grants.push({...e.DB.grants[0],grant_id:id,created_at:latest+i});
    e.DB.audit.push({...e.DB.audit[0],event_id:crypto.randomUUID(),grant_id:id,event_at:latest+i});
  }
  const get=async(path,context=e)=>maybeHandlePermissionBroker(request('/api/permissions/v1/'+path),context);
  assert.equal((await (await get('grants')).json()).grants.some(g=>g.id===grant.id),false);
  assert.equal((await (await get('audit')).json()).events.some(g=>g.grant_id===grant.id),false);
  const query='?grant_id='+grant.id;
  const filtered=await (await get('grants'+query)).json();
  assert.equal(filtered.grants.length,1);
  assert.equal(filtered.grants[0].id,grant.id);
  assert.equal(filtered.grants[0].status,'REVOKED');
  const log=await (await get('audit'+query)).json();
  assert.deepEqual(log.events.map(x=>x.action).sort(),['GRANT_CREATED','GRANT_REVOKED']);
  const other={...e,MEL_PERMISSION_OWNER_ID:'other'};
  assert.deepEqual((await (await get('grants'+query,other)).json()).grants,[]);
  assert.deepEqual((await (await get('audit'+query,other)).json()).events,[]);
  for(const path of ['grants','audit']){
    assert.equal((await get(path+'?grant_id=invalid')).status,400);
    assert.equal((await get(path+query+'&grant_id='+grant.id)).status,400);
  }
});

test('permission center exposes device controls while MEL grant issuance is disabled',async()=>{
 const html=await (await maybeHandlePermissionBroker(request('/permission-center'),env())).text();
 assert.ok(html.includes('id="bindDevice"'));
 assert.ok(html.includes('id="bindSubmit" disabled'));
 assert.ok(html.includes('<option disabled>mel:execute'));
 assert.ok(html.includes("await call('/devices',opts)"));
 assert.ok(html.includes('confirm:true'));
});


test('device mutations reject a stale displayed owner before any D1 write',async()=>{
 const e=env();
 for(const path of ['/api/permissions/v1/devices','/api/permissions/v1/devices/pc-01/revoke']){
  const response=await maybeHandlePermissionBroker(request(path,'POST',{device_id:'pc-01',confirm:true},{'x-mel-expected-permission-owner':'other'}),e);
  assert.equal(response.status,409);
  assert.equal((await response.json()).code,'PERMISSION_OWNER_CHANGED');
 }
 assert.equal(e.DB.audit.length,0);
});


test('explicit until-revoked grants keep the exact device, durable audit and revocation fences',async()=>{
  const e=env();
  const input={scope:'companion:powershell',resource:'pc-01',device_id:'pc-01',until_revoked:true};
  const headers={'idempotency-key':'broker-permanent-exact-device-0001'};
  const create=body=>maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',body,headers),e);
  const res=await create(input);assert.equal(res.status,201);
  const {grant}=await res.json();assert.equal(grant.until_revoked,true);assert.equal(grant.expires_at,Number.MAX_SAFE_INTEGER);
  assert.equal(JSON.parse(e.DB.audit[0].details_json).until_revoked,true);
  const replay=await(await create(input)).json();assert.equal(replay.replayed,true);assert.equal(replay.grant.id,grant.id);
  assert.equal(e.DB.grants.length,1);assert.equal(e.DB.audit.length,1);
  const check={owner:'adrien',scope:input.scope,resource:input.resource,deviceId:input.device_id,grantId:grant.id};
  const later=Date.now()+365*24*3600000;
  assert.equal((await assertPermissionGrant(e,check,later)).ok,true);
  assert.equal((await assertPermissionGrant(e,{...check,resource:'pc-02',deviceId:'pc-02'},later)).ok,false);
  const listed=await(await maybeHandlePermissionBroker(request('/api/permissions/v1/grants'),e)).json();
  assert.equal(listed.grants[0].until_revoked,true);
  assert.equal((await create({...input,ttl_seconds:3600})).status,400);
  const {until_revoked,...temporary}=input;
  assert.equal((await create({...temporary,ttl_seconds:3600})).status,409);
  const revoked=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants/'+grant.id+'/revoke','POST',{}),e);
  assert.equal(revoked.status,200);assert.equal((await revoked.json()).grant.status,'REVOKED');
  assert.equal((await assertPermissionGrant(e,check,later)).ok,false);
  assert.equal(e.DB.audit.filter(x=>x.action==='GRANT_REVOKED').length,1);
  const old=await(await create(input)).json();assert.equal(old.grant.status,'REVOKED');assert.equal(e.DB.grants.length,1);
});

test('permanent grants require an explicit boolean and never arise from missing or zero duration',async()=>{
  const e=env();const base={scope:'companion:powershell',resource:'pc-01',device_id:'pc-01'};
  for(const [i,duration] of [{},{ttl_seconds:0},{until_revoked:false},{until_revoked:'true'},{until_revoked:true,ttl_seconds:null}].entries()){
    const r=await maybeHandlePermissionBroker(request('/api/permissions/v1/grants','POST',{...base,...duration},{'idempotency-key':'broker-invalid-duration-'+i}),e);
    assert.equal(r.status,400);
  }
  assert.equal(e.DB.grants.length,0);assert.equal(e.DB.audit.length,0);
});


// VIA native permission client contract. Kept in this mandatory suite so
// both Linux Contracts CI and Windows release contracts run these cases.
{
  // Request/receipt contract of VIA 6.0.13 Permission Center (private reviewed
  // native source e7e65a267c0d58c9b81f6d533f05931f07c4f20af2b694e1708bc0044d83d310).
  // Real Broker handler + disposable SQL. Never call production, run a command,
  // bind a real device, or claim a native UI or physical permission qualification.
  const owner = 'via-fixture-owner';
  const device = 'DESKTOP-VIA-TEST-01';
  const key = 'via-fixture-grant-request-0001';
  const grantBody = { scope: 'companion:powershell', resource: device, device_id: device, until_revoked: true };
  const auth = 'Basic ' + Buffer.from('via-fixture-user:only-a-test').toString('base64');

  async function fixture(t) {
    const DB = sqliteD1();
    t.after(() => DB.close());
    await DB.prepare('CREATE TABLE computer_devices(id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, halted INTEGER NOT NULL)').run();
    await DB.prepare('INSERT INTO computer_devices VALUES(?,?,?)').bind(device, 'fixture-not-a-credential', 0).run();
    const env = { DB, MELITURGOS_USER: 'via-fixture-user', MELITURGOS_PASSWORD: 'only-a-test', MEL_PERMISSION_OWNER_ID: owner };
    async function call(path, method = 'GET', body = null, headers = {}) {
      const response = await maybeHandlePermissionBroker(new Request('https://via-fixture.invalid/api/permissions/v1' + path, {
        method,
        headers: { authorization: auth, 'x-mel-expected-permission-owner': encodeURIComponent(owner),
          ...(body !== null ? { 'content-type': 'application/json' } : {}), ...headers },
        ...(body !== null ? { body: JSON.stringify(body) } : {}),
      }), env);
      assert.ok(response instanceof Response);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return { status: response.status, data: await response.json() };
    }
    return { call, DB, env };
  }

  test('VIA native inventory, explicit binding and permanent-grant receipt lifecycle', async t => {
    const { call } = await fixture(t);
    const identity = await call('/health', 'GET');
    assert.equal(identity.status, 200);
    assert.deepEqual(identity.data, { ok: true, schema: 'mel.permission-broker/v1', storage: 'D1', owner });
    assert.deepEqual((await call('/grants')).data, { ok: true, schema: 'mel.permission-broker.grants/v1', grants: [] });
    assert.deepEqual((await call('/audit')).data, { ok: true, events: [] });
    assert.deepEqual((await call('/devices')).data, { ok: true, can_enroll: true, devices: [] });

    const bound = await call('/devices', 'POST', { device_id: device, confirm: true });
    assert.equal(bound.status, 201);
    assert.deepEqual(bound.data, { ok: true, device_id: device });
    const active = (await call('/devices')).data.devices;
    assert.equal(active.length, 1);
    assert.equal(active[0].device_id, device);
    assert.equal(active[0].status, 'ACTIVE');
    assert.equal(active[0].revoked_at, null);
    assert.equal(Object.hasOwn(active[0], 'token_hash'), false);

    const created = await call('/grants', 'POST', grantBody, { 'idempotency-key': key });
    assert.equal(created.status, 201);
    assert.equal(created.data.ok, true);
    assert.equal(created.data.replayed, false);
    const g = created.data.grant;
    assert.match(g.id, /^[A-Za-z0-9-]{36}$/);
    assert.equal(g.owner, owner);
    assert.equal(g.scope, grantBody.scope);
    assert.equal(g.resource, device);
    assert.equal(g.device_id, device);
    assert.equal(g.status, 'ACTIVE');
    assert.equal(g.until_revoked, true);
    assert.equal(g.expires_at, Number.MAX_SAFE_INTEGER);
    assert.ok(Number.isSafeInteger(g.created_at));
    const query = '?grant_id=' + encodeURIComponent(g.id);
    const list = await call('/grants' + query);
    assert.equal(list.status, 200);
    assert.equal(list.data.schema, 'mel.permission-broker.grants/v1');
    assert.deepEqual(list.data.grants, [g]);
    const audit = (await call('/audit' + query)).data.events;
    assert.equal(audit.length, 1);
    assert.equal(audit[0].grant_id, g.id);
    assert.equal(audit[0].action, 'GRANT_CREATED');
    assert.equal(audit[0].at, g.created_at);
    assert.equal(audit[0].actor, g.issued_by);
    assert.equal(audit[0].details.scope, g.scope);
    assert.equal(audit[0].details.resource, g.resource);
    assert.equal(audit[0].details.device_id, g.device_id);
    assert.equal(audit[0].details.expires_at, g.expires_at);
    assert.equal(audit[0].details.until_revoked, true);

    const replay = await call('/grants', 'POST', grantBody, { 'idempotency-key': key });
    assert.equal(replay.status, 200);
    assert.equal(replay.data.replayed, true);
    assert.deepEqual(replay.data.grant, g);
    assert.equal((await call('/audit' + query)).data.events.length, 1);

    const revoked = await call('/grants/' + encodeURIComponent(g.id) + '/revoke', 'POST', {});
    assert.equal(revoked.status, 200);
    assert.equal(revoked.data.grant.status, 'REVOKED');
    assert.equal(revoked.data.grant.id, g.id);
    assert.ok(Number.isSafeInteger(revoked.data.grant.revoked_at));
    assert.deepEqual((await call('/grants' + query)).data.grants, [revoked.data.grant]);
    const revokedAudit = (await call('/audit' + query)).data.events;
    assert.equal(revokedAudit.filter(e => e.action === 'GRANT_REVOKED' && e.at === revoked.data.grant.revoked_at).length, 1);
    assert.equal((await call('/grants/' + encodeURIComponent(g.id) + '/revoke', 'POST', {})).status, 200);
    assert.equal((await call('/audit' + query)).data.events.filter(e => e.action === 'GRANT_REVOKED').length, 1);

    const detached = await call('/devices/' + encodeURIComponent(device) + '/revoke', 'POST', {});
    assert.equal(detached.status, 200);
    assert.deepEqual(detached.data, { ok: true, device_id: device, revoked: true });
    const devices = (await call('/devices')).data.devices;
    assert.equal(devices.length, 1);
    assert.equal(devices[0].device_id, device);
    assert.equal(devices[0].status, 'REVOKED');
    assert.ok(Number.isSafeInteger(devices[0].revoked_at));
  });

  test('VIA expected-owner guard is enforced before privileged reads and writes', async t => {
    const { call } = await fixture(t);
    const wrong = { 'x-mel-expected-permission-owner': 'other-owner' };
    for (const [path, method, body] of [
      ['/grants', 'GET', null], ['/audit', 'GET', null], ['/devices', 'GET', null],
      ['/devices', 'POST', { device_id: device, confirm: true }],
      ['/grants', 'POST', grantBody],
    ]) {
      const r = await call(path, method, body, { ...wrong, 'idempotency-key': key });
      assert.equal(r.status, 409);
      assert.equal(r.data.code, 'PERMISSION_OWNER_CHANGED');
    }
    assert.deepEqual((await call('/grants')).data.grants, []);
    assert.deepEqual((await call('/devices')).data.devices, []);
    assert.deepEqual((await call('/audit')).data.events, []);
  });

  test('VIA cannot bind without confirmation or obtain a wildcard PowerShell grant', async t => {
    const { call } = await fixture(t);
    assert.equal((await call('/devices', 'POST', { device_id: device })).status, 400);
    const wildcard = await call('/grants', 'POST', { ...grantBody, resource: '*' }, { 'idempotency-key': key });
    assert.equal(wildcard.status, 400);
    assert.equal(wildcard.data.code, 'POWERSHELL_GRANT_REQUIRES_EXACT_DEVICE');
    const absentKey = await call('/grants', 'POST', grantBody);
    assert.equal(absentKey.status, 400);
    assert.equal(absentKey.data.code, 'IDEMPOTENCY_KEY_REQUIRED');
    assert.deepEqual((await call('/grants')).data.grants, []);
    assert.deepEqual((await call('/audit')).data.events, []);
  });

  test('VIA retries cannot change the approved request under the same idempotency key', async t => {
    const { call } = await fixture(t);
    const created = await call('/grants', 'POST', grantBody, { 'idempotency-key': key });
    assert.equal(created.status, 201);
    const conflict = await call('/grants', 'POST', { scope: grantBody.scope, resource: device, device_id: device, ttl_seconds: 3600 }, { 'idempotency-key': key });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.data.code, 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_REQUEST');
    assert.deepEqual((await call('/grants')).data.grants, [created.data.grant]);
    assert.equal((await call('/audit')).data.events.length, 1);
  });

  test('VIA refuses unauthenticated and cross-site rights changes', async t => {
    const { call } = await fixture(t);
    assert.equal((await call('/health', 'GET', null, { authorization: '' })).status, 401);
    assert.equal((await call('/grants', 'POST', grantBody, { authorization: '', 'idempotency-key': key })).status, 401);
    const cross = await call('/devices', 'POST', { device_id: device, confirm: true }, { origin: 'https://other.invalid' });
    assert.equal(cross.status, 403);
    assert.equal(cross.data.code, 'CROSS_SITE_MUTATION_FORBIDDEN');
    assert.deepEqual((await call('/grants')).data.grants, []);
    assert.deepEqual((await call('/devices')).data.devices, []);
    assert.deepEqual((await call('/audit')).data.events, []);
  });

  test('VIA can revoke an exact device with a URI-escaped colon, without admitting other escapes', async t => {
    const { call, DB } = await fixture(t);
    const target = 'fixture:pc';
    const other = 'fixture:other';
    for (const id of [target, other]) {
      await DB.prepare('INSERT INTO computer_devices VALUES(?,?,?)').bind(id, 'test-hash', 0).run();
      assert.equal((await call('/devices', 'POST', { device_id: id, confirm: true })).status, 201);
    }
    for (const bad of ['fixture%253Apc', 'fixture%2Fpc', 'fixture%20pc', 'fixture%00pc']) {
      assert.equal((await call('/devices/' + bad + '/revoke', 'POST', {})).status, 404);
    }
    assert.ok((await call('/devices')).data.devices.every(row => row.status === 'ACTIVE'));
    const path = '/devices/' + encodeURIComponent(target) + '/revoke';
    assert.equal((await call(path, 'POST', {}, { 'x-mel-expected-permission-owner': 'other' })).status, 409);
    assert.deepEqual(await call(path, 'POST', {}), { status: 200, data: { ok: true, device_id: target, revoked: true } });
    assert.equal((await call('/devices/fixture%3apc/revoke', 'POST', {})).status, 200);
    assert.equal((await call('/devices/fixture:pc/revoke', 'POST', {})).status, 200);
    const rows = (await call('/devices')).data.devices;
    assert.equal(rows.find(row => row.device_id === target).status, 'REVOKED');
    assert.equal(rows.find(row => row.device_id === other).status, 'ACTIVE');
    assert.equal((await call('/audit')).data.events.filter(e => e.action === 'DEVICE_UNBOUND').length, 1);
  });

}
