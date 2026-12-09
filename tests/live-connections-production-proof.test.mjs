import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const workflowUrl=new URL('../.github/workflows/live-connections-production-proof.yml',import.meta.url);

test('live connection proof accepts a healthy Pipedream Google Calendar fallback without masking Tasks',async()=>{
  const source=await readFile(workflowUrl,'utf8');
  assert.match(source,/GOOGLE_CALENDAR_OK=0/);
  assert.match(source,/has_pd_app google_calendar/);
  assert.match(source,/google_calendar: \{"ok":true,"provider":"pipedream","app":"google_calendar","linked_account":true\}/);
  assert.match(source,/GOOGLE_TASKS_OK=0/);
  assert.match(source,/has_pd_app google_tasks/);
  assert.match(source,/if \[ "\$\{GOOGLE_TASKS_OK\}" != "1" \]; then FAILURES=\$\(\(FAILURES\+1\)\); fi/);
});

test('live connection proof logs only sanitized actionable connector diagnostics',async()=>{
  const source=await readFile(new URL('../.github/workflows/live-connections-production-proof.yml',import.meta.url),'utf8');
  assert.match(source,/upstream_status:Number\(d\?\.upstream_status\|\|0\)\|\|null/);
  assert.match(source,/action_required:d\?\.action_required\|\|null/);
});

test('live connection proof separates immutable proof auth readiness from connector health',async()=>{
  const source=await readFile(workflowUrl,'utf8');
  assert.match(source,/connections-self-check\.json/);
  assert.match(source,/GOOGLE_GMAIL_OK=0/);
  assert.match(source,/if probe google_gmail/);
  assert.match(source,/gmail:process\.env\.GOOGLE_GMAIL_OK==='1'/);
  assert.doesNotMatch(source,/test "\$\{READY\}" = "1"[\s\S]{0,400}probe google_gmail/);
});

test('live connection proof persists precise partial evidence even when a connector remains unavailable',async()=>{
  const source=await readFile(workflowUrl,'utf8');
  assert.match(source,/complete:Number\(process\.env\.FAILURES\|\|0\)===0/);
  assert.match(source,/failure_count:Number\(process\.env\.FAILURES\|\|0\)/);
  assert.match(source,/gmail:process\.env\.GOOGLE_GMAIL_OK==='1'/);
  assert.match(source,/calendar:process\.env\.GOOGLE_CALENDAR_OK==='1'/);
  assert.match(source,/outlook:process\.env\.MICROSOFT_MAIL_OK==='1'/);
  assert.match(source,/onedrive:process\.env\.MICROSOFT_ONEDRIVE_OK==='1'/);
  assert.match(source,/tasks:process\.env\.GOOGLE_TASKS_OK==='1'/);
  assert.match(source,/GOOGLE_DRIVE_OK=0/);
  assert.match(source,/connector_id":"google-drive"/);
  assert.match(source,/drive:process\.env\.GOOGLE_DRIVE_OK==='1'/);
  assert.match(source,/yahoo_or_ymail:process\.env\.YAHOO_OK==='1'/);
  assert.match(source,/- name: Upload sanitized live proof\n\s+if: always\(\)/);
  assert.match(source,/secret_values_exposed:false/);
});


test('live connection proof bounds proof authorization propagation and OAuth gateway retries',async()=>{
  const source=await readFile(workflowUrl,'utf8');
  assert.match(source,/for attempt in \$\(seq 1 12\); do[\s\S]*pipedream\/accounts/);
  assert.match(source,/PD_ERROR_CODE=.*AUTH_REQUIRED|PD_ERROR_CODE=.*UNKNOWN/);
  assert.match(source,/\[ "\$\{PD_ACCOUNTS_CODE\}" = "401" \].*\[ "\$\{PD_ERROR_CODE\}" = "AUTH_REQUIRED" \]/);
  assert.match(source,/sleep 2[\s\S]*continue/);
});


test('live connection proof uses exact-SHA immutable proof auth and never mutates Worker secrets',async()=>{
  const source=await readFile(workflowUrl,'utf8');
  assert.match(source,/MEL_BACKUP_ENCRYPTION_KEY_B64/);
  assert.match(source,/MEL_PARALLEL_PROOF_V1:/);
  assert.match(source,/x-mel-parallel-proof/);
  assert.doesNotMatch(source,/MEL_LAUNCH_BOOTSTRAP_TOKEN/);
  assert.doesNotMatch(source,/wrangler secret put/);
  assert.doesNotMatch(source,/wrangler secret delete/);
  assert.match(source,/mutation_scope:'read_only_parallel_proof_auth'/);
});

test('Yahoo/Ymail production proof uses Pipedream account health without direct IMAP probing',async()=>{
  const source=await readFile(new URL('../.github/workflows/live-connections-production-proof.yml',import.meta.url),'utf8');
  assert.doesNotMatch(source,/probe yahoo_imap \/api\/gen2\/connections\/yahoo-imap\/test/);
  assert.match(source,/has_pd_app imap/);
  assert.match(source,/direct_imap_probe\":false/);
});


test('Google Tasks Pipedream fallback uses the documented proxy host',async()=>{
  const source=await readFile(new URL('../src/api/connection-settings-api.js',import.meta.url),'utf8');
  assert.match(source,/https:\/\/www\.googleapis\.com\/tasks\/v1\/users\/@me\/lists\?maxResults=1/);
});




test('live connection proof reports sanitized Pipedream environment and upstream diagnostics', async()=>{
  const source=await readFile(workflowUrl,'utf8');
  assert.match(source,/connections\/pipedream\/status/);
  assert.match(source,/pipedream_status:/);
  assert.match(source,/client_id_present/);
  assert.match(source,/client_secret_present/);
  assert.match(source,/account_status_degraded/);
  assert.match(source,/reconnect_required/);
  assert.match(source,/upstream_code/);
  assert.match(source,/upstream_message/);
  assert.match(source,/action_required/);
  assert.doesNotMatch(source,/client_secret[^_]/);
});

test('paid SharePoint and Vercel are excluded from zero-cost production probes', async()=>{
  const source=await readFile(workflowUrl,'utf8');
  assert.doesNotMatch(source,/\/api\/gen2\/connections\/vercel\/test/);
  assert.doesNotMatch(source,/microsoft-sharepoint|sharepoint_sites_read/);
  assert.doesNotMatch(source,/VERCEL_OK|MICROSOFT_SHAREPOINT_OK/);
  assert.ok(source.includes("excluded_by_owner_zero_cost_policy: ['microsoft_sharepoint','vercel']"));
});


test('Pipedream gateway retry remains bounded and preserves strict connector evidence',async()=>{
  const source=await readFile(workflowUrl,'utf8');
  assert.ok(source.includes('PD_GATEWAY_RETRIES=0'));
  assert.ok(source.includes('[ "${PD_ACCOUNTS_CODE}" = "502" ] && [ "${PD_GATEWAY_RETRIES}" -lt 2 ] && [ "${attempt}" -lt 12 ]'));
  const rule=source.split('case "${PD_ERROR_CODE}:${PD_UPSTREAM_STATUS}" in')[1].split(')')[0].trim().split('|');
  assert.deepEqual(rule.sort(),['PIPEDREAM_AUTH_FAILED','PIPEDREAM_AUTH_FAILED_INVALID_RESPONSE'].flatMap(code=>[502,503,504].map(status=>code+':'+status)).sort());
  assert.ok(source.includes('if [ "${PD_GATEWAY_RETRIES}" = "1" ]; then sleep 5; else sleep 15; fi'));
  assert.ok(source.includes('failure_count:Number(process.env.FAILURES||0)'));
  assert.ok(source.includes('test "${FAILURES}" = "0"') || source.includes('exit 1') || source.includes('test "${FAILURES}" -eq 0'));
});
