import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {CURRENT_COMPANION_ENGINE_VERSION} from '../src/devices/computer-companion-api.js';

const asset = await readFile(new URL('../assets/MEL-Computer-Companion.ps1', import.meta.url), 'utf8');
const packaged = await readFile(new URL('../dist/MEL-Computer-Companion.ps1', import.meta.url), 'utf8');

test('signed proposal Windows engine and release payload are byte-identical', () => {
  assert.equal(asset, packaged);
  assert.equal(asset.match(/\$Version = "(\d+\.\d+\.\d+)"/)?.[1], CURRENT_COMPANION_ENGINE_VERSION);
});

test('signed proposal polling is fail-closed and capability-gated', () => {
  assert.match(asset, /\/api\/computer\/v1\/proposals\/capabilities/);
  assert.match(asset, /proposals_enabled -ne \$true/);
  assert.match(asset, /\/api\/computer\/v1\/proposals\/next/);
  assert.match(asset, /SIGNED_PROPOSAL_CAPABILITIES_INVALID/);
  assert.match(asset, /catch\s*\{\s*return\s*\}/);
});

test('PowerShell 5.1 signed HMAC canonical JSON matches ECMAScript and runs in Windows CI', async () => {
  assert.match(asset, /function ConvertTo-SignedCanonicalJsonString/);
  assert.match(asset, /function ConvertTo-SignedCanonicalNumber/);
  assert.match(asset, /function ConvertTo-SignedCanonicalJson\(\$Value\)/);
  assert.doesNotMatch(asset, /return ConvertTo-Json -InputObject \(ConvertTo-SignedCanonicalValue/);
  const release = await readFile(new URL('../.github/workflows/windows-release-build.yml', import.meta.url), 'utf8');
  const triad = await readFile(new URL('../.github/workflows/mini-android-windows-triad-audit.yml', import.meta.url), 'utf8');
  const step = 'Verify ECMAScript-compatible signed proposal HMAC canonicalization on Windows PowerShell 5.1';
  const fixture = 'companion-signed-proposal-canonical-json.ps1';
  for (const workflow of [release, triad]) {
    assert.ok(workflow.includes(step), 'Windows PowerShell 5.1 HMAC step is missing');
    assert.ok(workflow.includes(fixture), 'Windows PowerShell 5.1 HMAC fixture path is missing');
  }
});

test('proposal HMAC is verified before the native owner prompt', () => {
  const start = asset.indexOf('function Invoke-SignedProposal');
  const end = asset.indexOf('function Poll-SignedProposalOnce', start);
  const body = asset.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.ok(body.indexOf('Test-SignedProposal') < body.indexOf('Confirm-SignedAction'));
  assert.match(asset, /vi\.companion\.signed-request\.v1/);
  assert.match(asset, /HMACSHA256/);
  assert.match(asset, /FixedTime|\$diff -eq 0/);
});

test('native confirmation precedes one-use server authorization and input injection', () => {
  const start = asset.indexOf('function Invoke-SignedProposal');
  const end = asset.indexOf('function Poll-SignedProposalOnce', start);
  const body = asset.slice(start, end);
  const prompt = body.indexOf('Confirm-SignedAction');
  const approval = body.indexOf('/proposals/control-state?request_id=');
  const click = body.indexOf('mouse_event($MOUSE_LEFTDOWN');
  const key = body.indexOf('SendWait($send)');
  assert.ok(prompt >= 0 && approval > prompt && click > approval && key > approval);
  assert.match(asset, /DialogResult\]::Yes/);
  assert.match(body, /SIGNED_PROPOSAL_NOT_AUTHORIZED_ONCE/);
  const focusGuards = body.match(/if\(\$script:MelExitRequested -or \(\$action -ne "windows\.app\.open" -and \[MelNative\]::GetForegroundWindow\(\) -ne \$foreground\)\)\{throw "SIGNED_PROPOSAL_(?:FOREGROUND_CHANGED|STOP_OR_FOCUS_CHANGED)"\}/g);
  assert.equal(focusGuards?.length, 2);
  assert.match(body, /WindowFromPoint\(\$hitPoint\)/);
  assert.match(body, /SIGNED_PROPOSAL_CLICK_OCCLUDED/);
});

test('only constrained click, navigation-key and text-entry actions are admitted', () => {
  const start = asset.indexOf('function Invoke-SignedProposal');
  const end = asset.indexOf('function Poll-SignedProposalOnce', start);
  const body = asset.slice(start, end);
  assert.match(body, /windows\.input\.click/);
  assert.match(body, /windows\.input\.key/);
  assert.match(body, /windows\.input\.type/);
  assert.match(body, /SIGNED_PROPOSAL_KEY_NOT_ALLOWED/);
  assert.match(body, /SIGNED_PROPOSAL_TEXT_INVALID/);
  assert.match(body, /Confirm-SignedAction/);
  assert.match(body, /Assert-FocusedEditable/);
  assert.match(body, /SIGNED_PROPOSAL_CLICK_BOUNDS_INVALID/);
});

test('keyboard input does not overwrite the case-insensitive PowerShell signing key variable', () => {
  const handler = asset.indexOf('function Invoke-SignedProposal');
  const start = asset.indexOf('$action -eq "windows.input.key"', handler);
  const end = asset.indexOf('$action -eq "windows.input.type"', start);
  assert.ok(handler >= 0 && start > handler && end > start);
  const keyboard = asset.slice(start, end);
  assert.doesNotMatch(keyboard, /\$key\b/i);
  assert.match(keyboard, /"ENTER"\s*\{\s*"\{ENTER\}"\s*\}/);
});

test('signed receipt uses the server receipt v1 canonical field order', () => {
  const start = asset.indexOf('function Send-SignedProposalReceipt');
  const end = asset.indexOf('function Invoke-SignedProposal', start);
  const body = asset.slice(start, end);
  const ordered = ['computer_id','executed','execution_verified','issued_at','request_id','schema','status'];
  let prior = -1;
  for (const field of ordered) {
    const next = body.indexOf(field, prior + 1);
    assert.ok(next > prior, 'receipt field order missing: ' + field);
    prior = next;
  }
  assert.match(body, /vi\.companion\.receipt\.v1/);
  assert.match(body, /Save-CommandResult \$body \$script:SignedReceiptJournal/);
  assert.match(asset, /function Flush-SignedProposalReceipt[\s\S]*\/proposals\/receipt/);
});

test('signed proposal polling runs inside the existing Companion supervision loop', () => {
  const start = asset.lastIndexOf('while (-not $script:MelExitRequested) {');
  assert.ok(start >= 0, 'main supervision loop missing');
  const loop = asset.slice(start);
  const ordered = ['Update-CompanionSupervision',
    '$cycleAcquisition = Enter-ViaExecutionCycleWithRetry',
    '$executionCycle = $cycleAcquisition.lease',
    'if ($null -eq $executionCycle) {',
    'continue',
    'Release-CompanionQueueBlockers',
    'Invoke-CompanionAccessRecovery',
    '$genericReceiptReady = Flush-CommandResult',
    '$signedReceiptReady = if ($script:CompanionContext.IsLaboratory) { $true } else { Flush-SignedProposalReceipt }',
    'Poll-SignedProposalOnce $proposalWait',
    'if (-not $script:CompanionContext.IsLaboratory -and -not (Flush-SignedProposalReceipt))', 'if (-not (Flush-CommandResult))',
    'Invoke-MelJson -Path "/api/computer/v1/commands"',
    'Start-ViaExecutionIntent "generic"', 'Process-Command $reply.command',
    'finally {', '$executionCycle.Dispose()'];
  let prior = -1;
  for (const step of ordered) {
    const pos = loop.indexOf(step, prior + 1);
    assert.ok(pos > prior, 'missing or misordered supervision step: ' + step);
    prior = pos;
  }
  const noLease = loop.slice(loop.indexOf('if ($null -eq $executionCycle) {'),
    loop.indexOf('Release-CompanionQueueBlockers'));
  assert.match(noLease, /MAX2_CONTENTION_RETRY_EXHAUSTED|execution_cycle_unavailable/);
  assert.match(noLease, /continue/);
  assert.doesNotMatch(noLease, /Invoke-MelJson -Path "\/api\/computer\/v1\/commands"/,
    'an unacquired native lane must never reach command queue read/claim');
  const poll = asset.slice(asset.indexOf('function Poll-SignedProposalOnce'), asset.indexOf('function Get-ExpressUiSnapshot'));
  assert.match(poll, /^function Poll-SignedProposalOnce\([^)]*\)\s*\{\s*if \(\$script:CompanionContext\.IsLaboratory\) \{ return \}\s*try \{/);
  assert.match(loop, /if \(-not \$genericReceiptReady -or -not \$signedReceiptReady\) \{[\s\S]*?\bcontinue\b\s*\}/);
  assert.match(loop, /if \(-not \$script:CompanionContext\.IsLaboratory -and -not \(Flush-SignedProposalReceipt\)\) \{[\s\S]*?\bcontinue\b\s*\}/);
  assert.match(poll, /Start-ViaExecutionIntent "signed" \(\[string\]\$proposal\.nonce\)\s+Invoke-SignedProposal/);
});

test('signed Windows input requires an STA PowerShell thread and C# launches it with -STA', async () => {
  const desktop = await readFile(new URL('../windows-companion/MEL-Companion.cs', import.meta.url), 'utf8');
  assert.match(desktop, /Arguments\s*=\s*"[^"]*-STA[^"]*-File/);
  assert.match(asset, /CurrentThread\.ApartmentState -ne \[System\.Threading\.ApartmentState\]::STA/);
  assert.match(asset, /SIGNED_PROPOSAL_STA_REQUIRED/);
});

test('local grant persists until revoked and is checked again before acting', () => {
  assert.match(asset, /\$stopControl\.add_Click[\s\S]+Delete\(\$SignedControlGrantPath\)/);
  const policy = asset.slice(asset.indexOf('function Test-SignedControlSession'), asset.indexOf('function Invoke-SignedProposal'));
  assert.match(policy, /\$session -cne \(Get-SignedControlGrant\)/);
  assert.match(asset, /\$grant\.device -ceq \$ComputerId -and \$grant\.server -ceq \$Server/);
  assert.match(policy, /remote_access_enabled/);
  assert.match(policy, /\$current\.allowed_apps -notcontains \$app/);
  const action = asset.slice(asset.indexOf('function Invoke-SignedProposal'), asset.indexOf('function Poll-SignedProposalOnce'));
  assert.match(action, /AUTHORIZED"[\s\S]+DoEvents\(\)[\s\S]+SIGNED_PROPOSAL_CONTROL_SESSION_ENDED[\s\S]+Start-Process/);
});

 test('empty polls never enter signature validation or overwrite command diagnostics', () => {
  const poll = asset.slice(asset.indexOf('function Poll-SignedProposalOnce'), asset.indexOf('function Active-Window'));
  assert.match(poll, /StatusCode -eq 204\)\{return\}/);
  assert.ok(poll.indexOf('StatusCode -eq 204') < poll.indexOf('Invoke-SignedProposal $proposal'));
  assert.match(poll, /UTF8Encoding\]::new\(\$false,\$true\)\.GetString\(\$response\.RawContentStream\.ToArray\(\)\)/);
  assert.match(poll, /ConvertFrom-Json -InputObject \$json/);
  assert.match(poll, /proposal\.nonce -cmatch/);
});
 test('signature, clock and post-consent server rejection diagnostics remain distinct', () => {
  for (const reason of ['FORMAT_INVALID','CLOCK_AHEAD','EXPIRED','SIGNATURE_INVALID','EXPIRED_OR_REVOKED','OWNER_HALT_OR_DISABLED','ALREADY_CONSUMED']) {
    assert.ok(asset.includes('SIGNED_PROPOSAL_' + reason), reason);
  }
});

 test('expanded permissions are explicitly local and revocable', async () => {
  const native = await readFile(new URL('../windows-companion/MEL-Companion.cs', import.meta.url), 'utf8');
  assert.match(native, /allow_installed_apps/);
  assert.match(native, /allow_all_local_paths/);
  assert.match(native, /MessageBoxDefaultButton.Button2/);
  assert.match(asset, /SIGNED_PROPOSAL_INSTALLED_APPS_NOT_ENABLED/);
  assert.match(asset, /Get-EffectiveLocalPaths/);
  assert.match(asset, /DriveType\]::Removable/);
  assert.match(asset, /NETWORK_PATH_NOT_ALLOWED/);
});

test('general access is one explicit local choice and does not enable optional compute', async () => {
  const native = await readFile(new URL('../windows-companion/MEL-Companion.cs', import.meta.url), 'utf8');
  const start = native.indexOf('generalAccess.CheckedChanged+=delegate');
  const end = native.indexOf('EventHandler syncGeneral=', start);
  const handler = native.slice(start, end);
  for (const flag of ['remoteAccess','signedControl','installedApps','allLocalPaths']) {
    assert.ok(handler.includes(flag + '.Checked=enabled;'), flag);
  }
  assert.match(handler, /foreach\(var cb in appBoxes\) if\(!String\.Equals\(Convert\.ToString\(cb\.Tag\),"powershell",StringComparison\.OrdinalIgnoreCase\)\) cb\.Checked=enabled/);
  assert.doesNotMatch(handler, /localCompute\.Checked=|gpuCompute\.Checked=/);
  assert.match(native, /if \(!generalAccess.Checked && remoteAccess.Checked/);
  assert.match(native, /generalAccess.Checked=remoteAccess.Checked && signedControl.Checked/);
});

test('signed proposal diagnostics retain request identity and stage even on failure', () => {
  const body=asset.slice(asset.indexOf('function Write-SignedProposalDiagnostic'),asset.indexOf('function Poll-SignedProposalOnce'));
  assert.match(body, /engine_version=\$Version/);
  assert.match(body, /signed-control-last-result\.json/);
  assert.match(body, /signed-control-last-error\.json/);
  assert.match(body, /GetTempPath\(\)/);
  assert.match(body, /stage="post_authorize_checks"/);
  assert.match(body, /stage="execute"/);
  assert.match(body, /finally\{\s+try \{ Write-SignedProposalDiagnostic/);
  assert.match(asset, /issued_at -gt \(\$now \+ 5\)/);
  assert.match(asset, /\(\$now - \[long\]\$Proposal\.issued_at\) -ge 120/);
});

test('installed app resolution distinguishes missing and ambiguous identities without fuzzy matching', () => {
  const body=asset.slice(asset.indexOf('function Select-SignedAppEntry'),asset.indexOf('function Get-EffectiveLocalPaths'));
  assert.match(body, /\$_.Name -eq \$name/);
  assert.match(body, /Count -eq 0\) \{ throw "SIGNED_PROPOSAL_APP_NOT_FOUND"/);
  assert.match(body, /Sort-Object -CaseSensitive -Unique/);
  assert.match(body, /\$ids.Count -ne 1/);
  assert.match(body, /SIGNED_PROPOSAL_INSTALLED_APPS_NOT_ENABLED/);
  assert.match(body, /ParseName\(\[string\]\$entry.AppID\)/);
});
test('UI snapshot rejects stale menu controls and out-of-screen geometry', () => {
  const body=asset.slice(asset.indexOf('function Test-UiMenuVisible'),asset.indexOf('function Perform-Step'));
  assert.match(body, /AutomationElement\]::FromPoint/);
  assert.match(body, /\$hit.Equals\(\$element\)/);
  assert.match(body, /-not \$cur.IsOffscreen/);
  assert.match(body, /Test-UiMenuVisible \$el \$rect/);
  assert.match(body, /\$rect.Right -gt \$virtual.Left/);
  assert.match(body, /UI_SNAPSHOT_FOREGROUND_CHANGED/);
  assert.match(body, /\$value -ceq \[string\]\[char\]0xFFFC/);
  assert.match(body, /\[string\]\$editValue.Current.Value -ceq ''/);
});

test('localized File Explorer names use the existing local Explorer grant', () => {
  const resolver = asset.slice(asset.indexOf('function Resolve-SignedApp'), asset.indexOf('function Get-EffectiveLocalPaths'));
  const normalizeExplorer = 'if ($name -in @("Explorateur de fichiers","File Explorer")) { $name="explorer" }';
  const normalizationIndex = resolver.indexOf(normalizeExplorer);
  const aliasLookupIndex = resolver.indexOf('id=(Resolve-App $name)');
  assert.ok(normalizationIndex >= 0 && normalizationIndex < aliasLookupIndex);
  assert.ok(aliasLookupIndex < resolver.indexOf('Get-StartApps'));
  const policy = asset.slice(asset.indexOf('function Test-SignedControlSession'), asset.indexOf('function Write-SignedProposalDiagnostic'));
  assert.match(policy, /if \(\$launch\['item'\]\)[\s\S]+installed_app_launch_not_allowed/);
  assert.match(policy, /if \(\$current\.allowed_apps -contains \$launch\.name\) \{ return \$true \}/);
});

test('signed input checks the requested process before consent and rechecks mouse targeting before injection', () => {
  const action = asset.slice(asset.indexOf('function Invoke-SignedProposal'), asset.indexOf('function Poll-SignedProposalOnce'));
  assert.match(action, /\$payload\.expected_process[\s\S]+SIGNED_PROPOSAL_EXPECTED_PROCESS_MISMATCH[\s\S]+Get-SignedControlGrant/);
  const execution = action.slice(action.indexOf('$stage="execute"'));
  assert.match(execution, /WindowFromPoint\(\$hitPoint\)[\s\S]+SIGNED_PROPOSAL_CLICK_OCCLUDED[\s\S]+GetCursorPos\(\[ref\]\$cursorPoint\)[\s\S]+SIGNED_PROPOSAL_CURSOR_CHANGED[\s\S]+GetForegroundWindow\(\)[\s\S]+mouse_event\(/);
});

test('the localized Calculator name resolves through the existing calculator permission', () => {
  const resolver = asset.slice(asset.indexOf('function Resolve-SignedApp'), asset.indexOf('function Get-EffectiveLocalPaths'));
  assert.match(resolver, /if \(\$name -eq "Calculatrice"\) \{ \$name="calculator" \}[\s\S]+id=\(Resolve-App \$name\)[\s\S]+Get-StartApps/);
});

test('the second click stops when the pointer has moved', () => {
  const execution = asset.slice(asset.indexOf('$stage="execute"'));
  const secondClick = execution.slice(execution.indexOf('$secondHit='), execution.indexOf('}elseif($action -eq "windows.input.key")'));
  assert.match(secondClick, /GetCursorPos\(\[ref\]\$cursorPoint\)[\s\S]+SIGNED_PROPOSAL_CURSOR_CHANGED[\s\S]+mouse_event\(/);
  assert.doesNotMatch(secondClick, /SetCursorPos/);
});

test('a shared Windows app frame can reuse only the identified Calculator permission', () => {
  const native = asset.slice(asset.indexOf('public static bool IsHostedCalculator'), asset.indexOf('public struct POINT'));
  assert.match(native, /EnumChildWindows\(frame/);
  assert.match(native, /GetPackageFamilyName\(process[\s\S]+Microsoft\.WindowsCalculator_8wekyb3d8bbwe/);
  assert.match(native, /return visibleApps == 1 && calculator/);
  const policy = asset.slice(asset.indexOf('function Test-SignedControlSession'), asset.indexOf('function Write-SignedProposalDiagnostic'));
  assert.match(policy, /\$processName -eq "ApplicationFrameHost" -and \[MelNative\]::IsHostedCalculator\(\$foreground, \$targetPid\)/);
  assert.match(policy, /\$current\.allowed_apps -notcontains \$app/);
});

test('local diagnostics identify the consent path without recording the grant', () => {
  const diagnostics = asset.slice(asset.indexOf('function Write-SignedProposalDiagnostic'), asset.indexOf('function Invoke-SignedProposal'));
  assert.match(diagnostics, /consent_path=\$ConsentPath/);
  assert.doesNotMatch(diagnostics, /grant\.id|\$typedText|\$session/);
  assert.match(asset, /\$consentPath=if\(\$useSession\)\{"persistent_grant"\}elseif\(\$session\)\{"prompt_grant_not_applicable"\}else\{"prompt_no_valid_grant"\}/);
  assert.match(asset, /Write-SignedProposalDiagnostic \$requestId \$status \$reason \$stage \$authorized \$consentPath/);
});

test('the shared consent dialog distinguishes presentation from request and expires locally', () => {
  const prompt = asset.slice(asset.indexOf('function Confirm-SignedAction'), asset.indexOf('function Assert-FocusedEditable'));
  assert.match(prompt, /Screen\]::FromHandle\(\$Foreground\)\.WorkingArea/);
  assert.match(prompt, /\$form\.TopMost = \$true/);
  assert.match(prompt, /\$form\.Add_Shown/);
  assert.match(prompt, /\$sender\.Activate\(\)[\s\S]*\$sender\.BringToFront\(\)[\s\S]*SetForegroundWindow\(\$sender\.Handle\)/);
  assert.match(prompt, /window_visible_background/);
  assert.match(prompt, /dialog_requested/);
  assert.match(prompt, /\$timer\.Add_Tick\(\{ Update-SignedConsentDialog \$form/);
  const tick = asset.slice(asset.indexOf('function Update-SignedConsentDialog'), asset.indexOf('function Confirm-SignedAction'));
  assert.match(tick, /-ge \$Dialog\.Tag\.Expiration[\s\S]*\$Dialog\.Close\(\)/);
  assert.match(tick, /Send-Heartbeat -TimeoutSec 1/);
  assert.match(prompt, /ShowDialog\(\)[\s\S]*SIGNED_PROPOSAL_EXPIRED[\s\S]*DialogResult\]::Yes/);
  assert.match(asset, /signed-control-consent-display\.json/);
});

test('a signed drag checks the foreground throughout and always releases the button', () => {
  const execute = asset.indexOf('$stage="execute"');
  const start = asset.indexOf('$action -eq "windows.input.drag"', execute);
  const end = asset.indexOf('}elseif', start);
  assert.ok(execute >= 0 && start > execute && end > start);
  const drag = asset.slice(start, end);
  assert.match(drag, /Assert-SignedDragPoint \$foreground \$dragEnd/);
  assert.match(drag, /for \([\s\S]*Assert-SignedDragPoint \$foreground \$dragPoint/);
  assert.match(drag, /finally \{\s+\[MelNative\]::mouse_event\(\$MOUSE_LEFTUP/);
  assert.match(asset, /\$action -eq "windows.input.drag"\) \{\s+if \(\$session -cne \(Get-SignedControlGrant -Extended\)\)/);
});

test('explicit window activation checks the target again after single-use authorization', () => {
  const action = asset.slice(asset.indexOf('function Invoke-SignedProposal'));
  assert.match(action, /-Taskbar:\$isTaskbarClick -WindowTarget:\$isWindowAction/);
  const authorization = action.indexOf('/proposals/control-state?request_id=');
  const setter = action.indexOf('SetForegroundWindow($activationWindow)');
  assert.ok(authorization >= 0 && setter > authorization);
  assert.match(action.slice(authorization, setter), /Get-SignedActivationTitle \$activationWindow \$activationProcess/);
  assert.match(action.slice(setter), /\$active -eq \$activationWindow -and -not \[MelNative\]::IsIconic/);
});

test('Express reports a bounded Windows event history with a restart identifier', () => {
  assert.match(asset, /Epoch = Guid\.NewGuid\(\)\.ToString\("N"\)/);
  assert.match(asset, /if \(events\.Count == 16\) events\.Dequeue\(\)/);
  assert.match(asset, /Sequence = \+\+sequence, Kind = kind/);
  assert.match(asset, /\$snapshot\.ui_event_epoch = \$script:ExpressUiWatch\.Epoch/);
  assert.match(asset, /finally \{\s*if \(\$script:ExpressUiWatch\) \{ \$script:ExpressUiWatch\.Dispose\(\)/);
});


test('French and English application labels retain the exact local allowlist', () => {
  const resolver = asset.slice(asset.indexOf('function Resolve-SignedApp'), asset.indexOf('function Get-EffectiveLocalPaths'));
  for (const label of ['Bloc-notes','Bloc notes','Calculatrice','Explorateur','Explorateur de fichiers','File Explorer','Windows Explorer','Explorateur Windows','Microsoft Edge','Google Chrome','Mozilla Firefox']) {
    assert.ok(resolver.indexOf('"'+label+'"') >= 0 && resolver.indexOf('"'+label+'"') < resolver.indexOf('id=(Resolve-App $name)'), label);
  }
  assert.match(resolver, /\$name=\$name\.ToLowerInvariant\(\)/);
  assert.ok(resolver.indexOf('id=(Resolve-App $name)') < resolver.indexOf('Get-StartApps'));
  const allowed = asset.slice(asset.indexOf('function Resolve-App'), asset.indexOf('function Select-SignedAppEntry'));
  assert.match(allowed, /APP_OUTSIDE_LOCAL_ALLOWLIST/);
});


test('Alt+Tab modifier checks never overwrite the PowerShell signing key', () => {
  const start = asset.indexOf('function Invoke-SignedProposal(');
  const end = asset.indexOf('$script:SignedProposalActiveUntil', start);
  assert.ok(start >= 0 && end > start);
  const body = asset.slice(start, end);
  assert.match(body, /foreach\(\$modifierVirtualKey in @\(0x09,0x10,0x11,0x12,0x5B,0x5C\)\)/);
  assert.match(body, /GetAsyncKeyState\(\$modifierVirtualKey\)/);
  assert.doesNotMatch(body, /foreach\s*\(\s*\$key\s+in\b/i);
  assert.match(body, /Test-SignedProposal \$Proposal \$Key/);
  assert.match(body, /Send-SignedProposalReceipt \$requestId \$status \$Key/);
});


test('activation tolerates only null foreground during passive verification and never retries input', () => {
  const start = asset.indexOf('# Never make a native activation request');
  const end = asset.indexOf('$currentActivationThread=', start);
  assert.ok(start >= 0 && end > start);
  const body = asset.slice(start, end);
  const loop = body.slice(body.indexOf('while ($true)'));
  assert.match(body, /SIGNED_PROPOSAL_ACTIVATION_FOREGROUND_CHANGED_BEFORE[\s\S]+ShowWindowAsync/);
  assert.equal((body.match(/::SetForegroundWindow\(/g)||[]).length,1);
  assert.doesNotMatch(loop, /SetForegroundWindow|ShowWindowAsync|mouse_event|keybd_event|SendKeys/);
  assert.match(loop, /Assert-LocalRemoteAccess/);
  assert.match(loop, /ElapsedMilliseconds -ge 1000/);
  assert.match(loop, /\$active -ne \[IntPtr\]::Zero -and \$active -ne \$foreground -and \$active -ne \$activationWindow/);
  assert.match(loop, /SIGNED_PROPOSAL_ACTIVATION_FOREGROUND_CHANGED_DURING_VERIFY/);
  assert.match(loop, /\$stableSamples -ge 2/);
});


test('PowerShell has a distinct local permission and is denied by default', async () => {
  const desktop = await readFile(new URL('../windows-companion/MEL-Companion.cs', import.meta.url), 'utf8');
  const setup = await readFile(new URL('../assets/MEL-Computer-Setup.ps1', import.meta.url), 'utf8');
  const heartbeat = asset.slice(asset.indexOf('function Send-Heartbeat'), asset.indexOf('function ', asset.indexOf('function Send-Heartbeat') + 10));
  assert.match(heartbeat, /\$body\.allowed_apps\s*=\s*@\(\$localConfig\.allowed_apps\)/);
  const api = await readFile(new URL('../src/devices/computer-companion-api.js', import.meta.url), 'utf8');
  const resolver = asset.slice(asset.indexOf('function Resolve-App'), asset.indexOf('function Select-SignedAppEntry'));
  const signedResolver = asset.slice(asset.indexOf('function Resolve-SignedApp'), asset.indexOf('function Get-EffectiveLocalPaths'));
  const policy = asset.slice(asset.indexOf('function Test-SignedControlSession'), asset.indexOf('function Write-SignedProposalDiagnostic'));
  assert.ok(desktop.includes('"chrome", "powershell"'));
  assert.ok(desktop.includes('PowerShell (autorisation explicite)'));
  assert.ok(desktop.includes('d["allowed_apps"] = new string[] { "notepad", "calculator", "explorer", "msedge", "firefox", "chrome" }'));
  assert.ok(desktop.includes('body["allowed_apps"] = new string[] { "notepad","calculator","explorer","msedge","firefox","chrome" }'));
  assert.ok(resolver.includes('"powershell" { return "powershell.exe" }'));
  assert.ok(signedResolver.includes('Windows PowerShell'));
  assert.ok(signedResolver.includes('powershell.exe'));
  assert.ok(policy.includes('"powershell"'));
  assert.ok(policy.includes('current.allowed_apps -notcontains $app'));
  assert.ok(setup.includes('allowedApps = @("notepad","calculator","explorer","msedge","firefox","chrome")'));
  assert.match(api, /const DEFAULT_APPS=\["notepad","calculator","explorer","msedge","firefox","chrome"\]/);
  const defaultAppsDeclaration = api.match(/const DEFAULT_APPS=\[[^\]]*\];/)?.[0] || '';
  assert.equal(defaultAppsDeclaration, 'const DEFAULT_APPS=["notepad","calculator","explorer","msedge","firefox","chrome"];');
  assert.match(api, /const ALLOWED_COMPANION_APPS=new Set\(\[\.\.\.DEFAULT_APPS,"powershell"\]\)/);
});


test('signed-control diagnostics distinguish missing app opt-in from missing grant', () => {
  const policy = asset.slice(asset.indexOf('function Test-SignedControlSession'), asset.indexOf('function Write-SignedProposalDiagnostic'));
  const action = asset.slice(asset.indexOf('function Invoke-SignedProposal'), asset.indexOf('function Poll-SignedProposalOnce'));
  assert.match(policy, /ConsentReason\.Value = "desktop_v2_grant_missing"/);
  assert.match(policy, /ConsentReason\.Value = "target_app_not_allowlisted"/);
  assert.match(policy, /ConsentReason\.Value = "terminal_not_exclusively_powershell"/);
  assert.match(policy, /ConsentReason\.Value = "target_app_not_supported"/);
  assert.match(action, /SIGNED_PROPOSAL_TARGET_APP_NOT_ALLOWLISTED/);
  assert.match(action, /SIGNED_PROPOSAL_TERMINAL_NOT_EXCLUSIVELY_POWERSHELL/);
  assert.match(action, /SIGNED_PROPOSAL_TARGET_APP_NOT_SUPPORTED/);
  assert.match(action, /SIGNED_PROPOSAL_OUTSIDE_LOCAL_GRANT/);
});

test('PowerShell permission row fits above the global-applications checkbox', async () => {
  const desktop = await readFile(new URL('../windows-companion/MEL-Companion.cs', import.meta.url), 'utf8');
  assert.ok(desktop.includes('int column=i<4?0:1, row=i<4?i:i-4;'));
  assert.ok(desktop.includes('Location=new Point(24+column*350,176+row*48)'));
  const fourthAppY = 176 + 3 * 48;
  const fourthAppBottom = fourthAppY + 38;
  const installedAppsY = 366;
  assert.ok(fourthAppBottom <= installedAppsY, 'app row must not overlap installed-app opt-in');
  assert.ok(desktop.includes('Location=new Point(24,366)'));
  assert.ok(desktop.includes('int pathHeadingY=755;'));
});


test('PowerShell remains explicit when broad application grants are selected', async () => {
  const desktop = await readFile(new URL('../windows-companion/MEL-Companion.cs', import.meta.url), 'utf8');
  const applyStart = desktop.indexOf('void Apply(object sender,EventArgs e)');
  const applyEnd = desktop.indexOf('class MainForm : Form', applyStart);
  assert.ok(applyStart >= 0 && applyEnd > applyStart);
  const apply = desktop.slice(applyStart, applyEnd);
  assert.match(desktop, /PowerShell nécessite toujours sa propre autorisation/);
  assert.match(desktop, /PowerShell reste soumis à sa case dédiée/);
  assert.match(desktop, /appBoxes\.Where\(cb=>!String\.Equals\(Convert\.ToString\(cb\.Tag\),"powershell",StringComparison\.OrdinalIgnoreCase\)\)\.All\(cb=>cb\.Checked\)/);
  assert.match(desktop, /foreach\(var cb in appBoxes\) if\(!String\.Equals\(Convert\.ToString\(cb\.Tag\),"powershell",StringComparison\.OrdinalIgnoreCase\)\) cb\.Checked=enabled/);
  assert.match(apply, /if\(installedApps\.Checked\) foreach\(var app in MelApp\.PermissionApps\) if\(!String\.Equals\(app,"powershell",StringComparison\.OrdinalIgnoreCase\) && !apps\.Contains\(app\)\) apps\.Add\(app\)/);
  assert.match(apply, /foreach\(var cb in appBoxes\)if\(cb\.Checked\)apps\.Add\(Convert\.ToString\(cb\.Tag\)\)/);
});


test('Windows Terminal is admitted only for a verified PowerShell-only shell tree', async () => {
  const helperStart = asset.indexOf('function Test-SignedPowerShellTerminal(');
  const helperEnd = asset.indexOf('function Test-SignedControlSession(', helperStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart);
  const helper = asset.slice(helperStart, helperEnd);
  assert.match(helper, /WindowTitle -notmatch .*PowerShell/);
  assert.match(helper, /GetFileNameWithoutExtension/);
  assert.match(helper, /@\('powershell','pwsh'\)/);
  assert.match(helper, /@\('cmd','wsl','bash','ubuntu','debian','kali','fish','zsh'\)/);
  assert.match(helper, /\$shells.Count -eq 1 -and \$otherShells.Count -eq 0/);
  const policy = asset.slice(asset.indexOf('function Test-SignedControlSession'), asset.indexOf('function Write-SignedProposalDiagnostic'));
  assert.match(policy, /\$processName -eq "WindowsTerminal"[\s\S]+GetWindowText[\s\S]+Get-CimInstance -ClassName Win32_Process[\s\S]+Test-SignedPowerShellTerminal/);
  assert.match(policy, /\$current.allowed_apps -notcontains \$app/);
});


test('system.exec timeout terminates the owned process tree, not only its root', async () => {
  const helperStart = asset.indexOf('function Stop-PcControlProcessTree(');
  const helperEnd = asset.indexOf('function PcControl-SystemExec(', helperStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart);
  const helper = asset.slice(helperStart, helperEnd);
  assert.ok(helper.includes('System32\\taskkill.exe'));
  assert.ok(helper.includes("'/PID'"));
  assert.ok(helper.includes("'/T'"));
  assert.ok(helper.includes("'/F'"));
  assert.match(helper, /SYSTEM_EXEC_TREE_KILL_UNAVAILABLE/);
  const exec = asset.slice(helperEnd, asset.indexOf('function Perform-PcControl(', helperEnd));
  assert.ok(exec.includes('[MelPcJobObject]::CreateKillOnClose()'));
  assert.ok(exec.includes('[MelPcJobObject]::Assign($job,$p.Handle)'));
  assert.ok(exec.includes('[MelPcJobObject]::Terminate($job,1)'));
  assert.ok(exec.includes('[MelPcJobObject]::Close($job)'));
  const fixture = await readFile(new URL('../tests/windows/companion-system-exec-liveness-smoke.ps1', import.meta.url), 'utf8');
  assert.match(fixture, /Start-Process -FilePath '\$childPowerShell'/);
  assert.match(fixture, /TIMED_OUT_DESCENDANT_STILL_RUNNING/);
  assert.match(fixture, /PASS: timeout terminates the root process and its real PowerShell descendant/);
});


test('system.exec bounds inherited pipes when the parent exits before its child', async () => {
  const helperStart = asset.indexOf('function Stop-PcControlProcessDescendants(');
  const helperEnd = asset.indexOf('function PcControl-SystemExec(', helperStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart);
  const helper = asset.slice(helperStart, helperEnd);
  assert.ok(helper.includes('Get-CimInstance -ClassName Win32_Process'));
  assert.ok(helper.includes('Stop-Process -Id'));
  const exec = asset.slice(helperEnd, asset.indexOf('function Perform-PcControl(', helperEnd));
  assert.ok(exec.includes('Task]::WaitAll'));
  assert.ok(exec.includes('[MelPcJobObject]::Terminate($job,0)'));
  assert.ok(exec.includes('Task]::WaitAll'));
  assert.ok(exec.includes('SYSTEM_EXEC_PIPE_DRAIN_TIMEOUT'));
  assert.ok(exec.includes('SYSTEM_EXEC_PIPE_DRAIN_TIMEOUT'));
  const fixture = await readFile(new URL('../tests/windows/companion-system-exec-liveness-smoke.ps1', import.meta.url), 'utf8');
  assert.ok(fixture.includes('INHERITED_PIPE_DRAIN_TOO_SLOW'));
  assert.ok(fixture.includes('$drainClock.ElapsedMilliseconds -gt 10000'));
  assert.ok(fixture.includes('INHERITED_PIPE_DESCENDANT_STILL_RUNNING'));
  assert.ok(fixture.includes('PASS: three normal-parent exits cannot hang on inherited stdout/stderr handles'));
  assert.ok(fixture.includes('PASS: normal parent exit stops both child and grandchild while bounding inherited pipe drainage.'));
  assert.ok(fixture.includes('NESTED_DESCENDANT_STILL_RUNNING'));
});


test('system.exec fixture covers stdout/stderr caps and non-zero exits', async () => {
  const fixture = await readFile(new URL('../tests/windows/companion-system-exec-liveness-smoke.ps1', import.meta.url), 'utf8');
  assert.ok(fixture.includes('OUTPUT_LIMIT_HELPER_FAILED'));
  assert.ok(fixture.includes('STDOUT_CAP_FAILED'));
  assert.ok(fixture.includes('STDERR_CAP_FAILED'));
  assert.ok(fixture.includes('SYSTEM_EXEC_NONZERO_EXIT_CODE_23'));
  assert.ok(fixture.includes('PASS: stdout/stderr caps and non-zero exit policy are enforced.'));
  const exec = asset.slice(asset.indexOf('function PcControl-SystemExec('), asset.indexOf('function Perform-PcControl('));
  assert.ok(exec.includes('ReadAsync($p.StandardOutput,65536)'));
  assert.ok(exec.includes('ReadAsync($p.StandardError,32768)'));
  assert.ok(exec.includes('$out.Truncated'));
  assert.ok(exec.includes('$err.Truncated'));
  assert.ok(exec.includes('SYSTEM_EXEC_NONZERO_EXIT_CODE_'));
});


test('system.exec rejects empty/oversized commands and reports non-zero exits truthfully', async () => {
  const fixture = await readFile(new URL('../tests/windows/companion-system-exec-liveness-smoke.ps1', import.meta.url), 'utf8');
  assert.ok(fixture.includes('EMPTY_COMMAND_ACCEPTED'));
  assert.ok(fixture.includes('SYSTEM_COMMAND_REQUIRED'));
  assert.ok(fixture.includes('OVERSIZED_COMMAND_ACCEPTED'));
  assert.ok(fixture.includes('SYSTEM_COMMAND_TOO_LONG'));
  assert.ok(fixture.includes('NONZERO_EXIT_CODE_NOT_REPORTED'));
  assert.ok(fixture.includes('require_success_exit=$false'));
  const exec = asset.slice(asset.indexOf('function PcControl-SystemExec('), asset.indexOf('function Perform-PcControl('));
  assert.ok(exec.includes('SYSTEM_COMMAND_REQUIRED'));
  assert.ok(exec.includes('SYSTEM_COMMAND_TOO_LONG'));
  assert.ok(exec.includes('$command.Length -gt 8192'));
  assert.ok(exec.includes('exit_code=$p.ExitCode'));
});


test('descendant cleanup is bounded to the root process lifetime and guards PID reuse', async () => {
  const start = asset.indexOf('function Stop-PcControlProcessDescendants(');
  const end = asset.indexOf('function PcControl-SystemExec(', start);
  assert.ok(start >= 0 && end > start);
  const helper = asset.slice(start, end);
  const converterStart = asset.indexOf('function Convert-PcControlCreationDateUtc(');
  const converterEnd = asset.indexOf('function Stop-PcControlProcessDescendants(', converterStart);
  assert.ok(converterStart >= 0 && converterEnd > converterStart);
  const converter = asset.slice(converterStart, converterEnd);
  assert.ok(converter.includes('$Value -is [DateTime]'));
  assert.ok(converter.includes('ManagementDateTimeConverter]::ToDateTime'));
  assert.ok(converter.includes('[DateTime]::Parse'));
  assert.ok(helper.includes('[DateTime]$RootStartedAt'));
  assert.ok(helper.includes('[DateTime]$RootExitedAt'));
  assert.ok(converter.includes('return $Value.ToUniversalTime()'));
  assert.ok(converter.includes('$parsedDmtf = [Management.ManagementDateTimeConverter]::ToDateTime($text)'));
  assert.ok(converter.includes('return $parsedDmtf.ToUniversalTime()'));
  assert.ok(helper.includes('Convert-PcControlCreationDateUtc $child.CreationDate'));
  assert.ok(helper.includes('Convert-PcControlCreationDateUtc $current.CreationDate'));
  assert.ok(helper.includes('$rootStartUtc = $RootStartedAt.ToUniversalTime()'));
  assert.ok(helper.includes('$rootExitUtc = $RootExitedAt.ToUniversalTime()'));
  assert.ok(helper.includes('$createdUtc -lt $rootStartUtc'));
  assert.ok(helper.includes('$createdUtc -gt $rootExitUtc'));
  assert.ok(helper.includes('$currentCreatedUtc -ne $entry.CreatedAtUtc'));
  assert.ok(helper.includes('Convert-PcControlCreationDateUtc $child.CreationDate'));
  assert.ok(helper.includes('$RootExitedAt.ToUniversalTime()'));
  const exec = asset.slice(end, asset.indexOf('function Perform-PcControl(', end));
  assert.ok(exec.includes('[MelPcJobObject]::CreateKillOnClose()'));
  assert.ok(exec.includes('[MelPcJobObject]::Assign($job,$p.Handle)'));
  assert.ok(exec.includes('[MelPcJobObject]::Terminate($job,0)'));
});


test('Windows fixture executes native DateTime and DMTF creation-time conversions', async () => {
  const fixture = await readFile(new URL('../tests/windows/companion-system-exec-liveness-smoke.ps1', import.meta.url), 'utf8');
  assert.ok(fixture.includes('CREATION_DATE_NATIVE_DMTF_MISMATCH'));
  assert.ok(fixture.includes('CREATION_DATE_INVALID_VALUE_ACCEPTED'));
  assert.ok(fixture.includes('ToDmtfDateTime($creationSample)'));
  assert.ok(fixture.includes('PASS: native DateTime and DMTF process creation times normalize to the same UTC instant.'));
});


test('Windows fixture proves reused PIDs and out-of-lifetime processes are never terminated', async () => {
  const fixture = await readFile(new URL('../tests/windows/companion-system-exec-liveness-smoke.ps1', import.meta.url), 'utf8');
  assert.ok(fixture.includes('MelPidReuseRows'));
  assert.ok(fixture.includes('MelPidReuseCurrent'));
  assert.ok(fixture.includes('PID_REUSE_CANDIDATE_COUNT_WRONG'));
  assert.ok(fixture.includes('PID_REUSE_GUARD_FAILED'));
  assert.ok(fixture.includes("($global:MelPidReuseStopped -join ',') -ne '7100,7150'"));
  assert.ok(fixture.includes('PASS: reused PIDs and out-of-lifetime processes are never terminated.'));
});


test('system.exec rechecks remote command authorization and kills descendants on revocation', async () => {
  const execStart = asset.indexOf('function PcControl-SystemExec(');
  const execEnd = asset.indexOf('function Perform-PcControl(', execStart);
  const performStart = execEnd;
  const performEnd = asset.indexOf('function Assert-ActiveRemoteCommand(', performStart);
  assert.ok(execStart >= 0 && execEnd > execStart && performEnd > performStart);
  const exec = asset.slice(execStart, execEnd);
  const perform = asset.slice(performStart, performEnd);
  const authorization = asset.slice(performEnd, asset.indexOf('function Assert-LocalRemoteAccess(', performEnd));
  assert.ok(exec.includes('Assert-ActiveRemoteCommand $commandId'));
  assert.ok(exec.includes('$authorizationClock.ElapsedMilliseconds -ge 1000'));
  assert.ok(exec.includes('[MelPcJobObject]::Terminate($job,1)'));
  assert.ok(exec.includes('Assert-LocalPowerShellOptIn'));
  assert.ok(perform.includes('PcControl-SystemExec $payload $commandId'));
  assert.ok(authorization.includes('COMPUTER_REMOTE_COMMAND_REVOKED'));
  const fixture = await readFile(new URL('../tests/windows/companion-system-exec-liveness-smoke.ps1', import.meta.url), 'utf8');
  assert.ok(fixture.includes('revocation-fixture-001'));
  assert.ok(fixture.includes('COMPUTER_REMOTE_COMMAND_REVOKED'));
  assert.ok(fixture.includes('REVOKED_COMMAND_DESCENDANT_STILL_RUNNING'));
  assert.ok(fixture.includes('PASS: owner revocation during system.exec terminates the real child process tree'));
});


test('system.exec enforces local grant revocation during a running command', async () => {
  const localAccessStart = asset.indexOf('function Assert-LocalRemoteAccess {');
  const localAccessEnd = asset.indexOf('function Assert-UnattendedCapturePermission {', localAccessStart);
  const remoteStart = asset.indexOf('function Assert-ActiveRemoteCommand(');
  const remoteEnd = localAccessStart;
  assert.ok(localAccessStart >= 0 && localAccessEnd > localAccessStart && remoteEnd > remoteStart);
  const localAccess = asset.slice(localAccessStart, localAccessEnd);
  const remote = asset.slice(remoteStart, remoteEnd);
  assert.ok(localAccess.includes('$current.remote_access_enabled -isnot [bool] -or -not $current.remote_access_enabled'));
  assert.ok(localAccess.includes('$null -eq $current -or $current -is [array]'));
  assert.match(localAccess,/catch\s*\{\s*throw "REMOTE_ACCESS_DISABLED_LOCALLY"/);
  assert.ok(remote.includes('Assert-LocalRemoteAccess'));
  assert.ok(remote.includes('COMPUTER_CONTROL_CHECK_UNAVAILABLE'));
  const fixture = await readFile(new URL('../tests/windows/companion-system-exec-liveness-smoke.ps1', import.meta.url), 'utf8');
  assert.ok(fixture.includes('$script:ConfigPath=$localGrantPath'));
  assert.ok(fixture.includes("@{remote_access_enabled=$true;allowed_apps=@('powershell')}"));
  assert.ok(fixture.includes('remote_access_enabled'));
  assert.ok(fixture.includes('$authorizationNode.Extent.Text'));
  assert.ok(fixture.includes("'Assert-LocalRemoteAccess'"));
  assert.ok(fixture.includes("$localRevokeCommand="));
  const localCommand = fixture.match(/^\$localRevokeCommand=.*$/m)?.[0];
  assert.ok(localCommand, 'local revocation command fixture must exist');
  assert.match(localCommand, /WriteAllText\('\$localGrantPath','\{.*remote_access_enabled.*true,.*allowed_apps.*notepad.*\}'\)/);
  assert.doesNotMatch(localCommand, /allowed_apps.*powershell/, 'revocation fixture must remove the PowerShell opt-in');
  assert.ok(fixture.includes('LOCAL_POWERSHELL_OPT_IN_REQUIRED'));
  assert.ok(fixture.includes('LOCAL_POWERSHELL_REVOKED_COMMAND_DESCENDANT_STILL_RUNNING'));
  assert.ok(fixture.includes('PASS: dedicated PowerShell opt-in revocation is re-read during system.exec and terminates the real child process tree.'));
  assert.ok(localCommand.indexOf('Start-Process') < localCommand.indexOf('remote_access_enabled'));
});


test('owner direct system.exec is server-gated and locally revocable by the PowerShell opt-in', async () => {
  const api = await readFile(new URL('../src/devices/computer-companion-api.js', import.meta.url), 'utf8');
  const ownerPcControl = api.slice(api.indexOf('async function ownerPcControl'), api.indexOf('async function ownerSovereigntyCommand'));
  assert.match(ownerPcControl, /PC_CONTROL_ACTIONS/);
  const proofActions = api.slice(api.indexOf('const PC_CONTROL_PROOF_ACTIONS=new Set('), api.indexOf('async function authorizeOwnerOrPcProof'));
  assert.ok(proofActions.length > 0, 'OIDC proof allowlist must exist');
  assert.equal(proofActions.includes('"system.exec"'), false, 'arbitrary PowerShell must never be available to scheduled OIDC workflows');
  assert.match(ownerPcControl, /action==="system\.exec"[\s\S]+POWERSHELL_OWNER_AUTH_REQUIRED/);
  assert.match(ownerPcControl, /device\.allowed_apps\.includes\("powershell"\)/);
  assert.match(ownerPcControl, /engine_heartbeat_at/);
  assert.match(ownerPcControl, /require_local_powershell_permission:true/);
  const directExec = asset.slice(asset.indexOf('function PcControl-SystemExec('), asset.indexOf('function Perform-PcControl('));
  assert.match(directExec, /require_local_powershell_permission/);
  assert.match(directExec, /Assert-LocalPowerShellOptIn/);
  assert.match(directExec, /Assert-ActiveRemoteCommand/);
  assert.match(asset, /function Assert-LocalPowerShellOptIn/);
});

test('extended desktop actions remain locally scoped to the target app allowlist', () => {
  const policy = asset.slice(asset.indexOf('function Test-SignedControlSession'), asset.indexOf('function Write-SignedProposalDiagnostic'));
  assert.match(policy, /\$Taskbar -or \$WindowTarget -or \$AltTab/);
  assert.match(policy, /Get-SignedControlGrant -Extended/);
  assert.match(policy, /if \(\$current\.allowed_apps -contains "explorer"\) \{ return \$true \}/);
  assert.match(policy, /\$app -notin @\("notepad","calculator","explorer","msedge","chrome","firefox","powershell"\)/);
  assert.match(policy, /\$current\.allowed_apps -notcontains \$app/);
  assert.match(policy, /Test-SignedPowerShellTerminal -WindowTitle/);
  assert.match(policy, /terminal_not_exclusively_powershell/);
});


test('Firefox paste binds local focus across authorization, checks clipboard presence and never claims insertion', () => {
  const helper = asset.slice(asset.indexOf('function Get-SignedFirefoxPasteTarget'),asset.indexOf('function Get-SignedControlGrant'));
  assert.match(helper,/HasKeyboardFocus/);
  assert.match(helper,/IsReadOnly/);
  assert.match(helper,/GetRuntimeId/);
  assert.doesNotMatch(helper,/GetText\(|\.Current\.Value|GetDataObject\(|Write-Output|Write-Host/);
  const action=asset.slice(asset.indexOf('function Invoke-SignedProposal'),asset.indexOf('function Poll-SignedProposalOnce'));
  const target=action.indexOf('$pasteTarget = Get-SignedFirefoxPasteTarget');
  const auth=action.indexOf('/proposals/control-state?request_id=');
  const clipboard=action.indexOf('[System.Windows.Forms.Clipboard]::ContainsText()');
  const send=action.indexOf('SendWait($send)');
  assert.ok(target>=0&&target<auth&&auth<clipboard&&clipboard<send);
  assert.match(action,/\$guardedPaste = .*"CTRL\+V".*"firefox"/);
  const guard=action.slice(action.indexOf('if ($guardedPaste) {',auth),send);
  assert.match(guard,/SIGNED_PROPOSAL_PASTE_CLIPBOARD_NO_TEXT/);
  assert.match(guard,/SIGNED_PROPOSAL_PASTE_CLIPBOARD_CHANGED/);
  assert.equal((guard.match(/Assert-SignedFirefoxPasteTarget/g)||[]).length,2);
  assert.doesNotMatch(guard,/Clipboard\]::GetText|Clipboard\]::GetDataObject|SetClipboard|SetText\(/);
  assert.match(guard,/\$localVerification = "unconfirmed"/);
  assert.match(action,/if\(-not \$guardedPaste -and -not \$isWindowAction/);
});


test('receipt HTTP diagnostics remain numeric, bounded and do not alter receipt delivery', () => {
  const start = asset.indexOf('function Flush-SignedProposalReceipt');
  const end = asset.indexOf('function Poll-SignedProposalOnce', start);
  const flush = asset.slice(start, end);
  assert.match(flush, /\$httpStatus = \[int\]\$_\.Exception\.Response\.StatusCode/);
  assert.match(flush, /\$httpStatus -ge 400 -and \$httpStatus -le 599/);
  assert.match(flush, /\$script:SignedReceiptHttpStatus = \$null/);
  assert.match(flush, /SIGNED_PROPOSAL_RECEIPT_DELIVERY_UNCONFIRMED/);
  assert.doesNotMatch(flush, /ErrorDetails|GetResponseStream/);
  assert.match(asset, /\$diag\.receipt_http_status = \$script:SignedReceiptHttpStatus/);
  assert.equal(asset, packaged);
});


test('wake diagnostics classify only fixed failure codes without changing HTTP fallback', () => {
  const start = asset.indexOf('function Get-ProposalWakeFailure(');
  const end = asset.indexOf('function Invoke-MelJson', start);
  assert.ok(start >= 0 && end > start);
  const wake = asset.slice(start, end);
  assert.match(wake, /Get-ProposalWakeFailure \$_\.Exception \$script:ProposalWakePhase/);
  assert.match(wake, /\$script:ProposalWakePhase = "receive"/);
  assert.match(wake, /ConnectAsync/);
  assert.match(wake, /ReceiveAsync/);
  assert.doesNotMatch(wake, /\.Exception\.Message|\.Response\.GetResponseStream|\.InnerException\.Message/);
  for (const code of ['wake_dns_failure','wake_tls_failure','wake_http_rejected','wake_network_failure','wake_protocol_error','wake_receive_failure','wake_connect_failure']) assert.ok(wake.includes(code));
  assert.equal(asset, packaged);
});

test('Task Scheduler MMC snap-in is a fixed administrative tool, not arbitrary installed-app launch', () => {
  const resolver=asset.slice(asset.indexOf('function Resolve-SignedApp'),asset.indexOf('function Get-EffectiveLocalPaths'));
  assert.match(resolver,/Planificateur de tâches[\s\S]+Task Scheduler[\s\S]+taskschd\.msc[\s\S]+allow_installed_apps[\s\S]+allowed_apps -notcontains "explorer"[\s\S]+SIGNED_PROPOSAL_ADMIN_TOOLS_NOT_ENABLED/);
  assert.match(resolver,/id="mmc\.exe"; arguments="taskschd\.msc"; admin_tool=\$true/);
  const adminStart=asset.indexOf('function Get-SignedAdminToolName');
  const adminEnd=asset.indexOf('\nfunction ',adminStart+1);
  const admin=asset.slice(adminStart,adminEnd);
  assert.match(admin,/\$ProcessName -cne "mmc"/);
  assert.match(admin,/Planificateur de tâches/);
  assert.match(admin,/Task Scheduler/);
  const action=asset.slice(asset.indexOf('function Invoke-SignedProposal'),asset.indexOf('function Poll-SignedProposalOnce'));
  assert.match(action,/\$consentReason -cne "admin_tool_requires_confirmation"/);
  assert.match(action,/\$current\['admin_tool'\][\s\S]+ArgumentList \$current\.arguments/);
  assert.doesNotMatch(admin,/return \$true/);
});

test('MMC administrative UI remains per-action owner-confirmed despite an extended desktop grant', () => {
  const policy=asset.slice(asset.indexOf('function Test-SignedControlSession'),asset.indexOf('function Write-SignedProposalDiagnostic'));
  assert.match(policy,/\$launch\['admin_tool'\][\s\S]+admin_tool_requires_confirmation[\s\S]+return \$false/);
  assert.match(policy,/Get-SignedAdminToolName \$foreground \$processName/);
  assert.match(policy,/admin_tool_requires_confirmation[\s\S]+return \$false/);
  const action=asset.slice(asset.indexOf('function Invoke-SignedProposal'),asset.indexOf('function Poll-SignedProposalOnce'));
  assert.match(action,/Confirm-SignedAction/);
  assert.match(action,/\/proposals\/control-state\?request_id=/);
  assert.match(action,/Test-SignedControlSession \$session \$grantTarget/);
});

test('taskbar clicks require both fresh foreground process and window identity', async () => {
  const api=await readFile(new URL('../src/devices/computer-companion-api.js',import.meta.url),'utf8');
  const readonly=await readFile(new URL('../src/devices/companion-mcp-readonly.js',import.meta.url),'utf8');
  assert.match(api,/isTaskbarClick\|\|isAltTab\)\&\&\(expectedWindow===undefined\|\|expected===undefined\)/);
  assert.match(readonly,/windows\.taskbar\.click.*expected_process and expected_window/);
  assert.match(readonly,/args\.action === "windows\.taskbar\.click" && \(args\.expected_window === undefined \|\| args\.expected_process === undefined\)/);
});

test('execution cycle releases exclusive native lease before every retry delay', () => {
  const start = asset.lastIndexOf('while (-not $script:MelExitRequested) {');
  assert.ok(start >= 0);
  const loop = asset.slice(start, asset.indexOf('if ($script:ExpressUiWatch) { $script:ExpressUiWatch.Dispose() }', start));
  const split = loop.lastIndexOf('} finally {');
  // The actual per-cycle finally precedes the outer supervision finally.
  const cycleFinally = loop.indexOf('} finally {', loop.indexOf('$failureState = "supervision_failed"'));
  assert.ok(cycleFinally > 0 && split >= cycleFinally);
  const body = loop.slice(0, cycleFinally);
  const tail = loop.slice(cycleFinally);
  assert.match(body, /\$retryDelayMs = 0\s+try \{/);
  assert.doesNotMatch(body, /Start-Sleep\b/);
  assert.match(body, /\$retryDelayMs = 2000\s+continue/);
  assert.match(body, /\$retryDelayMs = 3000\s+continue/);
  assert.match(tail, /\$executionCycle\.Dispose\(\) \}\s+if \(\$retryDelayMs -gt 0\) \{ Start-Sleep -Milliseconds \$retryDelayMs \}/);
  assert.ok(body.includes('Release-CompanionQueueBlockers'));
  assert.ok(!body.includes('execution_intent_pending'));
  assert.ok(!body.includes('local_slot_quarantined'));
  assert.ok(body.includes('if ($script:LocalStatusRemoteHalted)'));
  assert.ok(body.indexOf('Complete-ViaExecutionIntent') < body.indexOf('Poll-SignedProposalOnce'));
});

test('native signed receipt cleanup follows exact durable ACK archive readback', () => {
  const start = asset.indexOf('function Flush-SignedProposalReceipt');
  const end = asset.indexOf('function Poll-SignedProposalOnce',start);
  const flush = asset.slice(start,end);
  const ack = flush.indexOf('SIGNED_PROPOSAL_RECEIPT_ACK_INVALID');
  const archive = flush.indexOf('Save-CommandResult $record $archive');
  const readback = flush.indexOf('SIGNED_PROPOSAL_ARCHIVE_READBACK_MISMATCH');
  const original = flush.indexOf('SIGNED_PROPOSAL_ARCHIVE_ACTIVE_JOURNAL_CHANGED');
  const retire = flush.indexOf('[IO.File]::Delete($journal)');
  const ownedAck = flush.indexOf('$script:LastSignedReceiptAckId =');
  const intentComplete = flush.indexOf('\n      Complete-ViaExecutionIntent', ownedAck);
  const settled = flush.indexOf('$script:LastSignedReceiptAckId =', retire);
  assert.ok(ack >= 0 && ack < archive && archive < readback && readback < original && original < ownedAck && ownedAck < intentComplete && intentComplete < retire && retire < settled);
  assert.match(flush,/if \(\$null -ne \$script:OwnedExecutionIntent -and\s+\$script:OwnedExecutionIntent\.lane -ceq "signed" -and\s+\$script:OwnedExecutionIntent\.request_id -ceq \[string\]\$body\.request_id\) \{\s+\$script:LastSignedReceiptAckId = \[string\]\$body\.request_id\s+Complete-ViaExecutionIntent\s+\}/);
  assert.match(flush,/receipt_ciphertext_b64=\[Convert\]::ToBase64String\(\$encrypted\)/);
  assert.match(flush,/if \(!\$archivePresent\) \{[\s\S]+SIGNED_PROPOSAL_RECEIPT_ACK_INVALID[\s\S]+Save-CommandResult \$record \$archive/);
  assert.ok(flush.indexOf('if (!$archivePresent)') < flush.indexOf('ToUnixTimeSeconds() - [long]$body.issued_at'));
  assert.ok(flush.indexOf('if (!$archivePresent)') < flush.indexOf('Invoke-MelJson -Path "/api/computer/v1/proposals/receipt"'));
  assert.match(flush,/ack_executed=\[bool\]\$body\.executed/);
  assert.match(flush,/\$saved\.ack_executed -isnot \[bool\]/);
  assert.match(flush,/\$saved\.receipt_ciphertext_b64 -cne \$record\.receipt_ciphertext_b64/);
  assert.match(flush,/ProtectedData\]::Unprotect\(\[IO.File\]::ReadAllBytes\(\$archive\)/);
  assert.doesNotMatch(flush,/\[IO.File\]::Delete\(\$archive\)|Remove-Item[^\n]*\$archive/);
  assert.equal(asset,packaged);
});


test('catalog desktop authorization is separate from legacy grant and sensitive tools', async () => {
  const grant = asset.slice(asset.indexOf('function Test-SignedCatalogGrant'),asset.indexOf('function Save-SignedControlGrant'));
  assert.ok(grant.includes('$current.remote_access_enabled -ne $true'));
  assert.ok(grant.includes('$current.allow_installed_apps -ne $true'));
  assert.ok(grant.includes('$session -cne (Get-SignedControlGrant -Extended)'));
  assert.ok(grant.includes('$grant.catalog_apps -eq $true'));
  const catalog=asset.slice(asset.indexOf('function Get-SignedCatalogExecutable'),asset.indexOf('function Resolve-SignedApp'));
  for (const token of ['System.Link.TargetParsingPath','GetFullPath','Test-Path -LiteralPath','GetOwnerSid','SessionId','MainModule.FileName','Get-StartApps','MEL-Companion','pwsh','mmc']) assert.ok(catalog.includes(token),token);
  const policy = asset.slice(asset.indexOf('function Test-SignedControlSession'), asset.indexOf('function Write-SignedProposalDiagnostic'));
  assert.ok(policy.includes('Test-SignedCatalogGrant $current $session'));
  assert.ok(policy.includes('Test-SignedCatalogProcess $targetPid'));
  const action=asset.slice(asset.indexOf('function Invoke-SignedProposal'),asset.indexOf('function Poll-SignedProposalOnce'));
  assert.ok(action.includes("Start-Process -FilePath $current['catalog_path'] -ErrorAction Stop"));
  assert.ok(action.includes("$current['catalog_path'] -cne $launch['catalog_path']"));
  const native=await readFile(new URL('../windows-companion/MEL-Companion.cs',import.meta.url),'utf8');
  assert.ok(native.includes('HasCatalogControlGrant() != catalogRequested'));
  assert.ok(native.includes('{"catalog_apps", catalogRequested}'));
  assert.ok(native.includes('!MelApp.HasCatalogControlGrant()'));
  assert.ok(native.includes('MessageBoxDefaultButton.Button2'));
});

test('native catalog permission checks one grant snapshot and distinguishes legacy consent', async () => {
  const native=await readFile(new URL('../windows-companion/MEL-Companion.cs',import.meta.url),'utf8');
  const validate=native.slice(native.indexOf('static bool IsSignedControlGrant('),native.indexOf('public static bool HasSignedControlGrant('));
  for (const token of ['"device"','"server"','Guid.TryParseExact','"desktop_v2"']) assert.ok(validate.includes(token),token);
  const grant=native.slice(native.indexOf('public static bool HasCatalogControlGrant()'),native.indexOf('public static void SavePermissions('));
  assert.equal(grant.split('File.ReadAllText(').length-1,1);
  assert.ok(grant.includes('IsSignedControlGrant(grant, true)'));
  assert.ok(grant.includes('value is bool && (bool)value'));
  assert.ok(!grant.includes('HasSignedControlGrant(true)'));
  const initial=native.slice(native.indexOf('generalAccess.Checked=remoteAccess.Checked'),native.indexOf('generalAccess.CheckedChanged+='));
  assert.ok(initial.includes('MelApp.HasCatalogControlGrant()'));
  assert.ok(native.includes('pilotage général non autorisé'));
});
