import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readCompanionStatusFromD1} from '../src/devices/companion-mcp-d1-status.js';

const now=1_800_000_000_000;
const privateText='PRIVATE_PATH_OR_TOKEN: C:\\secret\\device?token=DO_NOT_OUTPUT';
const base={supervisor_heartbeat_at:now-1,engine_refresh_at:now-20,engine_refresh_status:'FAILED'};
function setup(t,rows){
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec('CREATE TABLE computer_devices(id TEXT PRIMARY KEY, name TEXT, halted INTEGER, platform TEXT, last_seen_at INTEGER, metadata TEXT, allowed_apps TEXT)');
  const ins=db.prepare('INSERT INTO computer_devices VALUES(?,?,?,?,?,?,?)');
  rows.forEach((r,i)=>ins.run(String(i).padStart(2,'0'),'PC',0,r.platform??'windows',r.last_seen_at??now-1,
    r.invalidJson?'not json':JSON.stringify({...base,...r.metadata}),'[]'));
  let selected;
  const env={DB:{prepare(sql){return {async all(){selected=db.prepare(sql).all();return {results:selected};}};}}};
  return {env,get selected(){return selected;}};
}
test('real SQLite categorizes only exception type, never returns raw refresh error',async t=>{
  const examples=[
    ['WebException: '+privateText,'network_or_http'],
    ['UnauthorizedAccessException: '+privateText,'access_denied'],
    ['IOException: '+privateText,'storage_or_io'],
    ['FileNotFoundException: '+privateText,'path_unavailable'],
    ['DirectoryNotFoundException: '+privateText,'path_unavailable'],
    ['CryptographicException: '+privateText,'cryptographic_failure'],
    ['SecurityException: '+privateText,'security_denied'],
    ['TimeoutException: '+privateText,'timeout'],
    ['Win32Exception: '+privateText,'native_operation'],
    ['InvalidOperationException: '+privateText,'operation_failure'],
    ['UnknownPrivateException: '+privateText,'unclassified'],
    ['webexception: '+privateText,'unclassified'],
    ['WebException', 'unclassified']
  ];
  const f=setup(t,examples.map(([engine_refresh_error])=>({metadata:{engine_refresh_error}})));
  const {devices}=await readCompanionStatusFromD1(f.env,now);
  assert.deepEqual(devices.map(x=>x.engine_refresh_error_category),examples.map(x=>x[1]));
  for(const rows of [devices,f.selected]){
    assert.doesNotMatch(JSON.stringify(rows),/PRIVATE_PATH_OR_TOKEN|DO_NOT_OUTPUT|secret|UnknownPrivateException/);
    assert.ok(rows.every(x=>!Object.hasOwn(x,'engine_refresh_error')));
  }
});
test('real SQLite restart category uses exact known codes and plain exception types',async t=>{
  const examples=[['ENGINE_RESTART_UNCONFIRMED','restart_unconfirmed'],['MOTEUR_NON_DEMARRE','restart_unconfirmed'],
    ['Win32Exception','native_operation'],['UnauthorizedAccessException','access_denied'],['Win32Exception: '+privateText,'unclassified']];
  const f=setup(t,examples.map(([engine_refresh_error])=>({metadata:{engine_refresh_status:'RESTART_FAILED',engine_refresh_error}})));
  const {devices}=await readCompanionStatusFromD1(f.env,now);
  assert.deepEqual(devices.map(x=>x.engine_refresh_error_category),examples.map(x=>x[1]));
  assert.doesNotMatch(JSON.stringify(f.selected),/PRIVATE_PATH_OR_TOKEN|DO_NOT_OUTPUT/);
});
test('real SQLite category requires a dated failed attempt with fresh Windows supervision',async t=>{
  const error='WebException: '+privateText;
  const rows=[
    {metadata:{engine_refresh_error:error}},
    {metadata:{engine_refresh_error:error,engine_refresh_at:now+1}},
    {metadata:{engine_refresh_error:error,engine_refresh_at:0}},
    {metadata:{engine_refresh_error:error,supervisor_heartbeat_at:now-35000}},
    {metadata:{engine_refresh_error:error,supervisor_heartbeat_at:now+1}},
    {metadata:{engine_refresh_error:error,association_archived_at:now-100}},
    {metadata:{engine_refresh_error:error,engine_refresh_status:'CURRENT'}},
    {metadata:{engine_refresh_error:error,engine_refresh_status:'CHECKING'}},
    {metadata:{engine_refresh_error:error},platform:'android'},
    {metadata:{engine_refresh_error:error},last_seen_at:now-35000},
    {metadata:{engine_refresh_error:{value:privateText}}},
    {metadata:{engine_refresh_error:null}},
    {invalidJson:true}
  ];
  const f=setup(t,rows);
  const {devices}=await readCompanionStatusFromD1(f.env,now);
  assert.equal(devices.filter(d=>Object.hasOwn(d,'engine_refresh_error_category')).length,1);
  assert.equal(devices.find(d=>Object.hasOwn(d,'engine_refresh_error_category')).engine_refresh_error_category,'network_or_http');
  assert.doesNotMatch(JSON.stringify({devices,selected:f.selected}),/PRIVATE_PATH_OR_TOKEN|DO_NOT_OUTPUT/);
});
test('a malformed D1 result cannot inject a category or expose its error tail',async()=>{
  const row={platform:'windows',last_seen_at:now-1,supervisor_seen:now-1,engine_refresh_at:now-20,
    engine_refresh_status:'FAILED',engine_refresh_error_category:privateText,engine_refresh_error:privateText};
  const {devices}=await readCompanionStatusFromD1({DB:{prepare:()=>({all:async()=>({results:[row]})})}},now);
  assert.equal(devices[0].engine_refresh_status,'FAILED');
  assert.equal(Object.hasOwn(devices[0],'engine_refresh_error_category'),false);
  assert.doesNotMatch(JSON.stringify(devices),/PRIVATE_PATH_OR_TOKEN|DO_NOT_OUTPUT/);
});

test('native VIA download failure codes preserve a bounded actionable diagnosis',async t=>{
  const examples=[
    ['ENGINE_DOWNLOAD_HTTP_404','distribution_unavailable'],
    ['ENGINE_DOWNLOAD_HTTP_403','network_or_http'],
    ['ENGINE_DOWNLOAD_HTTP_429','network_or_http'],
    ['ENGINE_DOWNLOAD_HTTP_503','network_or_http'],
    ['ENGINE_DOWNLOAD_HTTP_302','network_or_http'],
    ['ENGINE_DOWNLOAD_TRANSPORT_FAILED','network_or_http'],
    ['ENGINE_DOWNLOAD_HTTP_404'+privateText,'unclassified'],
    ['ENGINE_DOWNLOAD_HTTP_404: '+privateText,'unclassified'],
    ['ENGINE_DOWNLOAD_HTTP_4040','unclassified'],
    ['ENGINE_DOWNLOAD_HTTP_099','unclassified'],
    ['ENGINE_DOWNLOAD_HTTP_600','unclassified'],
    ['ENGINE_DOWNLOAD_HTTP_4x4','unclassified'],
    ['ENGINE_DOWNLOAD_TRANSPORT_FAILED: '+privateText,'unclassified'],
    ['engine_download_http_404','unclassified']
  ];
  const f=setup(t,examples.map(([engine_refresh_error])=>({metadata:{engine_refresh_error}})));
  const {devices}=await readCompanionStatusFromD1(f.env,now);
  assert.deepEqual(devices.map(x=>x.engine_refresh_error_category),examples.map(x=>x[1]));
  for(const rows of [devices,f.selected]){
    assert.doesNotMatch(JSON.stringify(rows),/PRIVATE_PATH_OR_TOKEN|DO_NOT_OUTPUT|ENGINE_DOWNLOAD_|secret/);
    assert.ok(rows.every(x=>!Object.hasOwn(x,'engine_refresh_error')));
  }
});
