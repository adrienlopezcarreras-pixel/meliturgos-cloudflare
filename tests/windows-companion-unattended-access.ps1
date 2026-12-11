$ErrorActionPreference = 'Stop'
$source = Get-Content -Raw -Encoding UTF8 -LiteralPath 'assets/MEL-Computer-Companion.ps1'
$packaged = Get-Content -Raw -Encoding UTF8 -LiteralPath 'dist/MEL-Computer-Companion.ps1'
if ($source -cne $packaged) { throw 'UNATTENDED_COMPANION_SOURCE_DIST_DIVERGENCE' }

# Administrative MMC launches must return a completed receipt only after a
# live mmc.exe process exposes a real top-level window.
if (-not $source.Contains('Start-Process -FilePath $current.id -ArgumentList $current.arguments -PassThru -ErrorAction Stop')) { throw 'ADMIN_MMC_LAUNCH_MISSING_PROCESS_HANDLE' }
if (-not $source.Contains('$adminProcess.MainWindowHandle -ne [IntPtr]::Zero')) { throw 'ADMIN_MMC_WINDOW_HANDLE_NOT_VERIFIED' }
if (-not $source.Contains('SIGNED_PROPOSAL_ADMIN_WINDOW_NOT_CONFIRMED')) { throw 'ADMIN_MMC_UNCONFIRMED_LAUNCH_NOT_FAILED' }
if (-not $source.Contains('$localVerification="matched"')) { throw 'ADMIN_MMC_VERIFICATION_SUCCESS_MARKER_MISSING' }

$start = $source.IndexOf('function Assert-LocalRemoteAccess {')
$end = $source.IndexOf('function Perform-Step(', $start)
if ($start -lt 0 -or $end -le $start) { throw 'UNATTENDED_COMPANION_GUARDS_MISSING' }
. ([ScriptBlock]::Create($source.Substring($start,$end-$start)))

$viewStart = $source.IndexOf('function Process-Command($command) {')
if ($viewStart -lt 0) { throw 'UNATTENDED_VIEW_HANDLER_MISSING' }
$view = $source.Substring($viewStart)
if ($view.Contains('MessageBox]::Show')) { throw 'UNATTENDED_VIEW_REQUIRES_LOCAL_DIALOG' }
if (-not $view.Contains('Assert-UnattendedCapturePermission')) { throw 'UNATTENDED_VIEW_OWNER_SWITCH_MISSING' }

$ConfigPath = Join-Path ([IO.Path]::GetTempPath()) ('mel-unattended-permissions-' + [guid]::NewGuid().ToString('N') + '.json')
try {
  $script:MelExitRequested = $false
  '{"remote_access_enabled":true}' | Set-Content -Encoding UTF8 -LiteralPath $ConfigPath
  Assert-UnattendedCapturePermission

  '{"remote_access_enabled":false}' | Set-Content -Encoding UTF8 -LiteralPath $ConfigPath
  try {
    Assert-UnattendedCapturePermission
    throw 'UNATTENDED_ACCESS_SUCCEEDED_WITH_SWITCH_OFF'
  } catch {
    if ($_.Exception.Message -ne 'REMOTE_ACCESS_DISABLED_LOCALLY') { throw }
  }

  '{"remote_access_enabled":true}' | Set-Content -Encoding UTF8 -LiteralPath $ConfigPath
  $script:MelExitRequested = $true
  try {
    Assert-UnattendedCapturePermission
    throw 'UNATTENDED_ACCESS_IGNORED_LOCAL_STOP'
  } catch {
    if ($_.Exception.Message -ne 'SCREENSHOT_LOCAL_STOP_ACTIVE') { throw }
  }

  Remove-Item -LiteralPath $ConfigPath -Force
  $script:MelExitRequested = $false
  try {
    Assert-UnattendedCapturePermission
    throw 'UNATTENDED_ACCESS_SUCCEEDED_WITH_CONFIG_MISSING'
  } catch {
    if ($_.Exception.Message -ne 'REMOTE_ACCESS_DISABLED_LOCALLY') { throw }
  }
}
finally {
  $script:MelExitRequested = $false
  Remove-Item -LiteralPath $ConfigPath -Force -ErrorAction SilentlyContinue
}
Write-Host 'COMPANION_UNATTENDED_OWNER_OPT_IN_AND_REVOKE_OK'


# Exercise the actual resolver in Windows PowerShell using temporary permissions.
# Never launch an executable or query the installed-app catalog in these cases.
$aliasStart = $source.IndexOf('function Resolve-App(')
$aliasEnd = $source.IndexOf('function Get-EffectiveLocalPaths(', $aliasStart)
if ($aliasStart -lt 0 -or $aliasEnd -le $aliasStart) { throw 'SIGNED_APP_RESOLVER_MISSING' }
. ([ScriptBlock]::Create($source.Substring($aliasStart,$aliasEnd-$aliasStart)))
$ConfigPath = Join-Path ([IO.Path]::GetTempPath()) ('mel-alias-permissions-' + [guid]::NewGuid().ToString('N') + '.json')
$cases = @(
  @{alias='Bloc-notes';id='notepad';exe='notepad.exe'},
  @{alias='Bloc notes';id='notepad';exe='notepad.exe'},
  @{alias='Notepad';id='notepad';exe='notepad.exe'},
  @{alias='Calculatrice';id='calculator';exe='calc.exe'},
  @{alias='Calculator';id='calculator';exe='calc.exe'},
  @{alias='Explorateur';id='explorer';exe='explorer.exe'},
  @{alias='Explorateur de fichiers';id='explorer';exe='explorer.exe'},
  @{alias='Explorateur Windows';id='explorer';exe='explorer.exe'},
  @{alias='Windows Explorer';id='explorer';exe='explorer.exe'},
  @{alias='File Explorer';id='explorer';exe='explorer.exe'},
  @{alias='Explorer';id='explorer';exe='explorer.exe'},
  @{alias='Microsoft Edge';id='msedge';exe='msedge.exe'},
  @{alias='msedge';id='msedge';exe='msedge.exe'},
  @{alias='Google Chrome';id='chrome';exe='chrome.exe'},
  @{alias='Chrome';id='chrome';exe='chrome.exe'},
  @{alias='Mozilla Firefox';id='firefox';exe='firefox.exe'},
  @{alias='Firefox';id='firefox';exe='firefox.exe'},
  @{alias='PowerShell';id='powershell';exe='powershell.exe'},
  @{alias='Windows PowerShell';id='powershell';exe='powershell.exe'},
  @{alias='powershell.exe';id='powershell';exe='powershell.exe'}
)
function Get-SignedAppDenial([string]$candidate) {
  try { $null = Resolve-SignedApp $candidate; return $null }
  catch { return [string]$_.Exception.Message }
}
try {
  foreach ($case in $cases) {
    @{allowed_apps=@($case.id);allow_installed_apps=$false} | ConvertTo-Json -Compress | Set-Content -Encoding UTF8 -LiteralPath $ConfigPath
    $resolved = Resolve-SignedApp $case.alias
    if ($resolved.name -cne $case.id -or $resolved.id -cne $case.exe -or $resolved.ContainsKey('item')) { throw "SIGNED_APP_ALIAS_WRONG:$($case.alias)" }
    @{allowed_apps=@();allow_installed_apps=$true} | ConvertTo-Json -Compress | Set-Content -Encoding UTF8 -LiteralPath $ConfigPath
    try {
      $null = Resolve-SignedApp $case.alias
      throw "SIGNED_APP_ALIAS_BYPASSED_ALLOWLIST:$($case.alias)"
    } catch {
      if ($_.Exception.Message -ne 'APP_OUTSIDE_LOCAL_ALLOWLIST') { throw }
    }
  }
  @{allowed_apps=@('notepad');allow_installed_apps=$false} | ConvertTo-Json -Compress | Set-Content -Encoding UTF8 -LiteralPath $ConfigPath
  try {
    $null=Resolve-SignedApp 'PowerShell'
    throw 'SIGNED_POWERSHELL_DEFAULT_ALLOW_BYPASSED'
  } catch {
    if ($_.Exception.Message -ne 'APP_OUTSIDE_LOCAL_ALLOWLIST') { throw }
  }
  @{allowed_apps=@('notepad');allow_installed_apps=$false} | ConvertTo-Json -Compress | Set-Content -Encoding UTF8 -LiteralPath $ConfigPath
  foreach ($unknown in @('notepad.exe','Bloc-notes inconnu','C:\Windows\notepad.exe')) {
    $denial = Get-SignedAppDenial $unknown
    if ([string]::IsNullOrWhiteSpace($denial) -or $denial.IndexOf('SIGNED_PROPOSAL_INSTALLED_APPS_NOT_ENABLED',[StringComparison]::Ordinal) -lt 0) {
      throw ('SIGNED_APP_UNKNOWN_ALIAS_WRONG_DENIAL:' + $unknown + ':' + [string]$denial)
    }
  }
} finally {
  Remove-Item -LiteralPath $ConfigPath -Force -ErrorAction SilentlyContinue
}
# The fixed Task Scheduler MMC snap-in has its own existing owner-controlled
# installed-apps opt-in. No arbitrary MMC console or executable path is accepted.
@{allowed_apps=@('explorer');allow_installed_apps=$true} | ConvertTo-Json -Compress | Set-Content -Encoding UTF8 -LiteralPath $ConfigPath
$adminTool=Resolve-SignedApp 'taskschd.msc'
$expectedTaskSchedulerName = 'Planificateur de t' + [char]0x00e2 + 'ches'
if ($adminTool.name -cne $expectedTaskSchedulerName -or $adminTool.id -cne 'mmc.exe' -or $adminTool.arguments -cne 'taskschd.msc' -or $adminTool.admin_tool -ne $true) { throw ('SIGNED_TASK_SCHEDULER_ALIAS_WRONG:' + ($adminTool | ConvertTo-Json -Compress)) }
foreach ($config in @(
  @{allowed_apps=@('explorer');allow_installed_apps=$false},
  @{allowed_apps=@();allow_installed_apps=$true}
)) {
  $config | ConvertTo-Json -Compress | Set-Content -Encoding UTF8 -LiteralPath $ConfigPath
  $denial = Get-SignedAppDenial 'Task Scheduler'
  if ($denial -ne 'SIGNED_PROPOSAL_ADMIN_TOOLS_NOT_ENABLED') { throw ('SIGNED_TASK_SCHEDULER_WRONG_DENIAL:' + [string]$denial) }
}
@{allowed_apps=@();allow_installed_apps=$false} | ConvertTo-Json -Compress | Set-Content -Encoding UTF8 -LiteralPath $ConfigPath
$denial = Get-SignedAppDenial 'services.msc'
if ($denial -ne 'SIGNED_PROPOSAL_INSTALLED_APPS_NOT_ENABLED') { throw ('SIGNED_ARBITRARY_MMC_WRONG_DENIAL:' + [string]$denial) }
Write-Host 'COMPANION_EXACT_FR_EN_APP_ALIASES_AND_DENIALS_OK'


# PowerShell variables are case-insensitive. The modifier loop must not mutate
# the signing-key parameter. Parse the real function, and execute just the
# loop header with a harmless body (no keyboard input, no device credentials).
$parseTokens = $null
$parseErrors = $null
$engineAst = [System.Management.Automation.Language.Parser]::ParseInput($source,[ref]$parseTokens,[ref]$parseErrors)
if ($parseErrors.Count -ne 0) { throw 'SIGNED_ENGINE_PARSE_FAILED' }
$proposalAst = $engineAst.Find({
  param($node)
  $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Invoke-SignedProposal'
},$true)
if (-not $proposalAst) { throw 'SIGNED_PROPOSAL_AST_MISSING' }
$loops = @($proposalAst.FindAll({
  param($node)
  $node -is [System.Management.Automation.Language.ForEachStatementAst]
},$true))
if (@($loops | Where-Object { $_.Variable.VariablePath.UserPath -ieq 'Key' }).Count -ne 0) { throw 'SIGNED_PROPOSAL_SIGNING_KEY_SHADOWED' }
$modifierLoop = @($loops | Where-Object { $_.Variable.VariablePath.UserPath -ceq 'modifierVirtualKey' })
if ($modifierLoop.Count -ne 1) { throw 'SIGNED_PROPOSAL_MODIFIER_LOOP_MISSING' }
$fixture = [scriptblock]::Create('param([byte[]]$Key) foreach (' + $modifierLoop[0].Variable.Extent.Text + ' in ' + $modifierLoop[0].Condition.Extent.Text + ') { $null = 0 }; [Convert]::ToBase64String($Key)')
$fakeKey = [byte[]](1..32)
$expected = [Convert]::ToBase64String($fakeKey)
if ((& $fixture $fakeKey) -cne $expected) { throw 'SIGNED_PROPOSAL_SIGNING_KEY_MUTATED' }
Write-Host 'COMPANION_ALT_TAB_SIGNING_KEY_UNCHANGED_OK'


# No real window control: validate the exact passive foreground predicate.
$activationStart=$source.IndexOf('# Never make a native activation request')
$activationEnd=$source.IndexOf('$currentActivationThread=', $activationStart)
if ($activationStart -lt 0 -or $activationEnd -le $activationStart) { throw 'SIGNED_ACTIVATION_SECTION_MISSING' }
$activationSource=$source.Substring($activationStart,$activationEnd-$activationStart)
$predicate='(?m)if \((\$active -ne \[IntPtr\]::Zero -and \$active -ne \$foreground -and \$active -ne \$activationWindow)\) \{'
$predicates=[regex]::Matches($activationSource,$predicate)
if ($predicates.Count -ne 2) { throw 'SIGNED_ACTIVATION_FOREIGN_WINDOW_GUARD_MISSING' }
$check=[scriptblock]::Create('param([IntPtr]$active,[IntPtr]$foreground,[IntPtr]$activationWindow) ('+$predicates[0].Groups[1].Value+')')
$original=[IntPtr]101
$target=[IntPtr]202
if ((& $check ([IntPtr]::Zero) $original $target) -or (& $check $original $original $target) -or (& $check $target $original $target)) { throw 'SIGNED_ACTIVATION_EXPECTED_TRANSITION_REJECTED' }
if (-not (& $check ([IntPtr]303) $original $target)) { throw 'SIGNED_ACTIVATION_FOREIGN_WINDOW_NOT_BLOCKED' }
Write-Host 'COMPANION_ACTIVATION_PASSIVE_FOREGROUND_GUARD_OK'


# Test the Windows Terminal host identity without sending any input or
# launching a shell. A title alone is insufficient: the process tree must
# contain exactly one PowerShell shell and no competing interactive shell.
$terminalStart = $source.IndexOf('function Test-SignedPowerShellTerminal(')
$terminalEnd = $source.IndexOf('function Test-SignedControlSession(', $terminalStart)
if ($terminalStart -lt 0 -or $terminalEnd -le $terminalStart) { throw 'SIGNED_POWERSHELL_TERMINAL_HELPER_MISSING' }
. ([ScriptBlock]::Create($source.Substring($terminalStart,$terminalEnd-$terminalStart)))
$powerShellTree = @(
  [pscustomobject]@{ ProcessId=101; ParentProcessId=100; Name='OpenConsole.exe' },
  [pscustomobject]@{ ProcessId=102; ParentProcessId=101; Name='powershell.exe' }
)
if (-not (Test-SignedPowerShellTerminal -WindowTitle 'Windows PowerShell' -RootProcessId 100 -Processes $powerShellTree)) {
  throw 'SIGNED_POWERSHELL_TERMINAL_VALID_TREE_REJECTED'
}
$cmdTree = @(
  [pscustomobject]@{ ProcessId=101; ParentProcessId=100; Name='OpenConsole.exe' },
  [pscustomobject]@{ ProcessId=102; ParentProcessId=101; Name='cmd.exe' }
)
if (Test-SignedPowerShellTerminal -WindowTitle 'C:\\WINDOWS\\system32\\cmd.exe' -RootProcessId 100 -Processes $cmdTree) {
  throw 'SIGNED_CMD_TERMINAL_ACCEPTED_AS_POWERSHELL'
}
$mixedTree = @(
  [pscustomobject]@{ ProcessId=101; ParentProcessId=100; Name='OpenConsole.exe' },
  [pscustomobject]@{ ProcessId=102; ParentProcessId=101; Name='powershell.exe' },
  [pscustomobject]@{ ProcessId=103; ParentProcessId=100; Name='cmd.exe' }
)
if (Test-SignedPowerShellTerminal -WindowTitle 'Windows PowerShell' -RootProcessId 100 -Processes $mixedTree) {
  throw 'SIGNED_MIXED_TERMINAL_ACCEPTED_AS_POWERSHELL'
}
if (Test-SignedPowerShellTerminal -WindowTitle 'Windows PowerShell' -RootProcessId 100 -Processes @()) {
  throw 'SIGNED_EMPTY_TERMINAL_ACCEPTED_AS_POWERSHELL'
}
Write-Host 'COMPANION_WINDOWS_TERMINAL_POWERSHELL_IDENTITY_OK'


# Real Windows PowerShell subprocess smoke: no profile, no interactive window,
# no filesystem mutation, and no user configuration. This validates executable
# resolution plus stdout and exit-code propagation on the Windows runner.
$PowerShellSmokeConfig = Join-Path ([IO.Path]::GetTempPath()) ('mel-powershell-smoke-' + [guid]::NewGuid().ToString('N') + '.json')
try {
  @{allowed_apps=@('powershell')} | ConvertTo-Json -Compress | Set-Content -Encoding UTF8 -LiteralPath $PowerShellSmokeConfig
  $ConfigPath = $PowerShellSmokeConfig
  $resolvedPowerShell = Resolve-App 'powershell'
  if ($resolvedPowerShell -cne 'powershell.exe') { throw 'SIGNED_POWERSHELL_RESOLVER_WRONG_BINARY' }
  $powerShellCommand = Get-Command $resolvedPowerShell -ErrorAction Stop
  $stdout = & $powerShellCommand.Source -NoLogo -NoProfile -NonInteractive -Command "[Console]::Out.WriteLine('MEL_POWERSHELL_SUBPROCESS_OK'); exit 0"
  if ($LASTEXITCODE -ne 0) { throw "SIGNED_POWERSHELL_SUBPROCESS_EXIT:$LASTEXITCODE" }
  if ((@($stdout) -join "`n").Trim() -cne 'MEL_POWERSHELL_SUBPROCESS_OK') { throw 'SIGNED_POWERSHELL_SUBPROCESS_STDOUT_MISMATCH' }
  & $powerShellCommand.Source -NoLogo -NoProfile -NonInteractive -Command 'exit 17' | Out-Null
  if ($LASTEXITCODE -ne 17) { throw "SIGNED_POWERSHELL_EXIT_CODE_NOT_PROPAGATED:$LASTEXITCODE" }
} finally {
  Remove-Item -LiteralPath $PowerShellSmokeConfig -Force -ErrorAction SilentlyContinue
}
Write-Host 'COMPANION_REAL_POWERSHELL_SUBPROCESS_OK'
# The tested child exit code 17 is intentional; normalize the fixture's own exit.
# The direct PowerShell command path must re-read the owner's dedicated
# allowlist and reject both a missing opt-in and a later revocation.
$powerShellGuardStart = $source.IndexOf('function Assert-LocalPowerShellOptIn {')
$powerShellGuardEnd = $source.IndexOf('function Stop-PcControlProcessTree(', $powerShellGuardStart)
if ($powerShellGuardStart -lt 0 -or $powerShellGuardEnd -le $powerShellGuardStart) {
  throw 'LOCAL_POWERSHELL_OPT_IN_GUARD_MISSING'
}
. ([ScriptBlock]::Create($source.Substring($powerShellGuardStart,$powerShellGuardEnd-$powerShellGuardStart)))
$ConfigPath = Join-Path ([IO.Path]::GetTempPath()) ('mel-local-powershell-opt-in-' + [guid]::NewGuid().ToString('N') + '.json')
try {
  '{"remote_access_enabled":true,"allowed_apps":["notepad","chrome"]}' | Set-Content -Encoding UTF8 -LiteralPath $ConfigPath
  try {
    Assert-LocalPowerShellOptIn
    throw 'DIRECT_POWERSHELL_SUCCEEDED_WITHOUT_OWNER_OPT_IN'
  } catch {
    if ($_.Exception.Message -ne 'LOCAL_POWERSHELL_OPT_IN_REQUIRED') { throw }
  }
  '{"remote_access_enabled":true,"allowed_apps":["notepad","powershell"]}' | Set-Content -Encoding UTF8 -LiteralPath $ConfigPath
  Assert-LocalPowerShellOptIn
  '{"remote_access_enabled":true,"allowed_apps":["notepad"]}' | Set-Content -Encoding UTF8 -LiteralPath $ConfigPath
  try {
    Assert-LocalPowerShellOptIn
    throw 'DIRECT_POWERSHELL_IGNORED_LOCAL_REVOCATION'
  } catch {
    if ($_.Exception.Message -ne 'LOCAL_POWERSHELL_OPT_IN_REQUIRED') { throw }
  }
  Remove-Item -LiteralPath $ConfigPath -Force
  try {
    Assert-LocalPowerShellOptIn
    throw 'DIRECT_POWERSHELL_SUCCEEDED_WITHOUT_LOCAL_CONFIG'
  } catch {
    if ($_.Exception.Message -ne 'LOCAL_POWERSHELL_OPT_IN_REQUIRED') { throw }
  }
} finally {
  Remove-Item -LiteralPath $ConfigPath -Force -ErrorAction SilentlyContinue
}
$execStart = $source.IndexOf('function PcControl-SystemExec(')
$execEnd = $source.IndexOf('function Perform-PcControl(', $execStart)
if ($execStart -lt 0 -or $execEnd -le $execStart) { throw 'DIRECT_POWERSHELL_EXEC_HANDLER_MISSING' }
$execSource = $source.Substring($execStart,$execEnd-$execStart)
if (-not $execSource.Contains('$payloadValues[''require_local_powershell_permission'']') -or -not $execSource.Contains("'require_local_powershell_permission'")) { throw 'DIRECT_POWERSHELL_EXEC_MARKER_MISSING' }
if ([regex]::Matches($execSource,'Assert-LocalPowerShellOptIn').Count -lt 3) { throw 'DIRECT_POWERSHELL_OPT_IN_NOT_RECHECKED' }
Write-Host 'COMPANION_DIRECT_POWERSHELL_OPT_IN_AND_REVOCATION_OK'

exit 0


# Exercise the exact production classifier under Windows PowerShell, without
# opening sockets, using credentials or touching the live engine.
$wakeStart = $source.IndexOf('function Get-ProposalWakeFailure(')
$wakeEnd = $source.IndexOf('function Wait-ProposalWake(', $wakeStart)
if ($wakeStart -lt 0 -or $wakeEnd -le $wakeStart) { throw 'WAKE_CLASSIFIER_MISSING' }
. ([ScriptBlock]::Create($source.Substring($wakeStart,$wakeEnd-$wakeStart)))
$wakeCases = @(
  @{error=[System.Net.WebException]::new('private fixture',[System.Net.WebExceptionStatus]::NameResolutionFailure); phase='connect'; expected='wake_dns_failure'},
  @{error=[System.Net.WebException]::new('private fixture',[System.Net.WebExceptionStatus]::TrustFailure); phase='connect'; expected='wake_tls_failure'},
  @{error=[System.Net.WebException]::new('private fixture',[System.Net.WebExceptionStatus]::ProtocolError); phase='connect'; expected='wake_http_rejected'},
  @{error=[System.Net.WebException]::new('private fixture',[System.Net.WebExceptionStatus]::ConnectFailure); phase='connect'; expected='wake_network_failure'},
  @{error=[System.Net.WebException]::new('private fixture',[System.Net.WebExceptionStatus]::Timeout); phase='connect'; expected='connect_timeout'},
  @{error=[System.Net.WebSockets.WebSocketException]::new([System.Net.WebSockets.WebSocketError]::NotAWebSocket); phase='connect'; expected='wake_protocol_error'},
  @{error=[System.Exception]::new('private fixture'); phase='receive'; expected='wake_receive_failure'},
  @{error=[System.Exception]::new('private fixture'); phase='connect'; expected='wake_connect_failure'},
  @{error=[System.Exception]::new('private wrapper',[System.Security.Authentication.AuthenticationException]::new('private fixture')); phase='connect'; expected='wake_tls_failure'}
)
foreach ($case in $wakeCases) {
  if ((Get-ProposalWakeFailure $case.error $case.phase) -cne $case.expected) { throw "WAKE_CLASSIFIER_WRONG:$($case.expected)" }
}
Write-Host 'COMPANION_WAKE_CLASSIFIER_OK'


# Exercise the new grant and local catalog path guard without real applications,
# UI input, credentials or changes to the paired PC.
$catalogFixtureRoot=Join-Path ([IO.Path]::GetTempPath()) ('mel-catalog-fixture-'+[guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($catalogFixtureRoot)
try {
  $ComputerId='test-device'
  $Server='https://test.invalid'
  $SignedControlGrantPath=Join-Path $catalogFixtureRoot 'grant.json'
  $session='0123456789abcdef0123456789abcdef'
  foreach($name in @('Get-SignedControlGrant','Test-SignedCatalogGrant','Get-SignedCatalogExecutable')){
    $definition=$engineAst.Find({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name},$true)
    if(-not $definition){throw "CATALOG_FUNCTION_MISSING:$name"}
    . ([scriptblock]::Create($definition.Extent.Text))
  }
  $current=[pscustomobject]@{remote_access_enabled=$true;allow_installed_apps=$true}
  $grant=@{device=$ComputerId;server=$Server;scope='desktop_v2';id=$session}
  $grant | ConvertTo-Json -Compress | Set-Content -Encoding UTF8 -LiteralPath $SignedControlGrantPath
  if(Test-SignedCatalogGrant $current $session){throw 'CATALOG_LEGACY_GRANT_EXPANDED'}
  foreach($badGrant in @('true','false',1,0,@('true'))){
    $grant.catalog_apps=$badGrant
    $grant | ConvertTo-Json -Compress | Set-Content -Encoding UTF8 -LiteralPath $SignedControlGrantPath
    if(Test-SignedCatalogGrant $current $session){throw 'CATALOG_NON_BOOLEAN_GRANT_ACCEPTED'}
  }
  $grant.catalog_apps=$true
  $grant | ConvertTo-Json -Compress | Set-Content -Encoding UTF8 -LiteralPath $SignedControlGrantPath
  if(-not (Test-SignedCatalogGrant $current $session)){throw 'CATALOG_EXPLICIT_GRANT_REJECTED'}
  $current.allow_installed_apps='true'
  if(Test-SignedCatalogGrant $current $session){throw 'CATALOG_STRING_INSTALLED_SWITCH_ACCEPTED'}
  $current.allow_installed_apps=$true
  $current.remote_access_enabled=1
  if(Test-SignedCatalogGrant $current $session){throw 'CATALOG_NUMERIC_REMOTE_SWITCH_ACCEPTED'}
  $current.remote_access_enabled=$true
  $current.allow_installed_apps=$false
  if(Test-SignedCatalogGrant $current $session){throw 'CATALOG_INSTALLED_SWITCH_IGNORED'}
  $current.allow_installed_apps=$true
  $current.remote_access_enabled=$false
  if(Test-SignedCatalogGrant $current $session){throw 'CATALOG_REMOTE_SWITCH_IGNORED'}
  $current.remote_access_enabled=$true
  if(Test-SignedCatalogGrant $current ('f'*32)){throw 'CATALOG_WRONG_SESSION_ACCEPTED'}
  Remove-Item -LiteralPath $SignedControlGrantPath -Force
  if(Test-SignedCatalogGrant $current $session){throw 'CATALOG_REVOKED_GRANT_ACCEPTED'}
  $fixtureExe=Join-Path $catalogFixtureRoot 'fixture-app.exe'
  [IO.File]::WriteAllBytes($fixtureExe,[byte[]]@(0))
  $fakeItem=[pscustomobject]@{Candidate=$fixtureExe;Arguments='';Direct=$false}
  $fakeItem | Add-Member -MemberType ScriptMethod -Name ExtendedProperty -Value {
    param($key)
    switch($key){
      'System.Link.TargetParsingPath' { if($this.Direct){throw 'NO_LINK_PROPERTY'}; return $this.Candidate }
      'System.ParsingPath' { return $this.Candidate }
      'System.Link.Arguments' { return $this.Arguments }
      default { throw 'UNEXPECTED_CATALOG_PROPERTY' }
    }
  }
  if((Get-SignedCatalogExecutable $fakeItem) -cne $fixtureExe){throw 'CATALOG_VALID_EXE_REJECTED'}
  $fakeItem.Arguments='--fixture'
  if(Get-SignedCatalogExecutable $fakeItem){throw 'CATALOG_SHORTCUT_ARGUMENTS_ACCEPTED'}
  $fakeItem.Arguments=''
  $fakeItem.Direct=$true
  if((Get-SignedCatalogExecutable $fakeItem) -cne $fixtureExe){throw 'CATALOG_DIRECT_PATH_FALLBACK_REJECTED'}
  $fakeItem.Direct=$false
  $fakeItem.Candidate=$fixtureExe+':stream.exe'
  if(Get-SignedCatalogExecutable $fakeItem){throw 'CATALOG_ALTERNATE_STREAM_ACCEPTED'}
  foreach($bad in @('C:\Windows\notepad.exe','\\server\share\app.exe','C:\app.cmd','C:\missing.exe')){
    $fakeItem.Candidate=$bad
    if(Get-SignedCatalogExecutable $fakeItem){throw "CATALOG_UNSAFE_TARGET_ACCEPTED:$bad"}
  }
  $fixtureShell=Join-Path $catalogFixtureRoot 'pwsh.exe'
  [IO.File]::WriteAllBytes($fixtureShell,[byte[]]@(0))
  $fakeItem.Candidate=$fixtureShell
  if(Get-SignedCatalogExecutable $fakeItem){throw 'CATALOG_SHELL_BYPASS'}
  Write-Host 'COMPANION_CATALOG_GRANT_AND_EXECUTABLE_GUARDS_OK'
}finally{
  Remove-Item -LiteralPath $catalogFixtureRoot -Recurse -Force -ErrorAction SilentlyContinue
}

# Exercise the exact inventory acceptance entry point without reading the live catalog.
$inventoryFixture = & (Join-Path $PSScriptRoot 'windows\companion-catalog-inventory-smoke.ps1') -FixtureOnly | ConvertFrom-Json
if ($inventoryFixture.engine_parse -ne 'ok' -or $inventoryFixture.resolver_fixture -ne 'ok' -or $inventoryFixture.catalog_read -ne $false -or $inventoryFixture.launch_tested -ne $false -or $inventoryFixture.control_tested -ne $false) { throw 'CATALOG_INVENTORY_FIXTURE_WRONG_RESULT' }
Write-Host 'COMPANION_CATALOG_INVENTORY_FIXTURE_OK'

# Exercise portable path validation without writing a real Start menu shortcut.
$portableFixture = & (Join-Path $PSScriptRoot '..\scripts\windows\register-companion-catalog-app.ps1') -FixtureOnly
if (@($portableFixture).Count -ne 1 -or $portableFixture -ne 'COMPANION_PORTABLE_REGISTRATION_FIXTURE_OK') { throw 'PORTABLE_REGISTRATION_FIXTURE_WRONG_RESULT' }
Write-Host $portableFixture

# Packaged identity is not authorization: offline Windows fixture only.
$packagedFixture = & (Join-Path $PSScriptRoot 'windows\companion-packaged-catalog.ps1')
if (@($packagedFixture).Count -ne 1 -or $packagedFixture -ne 'COMPANION_PACKAGED_IDENTITY_FIXTURES_OK') { throw 'PACKAGED_IDENTITY_FIXTURE_WRONG_RESULT' }
Write-Host $packagedFixture

# Exercise local packaged acceptance without launching any application.
$acceptanceFixture = & (Join-Path $PSScriptRoot 'windows\companion-packaged-acceptance.ps1') -FixtureOnly
if (@($acceptanceFixture).Count -ne 1 -or $acceptanceFixture -ne 'COMPANION_PACKAGED_ACCEPTANCE_FIXTURES_OK') { throw 'PACKAGED_ACCEPTANCE_FIXTURE_WRONG_RESULT' }
Write-Host $acceptanceFixture

# Exercise owner-local packaged launch logic with synthetic activation only.
$launchFixture = & (Join-Path $PSScriptRoot 'windows\companion-packaged-local-launch.ps1') -FixtureOnly
if (@($launchFixture).Count -ne 1 -or $launchFixture -ne 'COMPANION_PACKAGED_LOCAL_LAUNCH_FIXTURES_OK') { throw 'PACKAGED_LOCAL_LAUNCH_FIXTURE_WRONG_RESULT' }
Write-Host $launchFixture
