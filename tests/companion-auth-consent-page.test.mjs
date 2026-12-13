import test from 'node:test';
import assert from 'node:assert/strict';
import { consentPage } from '../src/companion-auth/consent-page.js';

const details = {
  clientName: 'Test app',
  clientDomain: 'client.example',
  redirectHost: 'client.example',
  redirectIsLoopback: false,
  scope: ['companion:status', 'companion:control']
};

test('consent page renders requested scopes and redirect destination', () => {
  const html = consentPage(details, 'opaque-handle');
  assert.match(html, /client\.example/);
  assert.match(html, /View Companion status/);
  assert.match(html, /Allow mouse and keyboard control/);
  assert.match(html, /name="decision" value="approve" disabled/);
  assert.match(html, /name="decision" value="deny"/);
});

test('consent page escapes all attacker-controlled fields', () => {
  const injection = '<img src=x onerror="alert(1)">';
  const html = consentPage({
    ...details,
    clientName: injection,
    clientDomain: injection,
    redirectHost: injection,
    scope: [injection]
  }, injection);
  assert.equal(html.includes(injection), false);
  assert.match(html, /&#60;img/);
  assert.equal(html.includes('<img'), false);
});

test('consent page warns about loopback redirect destinations', () => {
  const html = consentPage({ ...details, redirectHost: 'localhost', redirectIsLoopback: true }, 'h');
  assert.match(html, /application on this computer/);
});

test('consent page never claims client domain is a verified owner identity', () => {
  const html = consentPage(details, 'h');
  assert.match(html, /Client metadata domain:/);
  assert.doesNotMatch(html, /Verified client domain:/);
});

test('approval appears only when upstream owner sign-in is explicitly enabled', () => {
  const enabled = consentPage(details, 'opaque-handle', true);
  assert.match(enabled, /value="approve">Authorize and continue to GitHub/);
  assert.doesNotMatch(enabled, /value="approve" disabled/);
  const disabled = consentPage(details, 'opaque-handle', false);
  assert.match(disabled, /value="approve" disabled/);
});

test('one approval covers all requested permissions', () => {
  const html = consentPage({
    ...details, scope: ['companion:status', 'companion:control', 'offline_access']
  }, 'h', true);
  assert.match(html, /<li>View Companion status<\/li>/);
  assert.match(html, /<li>Allow mouse and keyboard control<\/li>/);
  assert.match(html, /<li>Keep this connection active \(refresh token\)<\/li>/);
  assert.doesNotMatch(html, /type="checkbox"|name="scope"/);
});

test('status-only authorization does not display control or refresh permissions', () => {
  const html = consentPage({ ...details, scope: ['companion:status'] }, 'h', true);
  assert.match(html, /View Companion status/);
  assert.doesNotMatch(html, /mouse and keyboard control|refresh token/i);
});

test('PowerShell consent is distinct from desktop consent and explains its effects', () => {
  const ordinary=consentPage(details,'h',true);
  assert.doesNotMatch(ordinary,/PowerShell/);
  const html=consentPage({...details,scope:['companion:status','companion:powershell']},'h',true);
  assert.match(html,/Submit PowerShell commands on an authorized Windows computer/);
  assert.match(html,/change files and system settings/);
  assert.match(html,/device-specific Permission Broker grant/);
  assert.doesNotMatch(html,/Allow mouse and keyboard control/);
});


test('PowerShell acknowledgement must be explicit, single and derived from the browser-bound approved scope',async()=>{
 const {powerShellConsentAcknowledged}=await import('../src/companion-auth/powershell-scope.js');
 const request={scope:['companion:status','companion:powershell']};
 for(const values of [[],['no'],['yes','yes'],['yes','no']]){
   const f=new FormData();for(const value of values)f.append('powershell_ack',value);
   assert.equal(powerShellConsentAcknowledged(request,f),false);
 }
 const f=new FormData();f.append('powershell_ack','yes');
 assert.equal(powerShellConsentAcknowledged(request,f),true);
 assert.equal(powerShellConsentAcknowledged({scope:['companion:status']},new FormData()),true);
 assert.equal(powerShellConsentAcknowledged({},f),false);
 const html=consentPage({...details,scope:request.scope},'h',true);
 assert.match(html,/name="powershell_ack" value="yes" required/);
 assert.match(html,/value="deny" formnovalidate/);
 assert.doesNotMatch(consentPage(details,'h',true),/powershell_ack/);
});
