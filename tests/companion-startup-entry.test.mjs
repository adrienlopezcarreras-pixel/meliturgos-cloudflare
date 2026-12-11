import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const script = await readFile(new URL('./windows/companion-startup-entry.ps1', import.meta.url), 'utf8');
const source = await readFile(new URL('../windows-companion/MEL-Companion.cs', import.meta.url), 'utf8');

test('packaged startup entry enables background launch and disables current and legacy entries', () => {
  const start = source.indexOf('public static void ConfigureStartup(bool enabled)');
  const end = source.indexOf('public static bool StartupEnabled()', start);
  const configure = source.slice(start, end);
  assert.match(configure, /File\.WriteAllText\(StartupCmd,[\s\S]*InstalledExe[\s\S]*--background/);
  assert.match(configure, /File\.Delete\(LegacyStartupCmd\)/);
  assert.match(configure, /File\.Delete\(StartupCmd\)/);
  assert.match(configure, /File\.Delete\(LegacyStartupCmd\)/);
});

test('real EXE startup harness preserves pre-existing Startup folder entries', () => {
  assert.match(script, /\[Reflection\.Assembly\]::LoadFrom/);
  assert.match(script, /function Get-MelField\(\[string\]\$name\)/);
  assert.match(script, /\$melType\.GetField\(\$name, \$flags\)/);
  assert.match(script, /\$field\.GetValue\(\$null\)/);
  assert.match(script, /Get-MelField 'StartupCmd'/);
  assert.match(script, /Get-MelField 'LegacyStartupCmd'/);
  assert.match(script, /Get-MelField 'InstalledExe'/);
  assert.match(script, /ReadAllBytes\(\$path\)/);
  assert.match(script, /WriteAllBytes\(\$path, \[byte\[\]\]\$state\.Bytes\)/);
  assert.match(script, /finally[\s\S]*foreach \(\$path in \$paths\)/);
});

test('startup integration verifies --background entry without launching an application process', () => {
  assert.match(script, /--background/);
  assert.match(script, /STARTUP_DISABLE_DID_NOT_REMOVE_ENTRY/);
  assert.match(script, /STARTUP_DISABLE_LEFT_LEGACY_ENTRY/);
  assert.match(script, /REAL_EXE_STARTUP_ENTRY_NO_PROCESS_LAUNCHED_PASS/);
  assert.doesNotMatch(script, /Start-Process|Process\.Start|schtasks\.exe/);
});


test('native Permission Center binds mutations to verified identity and exact durable receipts',()=>{
 const form=source.slice(source.indexOf('class BrokerPermissionsForm : Form'),source.indexOf('class MainForm : Form'));
 assert.match(form,/req\.AllowAutoRedirect=false/);
 assert.match(form,/x-mel-expected-permission-owner/);
 assert.match(form,/void ClearView\(\)[^\n]*viewedOwner=null[^\n]*create.Enabled=false[^\n]*revoke.Enabled=false/);
 assert.match(form,/FileMode\.CreateNew[\s\S]*file\.Flush\(true\)/);
 assert.match(form,/new Mutex\(false,[\s\S]*gate\.WaitOne\(0\)/);
 assert.match(form,/var query="\?grant_id="\+Uri\.EscapeDataString\(id\)/);
 assert.match(form,/VerifyGrant\(grant,owner,false\);\s*File\.Delete\(path\)/);
 assert.match(form,/VerifyGrant\(grant,owner,true\);\s*if\(LoadGrants\(\)\)/);
 assert.match(form,/GRANT_CREATED/);assert.match(form,/GRANT_REVOKED/);
});


test('native Permission Center is directly reachable from the Companion tray and web fallback stays separate',()=>{
 assert.match(source,/centralPermissions\.Click \+= delegate \{ using\(var form=new BrokerPermissionsForm\(\)\) form\.ShowDialog\(\); \}/);
 assert.match(source,/webPermissions\.Click \+= delegate \{ OpenPermissionCenter\(\); \}/);
 assert.match(source,/central\.Click\+=delegate \{ using\(var dlg=new BrokerPermissionsForm\(\)\) dlg\.ShowDialog\(this\); \}/);
});


test('native Permission Center loads device inventory under the verified owner and checks binding receipts',()=>{
 const form=source.slice(source.indexOf('class BrokerPermissionsForm : Form'),source.indexOf('class MainForm : Form'));
 assert.match(form,/Api\("\/devices","GET",null,owner\)/);
 assert.match(form,/bindDevice.Enabled=\(bool\)canEnroll/);
 assert.match(form,/\{"confirm",true\}/);
 assert.match(form,/Api\("\/devices\/"\+Uri.EscapeDataString\(device\)\+"\/revoke","POST","\{\}",owner\)/);
 assert.match(form,/inventory.Count\(d=>V\(d,"device_id"\)==device/);
 assert.match(form,/RequireOwner\(owner\);\s*if\(LoadGrants\(\)\)status.Text=remove/);
});


test('native Permission Center requests a permanent exact-device grant and checks its receipt and audit',()=>{
 const form=source.slice(source.indexOf('class BrokerPermissionsForm : Form'),source.indexOf('class MainForm : Form'));
 assert.ok(form.includes('const long PermanentGrantMarker = 9007199254740991L'));
 assert.ok(form.includes('{"until_revoked",true}'));
 assert.ok(form.includes('device,"companion:powershell","until_revoked:true"'));
 assert.ok(form.includes('IsPermanent(found)!=IsPermanent(grant)'));
 assert.ok(form.includes('IsPermanent(Obj(e,"details"))'));
 assert.ok(form.includes('expiry==PermanentGrantMarker'));
 assert.ok(form.includes('jusqu’à révocation'));
 assert.ok(!form.includes('{"ttl_seconds",3600}'));
 assert.ok(form.includes('VerifyGrant(grant,owner,false)'));
});

test('LITE reference handoff is an attended twelve-field draft without approval', () => {
  const start = source.indexOf('static void ShowLocalObservationReferences(');
  const end = source.indexOf('public static void BuildTray()', start);
  assert.ok(start >= 0 && end > start);
  const handoff = source.slice(start, end);
  assert.match(handoff, /var fields=new\[\]\{\(i\+1\)\.ToString\(inv\),url,revision\.ToString\(inv\),desktopPid\.ToString\(inv\),\s*desktopCreated\.ToString\(inv\),enginePid\.ToString\(inv\),engineCreated\.ToString\(inv\),\s*desktopPath,desktopHash,enginePath,engineHash,clientHash\}/);
  assert.match(handoff, /ReadOnly=true/);
  assert.match(handoff, /blocks\.Add\(missions\[i\],String\.Join/);
  assert.doesNotMatch(handoff, /"OUI"|OpenReadOnly\(|File\.Write|Clipboard\.Set|ViaObservationClientListener\.Start/);
  const configure = source.slice(source.indexOf('static void ConfigureLocalObservationSession()'), start);
  assert.match(configure, /OpenReadOnly\(urls,client,desktopHash,\s*engineHash/);
  assert.ok(configure.indexOf('ViaObservationClientListener.Start(') < configure.indexOf('ShowLocalObservationReferences('));
});

test('LITE reference dialog clears expired generations without renewing or revoking a scope', () => {
  const start = source.indexOf('static void ShowLocalObservationReferences(');
  const end = source.indexOf('public static void BuildTray()', start);
  assert.ok(start >= 0 && end > start);
  const handoff = source.slice(start, end);
  assert.match(handoff, /new System\.Windows\.Forms\.Timer\{Interval=1000\}/);
  const refresh = handoff.slice(handoff.indexOf('Func<bool> refreshReferences='), handoff.indexOf('select.SelectedIndexChanged+='));
  assert.match(refresh, /LocalObservationSession\.RemainingListenerMilliseconds\(revision\)/);
  assert.match(refresh, /if\(remaining<=0\)\s*\{\s*referenceTimer\.Stop\(\);\s*select\.Enabled=false;\s*reference\.Clear\(\);\s*reference\.Enabled=false;/);
  assert.match(refresh, /return false;/);
  assert.match(handoff, /select\.SelectedIndexChanged\+=delegate\s*\{\s*if\(!refreshReferences\(\)\)return;/);
  assert.match(handoff, /referenceTimer\.Tick\+=delegate\s*\{refreshReferences\(\);\}/);
  assert.match(handoff, /form\.Shown\+=delegate\s*\{if\(refreshReferences\(\)\)referenceTimer\.Start\(\);\}/);
  assert.match(handoff, /form\.FormClosed\+=delegate\s*\{referenceTimer\.Stop\(\);\}/);
  assert.doesNotMatch(refresh, /OpenReadOnly|TryRevokeRevision|\.Revoke\(|ViaObservationClientListener\.Start|Clipboard\.Set/);
});
