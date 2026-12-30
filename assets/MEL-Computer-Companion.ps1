param(
  [switch]$Run,
  [switch]$Max3Lab,
  [switch]$LabValidateOnly,
  [switch]$LabRunOnce,
  [string]$LabBootstrapSha256,
  [string]$LabAuthModuleSha256,
  [string]$LabHttpModuleSha256,
  [string]$LabProductionSid
)

# The same engine ships with two launchers. Only the signed VIA component
# may use the VIA pairing, permissions and receipt directory.
function Assert-ViaCompanionProcess([string]$EnginePath, [int]$LauncherId, [int]$SessionId, [string]$Created, [string]$ImageHash) {
  $parent = [Diagnostics.Process]::GetProcessById($LauncherId)
  try {
    if ($parent.HasExited -or $SessionId -le 0 -or $parent.SessionId -ne $SessionId -or
        $parent.StartTime.ToUniversalTime().ToFileTimeUtc().ToString([Globalization.CultureInfo]::InvariantCulture) -cne $Created) { throw 'Session' }
    $hostPath = $parent.MainModule.FileName
    if ($ImageHash -cnotmatch '\A[0-9a-f]{64}\z' -or
        (Get-FileHash -LiteralPath $hostPath -Algorithm SHA256 -ErrorAction Stop).Hash.ToLowerInvariant() -cne $ImageHash) { throw 'Image' }
    $hostSig = Get-AuthenticodeSignature -LiteralPath $hostPath -ErrorAction Stop
    $engineSig = Get-AuthenticodeSignature -LiteralPath $EnginePath -ErrorAction Stop
    if ($hostSig.Status -ne 'Valid' -or $engineSig.Status -ne 'Valid' -or !$hostSig.SignerCertificate -or
        $hostSig.SignerCertificate.Thumbprint -cne $engineSig.SignerCertificate.Thumbprint -or
        [Diagnostics.FileVersionInfo]::GetVersionInfo($hostPath).ProductName -cne 'VIA ONE' -or $parent.HasExited) { throw 'Publisher' }
  } finally { $parent.Dispose() }
}

function Assert-ViaCompanionParent([string]$EnginePath, [string]$LocalRoot) {
  try {
    if ([Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData) -ine $LocalRoot -or
        [string]$env:MEL_COMPANION_PARENT_PID -notmatch '\A[1-9][0-9]*\z' -or
        $env:MEL_COMPANION_NO_TRAY -cne '1' -or $env:MEL_COMPANION_HEADLESS -cne '0') { throw 'Launcher' }
    $self = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $PID) -ErrorAction Stop
    if (!$self -or $self.ParentProcessId -ne [int]$env:MEL_COMPANION_PARENT_PID) { throw 'Parent' }
    Assert-ViaCompanionProcess $EnginePath $self.ParentProcessId $self.SessionId $env:MEL_VIA_OBSERVATION_PARENT_CREATED $env:MEL_VIA_OBSERVATION_PARENT_HASH
  } catch { throw 'VIA_PARENT_UNVERIFIED' }
}

function New-CompanionExecutionContext([bool]$Laboratory, [string]$LocalAppData, [string]$EnginePath) {
  if ([string]::IsNullOrWhiteSpace($LocalAppData) -or -not [IO.Path]::IsPathRooted($LocalAppData)) {
    throw "COMPANION_LOCAL_APPDATA_INVALID"
  }
  $via = $false
  if (!$Laboratory -and $EnginePath) {
    $viaRoot = [IO.Path]::GetFullPath((Join-Path $LocalAppData 'VIA ONE')) + '\'
    $path = [IO.Path]::GetFullPath($EnginePath)
    $underVia = $path.StartsWith($viaRoot, [StringComparison]::OrdinalIgnoreCase)
    if ($underVia -or $EnginePath -match '[\\/]VIA ONE[\\/]Composants[\\/]') {
      if (!$underVia -or $path -ine $EnginePath -or
          $path.Substring($viaRoot.Length) -cnotmatch '\AComposants\\[a-f0-9]{16}\\MEL-Computer-Companion\.ps1\z') {
        throw 'VIA_COMPONENT_PATH_INVALID'
      }
      Assert-ViaCompanionParent $path $LocalAppData
      $via = $true
    }
  }
  $directory = if ($Laboratory) { "MEL-Max3-Lab" } elseif ($via) { "VIA ONE\Companion" } else { "MEL" }
  [pscustomobject]@{
    IsLaboratory = $Laboratory
    IsVia = $via
    DataDirectory = Join-Path $LocalAppData $directory
    RequiredServer = if ($Laboratory) { "http://127.0.0.1:17693" } else { $null }
    RequiredComputerIdPrefix = if ($Laboratory) { "max3-lab-" } else { $null }
  }
}

function Test-CompanionContextConfiguration($Context, [string]$Server, [string]$ComputerId) {
  if (-not $Context.IsLaboratory) { return $true }
  return ($Server -ceq $Context.RequiredServer -and
    $ComputerId.Length -le 80 -and $ComputerId -cmatch '^max3-lab-[a-z0-9-]+$')
}

# Exact live consent read for both initial validation and each inference guard.
# This file may revoke permission but cannot introduce a new device or endpoint.
function Read-CompanionLabConsent([string]$Root,$context,[string]$DeviceId) {
  $ErrorActionPreference='Stop'
  # Local consent is deliberately mutable; it is NOT a source of keys,
  # endpoints or authority. Require a small, unlinked-looking snapshot.
  $configPath=Join-Path $Root 'computer.json'
  $info=[IO.FileInfo]::new($configPath)
  if (!$info.Exists -or ($info.Attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint))) {
    throw 'MAX3_LAB_STARTUP_CONFIG_REFUSED'
  }
  $configLease=[IO.File]::Open($configPath,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
  try {
    if ($configLease.Length -lt 1 -or $configLease.Length -gt 8192) { throw 'MAX3_LAB_STARTUP_CONFIG_REFUSED' }
    $reader=[IO.StreamReader]::new($configLease,[Text.UTF8Encoding]::new($false,$true),$false,1024,$true)
    try { $cfg=ConvertFrom-Json -InputObject ($reader.ReadToEnd()) -ErrorAction Stop } finally { $reader.Dispose() }
  } finally { $configLease.Dispose() }
  $names=@('server_url','computer_id','remote_access_enabled','local_compute_enabled','local_compute_profile','local_compute_gpu_enabled')
  if ($cfg -isnot [PSCustomObject] -or @($cfg.PSObject.Properties).Count -ne $names.Count) { throw 'MAX3_LAB_STARTUP_CONFIG_REFUSED' }
  foreach ($name in $names) { if (@($cfg.PSObject.Properties.Name) -cnotcontains $name) { throw 'MAX3_LAB_STARTUP_CONFIG_REFUSED' } }
  if ($cfg.server_url -isnot [string] -or $cfg.computer_id -isnot [string] -or
      -not (Test-CompanionContextConfiguration $context $cfg.server_url $cfg.computer_id) -or
      $cfg.computer_id -cne $DeviceId -or
      $cfg.remote_access_enabled -isnot [bool] -or $cfg.local_compute_enabled -isnot [bool] -or
      $cfg.local_compute_gpu_enabled -isnot [bool] -or $cfg.local_compute_profile -isnot [string] -or
      $cfg.local_compute_profile -cnotin @('light','balanced','performance')) {
    throw 'MAX3_LAB_STARTUP_CONFIG_REFUSED'
  }
  return $cfg
}

# Deliberately load only the reviewed functions of the pinned engine script.
# No production top-level statements, native UI bindings or background loops.
function Invoke-CompanionLabRuntime([string]$Root,$context,$opened) {
  $ErrorActionPreference='Stop'
  $script:CompanionContext=$context
  $context | Add-Member -NotePropertyName CommandBinding -NotePropertyValue $opened.CommandBinding
  $context | Add-Member -NotePropertyName CommandKey -NotePropertyValue $opened.CommandKey
  $context | Add-Member -NotePropertyName MimoDigest -NotePropertyValue $opened.MimoDigest
  $Server=$context.RequiredServer
  $ComputerId=$opened.CommandBinding.device_id
  $ConfigPath=Join-Path $Root 'computer.json'
  $script:ResultJournal=Join-Path $Root 'max3-lab-mimo-result.bin'
  $script:MelExitRequested=$false
  $script:CommandAppCleanup=$null
  # Consent refuses before compiler, listener connection or durable intent.
  $cfg=Read-CompanionLabConsent $Root $context $ComputerId
  if (!$cfg.remote_access_enabled -or !$cfg.local_compute_enabled) { throw 'MAX3_LAB_STARTUP_CONSENT_REFUSED' }
  Add-Type -AssemblyName System.Security
  Add-Type -AssemblyName System.Net.Http
  # Only the read-only CPU sampler is required in this process, not the
  # production MelNative class with desktop input and control APIs.
  Add-Type -Language CSharp -TypeDefinition @'
using System.Runtime.InteropServices;
public static class MelNative {
    [DllImport("kernel32.dll", SetLastError=true)]
    private static extern bool GetSystemTimes(out long idle, out long kernel, out long user);
    public static long[] ReadMax2CpuCounters() {
        long idle, kernel, user;
        return GetSystemTimes(out idle, out kernel, out user) ? new long[] { idle, kernel, user } : null;
    }
}
'@
  $tokens=$null; $errors=$null
  $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $Root 'MEL-Computer-Companion.ps1'),[ref]$tokens,[ref]$errors)
  if ($errors.Count -ne 0) { throw 'MAX3_LAB_ENGINE_PARSE_REFUSED' }
  $functions=@('Assert-CompanionLabRequest','Convert-CompanionLabResponse','Send-CompanionLabHttp','Invoke-MelJson',
    'Assert-ActiveRemoteCommand','Assert-LocalRemoteAccess','Get-LocalComputeProfile','Get-LocalGpuConsent',
    'Assert-OllamaCloudDisabled','Get-StrictLocalOllamaJson','Get-SovereigntyLocalAiState','Invoke-OllamaWithCooperativeCancel',
    'Read-Max2CpuCounters','Assert-Max2LightCpuSample','Assert-SovereigntyAiPreflight','Perform-SovereigntyAi',
    'Invoke-Max3GitProcess','Assert-CompanionLabPlan','Process-Command','Complete-CommandAppCleanup','Perform-Step',
    'Save-CommandResult','Enter-ViaExecutionCycle','Submit-CommandResult')
  foreach ($name in $functions) {
    $definitions=@($ast.EndBlock.Statements | Where-Object {
      $_ -is [Management.Automation.Language.FunctionDefinitionAst] -and $_.Name -ceq $name
    })
    if ($definitions.Count -ne 1) { throw 'MAX3_LAB_ENGINE_FUNCTION_REFUSED' }
    . ([scriptblock]::Create($definitions[0].Extent.Text))
  }
  # The journaled cycle obtains an independently authenticated, exact approval
  # before its single claim. No automatic retry or ordinary startup is possible.
  Invoke-Max3LabJournaledMimoCycle
  Write-Output 'MAX3_LAB_ENGINE_MISSION_RECEIPT_OK'
}

# Read-only actual-engine entry. The native job independently pins all three
# files and provides the isolated environment. Preflight never claims work;
# run-once is separate and cannot load a production token or tray.
function Invoke-CompanionLabStartupPreflight([string]$Root,[string]$BootstrapPin,[string]$AuthPin,[string]$HttpPin,[string]$ProductionSid,[switch]$RunOnce) {
  $ErrorActionPreference='Stop'
  if ($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -ne 1 -or
      $env:MEL_LAB_MODE -cne '1' -or $env:MEL_COMPANION_HEADLESS -cne '1' -or
      $env:MEL_COMPANION_NO_TRAY -cne '1' -or
      [IO.Path]::GetFileName($Root) -cne 'MEL-Max3-Lab' -or
      $PWD.Path -ine $Root -or $env:LOCALAPPDATA -ine (Join-Path $Root 'profile\Local') -or
      $env:APPDATA -ine (Join-Path $Root 'profile\Roaming') -or
      $env:USERPROFILE -ine (Join-Path $Root 'profile') -or
      $env:TEMP -ine (Join-Path $Root 'tmp') -or $env:TMP -ine $env:TEMP) {
    throw 'MAX3_LAB_STARTUP_CONTEXT_REFUSED'
  }
  $identity=[Security.Principal.WindowsIdentity]::GetCurrent()
  try {
    if ($identity.User.Value -ceq $ProductionSid -or
        @($identity.Groups | ForEach-Object {$_.Value}) -contains 'S-1-5-32-544') {
      throw 'MAX3_LAB_STARTUP_IDENTITY_REFUSED'
    }
  } finally { $identity.Dispose() }
  foreach ($pin in @($BootstrapPin,$AuthPin,$HttpPin)) {
    if ($pin -inotmatch '\A[a-f0-9]{64}\z' -or $pin -match '\A0+\z') {
      throw 'MAX3_LAB_STARTUP_PIN_REQUIRED'
    }
  }
  $leases=@();$opened=$null
  try {
    foreach ($inputFile in @(
        @{Name='max3-lab-command-auth.ps1';Pin=$AuthPin;Limit=1048576},
        @{Name='max3-lab-command-http.ps1';Pin=$HttpPin;Limit=1048576},
        @{Name='lab-command-bootstrap-v1.json';Pin=$BootstrapPin;Limit=8192})) {
      $path=Join-Path $Root $inputFile.Name
      $info=[IO.FileInfo]::new($path)
      if (!$info.Exists -or ($info.Attributes -band ([IO.FileAttributes]::ReparsePoint -bor [IO.FileAttributes]::Directory))) {
        throw 'MAX3_LAB_STARTUP_INPUT_REFUSED'
      }
      $lease=[IO.File]::Open($path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
      $leases+=,$lease
      if ($lease.Length -lt 1 -or $lease.Length -gt $inputFile.Limit -or
          (Get-FileHash -InputStream $lease -Algorithm SHA256).Hash -ine $inputFile.Pin) {
        throw 'MAX3_LAB_STARTUP_INPUT_SHA_MISMATCH'
      }
    }
    # The handles remain open during module loading and bootstrap decoding.
    . (Join-Path $Root 'max3-lab-command-auth.ps1')
    . (Join-Path $Root 'max3-lab-command-http.ps1')
    $opened=Read-Max3LabCommandBootstrap ([IO.File]::ReadAllBytes((Join-Path $Root 'lab-command-bootstrap-v1.json'))) $BootstrapPin
    if ($opened.ProductionSid -cne $ProductionSid) { throw 'MAX3_LAB_STARTUP_IDENTITY_REFUSED' }
    $context=New-CompanionExecutionContext $true ([IO.Path]::GetDirectoryName($Root))
    if ($context.DataDirectory -ine $Root) { throw 'MAX3_LAB_STARTUP_CONTEXT_REFUSED' }
    $null=Read-CompanionLabConsent $Root $context $opened.CommandBinding.device_id
    if ($RunOnce) {
      Invoke-CompanionLabRuntime $Root $context $opened
    } else {
      Write-Output 'MAX3_LAB_ENGINE_STARTUP_PREFLIGHT_OK'
    }
  } finally {
    if ($null -ne $opened) { [Array]::Clear($opened.CommandKey,0,$opened.CommandKey.Length) }
    foreach ($lease in $leases) { $lease.Dispose() }
  }
}

if ($Max3Lab -or $env:MEL_LAB_MODE -eq "1" -or $LabValidateOnly -or $LabRunOnce -or
    $LabBootstrapSha256 -or $LabAuthModuleSha256 -or $LabHttpModuleSha256 -or $LabProductionSid) {
  if ($Max3Lab -and $LabValidateOnly -and -not $Run -and -not $LabRunOnce -and $env:MEL_LAB_MODE -ceq '1') {
    Invoke-CompanionLabStartupPreflight $PSScriptRoot $LabBootstrapSha256 $LabAuthModuleSha256 $LabHttpModuleSha256 $LabProductionSid
    exit 0
  }
  if ($Max3Lab -and $LabRunOnce -and $Run -and -not $LabValidateOnly -and $env:MEL_LAB_MODE -ceq '1') {
    try {
      Invoke-CompanionLabStartupPreflight $PSScriptRoot $LabBootstrapSha256 $LabAuthModuleSha256 $LabHttpModuleSha256 $LabProductionSid -RunOnce
      exit 0
    } catch {
      # The native job has no inherited console handles. Expose a bounded
      # diagnostic class without printing arbitrary messages or secrets.
      $reason=[string]$_.Exception.Message
      if ($reason -cmatch '^MAX3_LAB_STARTUP_') { exit 21 }
      if ($reason -cmatch '^MAX3_LAB_JOURNAL_') { exit 22 }
      if ($reason -cmatch '^MAX3_LAB_READY_') { exit 23 }
      if ($reason -cmatch '^MAX3_LAB_WORKER_') { exit 24 }
      if ($reason -cmatch '^MAX3_LAB_(COMMAND|MIMO|CYCLE)_') { exit 25 }
      if ($reason -cmatch '^MAX3_LAB_(RESULT|MISSION|RECEIPT)_') { exit 26 }
      if ($reason -cmatch '^(SOVEREIGNTY_AI_|LOCAL_COMPUTE_|REMOTE_ACCESS_)') { exit 27 }
      exit 29
    }
  }
  throw "MAX3_LAB_ISOLATION_NOT_IMPLEMENTED"
}

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Security
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Net.Http

$script:CompanionContext = New-CompanionExecutionContext $false $env:LOCALAPPDATA $PSCommandPath
$MelDir = $script:CompanionContext.DataDirectory
$ConfigPath = Join-Path $MelDir "computer.json"

if ($script:CompanionContext.IsVia) {
  # Refuse redirected or missing VIA configuration. Never try the standalone profile.
  $component = Split-Path -Parent $PSCommandPath
  foreach ($item in @($env:LOCALAPPDATA, (Split-Path -Parent $MelDir), (Split-Path -Parent $component), $component, $PSCommandPath, $MelDir, $ConfigPath)) {
    $entry = Get-Item -LiteralPath $item -Force -ErrorAction Stop
    if (($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $entry.LinkType) {
      throw 'VIA_PROFILE_REDIRECTED'
    }
  }
}
if (-not (Test-Path -LiteralPath $ConfigPath)) {
  Write-Error "Configuration MEL absente. Lancez d'abord MEL-Computer-Setup.ps1."
  exit 2
}

$config = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
if (-not (Test-CompanionContextConfiguration $script:CompanionContext ([string]$config.server_url) ([string]$config.computer_id))) {
  throw "MAX3_LAB_CONFIGURATION_INVALID"
}

function Unprotect-Text([string]$value) {
  $cipher = [Convert]::FromBase64String($value)
  $plain = [Security.Cryptography.ProtectedData]::Unprotect(
    $cipher,
    $null,
    [Security.Cryptography.DataProtectionScope]::CurrentUser
  )
  return [Text.Encoding]::UTF8.GetString($plain)
}

$Token = Unprotect-Text $config.token_protected
$Server = ([string]$config.server_url).TrimEnd("/")
$ComputerId = [string]$config.computer_id
$Version = "1.5.53"
$Headless = $env:MEL_COMPANION_HEADLESS -eq "1"
$NoTrayUi = $Headless -or $env:MEL_COMPANION_NO_TRAY -eq "1"
$ParentPid = 0
[void][int]::TryParse([string]$env:MEL_COMPANION_PARENT_PID,[ref]$ParentPid)
$script:MelExitRequested = $false
$script:MelTrayIcon = $null
$SignedControlGrantPath = Join-Path $MelDir "signed-control-grant.json"

function Open-MelUi {
  try { Start-Process $Server } catch {}
}

function Show-MelTrayPanel {
  if ($script:MelPanel -and -not $script:MelPanel.IsDisposed) { $script:MelPanel.Activate(); return }
  $form = New-Object System.Windows.Forms.Form
  $form.Text = "MEL Companion"
  $form.StartPosition = "CenterScreen"
  $form.FormBorderStyle = "FixedDialog"
  $form.MaximizeBox = $false
  $form.MinimizeBox = $false
  $form.ClientSize = New-Object System.Drawing.Size(650,485)
  $form.BackColor = [System.Drawing.Color]::FromArgb(8,13,28)
  $form.ForeColor = [System.Drawing.Color]::White

  $logo = New-Object System.Windows.Forms.Label
  $logo.Text = "MEL"
  $logo.Font = New-Object System.Drawing.Font("Segoe UI",22,[System.Drawing.FontStyle]::Bold)
  $logo.ForeColor = [System.Drawing.Color]::FromArgb(68,232,255)
  $logo.SetBounds(24,18,90,45)

  $title = New-Object System.Windows.Forms.Label
  $title.Text = "Companion PC"
  $title.Font = New-Object System.Drawing.Font("Segoe UI Semibold",15,[System.Drawing.FontStyle]::Bold)
  $title.ForeColor = [System.Drawing.Color]::White
  $title.SetBounds(118,24,260,34)

  $status = New-Object System.Windows.Forms.Label
  $status.Text = "Connexion à MEL : vérification…"
  $status.Font = New-Object System.Drawing.Font("Segoe UI",10)
  $status.ForeColor = [System.Drawing.Color]::FromArgb(72,220,170)
  $status.SetBounds(28,82,590,26)

  $info = New-Object System.Windows.Forms.Label
  $info.Text = "Le compagnon tourne en arriere-plan. Il permet a MEL d interagir avec ce PC dans les limites autorisees."
  $info.Font = New-Object System.Drawing.Font("Segoe UI",9.5)
  $info.ForeColor = [System.Drawing.Color]::FromArgb(205,218,240)
  $info.SetBounds(28,112,590,45)

  $executorTitle = New-Object System.Windows.Forms.Label
  $executorTitle.Text = 'Exécuteur de développement'
  $executorTitle.Font = New-Object System.Drawing.Font('Segoe UI',12,[System.Drawing.FontStyle]::Bold)
  $executorTitle.SetBounds(28,163,590,30)
  $executorDetails = New-Object System.Windows.Forms.Label
  $executorDetails.SetBounds(28,200,590,115)
  $executorDetails.AutoEllipsis = $true
  $executorNote = New-Object System.Windows.Forms.Label
  $executorNote.Text = 'Démarrer autorise la reprise au lancement du Companion. Arrêter la désactive. Le PC reste facultatif pour MEL MAX.'
  $executorNote.SetBounds(28,365,590,42)
  $startExecutor = New-Object System.Windows.Forms.Button
  $startExecutor.Text = "Démarrer l'exécuteur"
  $startExecutor.SetBounds(28,322,185,34)
  $stopExecutor = New-Object System.Windows.Forms.Button
  $stopExecutor.Text = "Arrêter l'exécuteur"
  $stopExecutor.SetBounds(225,322,185,34)
  $restartExecutor = New-Object System.Windows.Forms.Button
  $restartExecutor.Text = "Redémarrer l'exécuteur"
  $restartExecutor.SetBounds(422,322,195,34)
  foreach ($button in @($startExecutor,$stopExecutor,$restartExecutor)) {
    $button.BackColor = [System.Drawing.Color]::FromArgb(28,38,65)
    $button.ForeColor = [System.Drawing.Color]::White
  }
  $startExecutor.Add_Click({ try { Invoke-DevExecutorControl Start } catch { $script:DevExecutorCode = 'LOCAL_START_FAILED' } })
  $stopExecutor.Add_Click({ try { Invoke-DevExecutorControl Stop } catch { $script:DevExecutorCode = 'LOCAL_STOP_FAILED' } })
  $restartExecutor.Add_Click({ try { Invoke-DevExecutorControl Restart } catch { $script:DevExecutorCode = 'LOCAL_RESTART_FAILED' } })
  $script:DevExecutorPanelControls = @{ details=$executorDetails; status=$status; start=$startExecutor }
  $panelTimer = New-Object System.Windows.Forms.Timer
  $panelTimer.Interval = 1000
  $panelTimer.Add_Tick({ Update-DevExecutorPanel })
  $form.Tag = $panelTimer
  $form.Add_FormClosed({ param($sender,$eventArgs); $sender.Tag.Stop(); $sender.Tag.Dispose() })
  Update-DevExecutorPanel
  $panelTimer.Start()

  $openButton = New-Object System.Windows.Forms.Button
  $openButton.Text = "OUVRIR MEL"
  $openButton.Font = New-Object System.Drawing.Font("Segoe UI",10,[System.Drawing.FontStyle]::Bold)
  $openButton.ForeColor = [System.Drawing.Color]::FromArgb(5,18,27)
  $openButton.BackColor = [System.Drawing.Color]::FromArgb(68,232,255)
  $openButton.FlatStyle = "Flat"
  $openButton.FlatAppearance.BorderSize = 0
  $openButton.SetBounds(375,425,125,38)
  $openButton.Add_Click({ Open-MelUi; $script:MelPanel.Close() })

  $closeButton = New-Object System.Windows.Forms.Button
  $closeButton.Text = "FERMER"
  $closeButton.Font = New-Object System.Drawing.Font("Segoe UI",10,[System.Drawing.FontStyle]::Bold)
  $closeButton.ForeColor = [System.Drawing.Color]::FromArgb(207,222,246)
  $closeButton.BackColor = [System.Drawing.Color]::FromArgb(28,38,65)
  $closeButton.FlatStyle = "Flat"
  $closeButton.SetBounds(515,425,100,38)
  $closeButton.Add_Click({ $script:MelPanel.Close() })

  $form.Controls.AddRange(@($logo,$title,$status,$info,$executorTitle,$executorDetails,$executorNote,$startExecutor,$stopExecutor,$restartExecutor,$openButton,$closeButton))
  $script:MelPanel = $form
  # Modeless: the existing heartbeat/supervision loop must keep running while
  # the owner watches this panel. The timer renders only; it never supervises.
  $form.Show()
}

function Update-DevExecutorPanel {
  $view = Get-DevExecutorDisplay
  $controls = $script:DevExecutorPanelControls
  $controls.details.Text = "État : $($view.state)`r`nDépôt : $($view.repo)`r`nDernier heartbeat confirmé par MEL : $($view.heartbeat)`r`nDernière erreur : $($view.error)`r`nRelais GitHub Cloud : $($view.relay)"
  $controls.status.Text = 'Companion : connexion non confirmée'
  if ($view.companion_online) { $controls.status.Text = 'Companion connecté à MEL' }
  $controls.start.Enabled = -not $view.running
}

function New-MelTrayIcon([switch]$GrantRecovery) {
  $bmp = New-Object System.Drawing.Bitmap 32,32
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.Clear([System.Drawing.Color]::Transparent)
    $bg = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(10,18,38))
    $ring = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(68,232,255)),2
    $font = New-Object System.Drawing.Font("Segoe UI",14,[System.Drawing.FontStyle]::Bold)
    $brush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(68,232,255))
    try {
      $g.FillEllipse($bg,1,1,30,30)
      $g.DrawEllipse($ring,2,2,27,27)
      $g.DrawString("M",$font,$brush,7,5)
    } finally {
      $bg.Dispose(); $ring.Dispose(); $font.Dispose(); $brush.Dispose()
    }
  } finally { $g.Dispose() }

  $icon = [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
  $menu = New-Object System.Windows.Forms.ContextMenuStrip
  $menu.BackColor = [System.Drawing.Color]::FromArgb(17,25,48)
  $menu.ForeColor = [System.Drawing.Color]::FromArgb(225,235,250)
  $menu.Font = New-Object System.Drawing.Font("Segoe UI",10)

  $open = $menu.Items.Add("Ouvrir MEL")
  $panel = $menu.Items.Add("Companion MEL")
  $startControl = $menu.Items.Add("Autoriser les applications cochées et la barre des tâches jusqu’à révocation")
  $stopControl = $menu.Items.Add("Révoquer le pilotage")
  [void]$menu.Items.Add("-")
  $quit = $menu.Items.Add("Quitter")

  $notify = New-Object System.Windows.Forms.NotifyIcon
  $notify.Icon = $icon
  $notify.Text = if($GrantRecovery){"MEL Companion — autorisation à renouveler"}else{"MEL Companion"}
  $notify.ContextMenuStrip = $menu
  $notify.Visible = $true

  $open.add_Click({ Open-MelUi })
  $panel.add_Click({ Show-MelTrayPanel })
  $startControl.add_Click({
    if(Get-SignedControlGrant -Extended){return}
    try {
      Assert-LocalRemoteAccess
      Save-SignedControlGrant
      if(-not (Get-SignedControlGrant -Extended)){throw "SIGNED_CONTROL_GRANT_NOT_PERSISTED"}
    }catch{
      [void][System.Windows.Forms.MessageBox]::Show("Impossible d’activer le pilotage. Vérifiez que l’accès à distance est autorisé.")
    }
  })
  $stopControl.add_Click({
    try { [IO.File]::Delete($SignedControlGrantPath) }
    catch { [void][System.Windows.Forms.MessageBox]::Show("La révocation a échoué. Désactivez l’accès à distance dans les autorisations locales.") }
  })
  $notify.add_Click({
    param($sender,$eventArgs)
    if ($eventArgs.Button -eq [System.Windows.Forms.MouseButtons]::Left) { Show-MelTrayPanel }
  })
  $notify.add_DoubleClick({ Open-MelUi })
  $quit.add_Click({
    $script:MelExitRequested = $true
    if ($script:MelTrayIcon) {
      $script:MelTrayIcon.Visible = $false
    }
  })

  $script:MelTrayIcon = $notify
  return @{ notify=$notify; icon=$icon; bitmap=$bmp; menu=$menu }
}

$Native = @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class MelNative {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
  [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, int data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  // Cumulative system CPU ticks: a cheap read-only Windows sample, not a hard quota.
  [DllImport("kernel32.dll", SetLastError=true)] private static extern bool GetSystemTimes(out long idle, out long kernel, out long user);
  public static long[] ReadMax2CpuCounters() {
    long idle, kernel, user;
    if (!GetSystemTimes(out idle, out kernel, out user)) return null;
    return new long[] { idle, kernel, user };
  }
  [DllImport("kernel32.dll",SetLastError=true)] public static extern bool GetNamedPipeServerProcessId(Microsoft.Win32.SafeHandles.SafePipeHandle pipe,out uint id);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string className, string windowName);
  [DllImport("user32.dll")] private static extern IntPtr GetShellWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)]
  private static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string className, string title);

  public static IntPtr FindDesktopIconView() {
    IntPtr shell = GetShellWindow();
    uint shellPid;
    if (shell == IntPtr.Zero || GetWindowThreadProcessId(shell, out shellPid) == 0) return IntPtr.Zero;
    IntPtr host = shell;
    IntPtr worker = IntPtr.Zero;
    while (host != IntPtr.Zero) {
      uint pid;
      if (GetWindowThreadProcessId(host, out pid) != 0 && pid == shellPid) {
        IntPtr view = FindWindowEx(host, IntPtr.Zero, "SHELLDLL_DefView", null);
        if (view != IntPtr.Zero) {
          IntPtr icons = FindWindowEx(view, IntPtr.Zero, "SysListView32", null);
          if (icons != IntPtr.Zero && IsWindowVisible(icons) &&
              GetWindowThreadProcessId(icons, out pid) != 0 && pid == shellPid) return icons;
        }
      }
      worker = FindWindowEx(IntPtr.Zero, worker, "WorkerW", null);
      host = worker;
    }
    return IntPtr.Zero;
  }

  private delegate void WinEventCallback(IntPtr hook, uint eventId, IntPtr window, int objectId, int childId, uint threadId, uint timestamp);
  [DllImport("user32.dll")] private static extern IntPtr SetWinEventHook(uint first, uint last, IntPtr module, WinEventCallback callback, uint process, uint thread, uint flags);
  [DllImport("user32.dll")] private static extern bool UnhookWinEvent(IntPtr hook);

  public sealed class UiChangeWatch : IDisposable {
    private readonly WinEventCallback callback;
    private readonly IntPtr foregroundHook;
    private readonly IntPtr focusHook;
    public string Change { get; private set; }
    public sealed class UiEvent {
      public long Sequence { get; set; }
      public string Kind { get; set; }
    }
    private readonly System.Collections.Generic.Queue<UiEvent> events =
      new System.Collections.Generic.Queue<UiEvent>(16);
    private long sequence;
    public long Sequence { get { return sequence; } }
    public string Epoch { get; private set; }
    public UiEvent[] ReadRecent() { return events.ToArray(); }
    public bool Available { get { return foregroundHook != IntPtr.Zero && focusHook != IntPtr.Zero; } }

    public UiChangeWatch() {
      Epoch = Guid.NewGuid().ToString("N");
      callback = OnEvent;
      foregroundHook = SetWinEventHook(0x0003, 0x0003, IntPtr.Zero, callback, 0, 0, 0);
      focusHook = SetWinEventHook(0x8005, 0x8005, IntPtr.Zero, callback, 0, 0, 0);
    }

    private void OnEvent(IntPtr hook, uint eventId, IntPtr window, int objectId, int childId, uint threadId, uint timestamp) {
      if (window == IntPtr.Zero) return;
      string kind = null;
      if (eventId == 0x0003) kind = "foreground";
      else if (GetAncestor(window, 2) == GetForegroundWindow()) kind = "focus";
      if (kind == null) return;
      if (Change == null) Change = kind;
      if (events.Count == 16) events.Dequeue();
      events.Enqueue(new UiEvent { Sequence = ++sequence, Kind = kind });
    }

    public void Dispose() {
      if (foregroundHook != IntPtr.Zero) UnhookWinEvent(foregroundHook);
      if (focusHook != IntPtr.Zero) UnhookWinEvent(focusHook);
      GC.KeepAlive(callback);
    }
  }

  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window, IntPtr insertAfter, int x, int y, int width, int height, uint flags);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr window);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr window, int command);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)]
  public static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);

  private delegate bool WindowCallback(IntPtr window, IntPtr parameter);
  [DllImport("user32.dll")] private static extern bool EnumWindows(WindowCallback callback, IntPtr parameter);

  [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr window, uint command);
  [StructLayout(LayoutKind.Sequential)] private struct GuiThreadInfo {
    public uint Size, Flags;
    public IntPtr Active, Focus, Capture, MenuOwner, MoveSize, Caret;
    public RECT CaretRect;
  }
  [DllImport("user32.dll")] private static extern bool GetGUIThreadInfo(uint thread, ref GuiThreadInfo info);

  public static bool IsOwnedClickSurface(IntPtr foreground, IntPtr root) {
    if (root == IntPtr.Zero || foreground == IntPtr.Zero ||
        GetForegroundWindow() != foreground || !IsWindowVisible(root)) return false;
    if (root == foreground) return true;
    uint foregroundPid, rootPid;
    uint thread = GetWindowThreadProcessId(foreground, out foregroundPid);
    if (thread == 0 || GetWindowThreadProcessId(root, out rootPid) != thread || rootPid != foregroundPid)
      return false;
    IntPtr owner = GetWindow(root, 4); // GW_OWNER
    for (int depth = 0; owner != IntPtr.Zero && depth < 8; depth++) {
      if (owner == foreground) return true;
      owner = GetWindow(owner, 4);
    }
    var name = new StringBuilder(64);
    if (GetClassName(root, name, name.Capacity) == 0 || name.ToString() != "#32768") return false;
    var info = new GuiThreadInfo { Size = (uint)Marshal.SizeOf(typeof(GuiThreadInfo)) };
    return GetGUIThreadInfo(thread, ref info) && (info.Flags & 0x1C) != 0 &&
      (info.MenuOwner == foreground || GetAncestor(info.MenuOwner, 2) == foreground);
  }

  public static IntPtr FindForegroundNativeMenu(IntPtr foreground) {
    uint ownerPid;
    if (foreground == IntPtr.Zero || GetForegroundWindow() != foreground ||
        GetWindowThreadProcessId(foreground, out ownerPid) == 0) return IntPtr.Zero;
    IntPtr menu = IntPtr.Zero;
    EnumWindows(delegate(IntPtr window, IntPtr ignored) {
      uint pid;
      if (!IsWindowVisible(window) || GetWindowThreadProcessId(window, out pid) == 0 ||
          pid != ownerPid) return true;
      var name = new StringBuilder(64);
      if (GetClassName(window, name, name.Capacity) == 0 || name.ToString() != "#32768") return true;
      menu = window;
      return false;
    }, IntPtr.Zero);
    return GetForegroundWindow() == foreground ? menu : IntPtr.Zero;
  }

  public static IntPtr[] ListTitledWindows() {
    var windows = new System.Collections.Generic.List<IntPtr>();
    EnumWindows(delegate(IntPtr window, IntPtr ignored) {
      if (IsWindowVisible(window) && GetWindowText(window, new StringBuilder(2), 2) > 0) {
        windows.Add(window);
      }
      return windows.Count < 16;
    }, IntPtr.Zero);
    return windows.ToArray();
  }

  [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hwnd, ref POINT point);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr hWnd);
  private delegate bool ChildWindowCallback(IntPtr window, IntPtr parameter);
  [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, ChildWindowCallback callback, IntPtr parameter);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder name, int capacity);
  [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);
  [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
  private static extern int GetPackageFamilyName(IntPtr process, ref uint length, StringBuilder name);

  public static bool IsHostedCalculator(IntPtr frame, uint frameProcessId) {
    int visibleApps = 0;
    bool calculator = false;
    EnumChildWindows(frame, delegate (IntPtr child, IntPtr ignored) {
      if (!IsWindowVisible(child)) return true;
      var className = new StringBuilder(256);
      if (GetClassName(child, className, className.Capacity) == 0 ||
          className.ToString() != "Windows.UI.Core.CoreWindow") return true;
      visibleApps++;
      uint processId;
      if (GetWindowThreadProcessId(child, out processId) == 0 || processId == frameProcessId)
        return true;
      IntPtr process = OpenProcess(0x1000, false, processId); // PROCESS_QUERY_LIMITED_INFORMATION
      if (process == IntPtr.Zero) return true;
      try {
        var family = new StringBuilder(128);
        uint length = (uint)family.Capacity;
        if (GetPackageFamilyName(process, ref length, family) == 0 &&
            family.ToString() == "Microsoft.WindowsCalculator_8wekyb3d8bbwe") calculator = true;
      } finally {
        CloseHandle(process);
      }
      return true;
    }, IntPtr.Zero);
    return visibleApps == 1 && calculator;
  }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
}
"@
Add-Type -TypeDefinition $Native -Language CSharp
try {
  $dpiContext = [IntPtr]::new(-4)
  if (-not [MelNative]::SetProcessDpiAwarenessContext($dpiContext)) {
    [void][MelNative]::SetProcessDPIAware()
  }
} catch {
  try { [void][MelNative]::SetProcessDPIAware() } catch {}
}

$MOUSE_LEFTDOWN = 0x0002
$MOUSE_LEFTUP   = 0x0004
$MOUSE_WHEEL    = 0x0800

function Headers {
  return @{
    "Authorization" = "Bearer $Token"
    "X-MEL-Computer-ID" = $ComputerId
  }
}

$script:ProposalWakeSocket = $null
$script:ProposalWakeTask = $null
$script:ProposalWakeRetryAt = [DateTime]::MinValue
$script:ProposalWakeLastFailure = $null
$script:ProposalWakePhase = "connect"
$script:ProposalWakeBuffer = New-Object 'byte[]' 64

function Close-ProposalWake {
  if ($null -ne $script:ProposalWakeSocket) {
    $script:ProposalWakeSocket.Dispose()
  }
  $script:ProposalWakeSocket = $null
  $script:ProposalWakeTask = $null
}

# Only fixed classifications leave the device; never serialize exception text,
# request headers, URLs, credentials or response content.
function Get-ProposalWakeFailure([System.Exception]$ErrorObject,[string]$Phase) {
  $protocolFailure = $false
  $current = $ErrorObject
  for ($depth = 0; $null -ne $current -and $depth -lt 8; $depth++) {
    if ($current -is [System.Net.WebException]) {
      switch ([string]$current.Status) {
        "NameResolutionFailure" { return "wake_dns_failure" }
        "ProxyNameResolutionFailure" { return "wake_dns_failure" }
        "TrustFailure" { return "wake_tls_failure" }
        "SecureChannelFailure" { return "wake_tls_failure" }
        "ProtocolError" { return "wake_http_rejected" }
        "Timeout" { if ($Phase -eq "connect") { return "connect_timeout" } }
        "ConnectFailure" { return "wake_network_failure" }
      }
    }
    if ($current -is [System.Security.Authentication.AuthenticationException]) { return "wake_tls_failure" }
    if ($current -is [System.Net.WebSockets.WebSocketException]) {
      if ([string]$current.WebSocketErrorCode -in @("NotAWebSocket","UnsupportedProtocol","HeaderError","UnsupportedVersion")) { $protocolFailure = $true }
    }
    $current = $current.InnerException
  }
  if ($protocolFailure) { return "wake_protocol_error" }
  if ($Phase -eq "receive") { return "wake_receive_failure" }
  return "wake_connect_failure"
}

function Wait-ProposalWake([int]$DelayMs) {
  if ($script:CompanionContext.IsLaboratory) { Start-Sleep -Milliseconds ([Math]::Max(0,$DelayMs)); return }
  $clock = [System.Diagnostics.Stopwatch]::StartNew()
  do {
    try {
      $now = [DateTime]::UtcNow
      if ($null -eq $script:ProposalWakeSocket -and $now -ge $script:ProposalWakeRetryAt) {
        $script:ProposalWakeRetryAt = $now.AddSeconds(30)
        $uri = [UriBuilder]::new("$Server/api/computer/v1/proposals/wake")
        if ($uri.Scheme -eq "https") {
          $uri.Scheme = "wss"
          $script:ProposalWakePhase = "connect"
          $script:ProposalWakeSocket = [System.Net.WebSockets.ClientWebSocket]::new()
          foreach ($header in (Headers).GetEnumerator()) {
            $script:ProposalWakeSocket.Options.SetRequestHeader($header.Key, $header.Value)
          }
          $script:ProposalWakeTask = $script:ProposalWakeSocket.ConnectAsync($uri.Uri, [Threading.CancellationToken]::None)
        }
      }
      if ($null -ne $script:ProposalWakeTask -and $script:ProposalWakeTask.IsCompleted) {
        $result = $script:ProposalWakeTask.GetAwaiter().GetResult() -as [System.Net.WebSockets.WebSocketReceiveResult]
        if ($script:ProposalWakePhase -eq "connect") {
          $script:ProposalWakeLastFailure = $null
          $script:ProposalWakePhase = "receive"
        }
        if ($result -and $result.MessageType -ne [System.Net.WebSockets.WebSocketMessageType]::Text) {
          $script:ProposalWakeLastFailure = "socket_closed"
          Close-ProposalWake
        } else {
          $ready = $result -and $result.EndOfMessage -and $result.Count -eq 5 -and
            [Text.Encoding]::ASCII.GetString($script:ProposalWakeBuffer, 0, 5) -ceq "ready"
          $segment = [ArraySegment[byte]]::new($script:ProposalWakeBuffer)
          $script:ProposalWakeTask = $script:ProposalWakeSocket.ReceiveAsync($segment, [Threading.CancellationToken]::None)
          if ($ready) { $script:ProposalWakeLastFailure = $null; return }
        }
      } elseif ($null -ne $script:ProposalWakeSocket -and
          $script:ProposalWakeSocket.State -eq [System.Net.WebSockets.WebSocketState]::Connecting -and
          $now -ge $script:ProposalWakeRetryAt.AddSeconds(-20)) {
        $script:ProposalWakeLastFailure = "connect_timeout"
        Close-ProposalWake
      }
    } catch {
      $script:ProposalWakeLastFailure = Get-ProposalWakeFailure $_.Exception $script:ProposalWakePhase
      Close-ProposalWake
    }
    if (-not $Headless) { [System.Windows.Forms.Application]::DoEvents() }
    $remaining = $DelayMs - [int]$clock.ElapsedMilliseconds
    if ($remaining -gt 0 -and -not $script:MelExitRequested) {
      Start-Sleep -Milliseconds ([Math]::Min(75, $remaining))
    }
  } while ($clock.ElapsedMilliseconds -lt $DelayMs -and -not $script:MelExitRequested)
}

function Assert-CompanionLabRequest([string]$Path, [string]$Method, $Body) {
  # Do not trust a caller-modified context or a system proxy to select the
  # peer. This is the only supported worker address for the lab.
  if (-not $script:CompanionContext.IsLaboratory -or
      $script:CompanionContext.RequiredServer -cne 'http://127.0.0.1:17693' -or
      $Server -cne 'http://127.0.0.1:17693' -or
      ($Path -cnotmatch '\A/api/computer/v1/(heartbeat|commands|result|lab-ready)\z' -and
       $Path -cnotmatch '\A/api/computer/v1/control-state\?command_id=[A-Za-z0-9._~-]{1,128}\z')) {
    throw "MAX3_LAB_WORKER_ENDPOINT_INVALID"
  }
  $write = $Path -cin @('/api/computer/v1/heartbeat','/api/computer/v1/result')
  if (($write -and ($Method -cne 'POST' -or $null -eq $Body)) -or
      (-not $write -and ($Method -cne 'GET' -or $null -ne $Body))) {
    throw "MAX3_LAB_WORKER_METHOD_INVALID"
  }
  if ($ComputerId -isnot [string] -or $ComputerId -cnotmatch '\Amax3-lab-[a-z0-9-]{1,71}\z' -or
      $script:CompanionContext.CommandBinding -isnot [System.Collections.IDictionary] -or
      $script:CompanionContext.CommandBinding.device_id -cne $ComputerId -or
      $script:CompanionContext.CommandKey -isnot [byte[]] -or $script:CompanionContext.CommandKey.Length -ne 32) {
    throw "MAX3_LAB_WORKER_IDENTITY_INVALID"
  }
  # The qualified supervisor must independently pin/load the authentication
  # modules and supply this in-memory key. Missing modules never fall back to
  # the production token, disk configuration or an unauthenticated listener.
  try { Assert-Max3LabCommandBinding $script:CompanionContext.CommandBinding }
  catch { throw "MAX3_LAB_WORKER_IDENTITY_INVALID" }
  if (-not (Get-Command Invoke-Max3LabAuthenticatedHttp -CommandType Function -ErrorAction SilentlyContinue)) {
    throw "MAX3_LAB_WORKER_TRANSPORT_UNAVAILABLE"
  }
}

function Convert-CompanionLabResponse([string]$Path, [string]$Content) {
  # PowerShell function output can enumerate a one-element JSON array into
  # its sole object. Check the authority envelope before parsing or returning it.
  if ($Path -ceq '/api/computer/v1/lab-ready' -or $Path -cmatch '\A/api/computer/v1/control-state\?command_id=') {
    if ([string]::IsNullOrWhiteSpace($Content) -or
        -not $Content.TrimStart().StartsWith('{', [StringComparison]::Ordinal)) {
      throw "MAX3_LAB_WORKER_JSON_INVALID"
    }
  }
  if ([string]::IsNullOrWhiteSpace($Content)) { return $null }
  try { return ($Content | ConvertFrom-Json -ErrorAction Stop) }
  catch { throw "MAX3_LAB_WORKER_JSON_INVALID" }
}

function Send-CompanionLabHttp([string]$Path, [string]$Method, $Body, [int]$TimeoutSec) {
  Assert-CompanionLabRequest $Path $Method $Body
  if ($TimeoutSec -lt 1 -or $TimeoutSec -gt 20) { throw "MAX3_LAB_WORKER_TIMEOUT_INVALID" }
  [byte[]]$payload = @()
  try {
    if ($null -ne $Body) { $payload = [Text.Encoding]::UTF8.GetBytes(($Body | ConvertTo-Json -Depth 12 -Compress)) }
    try {
      $reply = Invoke-Max3LabAuthenticatedHttp $script:CompanionContext.CommandBinding $script:CompanionContext.CommandKey $Method $Path $payload $TimeoutSec
    } catch { throw "MAX3_LAB_WORKER_TRANSPORT_FAILED" }
    if ($null -eq $reply -or $reply.Status -isnot [int] -or $reply.Status -lt 200 -or $reply.Status -ge 300 -or $reply.Body -isnot [byte[]]) {
      throw "MAX3_LAB_WORKER_HTTP_STATUS_INVALID"
    }
    try { $content = [Text.UTF8Encoding]::new($false,$true).GetString($reply.Body) }
    catch { throw "MAX3_LAB_WORKER_JSON_INVALID" }
    return (Convert-CompanionLabResponse $Path $content)
  } finally { [Array]::Clear($payload,0,$payload.Length) }
}

function Invoke-MelJson {
  param(
    [Parameter(Mandatory=$true)][string]$Path,
    [ValidateSet("GET","POST")][string]$Method = "GET",
    $Body = $null,
    [ValidateRange(1,20)][int]$TimeoutSec = 20
  )
  $uri = "$Server$Path"
  if ($script:CompanionContext.IsLaboratory) {
    Assert-CompanionLabRequest $Path $Method $Body
    return (Send-CompanionLabHttp $Path $Method $Body $TimeoutSec)
  }
  $h = Headers
  if ($null -eq $Body) {
    return Invoke-RestMethod -Uri $uri -Method $Method -Headers $h -TimeoutSec $TimeoutSec
  }
  # Windows PowerShell 5.1 otherwise uses a legacy request encoding. Keep
  # accents and emoji from model/tool results intact on their way to MEL.
  $json = $Body | ConvertTo-Json -Depth 12 -Compress
  $payloadBytes = [Text.Encoding]::UTF8.GetBytes($json)
  return Invoke-RestMethod -Uri $uri -Method $Method -Headers $h -ContentType "application/json; charset=utf-8" -Body $payloadBytes -TimeoutSec $TimeoutSec
}


# Signed proposals: owner confirmation, per-device HMAC, one-use authorization.
$script:SignedProposalKey = $null
$script:SignedProposalCapabilitiesAt = [DateTime]::MinValue

$ProcessRuntime = @"
using System;
using System.IO;
using System.Text;
using System.Threading.Tasks;
using System.Runtime.InteropServices;

public sealed class MelPcReadResult {
  public string Text { get; set; }
  public bool Truncated { get; set; }
}

public static class MelPcBoundedReader {
  public static async Task<MelPcReadResult> ReadAsync(TextReader reader, int maximum) {
    char[] buffer = new char[4096];
    StringBuilder output = new StringBuilder(Math.Min(maximum, 4096));
    bool truncated = false;
    int count;
    while ((count = await reader.ReadAsync(buffer, 0, buffer.Length).ConfigureAwait(false)) > 0) {
      int remaining = maximum - output.Length;
      if (remaining > 0) output.Append(buffer, 0, Math.Min(remaining, count));
      if (count > remaining) truncated = true;
    }
    return new MelPcReadResult { Text = output.ToString(), Truncated = truncated };
  }
}

public static class MelPcJobObject {
  [StructLayout(LayoutKind.Sequential)]
  private struct BasicLimitInformation {
    public long PerProcessUserTimeLimit;
    public long PerJobUserTimeLimit;
    public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize;
    public UIntPtr MaximumWorkingSetSize;
    public uint ActiveProcessLimit;
    public UIntPtr Affinity;
    public uint PriorityClass;
    public uint SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)]
  private struct IoCounters {
    public ulong ReadOperationCount;
    public ulong WriteOperationCount;
    public ulong OtherOperationCount;
    public ulong ReadTransferCount;
    public ulong WriteTransferCount;
    public ulong OtherTransferCount;
  }
  [StructLayout(LayoutKind.Sequential)]
  private struct ExtendedLimitInformation {
    public BasicLimitInformation BasicLimitInformation;
    public IoCounters IoInfo;
    public UIntPtr ProcessMemoryLimit;
    public UIntPtr JobMemoryLimit;
    public UIntPtr PeakProcessMemoryUsed;
    public UIntPtr PeakJobMemoryUsed;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  private static extern IntPtr CreateJobObject(IntPtr attributes, string name);
  [DllImport("kernel32.dll", SetLastError=true)]
  private static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint length);
  [DllImport("kernel32.dll", SetLastError=true)]
  private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll", SetLastError=true)]
  private static extern bool TerminateJobObject(IntPtr job, uint exitCode);
  [DllImport("kernel32.dll", SetLastError=true)]
  private static extern bool CloseHandle(IntPtr handle);

  public static IntPtr CreateKillOnClose() {
    IntPtr job = CreateJobObject(IntPtr.Zero, null);
    if (job == IntPtr.Zero) return IntPtr.Zero;
    IntPtr memory = IntPtr.Zero;
    try {
      ExtendedLimitInformation info = new ExtendedLimitInformation();
      info.BasicLimitInformation.LimitFlags = 0x00002000;
      int size = Marshal.SizeOf(typeof(ExtendedLimitInformation));
      memory = Marshal.AllocHGlobal(size);
      Marshal.StructureToPtr(info, memory, false);
      if (!SetInformationJobObject(job, 9, memory, (uint)size)) {
        CloseHandle(job);
        return IntPtr.Zero;
      }
      return job;
    } finally {
      if (memory != IntPtr.Zero) Marshal.FreeHGlobal(memory);
    }
  }
  public static bool Assign(IntPtr job, IntPtr process) {
    return job != IntPtr.Zero && process != IntPtr.Zero && AssignProcessToJobObject(job, process);
  }
  public static bool Terminate(IntPtr job, uint exitCode) {
    return job != IntPtr.Zero && TerminateJobObject(job, exitCode);
  }
  public static void Close(IntPtr job) {
    if (job != IntPtr.Zero) CloseHandle(job);
  }
}
"@
function ConvertFrom-HexBytes([string]$Hex) {
  if ($Hex -notmatch '^(?:[0-9a-f]{2})+$') { throw "SIGNED_PROPOSAL_HEX_INVALID" }
  $bytes = New-Object byte[] ($Hex.Length / 2)
  for ($i=0; $i -lt $bytes.Length; $i++) { $bytes[$i] = [Convert]::ToByte($Hex.Substring($i*2,2),16) }
  return ,$bytes
}
function ConvertTo-SignedCanonicalJsonString([string]$Value) {
  # ECMAScript JSON.stringify escaping, implemented without continue so
  # Windows PowerShell 5.1 cannot accidentally continue an outer fixture loop.
  $builder = New-Object System.Text.StringBuilder
  [void]$builder.Append([char]34)
  for ($i = 0; $i -lt $Value.Length; $i++) {
    $character = $Value[$i]
    $code = [int]$character

    if ($code -eq 34) {
      [void]$builder.Append([char]92)
      [void]$builder.Append([char]34)
    } elseif ($code -eq 92) {
      [void]$builder.Append([char]92)
      [void]$builder.Append([char]92)
    } elseif ($code -eq 8) {
      [void]$builder.Append([char]92); [void]$builder.Append('b')
    } elseif ($code -eq 9) {
      [void]$builder.Append([char]92); [void]$builder.Append('t')
    } elseif ($code -eq 10) {
      [void]$builder.Append([char]92); [void]$builder.Append('n')
    } elseif ($code -eq 12) {
      [void]$builder.Append([char]92); [void]$builder.Append('f')
    } elseif ($code -eq 13) {
      [void]$builder.Append([char]92); [void]$builder.Append('r')
    } elseif ($code -lt 32) {
      [void]$builder.Append([char]92)
      [void]$builder.Append('u')
      [void]$builder.Append($code.ToString('x4',[Globalization.CultureInfo]::InvariantCulture))
    } elseif ([char]::IsHighSurrogate($character)) {
      if ($i + 1 -lt $Value.Length -and [char]::IsLowSurrogate($Value[$i + 1])) {
        [void]$builder.Append($character)
        $i++
        [void]$builder.Append($Value[$i])
      } else {
        [void]$builder.Append([char]92)
        [void]$builder.Append('u')
        [void]$builder.Append($code.ToString('x4',[Globalization.CultureInfo]::InvariantCulture))
      }
    } elseif ([char]::IsLowSurrogate($character)) {
      [void]$builder.Append([char]92)
      [void]$builder.Append('u')
      [void]$builder.Append($code.ToString('x4',[Globalization.CultureInfo]::InvariantCulture))
    } else {
      [void]$builder.Append($character)
    }
  }
  [void]$builder.Append([char]34)
  return $builder.ToString()
}

function ConvertTo-SignedCanonicalNumber([double]$Value) {
  # JavaScript JSON.stringify uses ECMAScript number-to-string thresholds,
  # whereas .NET "R" may choose exponent notation earlier and pads exponents.
  if ([double]::IsNaN($Value) -or [double]::IsInfinity($Value)) { return 'null' }
  if ($Value -eq 0) { return '0' }
  $raw = $Value.ToString('R',[Globalization.CultureInfo]::InvariantCulture)
  $negative = $raw.StartsWith('-')
  if ($negative) { $raw = $raw.Substring(1) }
  $exponent = 0
  $eIndex = $raw.IndexOfAny([char[]]@('E','e'))
  if ($eIndex -ge 0) {
    $exponent = [int]::Parse($raw.Substring($eIndex + 1),[Globalization.CultureInfo]::InvariantCulture)
    $mantissa = $raw.Substring(0,$eIndex)
  } else {
    $mantissa = $raw
  }
  $dotIndex = $mantissa.IndexOf('.')
  $decimalPosition = if ($dotIndex -ge 0) { $dotIndex } else { $mantissa.Length }
  $digits = $mantissa.Replace('.','')
  while ($digits.Length -gt 0 -and $digits[0] -eq '0') {
    $digits = $digits.Substring(1)
    $decimalPosition--
  }
  if ($digits.Length -eq 0) { return '0' }
  $n = $decimalPosition + $exponent
  while ($digits.Length -gt 1 -and $digits[$digits.Length - 1] -eq '0') {
    $digits = $digits.Substring(0,$digits.Length - 1)
  }
  $sign = if ($negative) { '-' } else { '' }
  if ($n -gt 0 -and $n -le 21) {
    if ($digits.Length -le $n) {
      return $sign + $digits + ([string]::new('0',[Math]::Max(0,$n - $digits.Length)))
    }
    return $sign + $digits.Substring(0,$n) + '.' + $digits.Substring($n)
  }
  if ($n -le 0 -and $n -gt -6) {
    return $sign + '0.' + ([string]::new('0',[Math]::Max(0,-$n))) + $digits
  }
  $ecmaExponent = $n - 1
  $ecmaMantissa = $digits.Substring(0,1)
  if ($digits.Length -gt 1) { $ecmaMantissa += '.' + $digits.Substring(1) }
  $exponentText = if ($ecmaExponent -ge 0) { 'e+' + $ecmaExponent.ToString([Globalization.CultureInfo]::InvariantCulture) } else { 'e' + $ecmaExponent.ToString([Globalization.CultureInfo]::InvariantCulture) }
  return $sign + $ecmaMantissa + $exponentText
}

function ConvertTo-SignedCanonicalJson($Value) {
  if ($null -eq $Value) { return 'null' }
  if ($Value -is [string] -or $Value -is [char]) {
    return ConvertTo-SignedCanonicalJsonString ([string]$Value)
  }
  if ($Value -is [bool]) {
    if ($Value) { return 'true' }
    return 'false'
  }
  if ($Value -is [System.Collections.IDictionary]) {
    $keys = [string[]]@($Value.Keys | ForEach-Object { [string]$_ })
    [Array]::Sort($keys,[StringComparer]::Ordinal)
    $parts = New-Object System.Collections.Generic.List[string]
    foreach ($key in $keys) {
      $parts.Add((ConvertTo-SignedCanonicalJsonString $key) + ':' + (ConvertTo-SignedCanonicalJson $Value[$key]))
    }
    return '{' + [string]::Join(',', $parts.ToArray()) + '}'
  }
  if ($Value -is [System.Management.Automation.PSCustomObject]) {
    $keys = [string[]]@($Value.PSObject.Properties | ForEach-Object { [string]$_.Name })
    [Array]::Sort($keys,[StringComparer]::Ordinal)
    $parts = New-Object System.Collections.Generic.List[string]
    foreach ($key in $keys) {
      $property = $Value.PSObject.Properties[$key]
      $parts.Add((ConvertTo-SignedCanonicalJsonString $key) + ':' + (ConvertTo-SignedCanonicalJson $property.Value))
    }
    return '{' + [string]::Join(',', $parts.ToArray()) + '}'
  }
  if ($Value -is [System.Array] -or $Value -is [System.Collections.IList]) {
    $parts = New-Object System.Collections.Generic.List[string]
    foreach ($item in $Value) { $parts.Add((ConvertTo-SignedCanonicalJson $item)) }
    return '[' + [string]::Join(',', $parts.ToArray()) + ']'
  }
  if ($Value -is [double] -or $Value -is [single] -or
      $Value -is [byte] -or $Value -is [sbyte] -or
      $Value -is [int16] -or $Value -is [uint16] -or
      $Value -is [int32] -or $Value -is [uint32] -or
      $Value -is [int64] -or $Value -is [uint64] -or
      $Value -is [decimal]) {
    # JSON values are IEEE-754 Numbers in JavaScript, even when PowerShell
    # parsed an integer token into Int64 or Decimal.
    return ConvertTo-SignedCanonicalNumber ([double]$Value)
  }
  throw ('SIGNED_PROPOSAL_CANONICAL_TYPE_UNSUPPORTED:' + $Value.GetType().FullName)
}

function Get-SignedProposalKey {
  if ($script:SignedProposalKey) { return ,$script:SignedProposalKey }
  $reply = Invoke-MelJson -Path "/api/computer/v1/proposals/key" -Method "GET" -TimeoutSec 8
  if ($reply.ok -ne $true -or $reply.schema -ne "vi.companion.device-key.v1" -or $reply.computer_id -cne $ComputerId -or [string]$reply.key -notmatch '^[0-9a-f]{64}$') {
    throw "SIGNED_PROPOSAL_DEVICE_KEY_INVALID"
  }
  $script:SignedProposalKey = ConvertFrom-HexBytes ([string]$reply.key)
  return ,$script:SignedProposalKey
}
function Test-SignedProposal($Proposal, [byte[]]$Key) {
  if ($null -eq $Proposal -or $Proposal.schema -cne "vi.companion.signed-request.v1" -or
      $Proposal.computer_id -cne $ComputerId -or [string]$Proposal.nonce -notmatch '^[0-9a-f]{32}$' -or
      [string]$Proposal.signature -notmatch '^[0-9a-f]{64}$') { throw "SIGNED_PROPOSAL_FORMAT_INVALID" }
  $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
  # Small clock skew is tolerated locally; server-side one-use expiry is unchanged.
  if ([long]$Proposal.issued_at -gt ($now + 5)) { throw "SIGNED_PROPOSAL_CLOCK_AHEAD" }
  if (($now - [long]$Proposal.issued_at) -ge 120) { throw "SIGNED_PROPOSAL_EXPIRED" }
  $body = [ordered]@{ action=[string]$Proposal.action; computer_id=[string]$Proposal.computer_id; issued_at=[long]$Proposal.issued_at; nonce=[string]$Proposal.nonce; payload=$Proposal.payload; schema=[string]$Proposal.schema }
  $hmac = New-Object System.Security.Cryptography.HMACSHA256 (,$Key)
  try {
    $expected = $hmac.ComputeHash([Text.Encoding]::UTF8.GetBytes((ConvertTo-SignedCanonicalJson $body)))
    $actual = ConvertFrom-HexBytes ([string]$Proposal.signature)
    if ($expected.Length -ne $actual.Length) { return $false }
    $diff=0; for($i=0;$i -lt $expected.Length;$i++){$diff=$diff -bor ($expected[$i] -bxor $actual[$i])}
    return ($diff -eq 0)
  } finally { $hmac.Dispose() }
}
function Send-SignedProposalReceipt([string]$RequestId,[string]$Status,[byte[]]$Key,[string]$LocalVerification="",[string]$Reason="") {
  if ($RequestId -notmatch '^[0-9a-f]{32}$') { return $false }
  $issued=[DateTimeOffset]::UtcNow.ToUnixTimeSeconds(); $executed=$Status -eq "completed"
  $canonical=[ordered]@{computer_id=$ComputerId;executed=[bool]$executed;execution_verified=[bool]$executed;issued_at=[long]$issued}
  if($LocalVerification -and $executed){$canonical["local_verification"]=$LocalVerification}
  if($script:SignedProposalReceiptDiagnostics -and $Status -in @("blocked","failed")){
    if($Reason -cnotmatch '^(SIGNED_PROPOSAL_[A-Z_]{1,64}|APP_OUTSIDE_LOCAL_ALLOWLIST|APP_NOT_MAPPED|REMOTE_ACCESS_DISABLED_LOCALLY)$'){
      $Reason="NATIVE_ACTION_ERROR"
    }
    $canonical["reason"]=$Reason
  }
  $canonical["request_id"]=$RequestId
  $canonical["schema"]="vi.companion.receipt.v1"
  $canonical["status"]=$Status
  $hmac=New-Object System.Security.Cryptography.HMACSHA256 (,$Key)
  try{$signature=[BitConverter]::ToString($hmac.ComputeHash([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $canonical -Compress)))).Replace("-","").ToLowerInvariant()}
  finally{$hmac.Dispose()}
  $body=$canonical
  $body["signature"]=$signature
  try {
    Save-CommandResult $body $script:SignedReceiptJournal
    return (Flush-SignedProposalReceipt)
  } catch {
    Write-Warning "SIGNED_PROPOSAL_RECEIPT_JOURNAL_FAILED"
    return $false
  }
}
function Update-SignedConsentDialog($Dialog) {
  if ([DateTimeOffset]::UtcNow.ToUnixTimeSeconds() -ge $Dialog.Tag.Expiration -or $script:MelExitRequested) {
    $Dialog.Close()
    return
  }
  $remaining = [Math]::Max(0, $Dialog.Tag.Expiration - [DateTimeOffset]::UtcNow.ToUnixTimeSeconds())
  $caption = "Autoriser cette action MEL ? ($remaining s)"
  if ($Dialog.Text -cne $caption) { $Dialog.Text = $caption }
  if (((Get-Date) - $script:SupervisionHeartbeatAt).TotalSeconds -lt 10) { return }
  $script:SupervisionHeartbeatAt = Get-Date
  Send-Heartbeat -TimeoutSec 1
  try { Assert-LocalRemoteAccess }
  catch {
    $Dialog.Tag.Stopped = $true
    $Dialog.Close()
  }
}

function Confirm-SignedAction([string]$Description,[string]$Text,[long]$Expires,[IntPtr]$Foreground,[string]$RequestId,[string]$ConsentPath,[string]$ConsentReason) {
  $form = New-Object System.Windows.Forms.Form
  $form.Text = "Autoriser cette action MEL ?"
  $form.StartPosition = "Manual"
  $form.Size = New-Object System.Drawing.Size(760,560)
  $form.MinimumSize = New-Object System.Drawing.Size(560,420)
  $form.TopMost = $true
  $form.BackColor = [System.Drawing.Color]::FromArgb(12,18,34)
  $form.ForeColor = [System.Drawing.Color]::White

  $label = New-Object System.Windows.Forms.Label
  $label.Text = "COMPANION demande l'autorisation de saisir exactement ce texte dans le champ actuellement actif :"
  $label.SetBounds(16,14,710,42)

  $preview = New-Object System.Windows.Forms.TextBox
  $preview.Multiline = $true
  $preview.ReadOnly = $true
  $preview.WordWrap = $true
  $preview.ScrollBars = "Both"
  $preview.AcceptsReturn = $true
  $preview.AcceptsTab = $true
  $preview.Text = $Text
  $preview.Font = New-Object System.Drawing.Font("Consolas",10)
  $preview.SetBounds(16,62,710,390)
  $preview.Anchor = "Top,Bottom,Left,Right"

  $deny = New-Object System.Windows.Forms.Button
  $deny.Text = "Refuser"
  $deny.DialogResult = [System.Windows.Forms.DialogResult]::No
  $deny.SetBounds(476,468,110,34)
  $deny.Anchor = "Bottom,Right"

  $allow = New-Object System.Windows.Forms.Button
  $allow.Text = "Autoriser la saisie"
  $allow.DialogResult = [System.Windows.Forms.DialogResult]::Yes
  $allow.SetBounds(596,468,130,34)
  $allow.Anchor = "Bottom,Right"

  $form.Controls.AddRange(@($label,$preview,$deny,$allow))
  if (-not $Text) {
    $label.Text = "MEL Companion demande une autorisation à usage unique : " + $Description
    $preview.Visible = $false
    $allow.Text = "Autoriser"
    $form.MinimumSize = New-Object System.Drawing.Size(560,220)
    $form.Height = 220
  }
  $form.CancelButton = $deny
  $area = [System.Windows.Forms.Screen]::FromHandle($Foreground).WorkingArea
  $form.Location = New-Object System.Drawing.Point(
    ([int]($area.Left + [Math]::Max(0, ($area.Width - $form.Width) / 2))),
    ([int]($area.Top + [Math]::Max(0, ($area.Height - $form.Height) / 2)))
  )
  $timer = New-Object System.Windows.Forms.Timer
  $timer.Interval = 200
  $form.Tag = @{ ConsentReason=$ConsentReason; Expiration=$Expires; RequestId=$RequestId; ConsentPath=$ConsentPath; DenyButton=$deny }
  $timer.Add_Tick({ Update-SignedConsentDialog $form }.GetNewClosure())
  $form.Add_Shown({
    param($sender, $eventArgs)
    # Bring the explicit one-shot owner-consent dialog to the foreground.
    # The previous background presentation caused the 45-second proposal to expire unseen.
    try { $sender.Activate(); $sender.BringToFront(); [void][MelNative]::SetForegroundWindow($sender.Handle) } catch {}
    $sender.Tag.DenyButton.Select()
    $onScreen = [System.Windows.Forms.Screen]::AllScreens | Where-Object { $_.Bounds.IntersectsWith($sender.Bounds) }
    $display = if (-not $sender.Visible -or -not $onScreen) { "window_not_visible" }
      elseif ([MelNative]::GetForegroundWindow() -eq $sender.Handle) { "window_foreground" }
      else { "window_visible_background" }
    try { Write-SignedProposalDiagnostic $sender.Tag.RequestId "pending" $display "local_consent" $false $sender.Tag.ConsentPath $sender.Tag.ConsentReason }
    catch { Write-Warning "SIGNED_PROPOSAL_DIAGNOSTIC_WRITE_FAILED" }
  })
  try {
    try { Write-SignedProposalDiagnostic $RequestId "pending" "dialog_requested" "local_consent" $false $ConsentPath $ConsentReason }
    catch { Write-Warning "SIGNED_PROPOSAL_DIAGNOSTIC_WRITE_FAILED" }
    if ([DateTimeOffset]::UtcNow.ToUnixTimeSeconds() -ge $Expires) { throw "SIGNED_PROPOSAL_EXPIRED" }
    $timer.Start()
    $choice = $form.ShowDialog()
    if ($form.Tag.Stopped -or $script:MelExitRequested) { throw "REMOTE_ACCESS_DISABLED_LOCALLY" }
    if ([DateTimeOffset]::UtcNow.ToUnixTimeSeconds() -ge $Expires) { throw "SIGNED_PROPOSAL_EXPIRED" }
    return ($choice -eq [System.Windows.Forms.DialogResult]::Yes)
  } finally {
    $timer.Dispose()
    $form.Dispose()
  }
}

function Initialize-UiAutomation {
  if ($script:UiAutomationReady) { return }
  Add-Type -AssemblyName UIAutomationClient -ErrorAction Stop
  Add-Type -AssemblyName UIAutomationTypes -ErrorAction Stop
  $script:UiAutomationReady = $true
}

# Opaque, best-effort UIA identity; no field value or document text is included.
function Get-SignedInputContext([IntPtr]$ExpectedForeground) {
  try {
    Initialize-UiAutomation
    if ([MelNative]::GetForegroundWindow() -ne $ExpectedForeground) { return "" }
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($ExpectedForeground)
    $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -eq $root -or $null -eq $focused) { return "" }
    $current = $focused.Current
    if ($current.ProcessId -ne $root.Current.ProcessId -or $current.IsPassword -or
        -not $current.IsEnabled -or -not $current.HasKeyboardFocus -or
        [string]$current.ControlType.ProgrammaticName -notin @("ControlType.Edit","ControlType.Document","ControlType.ComboBox")) { return "" }
    $focusId = $focused.GetRuntimeId()
    if ($null -eq $focusId -or $focusId.Length -eq 0) { return "" }
    $title = [string]$root.Current.Name
    if (-not $title -or (Test-SensitiveObservationText $title) -or
        (Test-SensitiveObservationText ([string]$current.Name)) -or
        (Test-SensitiveObservationText ([string]$current.AutomationId))) { return "" }
    $process = (Get-Process -Id $root.Current.ProcessId -ErrorAction Stop).ProcessName
    # Firefox tabs share an HWND. Require one selected native browser tab,
    # even when the editor is the address bar; refuse if UIA cannot identify it.
    if ($process -ne "firefox") { return "" }
    $condition = [System.Windows.Automation.PropertyCondition]::new(
      [System.Windows.Automation.AutomationElement]::AutomationIdProperty, "TabsToolbar")
    $toolbar = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
    if ($null -eq $toolbar) { return "" }
    $tabCondition = [System.Windows.Automation.PropertyCondition]::new(
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::TabItem)
    $selected = @()
    foreach ($tab in $toolbar.FindAll([System.Windows.Automation.TreeScope]::Descendants, $tabCondition)) {
      $selection = $null
      if ($tab.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$selection) -and $selection.Current.IsSelected) {
        $selected += $tab
      }
    }
    if ($selected.Count -ne 1) { return "" }
    $tabId = $selected[0].GetRuntimeId()
    if ($null -eq $tabId -or $tabId.Length -eq 0) { return "" }
    if ([MelNative]::GetForegroundWindow() -ne $ExpectedForeground -or
        -not $focused.Equals([System.Windows.Automation.AutomationElement]::FocusedElement)) { return "" }
    $material = ConvertTo-Json -Compress -InputObject @($ExpectedForeground.ToInt64().ToString(), $title, ($tabId -join ","), ($focusId -join ","))
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($material))).Replace("-","").ToLowerInvariant()) }
    finally { $sha.Dispose() }
  } catch { return "" }
}

function Assert-SignedInputContext([IntPtr]$ExpectedForeground,[string]$ExpectedContext) {
  if ($ExpectedContext -cnotmatch '^[a-f0-9]{64}$' -or
      (Get-SignedInputContext $ExpectedForeground) -cne $ExpectedContext) {
    throw "SIGNED_PROPOSAL_INPUT_CONTEXT_CHANGED"
  }
}

function Assert-FocusedEditable([IntPtr]$ExpectedForeground) {
  Initialize-UiAutomation
  if ([MelNative]::GetForegroundWindow() -ne $ExpectedForeground) {
    throw "SIGNED_PROPOSAL_FOREGROUND_CHANGED"
  }
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($ExpectedForeground)
  if ($null -eq $root) { throw "SIGNED_PROPOSAL_EDITABLE_WINDOW_UNREADABLE" }
  $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
  if ($null -eq $focused) { throw "SIGNED_PROPOSAL_NO_FOCUSED_EDITABLE" }
  $current = $focused.Current
  if ($current.ProcessId -ne $root.Current.ProcessId) {
    throw "SIGNED_PROPOSAL_FOCUS_OUTSIDE_TARGET"
  }
  $type = [string]$current.ControlType.ProgrammaticName
  if ($type -notin @("ControlType.Edit","ControlType.Document","ControlType.ComboBox")) {
    throw "SIGNED_PROPOSAL_FOCUSED_CONTROL_NOT_EDITABLE"
  }
}

# Local identity for Firefox paste only. Never read or return a field value,
# clipboard text, hash, length, or sensitive UI metadata to the server.
function Get-SignedFirefoxPasteTarget([IntPtr]$Foreground) {
  try {
    Initialize-UiAutomation
    if ([MelNative]::GetForegroundWindow() -ne $Foreground) { return "" }
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($Foreground)
    $focus = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -eq $root -or $null -eq $focus) { return "" }
    $current = $focus.Current
    if ($current.ProcessId -ne $root.Current.ProcessId -or
        -not $current.IsEnabled -or -not $current.HasKeyboardFocus -or
        [string]$current.ControlType.ProgrammaticName -notin @("ControlType.Edit","ControlType.ComboBox")) { return "" }
    $pattern = $null
    if ($focus.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$pattern) -and $pattern.Current.IsReadOnly) { return "" }
    $runtimeId = $focus.GetRuntimeId()
    if ($null -eq $runtimeId -or $runtimeId.Length -eq 0 -or
        [MelNative]::GetForegroundWindow() -ne $Foreground -or
        -not $focus.Equals([System.Windows.Automation.AutomationElement]::FocusedElement)) { return "" }
    return (ConvertTo-Json -Compress -InputObject @($Foreground.ToInt64().ToString(),[string]$root.Current.Name,($runtimeId -join ",")))
  } catch { return "" }
}

function Assert-SignedFirefoxPasteTarget([IntPtr]$Foreground,[string]$Target) {
  if (-not $Target -or (Get-SignedFirefoxPasteTarget $Foreground) -cne $Target) {
    throw "SIGNED_PROPOSAL_PASTE_TARGET_CHANGED"
  }
}

function Get-SignedControlGrant([switch]$Extended) {
  try {
    $grant=Get-Content -Raw -Encoding UTF8 -LiteralPath $SignedControlGrantPath -ErrorAction Stop | ConvertFrom-Json
    if ($grant.device -ceq $ComputerId -and $grant.server -ceq $Server -and $grant.id -cmatch '^[a-f0-9]{32}$' -and (-not $Extended -or $grant.scope -ceq "desktop_v2")) {
      return [string]$grant.id
    }
  }catch{return}
}

# A legacy desktop_v2 grant must never silently become a catalog grant.
function Test-SignedCatalogGrant($current,[string]$session) {
  if (-not $session -or $current.remote_access_enabled -isnot [bool] -or $current.allow_installed_apps -isnot [bool] -or
      $current.remote_access_enabled -ne $true -or $current.allow_installed_apps -ne $true -or
      $session -cne (Get-SignedControlGrant -Extended)) { return $false }
  try {
    $grant=Get-Content -Raw -Encoding UTF8 -LiteralPath $SignedControlGrantPath -ErrorAction Stop | ConvertFrom-Json
    return ($grant.id -ceq $session -and $grant.device -ceq $ComputerId -and $grant.server -ceq $Server -and
      $grant.scope -ceq "desktop_v2" -and $grant.catalog_apps -is [bool] -and $grant.catalog_apps -eq $true)
  } catch { return $false }
}

function Save-SignedControlGrant {
  $grant=@{ device=$ComputerId; server=$Server; scope="desktop_v2"; id=[Guid]::NewGuid().ToString("N") }
  $temp=$SignedControlGrantPath + "." + $grant.id + ".tmp"
  try {
    [IO.File]::WriteAllText($temp, ($grant | ConvertTo-Json -Compress))
    if ([IO.File]::Exists($SignedControlGrantPath)) {
      [IO.File]::Replace($temp, $SignedControlGrantPath, [NullString]::Value)
    } else {
      [IO.File]::Move($temp, $SignedControlGrantPath)
    }
  } finally {
    [IO.File]::Delete($temp)
  }
}

function Test-SignedPowerShellTerminal([string]$WindowTitle,[uint32]$RootProcessId,$Processes) {
  if ($WindowTitle -notmatch '(?i)PowerShell' -or $RootProcessId -le 0) { return $false }
  try {
    $childrenByParent = @{}
    foreach ($process in @($Processes)) {
      if ($null -eq $process) { continue }
      $parentId = [int]$process.ParentProcessId
      $processId = [int]$process.ProcessId
      if ($parentId -le 0 -or $processId -le 0) { continue }
      if (-not $childrenByParent.ContainsKey($parentId)) { $childrenByParent[$parentId] = @() }
      $childrenByParent[$parentId] += $process
    }
    $frontier = @([int]$RootProcessId)
    $visited = New-Object 'System.Collections.Generic.HashSet[int]'
    $shells = @()
    $otherShells = @()
    for ($depth = 0; $depth -lt 8 -and $frontier.Count -gt 0; $depth++) {
      $next = @()
      foreach ($parentId in $frontier) {
        if (-not $visited.Add([int]$parentId)) { continue }
        foreach ($child in @($childrenByParent[[int]$parentId])) {
          $childId = [int]$child.ProcessId
          if ($childId -le 0 -or $visited.Contains($childId)) { continue }
          $name = [IO.Path]::GetFileNameWithoutExtension([string]$child.Name).ToLowerInvariant()
          if ($name -in @('powershell','pwsh')) { $shells += $childId }
          elseif ($name -in @('cmd','wsl','bash','ubuntu','debian','kali','fish','zsh')) { $otherShells += $childId }
          $next += $childId
        }
      }
      $frontier = @($next)
    }
    # Be deliberately conservative: one visible PowerShell terminal and no
    # competing interactive shell must be attributable to this window.
    return $shells.Count -eq 1 -and $otherShells.Count -eq 0
  } catch {
    return $false
  }
}

function Get-SignedAdminToolName([IntPtr]$Window,[string]$ProcessName) {
  if ($ProcessName -cne "mmc" -or $Window -eq [IntPtr]::Zero) { return $null }
  $title = New-Object System.Text.StringBuilder 256
  if ([MelNative]::GetWindowText($Window,$title,$title.Capacity) -le 0) { return $null }
  switch ($title.ToString()) {
    "Planificateur de tâches" { return "windows_admin_task_scheduler" }
    "Task Scheduler" { return "windows_admin_task_scheduler" }
    default { return $null }
  }
}

function Test-SignedControlSession($session,[IntPtr]$foreground,[string]$action,$launch,[ref]$ConsentReason,[switch]$Taskbar,[switch]$WindowTarget,[switch]$AltTab) {
  if ($ConsentReason) { $ConsentReason.Value = "action_or_target_outside_grant" }
  if (-not $session -or $session -cne (Get-SignedControlGrant)) {
    if ($ConsentReason) { $ConsentReason.Value = "persistent_grant_missing_or_invalid" }
    return $false
  }
  try {
    $current=Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
    if ($current.remote_access_enabled -ne $true) {
      if ($ConsentReason) { $ConsentReason.Value = "remote_access_disabled" }
      return $false
    }
    if ($Taskbar -or $WindowTarget -or $AltTab -or $action -eq "windows.input.drag") {
      if ($session -cne (Get-SignedControlGrant -Extended)) {
        if ($ConsentReason) { $ConsentReason.Value = "desktop_v2_grant_missing" }
        return $false
      }
      if ($Taskbar) {
        if ($current.allowed_apps -contains "explorer") { return $true }
        if ($ConsentReason) { $ConsentReason.Value = "target_app_not_allowlisted" }
        return $false
      }
    }
    if ($action -eq "windows.app.open") {
      if ($launch['admin_tool']) {
        if ($current.allow_installed_apps -eq $true -and $current.allowed_apps -contains "explorer") {
          if ($ConsentReason) { $ConsentReason.Value = "admin_tool_requires_confirmation" }
        } else { if ($ConsentReason) { $ConsentReason.Value = "target_app_not_allowlisted" } }
        return $false
      }
      if ($launch['item']) {
        if ((Test-SignedCatalogGrant $current $session) -and $launch['catalog_path']) { return $true }
        if ($ConsentReason) { $ConsentReason.Value = "installed_app_launch_not_allowed" }
        return $false
      }
      if ($current.allowed_apps -contains $launch.name) { return $true }
      if ($ConsentReason) { $ConsentReason.Value = "target_app_not_allowlisted" }
      return $false
    }
    [uint32]$targetPid=0
    [void][MelNative]::GetWindowThreadProcessId($foreground,[ref]$targetPid)
    $processName=(Get-Process -Id $targetPid -ErrorAction Stop).ProcessName
    $adminToolName=Get-SignedAdminToolName $foreground $processName
    if ($adminToolName) {
      if ($current.allow_installed_apps -eq $true -and $current.allowed_apps -contains "explorer") {
        if ($ConsentReason) { $ConsentReason.Value = "admin_tool_requires_confirmation" }
      } else { if ($ConsentReason) { $ConsentReason.Value = "target_app_not_allowlisted" } }
      return $false
    }
    if($processName -in @("CalculatorApp","calc") -or
      ($processName -eq "ApplicationFrameHost" -and [MelNative]::IsHostedCalculator($foreground, $targetPid))){
      $app="calculator"
    }elseif($processName -eq "WindowsTerminal"){
      $terminalTitle=New-Object Text.StringBuilder 512
      [void][MelNative]::GetWindowText($foreground,$terminalTitle,$terminalTitle.Capacity)
      $processes=@(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop)
      if(Test-SignedPowerShellTerminal -WindowTitle $terminalTitle.ToString() -RootProcessId $targetPid -Processes $processes){
        $app="powershell"
      }else{
        if ($ConsentReason) { $ConsentReason.Value = "terminal_not_exclusively_powershell" }
        return $false
      }
    }else{
      $app=$processName
    }
    if ($app -notin @("notepad","calculator","explorer","msedge","chrome","firefox","powershell")) {
      if ((Test-SignedCatalogGrant $current $session) -and (Test-SignedCatalogProcess $targetPid)) { return $true }
      if ($ConsentReason) { $ConsentReason.Value = "target_app_not_supported" }
      return $false
    }
    if ($current.allowed_apps -notcontains $app) {
      if ($ConsentReason) { $ConsentReason.Value = "target_app_not_allowlisted" }
      return $false
    }
    return $true
  }catch{
    if ($ConsentReason) { $ConsentReason.Value = "target_or_configuration_unreadable" }
    return $false
  }
}

function Write-SignedProposalDiagnostic([string]$RequestId,[string]$Status,[string]$Reason,[string]$Stage,[bool]$Authorized,[string]$ConsentPath,[string]$ConsentReason) {
  if ($RequestId -cnotmatch '^[0-9a-f]{32}$') { return }
  if ($Stage -eq "local_consent" -and $Status -eq "pending") {
    $script:SignedConsentProgress = @{ request_id=$RequestId; display=$Reason; consent_path=$ConsentPath; consent_reason=$ConsentReason }
  } elseif ($script:SignedConsentProgress -and $script:SignedConsentProgress.request_id -ceq $RequestId) {
    $script:SignedConsentProgress = $null
  }
  $diagnostic=[ordered]@{ request_id=$RequestId; status=$Status; reason=$Reason; stage=$Stage; authorized=$Authorized; consent_path=$ConsentPath; engine_version=$Version; computer_id=$ComputerId; at=[DateTime]::UtcNow.ToString("o") }
  $json=ConvertTo-Json -InputObject $diagnostic -Compress
  foreach ($root in @((Split-Path -Parent $ConfigPath),(Join-Path ([IO.Path]::GetTempPath()) "MEL-Companion-Diagnostics"))) {
    try {
      [void][IO.Directory]::CreateDirectory($root)
      $target=Join-Path $root $(if ($Status -eq "pending") {"signed-control-consent-display.json"}else{"signed-control-last-result.json"})
      [IO.File]::WriteAllText($target,$json,[Text.Encoding]::UTF8)
      if($Status -in @("failed","blocked")){
        [IO.File]::WriteAllText((Join-Path $root "signed-control-last-error.json"),$json,[Text.Encoding]::UTF8)
      }
      return
    } catch { continue }
  }
  Write-Warning "SIGNED_PROPOSAL_DIAGNOSTIC_WRITE_FAILED"
}
function Assert-SignedDragPoint([IntPtr]$Foreground, $Point) {
  if ($script:MelExitRequested -or [MelNative]::GetForegroundWindow() -ne $Foreground) {
    throw "SIGNED_PROPOSAL_FOREGROUND_CHANGED"
  }
  $hit = [MelNative]::WindowFromPoint($Point)
  if ($hit -eq [IntPtr]::Zero -or [MelNative]::GetAncestor($hit,2) -ne $Foreground) {
    throw "SIGNED_PROPOSAL_DRAG_OCCLUDED"
  }
}

function Get-SignedActivationTitle([IntPtr]$Window,[string]$ExpectedProcess) {
  if ($Window -eq [IntPtr]::Zero -or -not [MelNative]::IsWindowVisible($Window) -or [MelNative]::GetAncestor($Window,2) -ne $Window) {
    throw "SIGNED_PROPOSAL_ACTIVATION_TARGET_INVALID"
  }
  [uint32]$targetPid=0
  [void][MelNative]::GetWindowThreadProcessId($Window,[ref]$targetPid)
  $process=Get-Process -Id $targetPid -ErrorAction SilentlyContinue
  if (-not $process -or $process.ProcessName -ne $ExpectedProcess) {
    throw "SIGNED_PROPOSAL_EXPECTED_PROCESS_MISMATCH"
  }
  $title=New-Object System.Text.StringBuilder 181
  if ([MelNative]::GetWindowText($Window,$title,$title.Capacity) -le 0) {
    throw "SIGNED_PROPOSAL_ACTIVATION_TARGET_INVALID"
  }
  return $title.ToString()
}

# Read-only veto for both existing remote execution lanes. The marker is
# never a permission grant; the future authenticated local adapter must
# share the actual native execution boundary before creating it in MEL.
# Do not delete it during restart, receipt delivery or ordinary polling.
function Test-ViaLocalSlotQuarantined {
  try {
    if ([string]::IsNullOrWhiteSpace($MelDir) -or -not [IO.Path]::IsPathRooted($MelDir)) { return $true }
    $directory = [IO.Path]::GetFullPath($MelDir)
    $root = [IO.Path]::GetPathRoot($directory)
    if ($root -cnotmatch '^[A-Za-z]:\\$' -or ([IO.DriveInfo]::new($root)).DriveType -ne [IO.DriveType]::Fixed) { return $true }
    $part = [IO.DirectoryInfo]::new($directory)
    while ($null -ne $part) {
      if (-not $part.Exists -or ($part.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $true }
      $part = $part.Parent
    }
    $marker = Join-Path $directory 'via-local-slot-unreconciled.v1'
    try {
      [void][IO.File]::GetAttributes($marker)
      return $true
    } catch {
      # Only a genuinely absent leaf in the checked directory is open.
      return ($_.Exception.GetBaseException() -isnot [IO.FileNotFoundException])
    }
  } catch { return $true }
}

function Invoke-SignedProposal($Proposal,[byte[]]$Key) {
  $requestId=[string]$Proposal.nonce; $status="blocked"; $authorized=$false; $reason=""; $stage="validate"; $localVerification=""; $consentPath="not_evaluated"
  try {
    if(-not (Test-SignedProposal $Proposal $Key)){
      # The next request must fetch the current device key after a rotation.
      $script:SignedProposalKey = $null
      throw "SIGNED_PROPOSAL_SIGNATURE_INVALID"
    }
    if($script:MelExitRequested -or $Headless -or -not [Environment]::UserInteractive){throw "SIGNED_PROPOSAL_INTERACTIVE_SESSION_REQUIRED"}
    if([System.Threading.Thread]::CurrentThread.ApartmentState -ne [System.Threading.ApartmentState]::STA){throw "SIGNED_PROPOSAL_STA_REQUIRED"}
    Assert-LocalRemoteAccess
    $action=[string]$Proposal.action; $payload=$Proposal.payload
    $isAltTab=$action -ceq "windows.input.key" -and [string]$payload.key -eq "ALT+TAB"
    $isTaskbarClick=$action -ceq "windows.taskbar.click"
    $isGeometryAction=$action -in @("windows.window.move","windows.window.resize")
    $isWindowAction=$isGeometryAction -or $action -in @("windows.window.activate","windows.window.close")
    if($action -eq "windows.app.open"){
      $app=[string]$payload.app
      $launch=Resolve-SignedApp $app
      $description="Ouvrir l’application $($launch.name)"
    }elseif($action -eq "windows.input.drag"){
      $virtual = [System.Windows.Forms.SystemInformation]::VirtualScreen
      $dragStart = New-Object MelNative+POINT
      $dragEnd = New-Object MelNative+POINT
      $dragStart.X = [int]$payload.x; $dragStart.Y = [int]$payload.y
      $dragEnd.X = [int]$payload.to_x; $dragEnd.Y = [int]$payload.to_y
      foreach ($point in @($dragStart,$dragEnd)) {
        if (-not $virtual.Contains($point.X,$point.Y)) { throw "SIGNED_PROPOSAL_DRAG_BOUNDS_INVALID" }
      }
      $description = "Glisser dans la même fenêtre de ($($dragStart.X), $($dragStart.Y)) à ($($dragEnd.X), $($dragEnd.Y))"
    }elseif($isWindowAction){
      [long]$targetHandle=0
      if (-not [long]::TryParse([string]$payload.window_handle,[ref]$targetHandle) -or $targetHandle -le 0) {
        throw "SIGNED_PROPOSAL_ACTIVATION_TARGET_INVALID"
      }
      $activationWindow=[IntPtr]$targetHandle
      $activationProcess=([string]$payload.expected_process -replace '\.exe$','')
      $activationTitle=Get-SignedActivationTitle $activationWindow $activationProcess
      [uint32]$activationPid=0
      $activationThread=[MelNative]::GetWindowThreadProcessId($activationWindow,[ref]$activationPid)
      if($activationThread -eq 0){throw "SIGNED_PROPOSAL_ACTIVATION_TARGET_INVALID"}
      $windowVerb=if($action -eq "windows.window.close"){"Demander la fermeture de"}else{"Activer"}
      $description="$windowVerb la fenêtre « $activationTitle » ($activationProcess)"
      if($isGeometryAction){
        if([MelNative]::GetForegroundWindow() -ne $activationWindow -or [MelNative]::IsIconic($activationWindow) -or [MelNative]::IsZoomed($activationWindow)){
          throw "SIGNED_PROPOSAL_WINDOW_GEOMETRY_REQUIRES_RESTORED_FOREGROUND"
        }
        $beforeRect=New-Object MelNative+RECT
        if(-not [MelNative]::GetWindowRect($activationWindow,[ref]$beforeRect)){throw "SIGNED_PROPOSAL_WINDOW_GEOMETRY_UNAVAILABLE"}
        $moving=$action -eq "windows.window.move"
        $x=if($moving){[int]$payload.x}else{$beforeRect.Left}
        $y=if($moving){[int]$payload.y}else{$beforeRect.Top}
        $width=if($moving){$beforeRect.Right-$beforeRect.Left}else{[int]$payload.width}
        $height=if($moving){$beforeRect.Bottom-$beforeRect.Top}else{[int]$payload.height}
        $bounds=[System.Drawing.Rectangle]::new($x,$y,$width,$height)
        if($width -lt 64 -or $height -lt 64 -or -not [System.Windows.Forms.Screen]::FromRectangle($bounds).WorkingArea.Contains($bounds)){
          throw "SIGNED_PROPOSAL_WINDOW_GEOMETRY_OUTSIDE_WORK_AREA"
        }
        $description="Modifier la fenêtre « $activationTitle » : X=$x, Y=$y, largeur=$width, hauteur=$height"
      }
    }elseif($action -in @("windows.input.click","windows.taskbar.click","windows.input.double_click","windows.input.right_click","windows.input.middle_click","windows.input.scroll","windows.input.horizontal_scroll")){
      $virtual=[System.Windows.Forms.SystemInformation]::VirtualScreen
      if([long]$payload.x -lt $virtual.Left -or [long]$payload.y -lt $virtual.Top -or [long]$payload.x -ge ($virtual.Left+$virtual.Width) -or [long]$payload.y -ge ($virtual.Top+$virtual.Height)){throw "SIGNED_PROPOSAL_CLICK_BOUNDS_INVALID"}
      $clickLabel=switch($action){
        "windows.input.double_click" { "Double-clic" }
        "windows.input.right_click" { "Clic droit" }
        "windows.input.middle_click" { "Clic milieu" }
        default { "Clic" }
      }
      $description="$clickLabel à la position écran X=$($payload.x), Y=$($payload.y)"
      # Older connectors expose only the generic left click. Recognize a shell
      # target before consent, never after a normal click has been authorized.
      $legacyTaskbarCandidate=$action -ceq "windows.input.click" -and [bool]$payload.expected_process
      if($isTaskbarClick -or $legacyTaskbarCandidate){
        if($isTaskbarClick -and (-not $payload.expected_window -or -not $payload.expected_process)){
          throw "SIGNED_PROPOSAL_ACTIVATION_TARGET_INVALID"
        }
        $taskbar=[MelNative]::FindWindow("Shell_TrayWnd",$null)
        $taskbarPoint=New-Object MelNative+POINT
        $taskbarPoint.X=[int]$payload.x; $taskbarPoint.Y=[int]$payload.y
        $taskbarHit=[MelNative]::WindowFromPoint($taskbarPoint)
        $hitsTaskbar=$taskbar -ne [IntPtr]::Zero -and $taskbarHit -ne [IntPtr]::Zero -and [MelNative]::GetAncestor($taskbarHit,2) -eq $taskbar
        if($isTaskbarClick -and -not $hitsTaskbar){throw "SIGNED_PROPOSAL_TASKBAR_TARGET_CHANGED"}
        if($hitsTaskbar){
          [uint32]$shellPid=0
          if([MelNative]::GetWindowThreadProcessId($taskbar,[ref]$shellPid) -eq 0 -or
             (Get-Process -Id $shellPid -ErrorAction Stop).ProcessName -ne "explorer"){
            throw "SIGNED_PROPOSAL_TASKBAR_UNAVAILABLE"
          }
          $isTaskbarClick=$true
          $description="Cliquer sur la barre des tâches Windows à X=$($payload.x), Y=$($payload.y)"
        }
      }
      if($action -in @("windows.input.scroll","windows.input.horizontal_scroll")){
        if($payload.notches -isnot [int] -and $payload.notches -isnot [long]){throw "SIGNED_PROPOSAL_SCROLL_INVALID"}
        if($payload.notches -eq 0 -or [Math]::Abs([double]$payload.notches) -gt 12){throw "SIGNED_PROPOSAL_SCROLL_INVALID"}
        $wheelDelta=120 * [int]$payload.notches
        $wheelLabel=if($action -eq "windows.input.horizontal_scroll"){"Molette horizontale"}else{"Molette verticale"}
        $description="$wheelLabel ($($payload.notches) crans) à la position écran X=$($payload.x), Y=$($payload.y)"
      }
    }elseif($action -eq "windows.input.key"){
      $keyName=([string]$payload.key).ToUpperInvariant()
      $send=switch($keyName){
        "ENTER" { "{ENTER}" }
        "TAB" { "{TAB}" }
        "ESC" { "{ESC}" }
        "SPACE" { " " }
        "BACKSPACE" { "{BACKSPACE}" }
        "DELETE" { "{DELETE}" }
        "LEFT" { "{LEFT}" }
        "RIGHT" { "{RIGHT}" }
        "UP" { "{UP}" }
        "DOWN" { "{DOWN}" }
        "HOME" { "{HOME}" }
        "END" { "{END}" }
        "PAGEUP" { "{PGUP}" }
        "PAGEDOWN" { "{PGDN}" }
        "SHIFT+TAB" { "+{TAB}" }
        "F10" { "{F10}" }
        "CTRL+A" { "^a" }
        "CTRL+C" { "^c" }
        "CTRL+V" { "^v" }
        "CTRL+F" { "^f" }
        "CTRL+E" { "^e" }
        "CTRL+S" { "^s" }
        "CTRL+L" { "^l" }
        "CTRL+T" { "^t" }
        "CTRL+W" { "^w" }
        "CTRL+TAB" { "^{TAB}" }
        "CTRL+SHIFT+TAB" { "^+{TAB}" }
        "ALT+LEFT" { "%{LEFT}" }
        "ALT+RIGHT" { "%{RIGHT}" }
        "ALT+UP" { "%{UP}" }
        "F5" { "{F5}" }
        "SHIFT+F10" { "+{F10}" }
        "F2" { "{F2}" }
        "F3" { "{F3}" }
        "SHIFT+F3" { "+{F3}" }
        "CTRL+G" { "^g" }
        "CTRL+SHIFT+G" { "^+g" }
        "CTRL+J" { "^j" }
        "CTRL+H" { "^h" }
        "CTRL+SHIFT+T" { "^+t" }
        "CTRL+X" { "^x" }
        "CTRL+Z" { "^z" }
        "CTRL+Y" { "^y" }
        "SHIFT+LEFT" { "+{LEFT}" }
        "SHIFT+RIGHT" { "+{RIGHT}" }
        "SHIFT+HOME" { "+{HOME}" }
        "SHIFT+END" { "+{END}" }
        "CTRL+HOME" { "^{HOME}" }
        "CTRL+END" { "^{END}" }
      }
      if($isAltTab -and (-not $payload.expected_window -or -not $payload.expected_process)){throw "SIGNED_PROPOSAL_ACTIVATION_TARGET_INVALID"}
      if(-not $isAltTab -and $null -eq $send){throw "SIGNED_PROPOSAL_KEY_NOT_ALLOWED"}
      $description="Touche clavier : $($keyName.ToUpperInvariant())"
    }elseif($action -eq "windows.input.type"){
      $typedText=[string]$payload.text
      if([string]::IsNullOrEmpty($typedText)-or $typedText.Length-gt 4000-or $typedText -match '[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]'){throw "SIGNED_PROPOSAL_TEXT_INVALID"}
      $description="Saisie clavier de $($typedText.Length) caractères"
    }else{throw "SIGNED_PROPOSAL_ACTION_NOT_ALLOWED"}
    $stage="local_consent"
    $foreground=[MelNative]::GetForegroundWindow(); if($foreground -eq [IntPtr]::Zero){throw "SIGNED_PROPOSAL_FOREGROUND_REQUIRED"}
    if ($null -ne $payload.expected_window -and [string]$payload.expected_window -cne $foreground.ToInt64().ToString()) {
      throw "SIGNED_PROPOSAL_EXPECTED_WINDOW_MISMATCH"
    }
    $expectedProcess=([string]$payload.expected_process -replace '\.exe$','')
    if($action -ne "windows.app.open" -and -not $isWindowAction -and $expectedProcess){
      [uint32]$foregroundPid=0
      [void][MelNative]::GetWindowThreadProcessId($foreground,[ref]$foregroundPid)
      $foregroundProcess=(Get-Process -Id $foregroundPid -ErrorAction Stop).ProcessName
      if($foregroundProcess -ne $expectedProcess){
        throw "SIGNED_PROPOSAL_EXPECTED_PROCESS_MISMATCH"
      }
    }
    $guardedPaste = $action -eq "windows.input.key" -and $keyName -eq "CTRL+V" -and $expectedProcess -eq "firefox"
    $pasteTarget = ""
    if ($guardedPaste) {
      $pasteTarget = Get-SignedFirefoxPasteTarget $foreground
      if (-not $pasteTarget) { throw "SIGNED_PROPOSAL_PASTE_TARGET_UNAVAILABLE" }
    }
    $inputContext = [string]$payload.expected_input_context
    if ($payload.PSObject.Properties.Name -contains "expected_input_context") {
      if ($action -ne "windows.input.type") { throw "SIGNED_PROPOSAL_INPUT_CONTEXT_INVALID" }
      Assert-SignedInputContext $foreground $inputContext
    }
    $session=Get-SignedControlGrant
    $consentReason=if($session){"single_use_action"}else{"grant_missing_or_invalid"}
    $grantTarget=if($isWindowAction){$activationWindow}else{$foreground}
    $useSession=$session -and
      (Test-SignedControlSession $session $grantTarget $action $launch ([ref]$consentReason) -Taskbar:$isTaskbarClick -WindowTarget:$isWindowAction -AltTab:$isAltTab)
    $consentPath=if($useSession){"persistent_grant"}elseif($session){"prompt_grant_not_applicable"}else{"prompt_no_valid_grant"}
    if(-not $useSession){
      if((Get-SignedControlGrant -Extended) -and $consentReason -cne "admin_tool_requires_confirmation"){
        if($consentReason -eq "target_app_not_allowlisted"){throw "SIGNED_PROPOSAL_TARGET_APP_NOT_ALLOWLISTED"}
        if($consentReason -eq "terminal_not_exclusively_powershell"){throw "SIGNED_PROPOSAL_TERMINAL_NOT_EXCLUSIVELY_POWERSHELL"}
        if($consentReason -eq "target_app_not_supported"){throw "SIGNED_PROPOSAL_TARGET_APP_NOT_SUPPORTED"}
        if($consentReason -eq "installed_app_launch_not_allowed"){throw "SIGNED_PROPOSAL_INSTALLED_APP_LAUNCH_NOT_ALLOWED"}
        throw "SIGNED_PROPOSAL_OUTSIDE_LOCAL_GRANT"
      }
      $previewText=if($action -eq "windows.input.type"){$typedText}else{""}
      if(-not (Confirm-SignedAction $description $previewText ([long]$Proposal.issued_at + 120) $foreground $requestId $consentPath $consentReason)){
        $status="owner_declined";return
      }
    }
    Assert-LocalRemoteAccess
    if($script:MelExitRequested -or ($action -ne "windows.app.open" -and [MelNative]::GetForegroundWindow() -ne $foreground)){throw "SIGNED_PROPOSAL_FOREGROUND_CHANGED"}
    $stage="server_authorize"
    $uri="$Server/api/computer/v1/proposals/control-state?request_id=$([uri]::EscapeDataString($requestId))"
    $auth=Invoke-RestMethod -Uri $uri -Method GET -Headers (Headers) -TimeoutSec 5
    if($auth.ok -ne $true -or $auth.permitted -ne $true -or $auth.code -ne "AUTHORIZED"){
      switch ([string]$auth.code) {
        "PROPOSAL_EXPIRED_OR_REVOKED" {throw "SIGNED_PROPOSAL_EXPIRED_OR_REVOKED"}
        "OWNER_HALT_OR_DISABLED" {throw "SIGNED_PROPOSAL_OWNER_HALT_OR_DISABLED"}
        "PROPOSAL_ALREADY_CONSUMED" {throw "SIGNED_PROPOSAL_ALREADY_CONSUMED"}
        default {throw "SIGNED_PROPOSAL_NOT_AUTHORIZED_ONCE"}
      }
    }
    $authorized=$true
    $stage="post_authorize_checks"
    Assert-LocalRemoteAccess
    [System.Windows.Forms.Application]::DoEvents()
    if($script:MelExitRequested -or ($action -ne "windows.app.open" -and [MelNative]::GetForegroundWindow() -ne $foreground)){throw "SIGNED_PROPOSAL_STOP_OR_FOCUS_CHANGED"}
    if($useSession -and -not (Test-SignedControlSession $session $grantTarget $action $launch -Taskbar:$isTaskbarClick -WindowTarget:$isWindowAction -AltTab:$isAltTab)){
      throw "SIGNED_PROPOSAL_CONTROL_SESSION_ENDED"
    }
    $stage="execute"
    if($action -eq "windows.app.open"){
      $current=Resolve-SignedApp $app
      if($current.id -cne $launch.id -or $current.name -cne $launch.name){throw "SIGNED_PROPOSAL_APP_CHANGED"}
      if($current['item']){
        if ($useSession) {
          if (-not $current['catalog_path'] -or $current['catalog_path'] -cne $launch['catalog_path']) { throw "SIGNED_PROPOSAL_APP_CHANGED" }
          # No shortcut arguments or arbitrary command strings in a catalog grant.
          Start-Process -FilePath $current['catalog_path'] -ErrorAction Stop
        } else {
          $current['item'].InvokeVerb()
        }
      }elseif($current['admin_tool']){
        # Administrative MMC consoles must not be reported as successful merely
        # because Start-Process accepted the request. Confirm the launched MMC
        # process owns a real top-level window before issuing a completed receipt.
        $adminProcess=Start-Process -FilePath $current.id -ArgumentList $current.arguments -PassThru -ErrorAction Stop
        $localVerification="unconfirmed"
        $adminWindowClock=[System.Diagnostics.Stopwatch]::StartNew()
        do {
          Assert-LocalRemoteAccess
          if($script:MelExitRequested){throw "SIGNED_PROPOSAL_STOP_REQUESTED"}
          try {
            $adminProcess.Refresh()
            if(-not $adminProcess.HasExited -and
               $adminProcess.ProcessName -ceq "mmc" -and
               $adminProcess.MainWindowHandle -ne [IntPtr]::Zero -and
               -not [string]::IsNullOrWhiteSpace($adminProcess.MainWindowTitle)){
              $localVerification="matched"
              break
            }
          } catch {
            if($_.Exception.Message -like "SIGNED_PROPOSAL_*"){throw}
          }
          [System.Windows.Forms.Application]::DoEvents()
          Start-Sleep -Milliseconds 100
        } while($adminWindowClock.ElapsedMilliseconds -lt 12000)
        if($localVerification -cne "matched"){
          throw "SIGNED_PROPOSAL_ADMIN_WINDOW_NOT_CONFIRMED"
        }
      }else{
        Start-Process -FilePath $current.id -ErrorAction Stop
        $localVerification="unconfirmed"
      }
    }elseif($action -eq "windows.input.drag"){
      Assert-SignedDragPoint $foreground $dragStart
      Assert-SignedDragPoint $foreground $dragEnd
      if (-not [MelNative]::SetCursorPos($dragStart.X,$dragStart.Y)) { throw "SIGNED_PROPOSAL_CURSOR_MOVE_FAILED" }
      $dragPoint = New-Object MelNative+POINT
      $dragPoint.X = $dragStart.X; $dragPoint.Y = $dragStart.Y
      $dragCursor = New-Object MelNative+POINT
      Assert-SignedDragPoint $foreground $dragPoint
      if (-not [MelNative]::GetCursorPos([ref]$dragCursor) -or $dragCursor.X -ne $dragPoint.X -or $dragCursor.Y -ne $dragPoint.Y) {
        throw "SIGNED_PROPOSAL_CURSOR_CHANGED"
      }
      [MelNative]::mouse_event($MOUSE_LEFTDOWN,0,0,0,[UIntPtr]::Zero)
      try {
        for ($step = 1; $step -le 8; $step++) {
          Start-Sleep -Milliseconds 20
          if (-not [MelNative]::GetCursorPos([ref]$dragCursor) -or $dragCursor.X -ne $dragPoint.X -or $dragCursor.Y -ne $dragPoint.Y) {
            throw "SIGNED_PROPOSAL_CURSOR_CHANGED"
          }
          $dragPoint.X = $dragStart.X + [int](($dragEnd.X - $dragStart.X) * $step / 8)
          $dragPoint.Y = $dragStart.Y + [int](($dragEnd.Y - $dragStart.Y) * $step / 8)
          Assert-SignedDragPoint $foreground $dragPoint
          if (-not [MelNative]::SetCursorPos($dragPoint.X,$dragPoint.Y)) { throw "SIGNED_PROPOSAL_CURSOR_MOVE_FAILED" }
        }
        Assert-SignedDragPoint $foreground $dragEnd
        if (-not [MelNative]::GetCursorPos([ref]$dragCursor) -or $dragCursor.X -ne $dragEnd.X -or $dragCursor.Y -ne $dragEnd.Y) {
          throw "SIGNED_PROPOSAL_CURSOR_CHANGED"
        }
      } finally {
        [MelNative]::mouse_event($MOUSE_LEFTUP,0,0,0,[UIntPtr]::Zero)
      }
    }elseif($isWindowAction){
      [uint32]$currentActivationPid=0
      $currentActivationThread=[MelNative]::GetWindowThreadProcessId($activationWindow,[ref]$currentActivationPid)
      if ($currentActivationThread -ne $activationThread -or $currentActivationPid -ne $activationPid -or
          (Get-SignedActivationTitle $activationWindow $activationProcess) -cne $activationTitle) {
        throw "SIGNED_PROPOSAL_ACTIVATION_TARGET_CHANGED"
      }
      if($isGeometryAction){
        $currentRect=New-Object MelNative+RECT
        if([MelNative]::GetForegroundWindow() -ne $activationWindow -or [MelNative]::IsIconic($activationWindow) -or [MelNative]::IsZoomed($activationWindow) -or
           -not [MelNative]::GetWindowRect($activationWindow,[ref]$currentRect) -or
           $currentRect.Left -ne $beforeRect.Left -or $currentRect.Top -ne $beforeRect.Top -or
           $currentRect.Right -ne $beforeRect.Right -or $currentRect.Bottom -ne $beforeRect.Bottom){
          throw "SIGNED_PROPOSAL_WINDOW_GEOMETRY_CHANGED"
        }
        if(-not [System.Windows.Forms.Screen]::FromRectangle($bounds).WorkingArea.Contains($bounds)){
          throw "SIGNED_PROPOSAL_WINDOW_GEOMETRY_OUTSIDE_WORK_AREA"
        }
        # Keep z-order and focus. Preserve the dimension not requested.
        $flags=if($moving){0x15}else{0x16}
        if(-not [MelNative]::SetWindowPos($activationWindow,[IntPtr]::Zero,$x,$y,$width,$height,$flags)){
          throw "SIGNED_PROPOSAL_WINDOW_GEOMETRY_FAILED"
        }
        $localVerification="unconfirmed"
        if([MelNative]::GetWindowRect($activationWindow,[ref]$currentRect) -and
           $currentRect.Left -eq $x -and $currentRect.Top -eq $y -and
           ($currentRect.Right-$currentRect.Left) -eq $width -and ($currentRect.Bottom-$currentRect.Top) -eq $height){
          $localVerification="matched"
        }
      }elseif ($action -eq "windows.window.close") {
        if (-not [MelNative]::PostMessage($activationWindow,0x0010,[IntPtr]::Zero,[IntPtr]::Zero)) {
          throw "SIGNED_PROPOSAL_WINDOW_CLOSE_REQUEST_FAILED"
        }
        # The application can display a save dialog or refuse closure.
        $localVerification="unconfirmed"
      } else {
        # Never make a native activation request from an unexpected foreground.
        # A null foreground can occur during an asynchronous Windows transition.
        # After requesting activation, observe passively; never retry native input.
        $active = [MelNative]::GetForegroundWindow()
        if ($active -ne $foreground -and $active -ne $activationWindow) {
          throw "SIGNED_PROPOSAL_ACTIVATION_FOREGROUND_CHANGED_BEFORE"
        }
        if ([MelNative]::IsIconic($activationWindow)) {
          # SW_RESTORE targets only the explicitly authorized window.
          if (-not [MelNative]::ShowWindowAsync($activationWindow,9)) {
            throw "SIGNED_PROPOSAL_ACTIVATION_RESTORE_FAILED"
          }
          $active = [MelNative]::GetForegroundWindow()
        }
        if ($active -ne [IntPtr]::Zero -and $active -ne $foreground -and $active -ne $activationWindow) {
          throw "SIGNED_PROPOSAL_ACTIVATION_FOREGROUND_CHANGED_AFTER_RESTORE"
        }
        if ($active -eq $foreground -and $active -ne $activationWindow) {
          Assert-LocalRemoteAccess
          if ($script:MelExitRequested -or [MelNative]::GetForegroundWindow() -ne $foreground) {
            throw "SIGNED_PROPOSAL_ACTIVATION_FOREGROUND_CHANGED_BEFORE"
          }
          [void][MelNative]::SetForegroundWindow($activationWindow)
        }
        $activationClock = [System.Diagnostics.Stopwatch]::StartNew()
        $stableSamples=0
        while ($true) {
          Assert-LocalRemoteAccess
          if ($script:MelExitRequested -or $activationClock.ElapsedMilliseconds -ge 1000) {
            throw "SIGNED_PROPOSAL_ACTIVATION_UNCONFIRMED"
          }
          $active = [MelNative]::GetForegroundWindow()
          if ($active -eq $activationWindow -and -not [MelNative]::IsIconic($activationWindow)) {
            $stableSamples++
            if ($stableSamples -ge 2) { break }
          } else {
            $stableSamples=0
            if ($active -ne [IntPtr]::Zero -and $active -ne $foreground -and $active -ne $activationWindow) {
              throw "SIGNED_PROPOSAL_ACTIVATION_FOREGROUND_CHANGED_DURING_VERIFY"
            }
          }
          Start-Sleep -Milliseconds 25
        }
        $currentActivationThread=[MelNative]::GetWindowThreadProcessId($activationWindow,[ref]$currentActivationPid)
        if ($currentActivationThread -ne $activationThread -or $currentActivationPid -ne $activationPid -or
            (Get-SignedActivationTitle $activationWindow $activationProcess) -cne $activationTitle) {
          throw "SIGNED_PROPOSAL_ACTIVATION_TARGET_CHANGED"
        }
        $localVerification="matched"
      }
    }elseif($action -in @("windows.input.click","windows.taskbar.click","windows.input.double_click","windows.input.right_click","windows.input.middle_click","windows.input.scroll","windows.input.horizontal_scroll")){
      if(-not [MelNative]::SetCursorPos([int]$payload.x,[int]$payload.y)){throw "SIGNED_PROPOSAL_CURSOR_MOVE_FAILED"}
      if([MelNative]::GetForegroundWindow() -ne $foreground){throw "SIGNED_PROPOSAL_FOREGROUND_CHANGED"}
      $hitPoint=New-Object MelNative+POINT
      $hitPoint.X=[int]$payload.x; $hitPoint.Y=[int]$payload.y
      $hit=[MelNative]::WindowFromPoint($hitPoint)
      if($isTaskbarClick){
        [uint32]$currentShellPid=0
        if([MelNative]::FindWindow("Shell_TrayWnd",$null) -ne $taskbar -or
           [MelNative]::GetWindowThreadProcessId($taskbar,[ref]$currentShellPid) -eq 0 -or $currentShellPid -ne $shellPid -or
           $hit -ne $taskbarHit -or [MelNative]::GetAncestor($hit,2) -ne $taskbar){
          throw "SIGNED_PROPOSAL_TASKBAR_TARGET_CHANGED"
        }
      }elseif($hit -eq [IntPtr]::Zero -or
        ([MelNative]::GetAncestor($hit,2) -ne $foreground -and
          ($action -cne "windows.input.click" -or -not [MelNative]::IsOwnedClickSurface($foreground,[MelNative]::GetAncestor($hit,2))))){
        throw "SIGNED_PROPOSAL_CLICK_OCCLUDED"
      }
      $cursorPoint=New-Object MelNative+POINT
      if(-not [MelNative]::GetCursorPos([ref]$cursorPoint) -or $cursorPoint.X -ne $hitPoint.X -or $cursorPoint.Y -ne $hitPoint.Y){
        throw "SIGNED_PROPOSAL_CURSOR_CHANGED"
      }
      if([MelNative]::GetForegroundWindow() -ne $foreground){throw "SIGNED_PROPOSAL_FOREGROUND_CHANGED"}
      if([MelNative]::WindowFromPoint($hitPoint) -ne $hit){throw "SIGNED_PROPOSAL_CLICK_OCCLUDED"}
      if($action -in @("windows.input.scroll","windows.input.horizontal_scroll")){
        $wheelFlag=if($action -eq "windows.input.horizontal_scroll"){0x1000}else{$MOUSE_WHEEL}
        [MelNative]::mouse_event($wheelFlag,0,0,$wheelDelta,[UIntPtr]::Zero)
      }elseif($action -in @("windows.input.right_click","windows.input.middle_click")){
        $buttonFlags=if($action -eq "windows.input.right_click"){@(0x0008,0x0010)}else{@(0x0020,0x0040)}
        [MelNative]::mouse_event($buttonFlags[0],0,0,0,[UIntPtr]::Zero)
        [MelNative]::mouse_event($buttonFlags[1],0,0,0,[UIntPtr]::Zero)
      }else{
        [MelNative]::mouse_event($MOUSE_LEFTDOWN,0,0,0,[UIntPtr]::Zero);Start-Sleep -Milliseconds 35;[MelNative]::mouse_event($MOUSE_LEFTUP,0,0,0,[UIntPtr]::Zero)
        if($action -eq "windows.input.double_click"){
          if($script:MelExitRequested -or [MelNative]::GetForegroundWindow() -ne $foreground){throw "SIGNED_PROPOSAL_FOREGROUND_CHANGED"}
          $secondHit=[MelNative]::WindowFromPoint($hitPoint)
          if($secondHit -ne $hit){throw "SIGNED_PROPOSAL_CLICK_OCCLUDED"}
          if(-not [MelNative]::GetCursorPos([ref]$cursorPoint) -or $cursorPoint.X -ne $hitPoint.X -or $cursorPoint.Y -ne $hitPoint.Y){
            throw "SIGNED_PROPOSAL_CURSOR_CHANGED"
          }
          if([MelNative]::GetForegroundWindow() -ne $foreground){throw "SIGNED_PROPOSAL_FOREGROUND_CHANGED"}
          [MelNative]::mouse_event($MOUSE_LEFTDOWN,0,0,0,[UIntPtr]::Zero)
          [MelNative]::mouse_event($MOUSE_LEFTUP,0,0,0,[UIntPtr]::Zero)
        }
      }
    }elseif($action -eq "windows.input.key"){
      if($isAltTab){
        foreach($modifierVirtualKey in @(0x09,0x10,0x11,0x12,0x5B,0x5C)){
          if([MelNative]::GetAsyncKeyState($modifierVirtualKey) -band 0x8000){throw "SIGNED_PROPOSAL_KEY_ALREADY_PRESSED"}
        }
        if([MelNative]::GetForegroundWindow() -ne $foreground){throw "SIGNED_PROPOSAL_FOREGROUND_CHANGED"}
        [MelNative]::keybd_event(0x12,0,0,[UIntPtr]::Zero)
        try {
          [MelNative]::keybd_event(0x09,0,0,[UIntPtr]::Zero)
        } finally {
          [MelNative]::keybd_event(0x09,0,2,[UIntPtr]::Zero)
          [MelNative]::keybd_event(0x12,0,2,[UIntPtr]::Zero)
        }
        $localVerification="unconfirmed"
      }else{
        if ($guardedPaste) {
          Assert-SignedFirefoxPasteTarget $foreground $pasteTarget
          $clipboardSequence = [MelNative]::GetClipboardSequenceNumber()
          try { $hasClipboardText = [System.Windows.Forms.Clipboard]::ContainsText() }
          catch { throw "SIGNED_PROPOSAL_PASTE_CLIPBOARD_UNAVAILABLE" }
          if (-not $hasClipboardText) { throw "SIGNED_PROPOSAL_PASTE_CLIPBOARD_NO_TEXT" }
          Assert-LocalRemoteAccess
          Assert-SignedFirefoxPasteTarget $foreground $pasteTarget
          if ($clipboardSequence -eq 0 -or [MelNative]::GetClipboardSequenceNumber() -ne $clipboardSequence) {
            throw "SIGNED_PROPOSAL_PASTE_CLIPBOARD_CHANGED"
          }
          # A stable target and text availability are not evidence of insertion.
          $localVerification = "unconfirmed"
        }
        [System.Windows.Forms.SendKeys]::SendWait($send)
      }
    }else{
      Assert-FocusedEditable $foreground
      Type-Text $typedText $foreground $inputContext
    }
    $status="completed"
    $stage="completed"
    if($isTaskbarClick){$localVerification="unconfirmed"}
    if(-not $guardedPaste -and -not $isWindowAction -and -not $isTaskbarClick -and -not $isAltTab -and [string]$payload.expected_process -cmatch '^[A-Za-z0-9_.-]{1,64}$'){
      $localVerification="unconfirmed"
      try {
        $clock=[System.Diagnostics.Stopwatch]::StartNew()
        do {
          if($script:MelExitRequested){break}
          Assert-LocalRemoteAccess
          $active=[MelNative]::GetForegroundWindow()
          [uint32]$activePid=0
          [void][MelNative]::GetWindowThreadProcessId($active,[ref]$activePid)
          $process=Get-Process -Id $activePid -ErrorAction SilentlyContinue
          if($process -and $process.ProcessName -eq $expectedProcess -and
             (-not $payload.expected_window -or $active.ToInt64().ToString() -ceq [string]$payload.expected_window)){
            $localVerification="matched"
            break
          }
          [System.Windows.Forms.Application]::DoEvents()
          Start-Sleep -Milliseconds 50
        }while($clock.ElapsedMilliseconds -lt 1000)
      } catch {}
    }
  }catch{
    if($status -ne "owner_declined"){
      $status=if($authorized){"failed"}else{"blocked"}
      $reason=$_.Exception.Message
      if($reason -cnotmatch '^(SIGNED_PROPOSAL_[A-Z_]+|APP_OUTSIDE_LOCAL_ALLOWLIST|APP_NOT_MAPPED|REMOTE_ACCESS_DISABLED_LOCALLY)$'){
        $reason=$_.Exception.GetType().Name
      }

    }
  }
  finally{
    try { Write-SignedProposalDiagnostic $requestId $status $reason $stage $authorized $consentPath } catch { Write-Warning "SIGNED_PROPOSAL_DIAGNOSTIC_WRITE_FAILED" }
    [void](Send-SignedProposalReceipt $requestId $status $Key $localVerification $reason)
  }
}
$script:SignedProposalActiveUntil = [DateTime]::MinValue
function Flush-SignedProposalReceipt {
  $journal = $script:SignedReceiptJournal
  # The old engine archived unreadable receipts at this fixed sibling path.
  # Their presence is unresolved evidence, not proof of non-execution.
  try {
    [void][IO.File]::GetAttributes($journal + ".invalid")
    # An archived legacy receipt is evidence, not a new blocking queue state.
    $script:SignedReceiptDeliveryState = "quarantined"
    return $false
  } catch {
    if ($_.Exception.GetBaseException() -isnot [IO.FileNotFoundException]) {
      $script:SignedReceiptDeliveryState = "journal_unavailable"
      return $false
    }
  }
  # File.Exists also returns false for inaccessible paths and directories.
  # Only an absent leaf may be interpreted as no pending signed receipt.
  try {
    $attributes = [IO.File]::GetAttributes($journal)
    if ($attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) {
      $script:SignedReceiptDeliveryState = "journal_unavailable"
      return $false
    }
  } catch {
    if ($_.Exception.GetBaseException() -is [IO.FileNotFoundException]) { return $true }
    $script:SignedReceiptDeliveryState = "journal_unavailable"
    return $false
  }
  if ([DateTime]::UtcNow -lt $script:SignedReceiptRetryAt) { return $false }
  $script:SignedReceiptRetryAt = [DateTime]::UtcNow.AddSeconds(5)
  try {
    $encrypted = [IO.File]::ReadAllBytes($journal)
    try {
      $bytes = [Security.Cryptography.ProtectedData]::Unprotect($encrypted,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
      $body = [Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
      if ($body.schema -cne "vi.companion.receipt.v1" -or $body.request_id -cnotmatch '^[a-f0-9]{32}$' -or
          $body.signature -cnotmatch '^[a-f0-9]{64}$' -or $body.issued_at -isnot [ValueType] -or
          $body.executed -isnot [bool]) {
        throw "SIGNED_PROPOSAL_RECEIPT_JOURNAL_INVALID"
      }
    } catch {
      # Keep the original encrypted evidence in place. An unreadable
      # receipt is not a settled action; both execution lanes must wait.
      $script:SignedReceiptDeliveryState = "quarantined"
      Write-Warning "SIGNED_PROPOSAL_RECEIPT_JOURNAL_QUARANTINED"
      return $false
    }
    if ($body.computer_id -cne $ComputerId) {
      $script:SignedReceiptDeliveryState = "expired_or_device_changed"
      Write-Warning "SIGNED_PROPOSAL_RECEIPT_EXPIRED_OR_DEVICE_CHANGED"
      return $false
    }
    # Retain exact original DPAPI ciphertext and the validated ACK fields
    # before retiring the active journal. This historical archive is not a
    # LITE action binding or proof that a failed/blocked action never ran.
    # A partial/conflicting archive vetoes cleanup; never overwrite it.
    if ($encrypted.Length -le 0 -or $encrypted.Length -gt 65536) {
      throw 'SIGNED_PROPOSAL_ARCHIVE_RECEIPT_SIZE'
    }
    $archive = $journal + ".acked-" + [string]$body.request_id + ".bin"
    $record = [ordered]@{
      schema='via.signed-receipt-ack-archive.v1'
      computer_id=[string]$ComputerId
      request_id=[string]$body.request_id
      receipt_ciphertext_b64=[Convert]::ToBase64String($encrypted)
      ack_status='acknowledged'
      ack_executed=[bool]$body.executed
    }
    # Keep the existing single engine lane lock and protected journal root.
    # Reject ambiguous/reparse ancestors rather than following an alias.
    for ($dir=[IO.DirectoryInfo]::new([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($archive))); $null -ne $dir; $dir=$dir.Parent) {
      if (!$dir.Exists -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'SIGNED_PROPOSAL_ARCHIVE_PATH_UNTRUSTED'
      }
    }
    $archivePresent = $false
    try {
      $attributes = [IO.File]::GetAttributes($archive)
      if ($attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) {
        throw 'SIGNED_PROPOSAL_ARCHIVE_PATH_UNTRUSTED'
      }
      $archivePresent = $true
    } catch {
      if ($_.Exception.GetBaseException() -isnot [IO.FileNotFoundException]) { throw }
    }
    # A durable matching archive proves an ACK was already accepted. A
    # crash between archiving and retiring the active duplicate must not
    # require a second network ACK, particularly after the receipt expires.
    # An unarchived expired receipt remains blocked; no new ACK is invented.
    if (!$archivePresent) {
      if ([DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - [long]$body.issued_at -ge 300) {
        $script:SignedReceiptDeliveryState = "expired_or_device_changed"
        Write-Warning "SIGNED_PROPOSAL_RECEIPT_EXPIRED_OR_DEVICE_CHANGED"
        return $false
      }
      Assert-LocalRemoteAccess
      $ack = Invoke-MelJson -Path "/api/computer/v1/proposals/receipt" -Method "POST" -Body $body -TimeoutSec 2
      if ($null -eq $ack -or $ack.status -cne "acknowledged" -or $ack.request_id -cne $body.request_id -or
          $ack.executed -isnot [bool] -or $ack.executed -cne $body.executed) {
        throw "SIGNED_PROPOSAL_RECEIPT_ACK_INVALID"
      }
      Save-CommandResult $record $archive
    }
    $attributes = [IO.File]::GetAttributes($archive)
    if ($attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) {
      throw 'SIGNED_PROPOSAL_ARCHIVE_PATH_UNTRUSTED'
    }
    $archiveInfo = [IO.FileInfo]::new($archive)
    if ($archiveInfo.Length -le 0 -or $archiveInfo.Length -gt 131072) {
      throw 'SIGNED_PROPOSAL_ARCHIVE_SIZE'
    }
    $archiveBytes = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($archive),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
    $saved = [Text.Encoding]::UTF8.GetString($archiveBytes) | ConvertFrom-Json
    if ($null -eq $saved -or @($saved.PSObject.Properties).Count -ne 6 -or
        $saved.schema -cne $record.schema -or $saved.computer_id -cne $record.computer_id -or
        $saved.request_id -cne $record.request_id -or $saved.receipt_ciphertext_b64 -cne $record.receipt_ciphertext_b64 -or
        $saved.ack_status -cne $record.ack_status -or $saved.ack_executed -isnot [bool] -or
        $saved.ack_executed -cne $record.ack_executed) {
      throw 'SIGNED_PROPOSAL_ARCHIVE_READBACK_MISMATCH'
    }
    # Reconciliation never consumes an unrelated or ambiguous intent.
    # Complete-ViaExecutionIntent retains its independent ownership checks.
    # Do not retire a journal that changed during the acknowledgement/archive.
    if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($journal)) -cne $record.receipt_ciphertext_b64) {
      throw 'SIGNED_PROPOSAL_ARCHIVE_ACTIVE_JOURNAL_CHANGED'
    }
    # Retire an exactly owned signed intent only after validating the
    # durable acknowledgement archive, but before deleting the active receipt.
    # An interruption leaves a receipt that can be reconciled without replay.
    if ($null -ne $script:OwnedExecutionIntent -and
        $script:OwnedExecutionIntent.lane -ceq "signed" -and
        $script:OwnedExecutionIntent.request_id -ceq [string]$body.request_id) {
      $script:LastSignedReceiptAckId = [string]$body.request_id
      Complete-ViaExecutionIntent
    }
    [IO.File]::Delete($journal)
    $script:LastSignedReceiptAckId = [string]$body.request_id
    $script:SignedReceiptRetryAt = [DateTime]::MinValue
    $script:SignedReceiptDeliveryState = "acknowledged"
    $script:SignedReceiptFailure = $null
    $script:SignedReceiptHttpStatus = $null
    return $true
  } catch {
    $script:SignedReceiptDeliveryState = "retry_pending"
    $script:SignedReceiptFailure = if ($_.Exception.Message -ceq "SIGNED_PROPOSAL_RECEIPT_ACK_INVALID") { "ack_mismatch" }
      elseif ($_.Exception.Response) { "http_rejected" } else { "transport_or_local_failure" }
    # Report only a bounded numeric HTTP status, never headers, body or exception text.
    $script:SignedReceiptHttpStatus = $null
    if ($script:SignedReceiptFailure -eq "http_rejected") {
      try {
        $httpStatus = [int]$_.Exception.Response.StatusCode
        if ($httpStatus -ge 400 -and $httpStatus -le 599) { $script:SignedReceiptHttpStatus = $httpStatus }
      } catch { $script:SignedReceiptHttpStatus = $null }
    }
    Write-Warning "SIGNED_PROPOSAL_RECEIPT_DELIVERY_UNCONFIRMED"
    return $false
  }
}

# Read-only candidate for the future native producer. An independently bound
# nonce and trusted native receipt key are mandatory. Native reported status
# is NOT a LITE action binding, proof of effect or permission to close a slot.
# No network, key retrieval, cleanup or retry.
function Read-ViaAcknowledgedSignedReceipt([string]$RequestId,[byte[]]$ReceiptKey) {
  if ($RequestId -cnotmatch '^[0-9a-f]{32}$' -or $null -eq $ReceiptKey -or $ReceiptKey.Length -ne 32) { throw 'VIA_NATIVE_CANDIDATE_ARGUMENT' }
  $journal=[string]$script:SignedReceiptJournal
  if ([string]::IsNullOrWhiteSpace($journal) -or -not [IO.Path]::IsPathRooted($journal)) { throw 'VIA_NATIVE_CANDIDATE_PATH' }
  $archive=[IO.Path]::GetFullPath($journal)+'.acked-'+$RequestId+'.bin'
  $drive=[IO.Path]::GetPathRoot($archive)
  if ($drive -cnotmatch '^[A-Za-z]:\\$' -or ([IO.DriveInfo]::new($drive)).DriveType -ne [IO.DriveType]::Fixed) { throw 'VIA_NATIVE_CANDIDATE_PATH' }
  for ($dir=[IO.DirectoryInfo]::new([IO.Path]::GetDirectoryName($archive)); $null -ne $dir; $dir=$dir.Parent) {
    if (!$dir.Exists -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'VIA_NATIVE_CANDIDATE_PATH' }
  }
  if ([IO.File]::GetAttributes($archive) -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) { throw 'VIA_NATIVE_CANDIDATE_PATH' }
  $stream=[IO.FileStream]::new($archive,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
  try {
    if ($stream.Length -le 0 -or $stream.Length -gt 131072) { throw 'VIA_NATIVE_CANDIDATE_SIZE' }
    $cipher=New-Object 'byte[]' ([int]$stream.Length)
    $offset=0
    while ($offset -lt $cipher.Length) {
      $count=$stream.Read($cipher,$offset,$cipher.Length-$offset)
      if ($count -le 0) { throw 'VIA_NATIVE_CANDIDATE_TRUNCATED' }
      $offset+=$count
    }
    if ($stream.Length -ne $cipher.Length -or ([IO.File]::GetAttributes($archive) -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint))) { throw 'VIA_NATIVE_CANDIDATE_CHANGED' }
    $encoding=[Text.UTF8Encoding]::new($false,$true)
    $outerText=$encoding.GetString([Security.Cryptography.ProtectedData]::Unprotect($cipher,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))
    $outer=ConvertFrom-Json -InputObject $outerText -ErrorAction Stop
    if ($null -eq $outer -or @($outer.PSObject.Properties).Count -ne 6 -or
        $outer.schema -cne 'via.signed-receipt-ack-archive.v1' -or $outer.computer_id -cne $ComputerId -or
        $outer.request_id -cne $RequestId -or $outer.ack_status -cne 'acknowledged' -or
        $outer.ack_executed -isnot [bool] -or $outer.receipt_ciphertext_b64 -isnot [string]) { throw 'VIA_NATIVE_CANDIDATE_ARCHIVE_BINDING' }
    $exactOuter=[ordered]@{schema='via.signed-receipt-ack-archive.v1';computer_id=[string]$ComputerId;request_id=$RequestId;
      receipt_ciphertext_b64=[string]$outer.receipt_ciphertext_b64;ack_status='acknowledged';ack_executed=[bool]$outer.ack_executed}
    if ((ConvertTo-Json -InputObject $exactOuter -Compress) -cne $outerText) { throw 'VIA_NATIVE_CANDIDATE_ARCHIVE_FORMAT' }
    $innerCipher=[Convert]::FromBase64String($outer.receipt_ciphertext_b64)
    if ($innerCipher.Length -le 0 -or $innerCipher.Length -gt 65536 -or [Convert]::ToBase64String($innerCipher) -cne $outer.receipt_ciphertext_b64) { throw 'VIA_NATIVE_CANDIDATE_INNER_SIZE' }
    $innerText=$encoding.GetString([Security.Cryptography.ProtectedData]::Unprotect($innerCipher,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))
    $body=ConvertFrom-Json -InputObject $innerText -ErrorAction Stop
    if ($null -eq $body -or $body.schema -cne 'vi.companion.receipt.v1' -or $body.computer_id -cne $ComputerId -or
        $body.request_id -cne $RequestId -or $body.executed -isnot [bool] -or $body.execution_verified -isnot [bool] -or
        $body.executed -cne $outer.ack_executed -or $body.execution_verified -cne $body.executed -or
        ($body.issued_at -isnot [int] -and $body.issued_at -isnot [long]) -or [long]$body.issued_at -le 0 -or
        $body.status -cnotin @('completed','blocked','failed','owner_declined') -or
        $body.executed -cne ($body.status -ceq 'completed') -or $body.signature -isnot [string] -or $body.signature -cnotmatch '^[0-9a-f]{64}$') { throw 'VIA_NATIVE_CANDIDATE_RECEIPT_BINDING' }
    $canonical=[ordered]@{computer_id=[string]$ComputerId;executed=[bool]$body.executed;execution_verified=[bool]$body.execution_verified;issued_at=[long]$body.issued_at}
    if ($null -ne $body.PSObject.Properties['local_verification']) {
      if (!$body.executed -or $body.local_verification -cnotin @('matched','unconfirmed')) { throw 'VIA_NATIVE_CANDIDATE_VERIFICATION' }
      $canonical['local_verification']=[string]$body.local_verification
    }
    if ($null -ne $body.PSObject.Properties['reason']) {
      if ($body.status -cnotin @('blocked','failed') -or [string]$body.reason -cnotmatch '^(SIGNED_PROPOSAL_[A-Z_]{1,64}|APP_OUTSIDE_LOCAL_ALLOWLIST|APP_NOT_MAPPED|REMOTE_ACCESS_DISABLED_LOCALLY|NATIVE_ACTION_ERROR)$') { throw 'VIA_NATIVE_CANDIDATE_REASON' }
      $canonical['reason']=[string]$body.reason
    }
    $canonical['request_id']=$RequestId
    $canonical['schema']='vi.companion.receipt.v1'
    $canonical['status']=[string]$body.status
    $mac=[Security.Cryptography.HMACSHA256]::new($ReceiptKey)
    try { $expected=[BitConverter]::ToString($mac.ComputeHash($encoding.GetBytes((ConvertTo-Json -InputObject $canonical -Compress)))).Replace('-','').ToLowerInvariant() }
    finally { $mac.Dispose() }
    $diff=0
    for ($i=0;$i -lt 64;$i++) { $diff=$diff -bor ([int][char]$expected[$i] -bxor [int][char]$body.signature[$i]) }
    if ($diff -ne 0) { throw 'VIA_NATIVE_CANDIDATE_SIGNATURE' }
    $canonical['signature']=[string]$body.signature
    if ((ConvertTo-Json -InputObject $canonical -Compress) -cne $innerText) { throw 'VIA_NATIVE_CANDIDATE_RECEIPT_FORMAT' }
    $hash=[Security.Cryptography.SHA256]::Create()
    try {
      return [pscustomobject]@{native_request_id=$RequestId;status=[string]$body.status;executed=[bool]$body.executed;
        local_verification=[string]$body.local_verification;issued_at=[long]$body.issued_at;
        archive_sha256=[BitConverter]::ToString($hash.ComputeHash($cipher)).Replace('-','').ToLowerInvariant();
        receipt_sha256=[BitConverter]::ToString($hash.ComputeHash($innerCipher)).Replace('-','').ToLowerInvariant()}
    } finally { $hash.Dispose() }
  } finally { $stream.Dispose() }
}

function Poll-SignedProposalOnce([int]$WaitMs = 0) {
  if ($script:CompanionContext.IsLaboratory) { return }
  try {
    if (-not (Flush-SignedProposalReceipt)) { return }
    if (Test-ViaLocalSlotQuarantined) { return }
    if(((Get-Date)-$script:SignedProposalCapabilitiesAt).TotalSeconds -ge 30){
      $caps=Invoke-MelJson -Path "/api/computer/v1/proposals/capabilities" -Method "GET" -TimeoutSec 8
      if($caps.ok -ne $true -or $caps.schema -ne "vi.companion.proposal-capabilities.v1" -or $caps.computer_id -cne $ComputerId){throw "SIGNED_PROPOSAL_CAPABILITIES_INVALID"}
      $script:SignedProposalReceiptDiagnostics=$caps.receipt_diagnostics -eq $true
      $script:SignedProposalCapabilitiesAt=Get-Date
      if($caps.proposals_enabled -ne $true){$script:SignedProposalKey=$null;return}
    }
    if(-not $script:SignedProposalKey){$null=Get-SignedProposalKey}
    $response=Invoke-WebRequest -Uri "$Server/api/computer/v1/proposals/next?wait_ms=$WaitMs&window_binding=1&input_context_binding=1" -Method GET -Headers (Headers) -TimeoutSec 8 -UseBasicParsing
    if([int]$response.StatusCode -eq 204){return}
    if([int]$response.StatusCode -ne 200){return}
    # The server signs UTF-8 JSON. Decode the raw bytes independently of the
    # legacy Windows PowerShell response encoding default.
    $json=[Text.UTF8Encoding]::new($false,$true).GetString($response.RawContentStream.ToArray())
    if([string]::IsNullOrWhiteSpace($json)){return}
    $proposal=ConvertFrom-Json -InputObject $json -ErrorAction Stop
    if($null -ne $proposal -and [string]$proposal.nonce -cmatch '^[0-9a-f]{32}$'){
      Start-ViaExecutionIntent "signed" ([string]$proposal.nonce)
      Invoke-SignedProposal $proposal $script:SignedProposalKey
      $script:SignedProposalActiveUntil = [DateTime]::UtcNow.AddSeconds(10)
    }
  }catch{return}
}

function Get-ExpressUiSnapshot {
  $clock = [System.Diagnostics.Stopwatch]::StartNew()
  $window = [MelNative]::GetForegroundWindow()
  [uint32]$processId = 0
  if ($window -eq [IntPtr]::Zero -or [MelNative]::GetWindowThreadProcessId($window, [ref]$processId) -eq 0) {
    throw "UI_SNAPSHOT_NO_FOREGROUND_WINDOW"
  }
  $title = New-Object Text.StringBuilder 512
  [void][MelNative]::GetWindowText($window, $title, $title.Capacity)
  $process = (Get-Process -Id $processId -ErrorAction Stop).ProcessName
  if ([MelNative]::GetForegroundWindow() -ne $window) { throw "UI_SNAPSHOT_FOREGROUND_CHANGED" }
  $snapshot = @{
    action = "ui.snapshot"
    observation_surface = "express"
    window_title = (Protect-ObservationText $title.ToString())
    sensitive_content_detected = (Test-SensitiveObservationText $title.ToString())
    process = $process
    elapsed_ms = $clock.ElapsedMilliseconds
    truncated = $false
    elements = @()
    open_windows = @()
  }
  if ($script:ExpressUiWatch -and $script:ExpressUiWatch.Available) {
    $snapshot.ui_event_epoch = $script:ExpressUiWatch.Epoch
    $snapshot.ui_events = @($script:ExpressUiWatch.ReadRecent() | ForEach-Object {
      @{ sequence=$_.Sequence; kind=$_.Kind }
    })
  }
  return $snapshot
}

function Active-Window {
  try {
    $hwnd = [MelNative]::GetForegroundWindow()
    $sb = New-Object Text.StringBuilder 512
    [void][MelNative]::GetWindowText($hwnd, $sb, $sb.Capacity)
    return $sb.ToString()
  } catch { return "" }
}

# Local MEL development executor (owner opt-in in computer.json):
# GPT6 2026-10-21: isolated supervision of the existing local development bridge.
#   "dev_executor_enabled": true, "dev_executor_repo": "C:\\chemin\\vers\\meliturgos-cloudflare"
# The Companion starts and supervises the existing scripts/mel-dev-bridge.mjs,
# which claims approved packages, applies them, runs tests and reports results.
# Its secret stays in the repo's .dev.vars and is never read here.
$script:DevExecutorProcess = $null
$script:DevExecutorLastStart = Get-Date "2000-01-01"
$script:DevExecutorCode = "DISABLED"
$script:DevExecutorRepo = ""
$script:DevExecutorFaulted = $false
$script:DevExecutorMutex = $null
$script:DevExecutorControl = $null
$script:DevExecutorSession = $null
$script:DevExecutorLastHeartbeat = 0L
$script:CompanionConfirmedAt = $null
$script:GithubRelay = $null

# [Codex] One supervisor, local owner controls only. Config keeps all existing
# fields (including protected credentials); errors shown by the UI are codes.
function Set-DevExecutorConfiguration([bool]$Enabled, [string]$Repo = "") {
  $before = [IO.File]::ReadAllText($ConfigPath)
  $saved = $before | ConvertFrom-Json
  if ($Repo) { $Repo = Resolve-DevExecutorRepo $Repo; $saved | Add-Member -Force NoteProperty dev_executor_repo $Repo }
  $saved | Add-Member -Force NoteProperty dev_executor_enabled $Enabled
  $temp = $ConfigPath + "." + [Guid]::NewGuid().ToString('N') + ".tmp"
  try {
    [IO.File]::WriteAllText($temp, ($saved | ConvertTo-Json -Depth 30), (New-Object Text.UTF8Encoding($false)))
    if ([IO.File]::ReadAllText($ConfigPath) -cne $before) { throw 'CONFIG_CHANGED_RETRY' }
    [IO.File]::Replace($temp, $ConfigPath, [NullString]::Value)
  } finally { if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) } }
}

function Resolve-DevExecutorRepo([string]$Repo) {
  if (-not $Repo -or $Repo -match '["\r\n]') { throw 'REPO_MISSING' }
  $resolved = (Resolve-Path -LiteralPath $Repo -ErrorAction Stop).ProviderPath
  if ($resolved -match '(^|[\\/])\.mel-dev-candidates([\\/]|$)') { throw 'CANDIDATE_REPO_FORBIDDEN' }
  if (-not (Test-Path -LiteralPath (Join-Path $resolved '.git')) -or
      -not (Test-Path -LiteralPath (Join-Path $resolved 'scripts/mel-dev-bridge.mjs') -PathType Leaf)) { throw 'REPO_MISSING' }
  return $resolved
}

function Read-DevExecutorReceipt {
  if (-not $script:DevExecutorProcess -or $script:DevExecutorProcess.HasExited -or -not $script:DevExecutorControl) { return $null }
  try {
    $receipt = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $script:DevExecutorControl 'status.json') | ConvertFrom-Json
    if ([int]$receipt.pid -ne $script:DevExecutorProcess.Id -or [string]$receipt.session -cne $script:DevExecutorSession -or
        [string]$receipt.repo -ine $script:DevExecutorRepo) { return $null }
    if ([long]$receipt.heartbeat_at -gt $script:DevExecutorLastHeartbeat) { $script:DevExecutorLastHeartbeat = [long]$receipt.heartbeat_at }
    return $receipt
  } catch { return $null }
}

function Get-DevExecutorDisplay {
  $receipt = Read-DevExecutorReceipt
  $at = $script:DevExecutorLastHeartbeat
  if ($receipt) { [void][long]::TryParse([string]$receipt.heartbeat_at, [ref]$at) }
  $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $running = $script:DevExecutorProcess -and -not $script:DevExecutorProcess.HasExited
  $fresh = $running -and $at -gt 0 -and $at -le $now -and ($now - $at) -lt 60000
  $state = 'Arrêté'; $errorCode = ''
  if ($fresh -and $receipt.code -eq 'RUNNING') { $state = 'En ligne' }
  elseif ($running -and ((Get-Date)-$script:DevExecutorLastStart).TotalSeconds -lt 45 -and (-not $receipt -or $receipt.code -eq 'STARTING')) { $state = 'Démarrage' }
  elseif ($running) { $state = 'Erreur'; $errorCode = 'HEARTBEAT_EXPIRED'; if ($receipt -and $receipt.code -in @('CLOUD_AUTH_REQUIRED','HEARTBEAT_UNCONFIRMED','LOCAL_PORT_UNAVAILABLE')) { $errorCode = $receipt.code } }
  elseif ($script:DevExecutorCode -ne 'DISABLED') { $state = 'Erreur'; $errorCode = $script:DevExecutorCode }
  $heartbeat = 'Aucun confirmé'
  if ($at -gt 0) { $heartbeat = [DateTimeOffset]::FromUnixTimeMilliseconds($at).ToLocalTime().ToString('g') }
  $relay = 'Inconnu'
  if ($script:GithubRelay -and $script:CompanionConfirmedAt -and ($now - $script:CompanionConfirmedAt) -lt 35000) {
    if ($script:GithubRelay.status -eq 'ONLINE') { $relay = 'Disponible' }
    elseif ($script:GithubRelay.status -eq 'OFFLINE') { $relay = 'Hors ligne' }
  }
  return @{ state=$state; repo=$script:DevExecutorRepo; heartbeat=$heartbeat; error=$errorCode; relay=$relay; running=[bool]$running; companion_online=($script:CompanionConfirmedAt -and ($now - $script:CompanionConfirmedAt) -ge 0 -and ($now - $script:CompanionConfirmedAt) -lt 35000) }
}

function Stop-DevExecutor {
  [void](Read-DevExecutorReceipt)
  if ($script:DevExecutorProcess -and -not $script:DevExecutorProcess.HasExited) {
    # Graceful local stop request; bounded fallback targets only our process tree.
    if ($script:DevExecutorControl) { [IO.File]::WriteAllText((Join-Path $script:DevExecutorControl 'stop'), 'stop') }
    if (-not $script:DevExecutorProcess.WaitForExit(3000)) {
      & "$env:SystemRoot\System32\taskkill.exe" /PID $script:DevExecutorProcess.Id /T /F | Out-Null
      if (-not $script:DevExecutorProcess.WaitForExit(3000)) { throw 'STOP_UNCONFIRMED' }
    }
  }
  if ($script:DevExecutorProcess) { $script:DevExecutorProcess.Dispose() }
  $script:DevExecutorProcess = $null
  if ($script:DevExecutorControl -and [IO.Directory]::Exists($script:DevExecutorControl)) {
    foreach ($name in @('stop','status.json','status.json.tmp')) {
      $file = Join-Path $script:DevExecutorControl $name
      if ([IO.File]::Exists($file)) { [IO.File]::Delete($file) }
    }
    try { [IO.Directory]::Delete($script:DevExecutorControl) } catch {}
  }
  $script:DevExecutorControl = $null
  $script:DevExecutorCode = "DISABLED"
  if ($script:DevExecutorMutex) { $script:DevExecutorMutex.ReleaseMutex(); $script:DevExecutorMutex.Dispose(); $script:DevExecutorMutex = $null }
}

function Ensure-DevExecutor {
  if ($script:CompanionContext.IsLaboratory) { $script:DevExecutorCode = "DISABLED_LAB"; return }
  $enabled = $false
  $repo = ""
  try {
    $localConfig = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
    $enabled = $localConfig.dev_executor_enabled -eq $true
    $repo = [string]$localConfig.dev_executor_repo
  } catch { $enabled = $false }
  if (-not $enabled) { Stop-DevExecutor; $script:DevExecutorRepo = $repo; $script:DevExecutorCode = "DISABLED"; return }
  if ($script:DevExecutorProcess -and -not $script:DevExecutorProcess.HasExited) {
    if ($script:DevExecutorRepo -ieq $repo) { $script:DevExecutorCode = "RUNNING"; return }
    Stop-DevExecutor
  }
  if ($script:DevExecutorProcess) { Stop-DevExecutor; $script:DevExecutorFaulted = $true; $script:DevExecutorCode = 'NODE_EXITED' }
  if ($script:DevExecutorFaulted) { return }
  $script:DevExecutorRepo = $repo
  try { $repo = Resolve-DevExecutorRepo $repo; $script:DevExecutorRepo = $repo } catch { $script:DevExecutorCode = 'REPO_MISSING'; return }
  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) { $script:DevExecutorCode = "NODE_MISSING"; return }
  if (-not $script:DevExecutorMutex) {
    $gate = New-Object Threading.Mutex($false, 'Local\MEL.DevExecutor')
    $acquired = $false
    try { $acquired = $gate.WaitOne(0) } catch [Threading.AbandonedMutexException] { $acquired = $true }
    if (-not $acquired) { $gate.Dispose(); $script:DevExecutorCode = 'PROCESS_ALREADY_SUPERVISED'; return }
    $script:DevExecutorMutex = $gate
  }
  $script:DevExecutorLastStart = Get-Date
  try {
    # Refuse to compete with a bridge started outside this supervisor. Never
    # adopt/kill an unrelated node.exe based only on its name or a stale PID.
    $other = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction Stop | Where-Object { $_.CommandLine -match 'mel-dev-bridge\.mjs' })
    if ($other.Count) { $script:DevExecutorCode = 'EXTERNAL_EXECUTOR_ACTIVE'; return }
    $script:DevExecutorSession = [Guid]::NewGuid().ToString('N')
    $script:DevExecutorControl = Join-Path $MelDir ('executor-' + $script:DevExecutorSession)
    [void][IO.Directory]::CreateDirectory($script:DevExecutorControl)
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = $node.Source
    $start.Arguments = '"' + (Join-Path $repo 'scripts/mel-dev-bridge.mjs') + '"'
    $start.WorkingDirectory = $repo
    $start.UseShellExecute = $false; $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true; $start.RedirectStandardError = $true
    $start.EnvironmentVariables['MEL_DEV_BRIDGE_CONTROL_DIR'] = $script:DevExecutorControl
    $start.EnvironmentVariables['MEL_DEV_BRIDGE_SESSION'] = $script:DevExecutorSession
    $start.EnvironmentVariables['MEL_DEV_BRIDGE_PARENT_PID'] = [string]$PID
    $script:DevExecutorProcess = New-Object Diagnostics.Process
    $script:DevExecutorProcess.StartInfo = $start
    if (-not $script:DevExecutorProcess.Start()) { throw 'START_FAILED' }
    $script:DevExecutorProcess.BeginOutputReadLine(); $script:DevExecutorProcess.BeginErrorReadLine()
    $script:DevExecutorCode = "STARTED"
  } catch {
    Stop-DevExecutor
    $script:DevExecutorFaulted = $true
    $script:DevExecutorCode = "START_FAILED"
  }
}

function Invoke-DevExecutorControl([ValidateSet('Start','Stop','Restart')][string]$Action, [string]$SelectedRepo = '') {
  if ($Action -eq 'Stop') {
    Set-DevExecutorConfiguration $false
    Stop-DevExecutor; $script:DevExecutorCode = 'DISABLED'; return
  }
  $saved = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
  $repo = [string]$saved.dev_executor_repo
  if ($SelectedRepo) { $repo = Resolve-DevExecutorRepo $SelectedRepo }
  try { $repo = Resolve-DevExecutorRepo $repo } catch {
    if ($Headless) { throw 'REPO_MISSING' }
    $picker = New-Object System.Windows.Forms.FolderBrowserDialog
    $picker.Description = 'Choisis le dépôt MEL principal (pas .mel-dev-candidates).'
    try { if ($picker.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { return }; $repo = Resolve-DevExecutorRepo $picker.SelectedPath } finally { $picker.Dispose() }
  }
  # Only this explicit local click enables persistent activation.
  Set-DevExecutorConfiguration $true $repo
  if ($Action -eq 'Restart') { Stop-DevExecutor }
  $script:DevExecutorFaulted = $false
  Ensure-DevExecutor
}

# [Codex] Native EXE and legacy tray share this same supervisor. The native
# window may submit only a local allowlisted action, not shell or cloud code.
$script:DevExecutorLastRequest = ''
function Receive-DevExecutorControl {
  if ($script:CompanionContext.IsLaboratory) { return }
  $requestFile = Join-Path $MelDir 'dev-executor-request.json'
  if (-not [IO.File]::Exists($requestFile)) { return }
  $processing = $requestFile + '.' + [Guid]::NewGuid().ToString('N')
  try {
    [IO.File]::Move($requestFile, $processing)
    $request = Get-Content -Raw -Encoding UTF8 -LiteralPath $processing | ConvertFrom-Json
    $age = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - [long]$request.issued_at
    if ([string]$request.request_id -notmatch '^[a-f0-9]{32}$' -or [int]$request.engine_pid -ne $PID -or
        $age -lt 0 -or $age -gt 60000 -or [string]$request.action -notin @('Start','Stop','Restart')) { throw 'LOCAL_CONTROL_INVALID' }
    if ([string]$request.request_id -ceq $script:DevExecutorLastRequest) { return }
    $script:DevExecutorLastRequest = [string]$request.request_id
    Invoke-DevExecutorControl ([string]$request.action) ([string]$request.repo)
  } catch { $script:DevExecutorCode = 'LOCAL_CONTROL_FAILED' }
  finally { if ([IO.File]::Exists($processing)) { [IO.File]::Delete($processing) } }
}

function Publish-DevExecutorView {
  $target = Join-Path $MelDir 'dev-executor-view.json'
  try {
    $view = Get-DevExecutorDisplay
    # Optional IPC enrichment must never suppress the existing liveness view.
    # Older/test contexts can lack the IPC state; report unavailable, not READY.
    $view.local_status_state = 'UNAVAILABLE'
    try {
      $view.local_status_engine_version = $Version
      $view.local_status_engine_start_ms = [DateTimeOffset]::new((Get-Process -Id $PID -ErrorAction Stop).StartTime.ToUniversalTime()).ToUnixTimeMilliseconds()
      $view.local_status_contract = 'v1'
      if ($script:MelExitRequested -or $script:LocalStatusRemoteHalted -eq $true -or -not (Get-SignedControlGrant -Extended)) {
        $view.local_status_state = 'STOPPED'
      } elseif ($script:LocalStatusRemoteHalted -eq $false -and -not $Headless -and [Environment]::UserInteractive) {
        try { Assert-LocalRemoteAccess; $view.local_status_state = 'READY' } catch {}
      }
    } catch { $view.local_status_state = 'UNAVAILABLE' }
    $view.engine_pid = $PID
    $view.observed_at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $view.request_id = $script:DevExecutorLastRequest
    [IO.File]::WriteAllText($target + '.tmp', ($view | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))
    if ([IO.File]::Exists($target)) { [IO.File]::Replace($target + '.tmp', $target, [NullString]::Value) }
    else { [IO.File]::Move($target + '.tmp', $target) }
  } catch { }
}
function Send-Heartbeat {
  param([ValidateRange(1,20)][int]$TimeoutSec = 20)
  # Advertise the currently persisted owner switch, not its startup value.
  $remoteEnabled = $false
  try { Assert-LocalRemoteAccess; $remoteEnabled = $true } catch {}
  # Re-read the owner-controlled file on every heartbeat; never inherit a
  # remote-access permission as permission for CPU/GPU work.
  $localComputeEnabled = $false
  $localGpuEnabled = $false
  try {
    $localConfig = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
    $allowedProfiles = @('light','balanced','performance')
    if ($localConfig.local_compute_enabled -eq $true -and $allowedProfiles -contains [string]$localConfig.local_compute_profile) {
      $localComputeEnabled = $true
      $localGpuEnabled = $localConfig.local_compute_gpu_enabled -eq $true
    }
  } catch { $localComputeEnabled = $false; $localGpuEnabled = $false }
  $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $executorView = Get-DevExecutorDisplay
  $executorStatus = 'UNAVAILABLE'
  switch ($executorView.state) {
    'En ligne' { $executorStatus = 'RUNNING' }
    'Démarrage' { $executorStatus = 'STARTING' }
    'Arrêté' { $executorStatus = 'DISABLED' }
  }
  $body = @{
    engine_version = $Version
    local_only_ollama_contract = 'v1'
    local_only_model_digest_contract = 'v1'
    max2_observed_cpu_guard_contract = 'v3'
    max2_structured_plan_contract = 'v1'
    engine_heartbeat_at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    windows_session_id = [int][System.Diagnostics.Process]::GetCurrentProcess().SessionId
    windows_interactive = (-not $Headless -and [Environment]::UserInteractive)
    remote_access_enabled = $remoteEnabled
    allowed_paths = @(if ($remoteEnabled -and $localConfig) { Get-EffectiveLocalPaths $localConfig })
    local_compute_enabled = $localComputeEnabled
    local_compute_gpu_enabled = ($localComputeEnabled -and $localGpuEnabled)
    hostname = $env:COMPUTERNAME
    user = $env:USERNAME
    screen = @{ x=$bounds.X; y=$bounds.Y; width=$bounds.Width; height=$bounds.Height }
    active_window = (Active-Window)
    dev_executor = @{ status = $executorStatus; heartbeat_at = $script:DevExecutorLastHeartbeat }
  }
  # Publish the complete locally saved application allowlist with the Engine
  # heartbeat. PowerShell remains opt-in: it is sent only when its dedicated
  # checkbox is present in the persisted owner configuration.
  if ($null -ne $localConfig -and $localConfig.PSObject.Properties.Name -contains 'allowed_apps') {
    $body.allowed_apps = @($localConfig.allowed_apps)
  }
  if ($remoteEnabled -and $body.windows_interactive -and -not $script:MelExitRequested) {
    if (-not $script:ExpressUiWatch) {
      try { $script:ExpressUiWatch = [MelNative+UiChangeWatch]::new() }
      catch { Write-Warning "COMPANION_UI_EVENT_WATCH_UNAVAILABLE" }
    }
  } elseif ($script:ExpressUiWatch) {
    $script:ExpressUiWatch.Dispose()
    $script:ExpressUiWatch = $null
  }
  if ($remoteEnabled -and $body.windows_interactive -and -not $script:MelExitRequested -and
      $script:ExpressUiWatch -and $script:ExpressUiWatch.Available) {
    $body.ui_event_epoch = $script:ExpressUiWatch.Epoch
    $body.ui_events = @($script:ExpressUiWatch.ReadRecent() | ForEach-Object {
      @{ sequence=$_.Sequence; kind=$_.Kind }
    })
  }
  if ($remoteEnabled -and $body.windows_interactive -and $script:SignedConsentProgress) {
    $body.signed_consent_progress = $script:SignedConsentProgress
  }
  if ($null -eq $script:HeartbeatFailures) { $script:HeartbeatFailures = 0 }
  $diag = @{ last_error_code = [string]$script:HeartbeatLastError; http_ms = 0; engine_process_running = $true; consecutive_failures = [int]$script:HeartbeatFailures }
  $diag.wake_state = if ($script:ProposalWakeSocket.State -eq [System.Net.WebSockets.WebSocketState]::Open) { "connected" } else { "http_fallback" }
  $diag.wake_failure = $script:ProposalWakeLastFailure
  $diag.receipt_delivery = $script:SignedReceiptDeliveryState
  if ($script:SignedReceiptDeliveryState -eq "retry_pending") {
    $diag.receipt_failure = $script:SignedReceiptFailure
    if ($script:SignedReceiptFailure -eq "http_rejected" -and $script:SignedReceiptHttpStatus -ge 400 -and $script:SignedReceiptHttpStatus -le 599) {
      $diag.receipt_http_status = $script:SignedReceiptHttpStatus
    }
  }
  $body.local_control_grant = if($body.remote_access_enabled -ne $true){"inactive"}
    elseif(Get-SignedControlGrant -Extended){"active"}
    elseif(Get-SignedControlGrant){"legacy"}
    else{"inactive"}
  $body.heartbeat_diag = $diag
  if ($script:CommandQueueState) { $body.command_queue_state = $script:CommandQueueState }
  $started = Get-Date
  try {
    $ack = Invoke-MelJson -Path "/api/computer/v1/heartbeat" -Method "POST" -Body $body -TimeoutSec $TimeoutSec
    if ($ack.ok -ne $true -or -not $ack.server_time) { throw 'COMPANION_HEARTBEAT_UNCONFIRMED' }
    $script:CompanionConfirmedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $script:GithubRelay = $ack.github_relay
    $script:HeartbeatLastError = $null
    $script:HeartbeatFailures = 0
  } catch {
    $script:HeartbeatFailures = [Math]::Min(1000, ([int]$script:HeartbeatFailures) + 1)
    $name = $_.Exception.GetType().Name
    if ($name -notmatch '^[A-Za-z0-9_]+$') { $name = 'HEARTBEAT_FAILED' }
    $script:HeartbeatLastError = $name
  }
  $script:HeartbeatHttpMs = [int]((Get-Date) - $started).TotalMilliseconds
}

# One liveness publisher, used by the idle loop and while waiting for a child.
# A running command is not a dead Companion. Never claim/execute another cloud
# command here; its terminal result still belongs to Process-Command.
function Update-CompanionSupervision([switch]$DuringCommand, [switch]$SkipNetworkHeartbeat) {
  if (-not $Headless) { [System.Windows.Forms.Application]::DoEvents() }
  Receive-DevExecutorControl
  Publish-DevExecutorView
  if (-not $SkipNetworkHeartbeat -and ((Get-Date) - $script:SupervisionHeartbeatAt).TotalSeconds -ge 10) {
    if (-not $DuringCommand) {
      try { Ensure-DevExecutor } catch { $script:DevExecutorCode = "SUPERVISION_FAILED" }
    }
    $heartbeatTimeout = if ($DuringCommand) { 5 } else { 20 }
    Send-Heartbeat -TimeoutSec $heartbeatTimeout
    $script:SupervisionHeartbeatAt = Get-Date
    Publish-DevExecutorView
  }
}

function Capture-PngBytes([System.Drawing.Rectangle]$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen, [switch]$Compact) {
  if ($bounds.Width -le 0 -or $bounds.Height -le 0) { throw "SCREENSHOT_DIMENSIONS_INVALID" }
  $bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bmp.Size)
  } finally { $g.Dispose() }

  try {
    # Keep the capture bounds fixed while reducing the encoded image size.
    $maxBytes = 5 * 1024 * 1024
    if ($Compact) { $maxBytes = 500 * 1024 }
    $scale = 1.0
    for ($attempt = 0; $attempt -lt 9; $attempt++) {
      $scaled = $null
      try {
        $candidate = $bmp
        if ($attempt -gt 0) {
          $width = [Math]::Max(1, [int][Math]::Floor($bounds.Width * $scale))
          $height = [Math]::Max(1, [int][Math]::Floor($bounds.Height * $scale))
          $scaled = New-Object System.Drawing.Bitmap $width, $height
          $scaledGraphics = [System.Drawing.Graphics]::FromImage($scaled)
          try {
            $scaledGraphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
            $scaledGraphics.DrawImage($bmp, 0, 0, $width, $height)
          } finally { $scaledGraphics.Dispose() }
          $candidate = $scaled
        }
        $ms = New-Object IO.MemoryStream
        try {
          $candidate.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
          if ($ms.Length -le $maxBytes) { return ,$ms.ToArray() }
          $encodedBytes = $ms.Length
        } finally { $ms.Dispose() }
      } finally {
        if ($null -ne $scaled) { $scaled.Dispose() }
      }
      if ($Compact) {
        # PNG size is not strictly proportional to pixel area. Leave room for
        # encoding overhead and guarantee progress if the estimate is too high.
        $ratio = 0.9 * [Math]::Sqrt($maxBytes / [double]$encodedBytes)
        $scale *= [Math]::Max(0.15, [Math]::Min(0.85, $ratio))
      } else {
        $scale *= 0.72
      }
    }
    throw "SCREENSHOT_SIZE_LIMIT_EXCEEDED"
  } finally { $bmp.Dispose() }
}

function Upload-Screenshot([string]$commandId, [switch]$ForegroundOnly) {
  # Preserve the original virtual-screen geometry even when PNG size limits force downscaling.
  Assert-LocalRemoteAccess
  $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $window = [IntPtr]::Zero
  if ($ForegroundOnly) {
    $window = [MelNative]::GetForegroundWindow()
    $rect = New-Object MelNative+RECT
    if ($window -eq [IntPtr]::Zero -or -not [MelNative]::GetWindowRect($window, [ref]$rect)) {
      throw "SCREENSHOT_FOREGROUND_UNAVAILABLE"
    }
    $windowBounds = [System.Drawing.Rectangle]::FromLTRB($rect.Left, $rect.Top, $rect.Right, $rect.Bottom)
    $bounds = [System.Drawing.Rectangle]::Intersect($bounds, $windowBounds)
  }
  Assert-ObservationCapturePrivacy
  [byte[]]$bytes = Capture-PngBytes $bounds -Compact
  Assert-ObservationCapturePrivacy
  if ($ForegroundOnly -and [MelNative]::GetForegroundWindow() -ne $window) {
    throw "SCREENSHOT_FOREGROUND_CHANGED"
  }
  if ($bytes.Length -lt 8 -or $bytes.Length -gt (5 * 1024 * 1024)) { throw "SCREENSHOT_BINARY_PAYLOAD_INVALID" }
  Assert-LocalRemoteAccess
  $uri = "$Server/api/computer/v1/screenshot?command_id=$([uri]::EscapeDataString($commandId))"
  $uploaded = Invoke-RestMethod -Uri $uri -Method Post -Headers (Headers) -ContentType "image/png" -Body $bytes -TimeoutSec 30
  return @{
    key = [string]$uploaded.key
    view_url = [string]$uploaded.view_url
    screen_bounds = @{
      left = [int]$bounds.Left
      top = [int]$bounds.Top
      width = [int]$bounds.Width
      height = [int]$bounds.Height
    }
  }
}

function Upload-BrowserScreenshot([string]$commandId, [System.Drawing.Rectangle]$bounds, [IntPtr]$window, [string]$browser) {
  Assert-LocalRemoteAccess
  # Revalidate the exact approved browser before reading any screen pixels.
  if ([MelNative]::GetForegroundWindow() -ne $window -or (Assert-ForegroundBrowser) -ne $browser) { throw "BROWSER_CAPTURE_FOCUS_CHANGED" }
  Assert-ObservationCapturePrivacy
  [byte[]]$bytes = Capture-PngBytes $bounds
  Assert-ObservationCapturePrivacy
  # Fail closed if another app takes focus while the pixels are being captured.
  if ([MelNative]::GetForegroundWindow() -ne $window -or (Assert-ForegroundBrowser) -ne $browser) { throw "BROWSER_CAPTURE_FOCUS_CHANGED" }
  if ($bytes.Length -lt 8 -or $bytes.Length -gt (5 * 1024 * 1024)) { throw "SCREENSHOT_BINARY_PAYLOAD_INVALID" }
  Assert-LocalRemoteAccess
  # A local STOP may arrive during pixel encoding; honor it before upload.
  Assert-UnattendedCapturePermission
  # Recheck immediately before network transfer after payload validation.
  if ([MelNative]::GetForegroundWindow() -ne $window -or (Assert-ForegroundBrowser) -ne $browser) { throw "BROWSER_CAPTURE_FOCUS_CHANGED" }
  $uri = "$Server/api/computer/v1/screenshot?command_id=$([uri]::EscapeDataString($commandId))"
  return Invoke-RestMethod -Uri $uri -Method Post -Headers (Headers) -ContentType "image/png" -Body $bytes -TimeoutSec 30
}

function Key-Token([string]$key) {
  $k = $key.Trim().ToUpperInvariant()
  switch ($k) {
    "ENTER" { return "{ENTER}" }
    "RETURN" { return "{ENTER}" }
    "TAB" { return "{TAB}" }
    "ESC" { return "{ESC}" }
    "ESCAPE" { return "{ESC}" }
    "BACKSPACE" { return "{BACKSPACE}" }
    "DELETE" { return "{DELETE}" }
    "UP" { return "{UP}" }
    "DOWN" { return "{DOWN}" }
    "LEFT" { return "{LEFT}" }
    "RIGHT" { return "{RIGHT}" }
    "HOME" { return "{HOME}" }
    "END" { return "{END}" }
    "PGUP" { return "{PGUP}" }
    "PGDN" { return "{PGDN}" }
    "CTRL+L" { return "^l" }
    "CTRL+C" { return "^c" }
    "CTRL+V" { return "^v" }
    "CTRL+A" { return "^a" }
    "CTRL+S" { return "^s" }
    "ALT+TAB" { return "%{TAB}" }
    default {
      if ($k -match "^F([1-9]|1[0-2])$") { return "{$k}" }
      if ($k.Length -eq 1) { return $k.ToLowerInvariant() }
      throw "KEY_NOT_SUPPORTED"
    }
  }
}

function Type-Text([string]$text, [IntPtr]$ExpectedForeground = [IntPtr]::Zero, [string]$ExpectedContext = "") {
  $oldData = $null
  $hadOld = $false
  try {
    $oldData = [System.Windows.Forms.Clipboard]::GetDataObject()
    $hadOld = ($null -ne $oldData)
  } catch {}
  try {
    if ($ExpectedContext) { Assert-SignedInputContext $ExpectedForeground $ExpectedContext }
    [System.Windows.Forms.Clipboard]::SetText($text)
    if ($ExpectedContext) { Assert-SignedInputContext $ExpectedForeground $ExpectedContext }
    [System.Windows.Forms.SendKeys]::SendWait("^v")
  } finally {
    # Restore every available clipboard format, not just plain text. Never
    # leave the newly typed content in the clipboard when there was no prior data.
    if ($hadOld) {
      try { [System.Windows.Forms.Clipboard]::SetDataObject($oldData,$true) } catch { throw "TYPE_TEXT_CLIPBOARD_RESTORE_FAILED" }
    } else {
      try { [System.Windows.Forms.Clipboard]::Clear() } catch { throw "TYPE_TEXT_CLIPBOARD_CLEAR_FAILED" }
    }
  }
}

function Resolve-App([string]$app) {
  $a = $app.Trim().ToLowerInvariant()
  $current = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath -ErrorAction Stop | ConvertFrom-Json
  $allowed = @($current.allowed_apps | ForEach-Object { ([string]$_).ToLowerInvariant() })
  if ($allowed -notcontains $a) { throw "APP_OUTSIDE_LOCAL_ALLOWLIST" }
  switch ($a) {
    "notepad" { return "notepad.exe" }
    "calculator" { return "calc.exe" }
    "explorer" { return "explorer.exe" }
    "msedge" { return "msedge.exe" }
    "chrome" { return "chrome.exe" }
    "firefox" { return "firefox.exe" }
    "powershell" { return "powershell.exe" }
    default { throw "APP_NOT_MAPPED" }
  }
}

# Catalog duplicates with the same exact identity are harmless; distinct IDs
# must still fail closed. Never accept a path or fuzzy display-name match.
function Select-SignedAppEntry($entries,[string]$name) {
  $matchesFound=@($entries | Where-Object { $_.Name -eq $name })
  if ($matchesFound.Count -eq 0) { throw "SIGNED_PROPOSAL_APP_NOT_FOUND" }
  if (@($matchesFound | Where-Object { [string]::IsNullOrWhiteSpace([string]$_.AppID) }).Count -gt 0) {
    throw "SIGNED_PROPOSAL_APP_NAME_NOT_UNIQUE"
  }
  $ids=@($matchesFound | ForEach-Object { [string]$_.AppID } | Sort-Object -CaseSensitive -Unique)
  if ($ids.Count -ne 1) { throw "SIGNED_PROPOSAL_APP_NAME_NOT_UNIQUE" }
  return $matchesFound[0]
}

# Only a real executable resolved by the local Start catalog is eligible.
# Do not expand an untrusted request into a path, a shell command or arguments.
function Get-SignedCatalogExecutable($item) {
  try {
    $candidate=$null
    try { $candidate=[string]$item.ExtendedProperty("System.Link.TargetParsingPath") } catch {}
    if ([string]::IsNullOrWhiteSpace($candidate)) {
      $candidate=[string]$item.ExtendedProperty("System.ParsingPath")
    } else {
      # Do not silently drop launcher arguments or accept a shell command.
      $arguments=[string]$item.ExtendedProperty("System.Link.Arguments")
      if (-not [string]::IsNullOrWhiteSpace($arguments)) { return $null }
    }
    if ($candidate -notmatch '^[A-Za-z]:\\[^:]+$' -or [IO.Path]::GetExtension($candidate) -ine ".exe") { return $null }
    $full=[IO.Path]::GetFullPath($candidate)
    $windows=[IO.Path]::GetFullPath($env:WINDIR).TrimEnd([char]92) + [char]92
    if ($full.StartsWith($windows,[StringComparison]::OrdinalIgnoreCase)) { return $null }
    $leaf=[IO.Path]::GetFileNameWithoutExtension($full)
    if ($leaf -in @("powershell","pwsh","cmd","wscript","cscript","mshta","rundll32","regsvr32","mmc","WindowsTerminal","OpenConsole","regedit","taskmgr","msiexec","runas","MEL-Companion","MEL-Computer-Companion")) { return $null }
    if (([IO.DriveInfo]::new([IO.Path]::GetPathRoot($full))).DriveType -ne [IO.DriveType]::Fixed) { return $null }
    if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { return $null }
    $file=[IO.FileInfo]::new($full)
    if (-not $file.Exists -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $null }
    $part=$file.Directory
    while ($null -ne $part) {
      if (-not $part.Exists -or ($part.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $null }
      $part=$part.Parent
    }
    return $full
  } catch { return $null }
}

function Test-SignedCatalogProcess([uint32]$targetPid) {
  if ($targetPid -eq 0 -or $targetPid -eq $PID) { return $false }
  $process=$null
  $shell=$null
  $folder=$null
  try {
    $process=Get-Process -Id $targetPid -ErrorAction Stop
    if ($process.SessionId -ne (Get-Process -Id $PID -ErrorAction Stop).SessionId) { return $false }
    $owner=Invoke-CimMethod -InputObject (Get-CimInstance Win32_Process -Filter "ProcessId=$targetPid" -ErrorAction Stop) -MethodName GetOwnerSid -ErrorAction Stop
    if ($owner.ReturnValue -ne 0 -or $owner.Sid -cne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) { return $false }
    $started=$process.StartTime.ToUniversalTime().Ticks
    $path=[IO.Path]::GetFullPath($process.MainModule.FileName)
    $shell=New-Object -ComObject Shell.Application -ErrorAction Stop
    $folder=$shell.NameSpace("shell:AppsFolder")
    if (-not $folder) { return $false }
    foreach ($entry in @(Get-StartApps -ErrorAction Stop)) {
      $item=$null
      try {
        $item=$folder.ParseName([string]$entry.AppID)
        if (-not $item) { continue }
        $candidate=Get-SignedCatalogExecutable $item
      } finally {
        if ($item -and [Runtime.InteropServices.Marshal]::IsComObject($item)) {
          [void][Runtime.InteropServices.Marshal]::ReleaseComObject($item)
        }
      }
      if ($candidate -and $candidate.Equals($path,[StringComparison]::OrdinalIgnoreCase)) {
        # Catalog enumeration may take time. Revalidate the process identity.
        $process.Refresh()
        if ($process.HasExited -or $process.StartTime.ToUniversalTime().Ticks -ne $started) { return $false }
        return $path.Equals([IO.Path]::GetFullPath($process.MainModule.FileName),[StringComparison]::OrdinalIgnoreCase)
      }
    }
  } catch { return $false }
  finally {
    if ($process) { $process.Dispose() }
    foreach ($com in @($folder,$shell)) {
      if ($com -and [Runtime.InteropServices.Marshal]::IsComObject($com)) {
        [void][Runtime.InteropServices.Marshal]::ReleaseComObject($com)
      }
    }
  }
  return $false
}

function Resolve-SignedApp([string]$name) {
  if ([string]::IsNullOrWhiteSpace($name) -or $name.Length -gt 200 -or $name -match '[\p{Cc}\p{Cf}]') {
    throw "SIGNED_PROPOSAL_APP_NAME_INVALID"
  }
  $name=$name.Trim()
  # Exact aliases for locally authorized applications only.
  # PowerShell remains opt-in: it must be present in allowed_apps like every other app.
  # All aliases pass through Resolve-App and the same local allowlist.
  if ($name -in @("Bloc-notes","Bloc notes")) { $name="notepad" }
  if ($name -eq "Calculatrice") { $name="calculator" }
  if ($name -in @("Explorateur","Windows Explorer","Explorateur Windows")) { $name="explorer" }
  if ($name -eq "Microsoft Edge") { $name="msedge" }
  if ($name -eq "Google Chrome") { $name="chrome" }
  if ($name -eq "Mozilla Firefox") { $name="firefox" }
  if ($name -in @("Explorateur de fichiers","File Explorer")) { $name="explorer" }
  if ($name -in @("PowerShell","Windows PowerShell","powershell.exe")) { $name="powershell" }
  # Fixed Windows MMC snap-in. It is not generic installed-app execution.
  # The existing local installed-apps consent is required; every action in
  # this administrative console still requires a native owner confirmation.
  if ($name -in @("Planificateur de tâches","Task Scheduler","taskschd.msc")) {
    $current = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath -ErrorAction Stop | ConvertFrom-Json
    if ($current.allow_installed_apps -ne $true -or $current.allowed_apps -notcontains "explorer") { throw "SIGNED_PROPOSAL_ADMIN_TOOLS_NOT_ENABLED" }
    return @{ name="Planificateur de tâches"; id="mmc.exe"; arguments="taskschd.msc"; admin_tool=$true }
  }
  if ($name -in @("notepad","calculator","explorer","msedge","chrome","firefox","powershell")) {
    $name=$name.ToLowerInvariant()
    return @{ name=$name; id=(Resolve-App $name) }
  }
  $current = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath -ErrorAction Stop | ConvertFrom-Json
  if ($current.allow_installed_apps -ne $true) { throw "SIGNED_PROPOSAL_INSTALLED_APPS_NOT_ENABLED" }
  $entry=Select-SignedAppEntry @(Get-StartApps -ErrorAction Stop) $name
  $shell=New-Object -ComObject Shell.Application -ErrorAction Stop
  $folder=$shell.NameSpace("shell:AppsFolder")
  if (-not $folder) { throw "SIGNED_PROPOSAL_APP_CATALOG_UNAVAILABLE" }
  $item=$folder.ParseName([string]$entry.AppID)
  if (-not $item) { throw "SIGNED_PROPOSAL_APP_NOT_FOUND" }
  return @{ name=[string]$entry.Name; id=[string]$entry.AppID; item=$item; catalog_path=(Get-SignedCatalogExecutable $item) }
}

function Get-EffectiveLocalPaths($Current) {
  $paths = @($Current.allowed_paths | Where-Object { $_ })
  if ($Current.allow_all_local_paths -eq $true -and $Current.remote_access_enabled -eq $true) {
    foreach ($drive in [IO.DriveInfo]::GetDrives()) {
      try {
        if ($drive.IsReady -and $drive.DriveType -in @([IO.DriveType]::Fixed,[IO.DriveType]::Removable)) {
          $paths += $drive.RootDirectory.FullName
        }
      } catch {}
    }
  }
  return @($paths | Select-Object -Unique -First 64)
}

function Resolve-AllowedPath([string]$path) {
  if ([string]::IsNullOrWhiteSpace($path)) { throw "FILE_PATH_REQUIRED" }
  $full = [IO.Path]::GetFullPath($path)
  if ($full.StartsWith("\\")) { throw "NETWORK_PATH_NOT_ALLOWED" }
  $current = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath -ErrorAction Stop | ConvertFrom-Json
  $roots = @(Get-EffectiveLocalPaths $current | ForEach-Object {
    try { [IO.Path]::GetFullPath([string]$_).TrimEnd("\") } catch { $null }
  } | Where-Object { $_ })
  if (-not $roots.Count) { throw "LOCAL_PATH_ALLOWLIST_EMPTY" }
  $ok = $false
  foreach ($root in $roots) {
    if ($full.Equals($root,[StringComparison]::OrdinalIgnoreCase) -or
        $full.StartsWith($root + "\",[StringComparison]::OrdinalIgnoreCase)) {
      $ok = $true
      break
    }
  }
  if (-not $ok) { throw "PATH_OUTSIDE_LOCAL_ALLOWLIST" }
  return $full
}

function Close-AppGracefully([string]$app,[string]$windowHandle,[string]$commandId,[uint32]$ownedPid=0,[long]$ownedStartedTicks=0) {
  # Never enumerate and close every process by application name. A shared
  # browser or editor may contain unrelated owner work.
  $exe = Resolve-App $app
  $name = [IO.Path]::GetFileNameWithoutExtension($exe)
  [long]$handleValue = 0
  if ($windowHandle -notmatch '^[1-9][0-9]{0,18}$' -or
      -not [long]::TryParse($windowHandle,[ref]$handleValue)) { throw "APP_CLOSE_WINDOW_REQUIRED" }
  $hwnd = [IntPtr]$handleValue
  [uint32]$targetPid = 0
  $thread = [MelNative]::GetWindowThreadProcessId($hwnd,[ref]$targetPid)
  if ($thread -eq 0 -or $targetPid -eq 0 -or $targetPid -eq $PID) { throw "APP_CLOSE_TARGET_INVALID" }
  if (($ownedPid -eq 0) -ne ($ownedStartedTicks -eq 0) -or $ownedStartedTicks -lt 0) { throw "APP_CLOSE_OWNERSHIP_INVALID" }
  if ($ownedPid -ne 0 -and $targetPid -ne $ownedPid) { throw "APP_CLOSE_OWNERSHIP_CHANGED" }
  $p = Get-Process -Id $targetPid -ErrorAction Stop
  try {
    $started = $p.StartTime.ToUniversalTime().Ticks
    if ($ownedPid -ne 0 -and $started -ne $ownedStartedTicks) { throw "APP_CLOSE_OWNERSHIP_CHANGED" }
    if ($p.ProcessName -ine $name -or $p.MainWindowHandle -ne $hwnd) { throw "APP_CLOSE_TARGET_MISMATCH" }
    Assert-ActiveRemoteCommand $commandId
    [void](Resolve-App $app)
    $p.Refresh()
    [uint32]$currentPid = 0
    $currentThread = [MelNative]::GetWindowThreadProcessId($hwnd,[ref]$currentPid)
    if ($p.HasExited -or $p.StartTime.ToUniversalTime().Ticks -ne $started -or
        $currentPid -ne $targetPid -or $currentThread -ne $thread -or $p.MainWindowHandle -ne $hwnd) {
      throw "APP_CLOSE_TARGET_CHANGED"
    }
    # Graceful WM_CLOSE only. Never force kill, answer save dialogs, or retry.
    if (-not [MelNative]::PostMessage($hwnd,0x0010,[IntPtr]::Zero,[IntPtr]::Zero)) { throw "APP_CLOSE_REQUEST_FAILED" }
    return @{ windows_requested_close=1; window_handle=$windowHandle; pid=$targetPid; verification="unconfirmed" }
  } finally { $p.Dispose() }
}

function Close-ForegroundFile([string]$path) {
  $full = Resolve-AllowedPath $path
  $leaf = [IO.Path]::GetFileName($full)
  $title = Active-Window
  if ([string]::IsNullOrWhiteSpace($leaf) -or
      $title.IndexOf($leaf,[StringComparison]::OrdinalIgnoreCase) -lt 0) {
    throw "FILE_NOT_FOREGROUND"
  }
  [System.Windows.Forms.SendKeys]::SendWait("%{F4}")
  return @{ path=$full; active_window=$title }
}

function Ensure-ShutdownEnvironment {
  $fallbacks = [ordered]@{
    COMPUTERNAME = [Environment]::MachineName
    TMP = $env:TEMP
    ProgramData = if ($env:SystemDrive) { Join-Path $env:SystemDrive "ProgramData" } else { "C:\ProgramData" }
    ComSpec = if ($env:SystemRoot) { Join-Path $env:SystemRoot "System32\cmd.exe" } else { "C:\Windows\System32\cmd.exe" }
  }
  foreach ($name in $fallbacks.Keys) {
    $current = [Environment]::GetEnvironmentVariable($name,"Process")
    if (-not [string]::IsNullOrWhiteSpace([string]$current)) { continue }
    $value = [Environment]::GetEnvironmentVariable($name,"Machine")
    if ([string]::IsNullOrWhiteSpace([string]$value)) { $value = [Environment]::GetEnvironmentVariable($name,"User") }
    if ([string]::IsNullOrWhiteSpace([string]$value)) { $value = [string]$fallbacks[$name] }
    if (-not [string]::IsNullOrWhiteSpace([string]$value)) {
      [Environment]::SetEnvironmentVariable($name,[string]$value,"Process")
    }
  }
}

function Invoke-ShutdownCommand([string]$action) {
  Ensure-ShutdownEnvironment
  $exe = Join-Path $env:SystemRoot "System32\shutdown.exe"
  $arguments = if ($action -eq "power.off") {
    @("/s","/t","5","/d","p:0:0","/c","MEL owner-approved shutdown")
  } else {
    @("/r","/t","5","/d","p:0:0","/c","MEL owner-approved restart")
  }
  & $exe @arguments | Out-Null
  $exitCode = $LASTEXITCODE
  if ($exitCode -ne 0) { throw "POWER_SCHEDULE_FAILED:$exitCode" }
  return @{ action=$action; scheduled=$true; delay_seconds=5; exit_code=$exitCode }
}


function Sovereignty-Root {
  if ($script:CompanionContext.IsLaboratory -or $script:CompanionContext.IsVia) {
    $root = Join-Path $MelDir "Sovereignty"
  } else {
    $base = if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) { Join-Path $env:USERPROFILE "AppData\Local" } else { $env:LOCALAPPDATA }
    $root = Join-Path $base "MEL\Sovereignty"
  }
  [IO.Directory]::CreateDirectory($root) | Out-Null
  [IO.Directory]::CreateDirectory((Join-Path $root "repos")) | Out-Null
  [IO.Directory]::CreateDirectory((Join-Path $root "worktrees")) | Out-Null
  return [IO.Path]::GetFullPath($root)
}

function Resolve-SovereigntyRepo([string]$repository) {
  $name = ([string]$repository).Trim()
  if ($name -notmatch '^[A-Za-z0-9_.-]{1,200}$') { throw "SOVEREIGNTY_REPOSITORY_INVALID" }
  $root = Sovereignty-Root
  $reposRoot = [IO.Path]::GetFullPath((Join-Path $root "repos")).TrimEnd("\")
  $path = [IO.Path]::GetFullPath((Join-Path $reposRoot $name))
  if (-not $path.StartsWith($reposRoot + "\",[StringComparison]::OrdinalIgnoreCase)) { throw "SOVEREIGNTY_REPOSITORY_OUTSIDE_SANDBOX" }
  return $path
}

function Assert-SovereigntyGitRef([string]$ref) {
  $value = ([string]$ref).Trim()
  if ([string]::IsNullOrWhiteSpace($value) -or $value.Length -gt 240) { throw "SOVEREIGNTY_GIT_REF_INVALID" }
  if ($value -match '[\s~^:?*\\\[]' -or $value.Contains("..") -or $value.StartsWith("-")) { throw "SOVEREIGNTY_GIT_REF_INVALID" }
  return $value
}

function Resolve-SovereigntyRelativePath([string]$repo,[string]$relative) {
  $rel = ([string]$relative).Replace("/","\").TrimStart("\")
  if ([string]::IsNullOrWhiteSpace($rel) -or [IO.Path]::IsPathRooted($rel) -or $rel -match '(^|\\)\.\.(\\|$)') { throw "SOVEREIGNTY_PATH_INVALID" }
  $full = [IO.Path]::GetFullPath((Join-Path $repo $rel))
  $root = [IO.Path]::GetFullPath($repo).TrimEnd("\")
  if (-not $full.StartsWith($root + "\",[StringComparison]::OrdinalIgnoreCase)) { throw "SOVEREIGNTY_PATH_OUTSIDE_REPO" }
  return @{ full=$full; relative=$rel.Replace("\","/") }
}

function Invoke-SovereigntyGit([string]$repo,[string[]]$arguments) {
  if (-not (Get-Command git.exe -ErrorAction SilentlyContinue)) { throw "SOVEREIGNTY_GIT_NOT_INSTALLED" }
  $output = & git.exe -C $repo @arguments 2>&1
  $exitCode = $LASTEXITCODE
  if ($exitCode -ne 0) {
    $detail = ([string]($output -join " ")).Trim()
    if ($detail.Length -gt 500) { $detail = $detail.Substring(0,500) }
    throw ("SOVEREIGNTY_GIT_FAILED:" + $exitCode + ":" + $detail)
  }
  return ([string]($output -join [Environment]::NewLine)).Trim()
}

function Require-SovereigntyGitRepo([string]$repository) {
  $repo = Resolve-SovereigntyRepo $repository
  if (-not (Test-Path -LiteralPath (Join-Path $repo ".git") -PathType Container)) { throw "SOVEREIGNTY_GIT_REPO_NOT_SEEDED" }
  [void](Invoke-SovereigntyGit $repo @("status","--porcelain=v1"))
  return $repo
}

function Test-SovereigntyHex([string]$value,[int]$length) {
  $text = ([string]$value).Trim()
  if ($text.Length -ne $length) { return $false }
  foreach ($ch in $text.ToCharArray()) {
    if (-not [Uri]::IsHexDigit($ch)) { return $false }
  }
  return $true
}

function Seed-SovereigntyGitRepo([string]$repository,[string]$expectedSha) {
  $sha = ([string]$expectedSha).Trim().ToLowerInvariant()
  if (-not (Test-SovereigntyHex $sha 40)) { throw "SOVEREIGNTY_SEED_SHA_INVALID" }
  if (-not (Get-Command git.exe -ErrorAction SilentlyContinue)) { throw "SOVEREIGNTY_GIT_NOT_INSTALLED" }
  if (-not (Get-Command tar.exe -ErrorAction SilentlyContinue)) { throw "SOVEREIGNTY_TAR_NOT_INSTALLED" }

  $root = Sovereignty-Root
  $repo = Resolve-SovereigntyRepo $repository
  $temp = Join-Path $root ("seed-" + [guid]::NewGuid().ToString("N"))
  $archive = Join-Path $temp "source.tgz"
  $extract = Join-Path $temp "extract"
  [IO.Directory]::CreateDirectory($extract) | Out-Null

  try {
    $uri = $Server + "/api/computer/v1/sovereignty-code-archive?sha=" + [uri]::EscapeDataString($sha)
    $response = Invoke-WebRequest -Uri $uri -Method Get -Headers (Headers) -OutFile $archive -UseBasicParsing -TimeoutSec 120
    $sourceSha = ([string]$response.Headers["X-MEL-Source-Sha"]).Trim().ToLowerInvariant()
    $expectedArchiveHash = ([string]$response.Headers["X-MEL-Archive-Sha256"]).Trim().ToLowerInvariant()
    $externalVerified = ([string]$response.Headers["X-MEL-External-Reconstruction-Verified"]).Trim()

    if ($sourceSha -ne $sha) { throw "SOVEREIGNTY_SEED_SOURCE_SHA_MISMATCH" }
    if (-not (Test-SovereigntyHex $expectedArchiveHash 64)) { throw "SOVEREIGNTY_SEED_ARCHIVE_HASH_MISSING" }
    if ($externalVerified -ne "1") { throw "SOVEREIGNTY_SEED_EXTERNAL_RECONSTRUCTION_REQUIRED" }

    $actualArchiveHash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualArchiveHash -ne $expectedArchiveHash) { throw "SOVEREIGNTY_SEED_ARCHIVE_HASH_MISMATCH" }

    & tar.exe -xzf $archive -C $extract
    if ($LASTEXITCODE -ne 0) { throw "SOVEREIGNTY_SEED_ARCHIVE_EXTRACT_FAILED" }

    $entries = @(Get-ChildItem -LiteralPath $extract -Force)
    $sourceRoot = $extract
    if ($entries.Count -eq 1 -and $entries[0].PSIsContainer) { $sourceRoot = $entries[0].FullName }

    if (Test-Path -LiteralPath $repo) { Remove-Item -LiteralPath $repo -Recurse -Force }
    [IO.Directory]::CreateDirectory($repo) | Out-Null
    Get-ChildItem -LiteralPath $sourceRoot -Force | ForEach-Object {
      Copy-Item -LiteralPath $_.FullName -Destination $repo -Recurse -Force
    }

    $gitDir = Join-Path $repo ".git"
    if (Test-Path -LiteralPath $gitDir) { Remove-Item -LiteralPath $gitDir -Recurse -Force }

    $provenance = @{
      schema="mel.local-source-provenance/v1"
      source_sha=$sha
      archive_sha256=$actualArchiveHash
      external_reconstruction_verified=$true
      seeded_at=(Get-Date).ToUniversalTime().ToString("o")
    } | ConvertTo-Json -Depth 4
    [IO.File]::WriteAllText((Join-Path $repo ".mel-source-provenance.json"),$provenance,[Text.UTF8Encoding]::new($false))

    [void](Invoke-SovereigntyGit $repo @("init","-b","main"))
    [void](Invoke-SovereigntyGit $repo @("add","-A"))
    [void](Invoke-SovereigntyGit $repo @("-c","user.name=MEL Sovereignty","-c","user.email=mel-sovereignty@localhost","commit","-m",("Recovered source " + $sha)))
    $localSha = Invoke-SovereigntyGit $repo @("rev-parse","HEAD")

    return @{ action="sovereignty.source_control.seed"; repository=$repository; source_sha=$sha; archive_sha256=$actualArchiveHash; local_commit_sha=$localSha; external_reconstruction_verified=$true }
  } finally {
    try { if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Recurse -Force } } catch {}
  }
}


function Sovereignty-StorageRoot([string]$namespace) {
  $ns = ([string]$namespace).Trim()
  if ($ns -notmatch '^[A-Za-z0-9_.-]{1,160}$') { throw "SOVEREIGNTY_STORAGE_NAMESPACE_INVALID" }
  $root = Join-Path (Sovereignty-Root) "storage"
  [IO.Directory]::CreateDirectory($root) | Out-Null
  $path = [IO.Path]::GetFullPath((Join-Path $root $ns))
  $base = [IO.Path]::GetFullPath($root).TrimEnd("\")
  if (-not $path.StartsWith($base + "\",[StringComparison]::OrdinalIgnoreCase)) { throw "SOVEREIGNTY_STORAGE_NAMESPACE_OUTSIDE_SANDBOX" }
  [IO.Directory]::CreateDirectory($path) | Out-Null
  return $path
}

function Resolve-SovereigntyStorageKey([string]$namespace,[string]$key) {
  $root = Sovereignty-StorageRoot $namespace
  $rel = ([string]$key).Replace("/","\").TrimStart("\")
  if ([string]::IsNullOrWhiteSpace($rel) -or [IO.Path]::IsPathRooted($rel) -or $rel -match '(^|\\)\.\.(\\|$)') { throw "SOVEREIGNTY_STORAGE_KEY_INVALID" }
  $full = [IO.Path]::GetFullPath((Join-Path $root $rel))
  $base = [IO.Path]::GetFullPath($root).TrimEnd("\")
  if (-not $full.StartsWith($base + "\",[StringComparison]::OrdinalIgnoreCase)) { throw "SOVEREIGNTY_STORAGE_KEY_OUTSIDE_SANDBOX" }
  return @{ root=$root; full=$full; relative=$rel.Replace("\","/") }
}


$script:SovereigntyDbTransactions = @{}

function Sovereignty-DatabasePath([string]$database) {
  $name = ([string]$database).Trim()
  if ([string]::IsNullOrWhiteSpace($name)) { $name = "mel-sovereignty" }
  if ($name -notmatch '^[A-Za-z0-9_.-]{1,200}$') { throw "SOVEREIGNTY_DATABASE_NAME_INVALID" }
  $root = Join-Path (Sovereignty-Root) "database"
  [IO.Directory]::CreateDirectory($root) | Out-Null
  $path = [IO.Path]::GetFullPath((Join-Path $root ($name + ".clixml")))
  $base = [IO.Path]::GetFullPath($root).TrimEnd("\")
  if (-not $path.StartsWith($base + "\",[StringComparison]::OrdinalIgnoreCase)) { throw "SOVEREIGNTY_DATABASE_OUTSIDE_SANDBOX" }
  return $path
}

function ConvertTo-SovereigntyHashtable($value) {
  if ($null -eq $value) { return $null }
  if ($value -is [Collections.IDictionary]) {
    $h = @{}
    foreach ($k in $value.Keys) { $h[[string]$k] = ConvertTo-SovereigntyHashtable $value[$k] }
    return $h
  }
  if ($value -is [Management.Automation.PSCustomObject]) {
    $h = @{}
    foreach ($p in $value.PSObject.Properties) { $h[$p.Name] = ConvertTo-SovereigntyHashtable $p.Value }
    return $h
  }
  if (($value -is [Collections.IEnumerable]) -and -not ($value -is [string])) {
    $arr = @()
    foreach ($item in $value) { $arr += ,(ConvertTo-SovereigntyHashtable $item) }
    return $arr
  }
  return $value
}

function New-SovereigntyDbState {
  return @{ tables=@{} }
}

function Load-SovereigntyDbState([string]$database) {
  $path = Sovereignty-DatabasePath $database
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return New-SovereigntyDbState }
  try {
    $state = Import-Clixml -LiteralPath $path
    $state = ConvertTo-SovereigntyHashtable $state
    if ($null -eq $state.tables) { $state.tables=@{} }
    return $state
  } catch {
    throw "SOVEREIGNTY_DATABASE_STATE_CORRUPT"
  }
}

function Save-SovereigntyDbState([string]$database,$state) {
  $path = Sovereignty-DatabasePath $database
  $tmp = $path + "." + [guid]::NewGuid().ToString("N") + ".tmp"
  try {
    $state | Export-Clixml -LiteralPath $tmp -Depth 20
    Move-Item -LiteralPath $tmp -Destination $path -Force
  } finally {
    try { if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force } } catch {}
  }
}

function Clone-SovereigntyDbState($state) {
  $serialized = [Management.Automation.PSSerializer]::Serialize($state,20)
  return ConvertTo-SovereigntyHashtable ([Management.Automation.PSSerializer]::Deserialize($serialized))
}

function Require-SovereigntyDbTx([string]$tx) {
  $id = ([string]$tx).Trim()
  if ($id -notmatch '^tx-[A-Fa-f0-9]{32}$') { throw "SOVEREIGNTY_DATABASE_TX_INVALID" }
  if (-not $script:SovereigntyDbTransactions.ContainsKey($id)) { throw "SOVEREIGNTY_DATABASE_TX_NOT_FOUND" }
  return $script:SovereigntyDbTransactions[$id]
}

function Assert-SovereigntySqlIdentifier([string]$value) {
  $v = ([string]$value).Trim()
  if ($v -notmatch '^[A-Za-z_][A-Za-z0-9_]{0,127}$') { throw "SOVEREIGNTY_DATABASE_IDENTIFIER_INVALID" }
  return $v
}


function Sovereignty-CiRoot {
  $root = Join-Path (Sovereignty-Root) "ci"
  [IO.Directory]::CreateDirectory($root) | Out-Null
  [IO.Directory]::CreateDirectory((Join-Path $root "runs")) | Out-Null
  return $root
}

function Resolve-SovereigntyCiRunPath([string]$runId) {
  $id = ([string]$runId).Trim()
  if ($id -notmatch '^ci-[A-Fa-f0-9]{32}$') { throw "SOVEREIGNTY_CI_RUN_ID_INVALID" }
  return Join-Path (Join-Path (Sovereignty-CiRoot) "runs") ($id + ".clixml")
}

function Save-SovereigntyCiRun($run) {
  $path = Resolve-SovereigntyCiRunPath ([string]$run.run_id)
  $run | Export-Clixml -LiteralPath $path -Depth 12
}

function Load-SovereigntyCiRun([string]$runId) {
  $path = Resolve-SovereigntyCiRunPath $runId
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "SOVEREIGNTY_CI_RUN_NOT_FOUND" }
  return ConvertTo-SovereigntyHashtable (Import-Clixml -LiteralPath $path)
}

function Read-SovereigntySourceProvenance([string]$repository) {
  $repo = Require-SovereigntyGitRepo $repository
  $path = Join-Path $repo ".mel-source-provenance.json"
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "SOVEREIGNTY_CI_PROVENANCE_REQUIRED" }
  try { $p = Get-Content -Raw -Encoding UTF8 $path | ConvertFrom-Json } catch { throw "SOVEREIGNTY_CI_PROVENANCE_INVALID" }
  $sha = ([string]$p.source_sha).Trim().ToLowerInvariant()
  if ($sha -notmatch '^[0-9a-f]{40}$') { throw "SOVEREIGNTY_CI_PROVENANCE_INVALID" }
  if ($p.external_reconstruction_verified -ne $true) { throw "SOVEREIGNTY_CI_EXTERNAL_RECONSTRUCTION_REQUIRED" }
  return @{ repo=$repo; source_sha=$sha }
}

function Invoke-SovereigntyNodeCheck([string]$repo,[string]$relativePath,[int]$timeoutMs=120000) {
  $node = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($null -eq $node) { $node = Get-Command node -ErrorAction SilentlyContinue }
  if ($null -eq $node) { throw "SOVEREIGNTY_CI_NODE_NOT_INSTALLED" }

  $safe = Resolve-SovereigntyRelativePath $repo $relativePath
  if (-not (Test-Path -LiteralPath $safe.full -PathType Leaf)) { throw "SOVEREIGNTY_CI_TARGET_NOT_FOUND" }

  $root = Sovereignty-CiRoot
  $stdout = Join-Path $root ("stdout-" + [guid]::NewGuid().ToString("N") + ".txt")
  $stderr = Join-Path $root ("stderr-" + [guid]::NewGuid().ToString("N") + ".txt")
  try {
    $psi = New-Object Diagnostics.ProcessStartInfo
    $psi.FileName = $node.Source
    $psi.Arguments = '--check "' + $safe.full.Replace('"','') + '"'
    $psi.WorkingDirectory = $repo
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $proc = New-Object Diagnostics.Process
    $proc.StartInfo = $psi
    if (-not $proc.Start()) { throw "SOVEREIGNTY_CI_PROCESS_START_FAILED" }
    if (-not $proc.WaitForExit($timeoutMs)) {
      try { $proc.Kill() } catch {}
      throw "SOVEREIGNTY_CI_TIMEOUT"
    }
    $out = $proc.StandardOutput.ReadToEnd()
    $err = $proc.StandardError.ReadToEnd()
    if ($out.Length -gt 4000) { $out=$out.Substring(0,4000) }
    if ($err.Length -gt 4000) { $err=$err.Substring(0,4000) }
    return @{ exit_code=$proc.ExitCode; stdout=$out; stderr=$err; node_version=(& $node.Source --version 2>$null) }
  } finally {
    try { if (Test-Path -LiteralPath $stdout) { Remove-Item -LiteralPath $stdout -Force } } catch {}
    try { if (Test-Path -LiteralPath $stderr) { Remove-Item -LiteralPath $stderr -Force } } catch {}
  }
}

function Perform-SovereigntyCi([string]$operation,$payload) {
  $repository = [string]$payload.repository
  switch ($operation) {
    "health" {
      $node = Get-Command node.exe -ErrorAction SilentlyContinue
      if ($null -eq $node) { $node = Get-Command node -ErrorAction SilentlyContinue }
      if ($null -eq $node) { throw "SOVEREIGNTY_CI_NODE_NOT_INSTALLED" }
      [void](Read-SovereigntySourceProvenance $repository)
      return @{ action="sovereignty.ci.health"; node_version=[string](& $node.Source --version 2>$null); backend="local-bounded-node-ci" }
    }
    "dispatch" {
      $pipeline = ([string]$payload.pipeline).Trim()
      if ($pipeline -ne "sovereignty-smoke") { throw "SOVEREIGNTY_CI_PIPELINE_NOT_ALLOWED" }
      $sourceSha = ([string]$payload.source_sha).Trim().ToLowerInvariant()
      if ($sourceSha -notmatch '^[0-9a-f]{40}$') { throw "SOVEREIGNTY_CI_SOURCE_SHA_INVALID" }

      $prov = Read-SovereigntySourceProvenance $repository
      if ($prov.source_sha -ne $sourceSha) { throw "SOVEREIGNTY_CI_SOURCE_SHA_MISMATCH" }

      $runId = "ci-" + [guid]::NewGuid().ToString("N")
      $startedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
      $check = $null
      $status = "FAILED"
      try {
        $check = Invoke-SovereigntyNodeCheck $prov.repo "src/index.js"
        if ([int]$check.exit_code -eq 0) { $status = "SUCCESS" }
      } catch {
        $check = @{ exit_code=-1; stdout=""; stderr=[string]$_.Exception.Message; node_version=$null }
      }

      $artifact = @{
        id="proof"
        name="proof.json"
        pipeline=$pipeline
        source_sha=$sourceSha
        status=$status
        exit_code=[int]$check.exit_code
        node_version=[string]$check.node_version
      }
      $run = @{
        run_id=$runId
        repository=$repository
        source_sha=$sourceSha
        pipeline=$pipeline
        mode=([string]$payload.mode).Trim()
        status=$status
        started_at=$startedAt
        finished_at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        artifact=$artifact
        stdout=[string]$check.stdout
        stderr=[string]$check.stderr
        cancelled=$false
      }
      Save-SovereigntyCiRun $run
      return @{ action="sovereignty.ci.dispatch"; run_id=$runId; status=$status }
    }
    "get_run" {
      $run = Load-SovereigntyCiRun ([string]$payload.run_id)
      return @{ action="sovereignty.ci.get_run"; run_id=$run.run_id; source_sha=$run.source_sha; status=$run.status }
    }
    "get_artifacts" {
      $run = Load-SovereigntyCiRun ([string]$payload.run_id)
      return @{ action="sovereignty.ci.get_artifacts"; artifacts=@($run.artifact) }
    }
    "cancel_run" {
      $run = Load-SovereigntyCiRun ([string]$payload.run_id)
      $run.cancelled=$true
      if ([string]$run.status -notin @("SUCCESS","FAILED","COMPLETED")) { $run.status="CANCELLED" }
      Save-SovereigntyCiRun $run
      return @{ action="sovereignty.ci.cancel_run"; run_id=$run.run_id; cancelled=$true }
    }
    default { throw "SOVEREIGNTY_CI_OPERATION_NOT_SUPPORTED" }
  }
}

function Perform-SovereigntyDatabase([string]$operation,$payload) {
  $database = [string]$payload.database
  switch ($operation) {
    "health" {
      $path = Sovereignty-DatabasePath $database
      [void](Load-SovereigntyDbState $database)
      return @{ action="sovereignty.database.health"; engine="local-transactional-store"; database_ready=$true; path=[IO.Path]::GetFileName($path) }
    }
    "begin" {
      $state = Load-SovereigntyDbState $database
      $tx = "tx-" + [guid]::NewGuid().ToString("N")
      $script:SovereigntyDbTransactions[$tx] = @{ database=$database; state=(Clone-SovereigntyDbState $state) }
      return @{ action="sovereignty.database.begin"; tx=$tx }
    }
    "commit" {
      $entry = Require-SovereigntyDbTx ([string]$payload.tx)
      Save-SovereigntyDbState ([string]$entry.database) $entry.state
      [void]$script:SovereigntyDbTransactions.Remove([string]$payload.tx)
      return @{ action="sovereignty.database.commit"; committed=$true }
    }
    "rollback" {
      [void](Require-SovereigntyDbTx ([string]$payload.tx))
      [void]$script:SovereigntyDbTransactions.Remove([string]$payload.tx)
      return @{ action="sovereignty.database.rollback"; rolled_back=$true }
    }
    "execute" {
      $entry = Require-SovereigntyDbTx ([string]$payload.tx)
      $sql = ([string]$payload.sql).Trim()
      $params = @($payload.params)

      if ($sql -match '^CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+([A-Za-z_][A-Za-z0-9_]*)\s*\((.+)\)\s*$') {
        $table = Assert-SovereigntySqlIdentifier $matches[1]
        if (-not $entry.state.tables.ContainsKey($table)) {
          $defs = @($matches[2] -split ',')
          $columns = @()
          foreach ($def in $defs) {
            $name = ([string]$def).Trim().Split(' ')[0]
            $columns += (Assert-SovereigntySqlIdentifier $name)
          }
          $entry.state.tables[$table] = @{ columns=$columns; rows=@() }
        }
        return @{ action="sovereignty.database.execute"; changes=0 }
      }

      if ($sql -match '^INSERT\s+INTO\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]+)\)\s+VALUES\s*\(([^)]+)\)\s*$') {
        $table = Assert-SovereigntySqlIdentifier $matches[1]
        if (-not $entry.state.tables.ContainsKey($table)) { throw "SOVEREIGNTY_DATABASE_TABLE_NOT_FOUND" }
        $columns = @($matches[2] -split ',' | ForEach-Object { Assert-SovereigntySqlIdentifier $_.Trim() })
        if ($columns.Count -ne $params.Count) { throw "SOVEREIGNTY_DATABASE_PARAM_COUNT_MISMATCH" }
        $row = @{}
        for ($i=0; $i -lt $columns.Count; $i++) { $row[$columns[$i]] = $params[$i] }

        if ($row.ContainsKey("id")) {
          foreach ($existing in @($entry.state.tables[$table].rows)) {
            if ([string]$existing.id -eq [string]$row.id) { throw "SOVEREIGNTY_DATABASE_PRIMARY_KEY_CONFLICT" }
          }
        }
        $entry.state.tables[$table].rows += ,$row
        return @{ action="sovereignty.database.execute"; changes=1 }
      }

      throw "SOVEREIGNTY_DATABASE_SQL_NOT_SUPPORTED"
    }
    "query" {
      $entry = Require-SovereigntyDbTx ([string]$payload.tx)
      $sql = ([string]$payload.sql).Trim()
      $params = @($payload.params)

      if ($sql -notmatch '^SELECT\s+([A-Za-z0-9_,\s*]+)\s+FROM\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s+WHERE\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\?)?\s*$') {
        throw "SOVEREIGNTY_DATABASE_QUERY_NOT_SUPPORTED"
      }

      $selected = @($matches[1] -split ',' | ForEach-Object { $_.Trim() })
      $table = Assert-SovereigntySqlIdentifier $matches[2]
      $whereColumn = ([string]$matches[3]).Trim()
      if (-not $entry.state.tables.ContainsKey($table)) { return @{ action="sovereignty.database.query"; rows=@() } }

      $rows = @()
      foreach ($raw in @($entry.state.tables[$table].rows)) {
        $row = ConvertTo-SovereigntyHashtable $raw
        if (-not [string]::IsNullOrWhiteSpace($whereColumn)) {
          if ($params.Count -lt 1) { throw "SOVEREIGNTY_DATABASE_PARAM_COUNT_MISMATCH" }
          if ([string]$row[$whereColumn] -ne [string]$params[0]) { continue }
        }
        if ($selected.Count -eq 1 -and $selected[0] -eq "*") {
          $rows += ,$row
        } else {
          $projected = @{}
          foreach ($colRaw in $selected) {
            $col = Assert-SovereigntySqlIdentifier $colRaw
            $projected[$col] = $row[$col]
          }
          $rows += ,$projected
        }
      }
      return @{ action="sovereignty.database.query"; rows=$rows }
    }
    "export_logical" {
      $entry = Require-SovereigntyDbTx ([string]$payload.tx)
      $tables = @($payload.tables)
      $snapshot = @{ schema="mel.local-database-snapshot/v1"; tables=@{} }
      foreach ($tableRaw in $tables) {
        $table = Assert-SovereigntySqlIdentifier ([string]$tableRaw)
        if ($entry.state.tables.ContainsKey($table)) {
          $snapshot.tables[$table] = Clone-SovereigntyDbState $entry.state.tables[$table]
        }
      }
      return @{ action="sovereignty.database.export_logical"; snapshot=$snapshot }
    }
    "import_logical" {
      $entry = Require-SovereigntyDbTx ([string]$payload.tx)
      $snapshot = ConvertTo-SovereigntyHashtable $payload.snapshot
      if ([string]$snapshot.schema -ne "mel.local-database-snapshot/v1") { throw "SOVEREIGNTY_DATABASE_SNAPSHOT_INVALID" }
      if ($null -eq $snapshot.tables) { throw "SOVEREIGNTY_DATABASE_SNAPSHOT_INVALID" }
      foreach ($tableRaw in $snapshot.tables.Keys) {
        $table = Assert-SovereigntySqlIdentifier ([string]$tableRaw)
        $entry.state.tables[$table] = Clone-SovereigntyDbState $snapshot.tables[$table]
      }
      return @{ action="sovereignty.database.import_logical"; imported=$true }
    }
    default { throw "SOVEREIGNTY_DATABASE_OPERATION_NOT_SUPPORTED" }
  }
}

function Perform-SovereigntyStorage([string]$operation,$payload) {
  $namespace = [string]$payload.namespace
  switch ($operation) {
    "health" {
      $root = Sovereignty-StorageRoot $namespace
      return @{ action="sovereignty.storage.health"; backend="local-files"; root_ready=(Test-Path -LiteralPath $root) }
    }
    "put" {
      $safe = Resolve-SovereigntyStorageKey $namespace ([string]$payload.key)
      $parent = Split-Path -Parent $safe.full
      if (-not [string]::IsNullOrWhiteSpace($parent)) { [IO.Directory]::CreateDirectory($parent) | Out-Null }
      try { $bytes = [Convert]::FromBase64String([string]$payload.bytes_base64) } catch { throw "SOVEREIGNTY_STORAGE_BASE64_INVALID" }
      [IO.File]::WriteAllBytes($safe.full,$bytes)
      $etag = (Get-FileHash -LiteralPath $safe.full -Algorithm SHA256).Hash.ToLowerInvariant()
      return @{ action="sovereignty.storage.put"; key=$safe.relative; etag=$etag }
    }
    "get" {
      $safe = Resolve-SovereigntyStorageKey $namespace ([string]$payload.key)
      if (-not (Test-Path -LiteralPath $safe.full -PathType Leaf)) {
        return @{ action="sovereignty.storage.get"; key=$safe.relative; found=$false }
      }
      $bytes = [IO.File]::ReadAllBytes($safe.full)
      return @{ action="sovereignty.storage.get"; key=$safe.relative; found=$true; bytes_base64=[Convert]::ToBase64String($bytes) }
    }
    "list" {
      $root = Sovereignty-StorageRoot $namespace
      $prefix = ([string]$payload.prefix).Replace("\","/")
      $keys = @()
      Get-ChildItem -LiteralPath $root -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object {
        $rel = $_.FullName.Substring($root.Length).TrimStart("\").Replace("\","/")
        if ([string]::IsNullOrEmpty($prefix) -or $rel.StartsWith($prefix,[StringComparison]::Ordinal)) { $keys += $rel }
      }
      return @{ action="sovereignty.storage.list"; keys=@($keys | Select-Object -First 1000) }
    }
    "delete" {
      $safe = Resolve-SovereigntyStorageKey $namespace ([string]$payload.key)
      if (Test-Path -LiteralPath $safe.full -PathType Leaf) { Remove-Item -LiteralPath $safe.full -Force }
      return @{ action="sovereignty.storage.delete"; key=$safe.relative; deleted=$true }
    }
    default { throw "SOVEREIGNTY_STORAGE_OPERATION_NOT_SUPPORTED" }
  }
}

function Perform-Max3AuditGit($payload,[string]$commandId) {
  Assert-ActiveRemoteCommand $commandId
  $saved = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
  if ($saved.dev_executor_enabled -ne $true) { throw "MAX3_DEV_EXECUTOR_DISABLED" }
  $repo = Resolve-DevExecutorRepo ([string]$saved.dev_executor_repo)
  $entry = Join-Path $repo "scripts\max3-git-companion.mjs"
  if (-not (Test-Path -LiteralPath $entry -PathType Leaf)) { throw "MAX3_GIT_EXECUTOR_MISSING" }
  $workerSha = [string]$payload.max3_worker_sha
  if ($workerSha -cnotmatch '^[a-f0-9]{40}$' -or
      (Invoke-SovereigntyGit $repo @("rev-parse","HEAD")) -cne $workerSha) { throw "MAX3_EXECUTOR_SHA_MISMATCH" }
  [void](Invoke-SovereigntyGit $repo @("diff","--exit-code",$workerSha,"--","scripts/max3-git-companion.mjs","scripts/max3-audit-regression.mjs","src/max3/local-git-executor.mjs"))
  $node = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($null -eq $node) { throw "MAX3_GIT_NODE_MISSING" }
  return Invoke-Max3GitProcess $payload $commandId $repo $node.Source
}

function Invoke-Max3GitProcess($payload,[string]$commandId,[string]$repo,[string]$nodePath) {
  $lab=$script:CompanionContext.IsLaboratory
  if ($lab) {
    Assert-ActiveRemoteCommand $commandId
    if ((Get-LocalComputeProfile) -cne 'performance') { throw 'MAX3_LAB_COMPUTE_DISABLED' }
    $repo='C:\Program Files\MEL-MAX3\audit-runner'
    $nodePath='C:\Program Files\nodejs\node.exe'
    $gitPath='C:\Program Files\Git\cmd\git.exe'
    $revision=$script:CompanionContext.CommandBinding.source_sha
    if ($revision -cnotmatch '\A[a-f0-9]{40}\z' -or $payload.max3_worker_sha -cne $revision) { throw 'MAX3_EXECUTOR_SHA_MISMATCH' }
    # Verify the trusted, read-only runner before starting Node. Compare
    # raw blobs without filters, replacement objects or an index shortcut.
    foreach ($rel in @('package.json','scripts/max3-git-companion.mjs','scripts/max3-audit-regression.mjs',
        'src/max3/local-git-executor.mjs','src/max3/audit-edit-contracts.js','src/max3/lab-git-contract.js')) {
      $expected = & $gitPath --no-replace-objects -C $repo rev-parse --verify ($revision+':'+$rel)
      if ($LASTEXITCODE -ne 0 -or $expected -isnot [string] -or $expected -cnotmatch '\A[a-f0-9]{40}\z') { throw 'MAX3_EXECUTOR_SHA_MISMATCH' }
      $actual = & $gitPath --no-replace-objects -C $repo hash-object --no-filters -- $rel
      if ($LASTEXITCODE -ne 0 -or $actual -isnot [string] -or $actual -cne $expected) { throw 'MAX3_EXECUTOR_SHA_MISMATCH' }
    }
    Assert-ActiveRemoteCommand $commandId
  }
  $entry=Join-Path $repo 'scripts\max3-git-companion.mjs'
  $info = [Diagnostics.ProcessStartInfo]::new()
  $info.FileName = $nodePath
  $info.Arguments = '"' + $entry.Replace('"','\"') + '"'
  $info.WorkingDirectory = $repo
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $info.RedirectStandardInput = $true
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  if ($lab) {
    $info.Arguments+=' --lab-tests-only'
    $info.EnvironmentVariables.Clear()
    $info.EnvironmentVariables['SystemRoot']=$env:SystemRoot
    $info.EnvironmentVariables['PATH']='C:\Program Files\Git\cmd;C:\Windows\System32'
    $info.EnvironmentVariables['TEMP']=$env:TEMP
    $info.EnvironmentVariables['TMP']=$env:TMP
    $info.EnvironmentVariables['GIT_CONFIG_NOSYSTEM']='1'
    $info.EnvironmentVariables['GIT_CONFIG_GLOBAL']='/dev/null'
    $info.EnvironmentVariables['GIT_NO_REPLACE_OBJECTS']='1'
    $info.StandardOutputEncoding=[Text.UTF8Encoding]::new($false,$true)
  }
  $process = [Diagnostics.Process]::new()
  $process.StartInfo = $info
  $started = $false
  try {
    if (-not $process.Start()) { throw "MAX3_GIT_START_FAILED" }
    $started = $true
    $stderr = $process.StandardError.ReadToEndAsync()
    $inputData = @{ repoRoot=$repo; commandId=$commandId; payload=$payload } | ConvertTo-Json -Depth 12 -Compress
    if ($lab) {
      $bytes=[Text.Encoding]::UTF8.GetBytes($inputData+"`n")
      $process.StandardInput.BaseStream.Write($bytes,0,$bytes.Length)
    } else { $process.StandardInput.WriteLine($inputData) }
    $process.StandardInput.Flush()
    $answer = $null
    $next = $process.StandardOutput.ReadLineAsync()
    while ($true) {
      if (-not $next.Wait(2000)) { Assert-ActiveRemoteCommand $commandId; continue }
      $line = $next.GetAwaiter().GetResult()
      if ($null -eq $line) { break }
      $message = $line | ConvertFrom-Json
      if ($message.type -ceq "authority") {
        Assert-ActiveRemoteCommand $commandId
        if ($lab) {
          if ((Get-LocalComputeProfile) -cne 'performance' -or
              [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge $payload.owner_inference_deadline_ms) { throw 'MAX3_LAB_GIT_REVOKED' }
        } else {
        $current = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
        if ($current.dev_executor_enabled -ne $true -or
            (Resolve-DevExecutorRepo ([string]$current.dev_executor_repo)) -ine $repo) { throw "MAX3_DEV_EXECUTOR_DISABLED" }
        }
        $process.StandardInput.WriteLine("AUTHORIZED")
        $process.StandardInput.Flush()
      } elseif ($message.type -ceq "result" -and $null -eq $answer) { $answer = $message }
      else { throw "MAX3_GIT_PROTOCOL_INVALID" }
      $next = $process.StandardOutput.ReadLineAsync()
    }
    $process.StandardInput.Close()
    $process.WaitForExit()
    Assert-ActiveRemoteCommand $commandId
    if ($process.ExitCode -ne 0) {
      $detail = $stderr.GetAwaiter().GetResult()
      if ($detail -match '(MAX3_[A-Z0-9_]+)') { throw $Matches[1] }
      throw "MAX3_GIT_EXECUTION_FAILED"
    }
    if ($null -eq $answer -or $answer.action -cne "sovereignty.source_control.max3_audit") { throw "MAX3_GIT_RESULT_INVALID" }
    return $answer
  } finally {
    if ($started -and -not $process.HasExited) {
      & "$env:SystemRoot\System32\taskkill.exe" /PID $process.Id /T /F | Out-Null
      [void]$process.WaitForExit(5000)
    }
    $process.Dispose()
  }
}

function Perform-SovereigntySourceControl([string]$operation,$payload,[string]$commandId="") {
  $repository = [string]$payload.repository
  if ($operation -eq "max3_audit") { return Perform-Max3AuditGit $payload $commandId }
  if ($operation -eq "seed") { return Seed-SovereigntyGitRepo $repository ([string]$payload.expected_sha) }

  $repo = Require-SovereigntyGitRepo $repository
  switch ($operation) {
    "health" {
      $version = (& git.exe --version 2>$null)
      return @{ action="sovereignty.source_control.health"; repository=$repository; git_version=[string]$version; repository_ready=$true }
    }
    "read_ref" {
      $ref = Assert-SovereigntyGitRef ([string]$payload.ref)
      $sha = Invoke-SovereigntyGit $repo @("rev-parse",($ref + "^{commit}"))
      return @{ action="sovereignty.source_control.read_ref"; sha=$sha }
    }
    "read_file" {
      $ref = Assert-SovereigntyGitRef ([string]$payload.ref)
      $safe = Resolve-SovereigntyRelativePath $repo ([string]$payload.path)
      $content = Invoke-SovereigntyGit $repo @("show",($ref + ":" + $safe.relative))
      return @{ action="sovereignty.source_control.read_file"; content=$content; encoding="utf-8" }
    }
    "create_ref" {
      $ref = Assert-SovereigntyGitRef ([string]$payload.ref)
      $sha = ([string]$payload.sha).Trim()
      if (-not (Test-SovereigntyHex $sha 40)) { throw "SOVEREIGNTY_GIT_SHA_INVALID" }
      [void](Invoke-SovereigntyGit $repo @("branch","-f",$ref,$sha))
      return @{ action="sovereignty.source_control.create_ref"; ref=$ref; sha=$sha }
    }
    "update_ref" {
      $ref = Assert-SovereigntyGitRef ([string]$payload.ref)
      $sha = ([string]$payload.sha).Trim()
      if (-not (Test-SovereigntyHex $sha 40)) { throw "SOVEREIGNTY_GIT_SHA_INVALID" }
      [void](Invoke-SovereigntyGit $repo @("branch","-f",$ref,$sha))
      return @{ action="sovereignty.source_control.update_ref"; ref=$ref; sha=$sha; force=($payload.force -eq $true) }
    }
    "compare_refs" {
      $base = Assert-SovereigntyGitRef ([string]$payload.base)
      $head = Assert-SovereigntyGitRef ([string]$payload.head)
      $counts = Invoke-SovereigntyGit $repo @("rev-list","--left-right","--count",($base + "..." + $head))
      $parts = @($counts -split '\s+' | Where-Object { $_ -ne "" })
      if ($parts.Count -lt 2) { throw "SOVEREIGNTY_GIT_COMPARE_INVALID" }
      return @{ action="sovereignty.source_control.compare_refs"; behind_by=[int]$parts[0]; ahead_by=[int]$parts[1] }
    }
    "write_file" {
      $ref = Assert-SovereigntyGitRef ([string]$payload.ref)
      $safeRef = $ref.Replace("/","-")
      $worktree = Join-Path (Join-Path (Sovereignty-Root) "worktrees") ($safeRef + "-" + [guid]::NewGuid().ToString("N"))
      try {
        [void](Invoke-SovereigntyGit $repo @("worktree","add","--detach",$worktree,$ref))
        $safe = Resolve-SovereigntyRelativePath $worktree ([string]$payload.path)
        $parent = Split-Path -Parent $safe.full
        if (-not [string]::IsNullOrWhiteSpace($parent)) { [IO.Directory]::CreateDirectory($parent) | Out-Null }
        [IO.File]::WriteAllText($safe.full,[string]$payload.content,[Text.UTF8Encoding]::new($false))
        [void](Invoke-SovereigntyGit $worktree @("add","-A"))
        $message = ([string]$payload.message).Trim()
        if ([string]::IsNullOrWhiteSpace($message)) { $message = "MEL sovereignty proof" }
        [void](Invoke-SovereigntyGit $worktree @("-c","user.name=MEL Sovereignty","-c","user.email=mel-sovereignty@localhost","commit","-m",$message))
        $candidate = Invoke-SovereigntyGit $worktree @("rev-parse","HEAD")
        [void](Invoke-SovereigntyGit $repo @("update-ref",("refs/heads/" + $ref),$candidate))
        return @{ action="sovereignty.source_control.write_file"; sha=$candidate; ref=$ref; path=$safe.relative }
      } finally {
        try { [void](Invoke-SovereigntyGit $repo @("worktree","remove","--force",$worktree)) } catch {}
        try { if (Test-Path -LiteralPath $worktree) { Remove-Item -LiteralPath $worktree -Recurse -Force } } catch {}
      }
    }
    default { throw "SOVEREIGNTY_SOURCE_CONTROL_OPERATION_NOT_SUPPORTED" }
  }
}

function Sovereignty-ObservabilityRoot {
  $root = Join-Path (Sovereignty-Root) "observability"
  [IO.Directory]::CreateDirectory($root) | Out-Null
  return [IO.Path]::GetFullPath($root)
}

function Read-SovereigntyJsonLines([string]$path) {
  $rows = @()
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return $rows }
  foreach ($line in @(Get-Content -LiteralPath $path -Encoding UTF8 -ErrorAction SilentlyContinue)) {
    if ([string]::IsNullOrWhiteSpace([string]$line)) { continue }
    try { $rows += ,($line | ConvertFrom-Json) } catch {}
  }
  return $rows
}

function Write-SovereigntyJsonLines([string]$path,$rows) {
  $lines = @()
  foreach ($row in @($rows)) { $lines += ,($row | ConvertTo-Json -Compress -Depth 8) }
  [IO.File]::WriteAllLines($path,[string[]]$lines,[Text.UTF8Encoding]::new($false))
}

function Append-SovereigntyJsonLine([string]$path,$row) {
  $line = $row | ConvertTo-Json -Compress -Depth 8
  [IO.File]::AppendAllText($path,$line + [Environment]::NewLine,[Text.UTF8Encoding]::new($false))
}

function Perform-SovereigntyObservability([string]$operation,$payload) {
  $root = Sovereignty-ObservabilityRoot
  $logsPath = Join-Path $root "logs.jsonl"
  $metricsPath = Join-Path $root "metrics.jsonl"
  switch ($operation) {
    "health" {
      return @{ action="sovereignty.observability.health"; backend="local-jsonl"; root_ready=(Test-Path -LiteralPath $root) }
    }
    "emit_log" {
      $row = @{
        trace_id=[string]$payload.trace_id
        level=[string]$payload.level
        message=([string]$payload.message).Substring(0,[Math]::Min(4000,([string]$payload.message).Length))
        recorded_at=(Get-Date).ToUniversalTime().ToString("o")
      }
      Append-SovereigntyJsonLine $logsPath $row
      return @{ action="sovereignty.observability.emit_log"; stored=$true; trace_id=$row.trace_id }
    }
    "emit_metric" {
      $row = @{
        trace_id=[string]$payload.trace_id
        name=[string]$payload.name
        value=[double]$payload.value
        tags=$payload.tags
        recorded_at=(Get-Date).ToUniversalTime().ToString("o")
      }
      Append-SovereigntyJsonLine $metricsPath $row
      return @{ action="sovereignty.observability.emit_metric"; stored=$true; trace_id=$row.trace_id; name=$row.name }
    }
    "query_logs" {
      $trace = [string]$payload.trace_id
      $limit = [Math]::Max(1,[Math]::Min(100,[int]$payload.limit))
      $rows = @(Read-SovereigntyJsonLines $logsPath | Where-Object { [string]$_.trace_id -eq $trace } | Select-Object -Last $limit)
      return @{ action="sovereignty.observability.query_logs"; rows=$rows }
    }
    "query_metrics" {
      $trace = [string]$payload.trace_id
      $name = [string]$payload.name
      $rows = @(Read-SovereigntyJsonLines $metricsPath | Where-Object {
        ([string]$_.trace_id -eq $trace) -and ([string]::IsNullOrWhiteSpace($name) -or [string]$_.name -eq $name)
      })
      return @{ action="sovereignty.observability.query_metrics"; rows=$rows }
    }
    "delete_test_data" {
      $trace = [string]$payload.trace_id
      $logs = @(Read-SovereigntyJsonLines $logsPath | Where-Object { [string]$_.trace_id -ne $trace })
      $metrics = @(Read-SovereigntyJsonLines $metricsPath | Where-Object { [string]$_.trace_id -ne $trace })
      Write-SovereigntyJsonLines $logsPath $logs
      Write-SovereigntyJsonLines $metricsPath $metrics
      return @{ action="sovereignty.observability.delete_test_data"; deleted=$true; trace_id=$trace }
    }
    default { throw "SOVEREIGNTY_OBSERVABILITY_OPERATION_NOT_SUPPORTED" }
  }
}

function Sovereignty-SchedulerRoot {
  $root = Join-Path (Sovereignty-Root) "scheduler"
  [IO.Directory]::CreateDirectory($root) | Out-Null
  return [IO.Path]::GetFullPath($root)
}

function Sovereignty-SchedulerStatePath {
  return Join-Path (Sovereignty-SchedulerRoot) "schedules.json"
}

function Read-SovereigntySchedulerState {
  $path = Sovereignty-SchedulerStatePath
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return @() }
  try {
    $value = Get-Content -Raw -Encoding UTF8 -LiteralPath $path | ConvertFrom-Json
    return @($value)
  } catch { return @() }
}

function Write-SovereigntySchedulerState($rows) {
  $path = Sovereignty-SchedulerStatePath
  $json = @($rows) | ConvertTo-Json -Depth 8
  [IO.File]::WriteAllText($path,$json,[Text.UTF8Encoding]::new($false))
}

function Require-SovereigntyScheduler {
  foreach ($name in @("Register-ScheduledTask","Get-ScheduledTask","Disable-ScheduledTask","Enable-ScheduledTask","Start-ScheduledTask","Unregister-ScheduledTask")) {
    if (-not (Get-Command $name -ErrorAction SilentlyContinue)) { throw "SOVEREIGNTY_SCHEDULER_UNAVAILABLE" }
  }
}

function Perform-SovereigntyScheduler([string]$operation,$payload) {
  Require-SovereigntyScheduler
  switch ($operation) {
    "health" {
      return @{ action="sovereignty.scheduler.health"; backend="windows-task-scheduler"; available=$true }
    }
    "create" {
      $id = "sched-" + [guid]::NewGuid().ToString("N")
      $taskName = "MEL-Sovereignty-" + $id.Substring(6,16)
      $externalId = [string]$payload.external_id
      $exe = Join-Path $env:SystemRoot "System32\cmd.exe"
      $taskAction = New-ScheduledTaskAction -Execute $exe -Argument "/c exit 0"
      $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddDays(30)
      [void](Register-ScheduledTask -TaskName $taskName -Action $taskAction -Trigger $trigger -Description ("MEL sovereignty " + $externalId) -Force)
      $rows = @(Read-SovereigntySchedulerState)
      $rows += ,@{ id=$id; external_id=$externalId; task_name=$taskName; schedule=[string]$payload.schedule; enabled=$true }
      Write-SovereigntySchedulerState $rows
      return @{ action="sovereignty.scheduler.create"; id=$id }
    }
    "list" {
      $externalId = [string]$payload.external_id
      $rows = @(Read-SovereigntySchedulerState | Where-Object {
        [string]::IsNullOrWhiteSpace($externalId) -or [string]$_.external_id -eq $externalId
      })
      return @{ action="sovereignty.scheduler.list"; schedules=$rows }
    }
    "pause" {
      $id = [string]$payload.id
      $rows = @(Read-SovereigntySchedulerState)
      $row = $rows | Where-Object { [string]$_.id -eq $id } | Select-Object -First 1
      if ($null -eq $row) { throw "SOVEREIGNTY_SCHEDULER_NOT_FOUND" }
      [void](Disable-ScheduledTask -TaskName ([string]$row.task_name))
      $row.enabled=$false
      Write-SovereigntySchedulerState $rows
      return @{ action="sovereignty.scheduler.pause"; id=$id; paused=$true }
    }
    "resume" {
      $id = [string]$payload.id
      $rows = @(Read-SovereigntySchedulerState)
      $row = $rows | Where-Object { [string]$_.id -eq $id } | Select-Object -First 1
      if ($null -eq $row) { throw "SOVEREIGNTY_SCHEDULER_NOT_FOUND" }
      [void](Enable-ScheduledTask -TaskName ([string]$row.task_name))
      $row.enabled=$true
      Write-SovereigntySchedulerState $rows
      return @{ action="sovereignty.scheduler.resume"; id=$id; resumed=$true }
    }
    "trigger_now" {
      $id = [string]$payload.id
      $rows = @(Read-SovereigntySchedulerState)
      $row = $rows | Where-Object { [string]$_.id -eq $id } | Select-Object -First 1
      if ($null -eq $row) { throw "SOVEREIGNTY_SCHEDULER_NOT_FOUND" }
      [void](Start-ScheduledTask -TaskName ([string]$row.task_name))
      return @{ action="sovereignty.scheduler.trigger_now"; id=$id; run_id=("local-" + [guid]::NewGuid().ToString("N")) }
    }
    "delete" {
      $id = [string]$payload.id
      $rows = @(Read-SovereigntySchedulerState)
      $row = $rows | Where-Object { [string]$_.id -eq $id } | Select-Object -First 1
      if ($null -eq $row) { throw "SOVEREIGNTY_SCHEDULER_NOT_FOUND" }
      [void](Unregister-ScheduledTask -TaskName ([string]$row.task_name) -Confirm:$false)
      $remaining = @($rows | Where-Object { [string]$_.id -ne $id })
      Write-SovereigntySchedulerState $remaining
      return @{ action="sovereignty.scheduler.delete"; id=$id; deleted=$true }
    }
    default { throw "SOVEREIGNTY_SCHEDULER_OPERATION_NOT_SUPPORTED" }
  }
}

function Sovereignty-SecretsRoot {
  $root = Join-Path (Sovereignty-Root) "secrets"
  [IO.Directory]::CreateDirectory($root) | Out-Null
  return [IO.Path]::GetFullPath($root)
}

function Assert-SovereigntySecretRef([string]$ref) {
  $value = ([string]$ref).Trim()
  if ([string]::IsNullOrWhiteSpace($value) -or $value.Length -gt 180) { throw "SOVEREIGNTY_SECRET_REF_INVALID" }
  foreach ($ch in $value.ToCharArray()) {
    if (-not ([char]::IsLetterOrDigit($ch) -or $ch -eq "_" -or $ch -eq "-")) { throw "SOVEREIGNTY_SECRET_REF_INVALID" }
  }
  return $value
}

function Sovereignty-SecretPath([string]$ref) {
  $safe = Assert-SovereigntySecretRef $ref
  return Join-Path (Sovereignty-SecretsRoot) ($safe + ".bin")
}

function Write-SovereigntySecretRecord($record) {
  $json = $record | ConvertTo-Json -Compress -Depth 8
  $plain = [Text.Encoding]::UTF8.GetBytes($json)
  $cipher = [Security.Cryptography.ProtectedData]::Protect($plain,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  [IO.File]::WriteAllBytes((Sovereignty-SecretPath ([string]$record.ref)),$cipher)
}

function Read-SovereigntySecretRecord([string]$ref) {
  $path = Sovereignty-SecretPath $ref
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "SOVEREIGNTY_SECRET_REF_NOT_FOUND" }
  $cipher = [IO.File]::ReadAllBytes($path)
  $plain = [Security.Cryptography.ProtectedData]::Unprotect($cipher,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  return ([Text.Encoding]::UTF8.GetString($plain) | ConvertFrom-Json)
}

function Perform-SovereigntySecrets([string]$operation,$payload) {
  switch ($operation) {
    "health" {
      $probe = [Text.Encoding]::UTF8.GetBytes("MEL")
      $cipher = [Security.Cryptography.ProtectedData]::Protect($probe,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
      $round = [Security.Cryptography.ProtectedData]::Unprotect($cipher,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
      return @{ action="sovereignty.secrets.health"; backend="windows-dpapi-metadata-vault"; dpapi_ready=($round.Length -eq $probe.Length) }
    }
    "put_ref" {
      $ref = Assert-SovereigntySecretRef ([string]$payload.ref)
      $record = @{ ref=$ref; version=1; metadata=$payload.metadata; updated_at=(Get-Date).ToUniversalTime().ToString("o") }
      Write-SovereigntySecretRecord $record
      return @{ action="sovereignty.secrets.put_ref"; ref=$ref; version=1 }
    }
    "get_ref" {
      $record = Read-SovereigntySecretRecord ([string]$payload.ref)
      return @{ action="sovereignty.secrets.get_ref"; ref=[string]$record.ref; version=[int]$record.version; metadata=$record.metadata }
    }
    "list_refs" {
      $prefix = [string]$payload.prefix
      $rows = @()
      foreach ($file in @(Get-ChildItem -LiteralPath (Sovereignty-SecretsRoot) -Filter "*.bin" -File -ErrorAction SilentlyContinue)) {
        $ref = [IO.Path]::GetFileNameWithoutExtension($file.Name)
        if (-not [string]::IsNullOrWhiteSpace($prefix) -and -not $ref.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)) { continue }
        try {
          $record = Read-SovereigntySecretRecord $ref
          $rows += ,@{ ref=[string]$record.ref; version=[int]$record.version; metadata=$record.metadata }
        } catch {}
      }
      return @{ action="sovereignty.secrets.list_refs"; refs=$rows }
    }
    "rotate_ref" {
      $record = Read-SovereigntySecretRecord ([string]$payload.ref)
      $record.version = [int]$record.version + 1
      $record.updated_at = (Get-Date).ToUniversalTime().ToString("o")
      Write-SovereigntySecretRecord $record
      return @{ action="sovereignty.secrets.rotate_ref"; ref=[string]$record.ref; version=[int]$record.version }
    }
    "delete_ref" {
      $ref = Assert-SovereigntySecretRef ([string]$payload.ref)
      $path = Sovereignty-SecretPath $ref
      if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force }
      return @{ action="sovereignty.secrets.delete_ref"; ref=$ref; deleted=$true }
    }
    default { throw "SOVEREIGNTY_SECRETS_OPERATION_NOT_SUPPORTED" }
  }
}


function Assert-SovereigntyRuntimeName([string]$value,[string]$code) {
  $name = ([string]$value).Trim()
  if ($name -notmatch '^[A-Za-z0-9_.-]{1,180}$') { throw $code }
  return $name
}

function Sovereignty-RuntimeServiceRoot([string]$service) {
  $name = Assert-SovereigntyRuntimeName $service "SOVEREIGNTY_RUNTIME_SERVICE_INVALID"
  $base = Join-Path (Sovereignty-Root) "runtime"
  [IO.Directory]::CreateDirectory($base) | Out-Null
  $root = [IO.Path]::GetFullPath((Join-Path $base $name))
  $baseFull = [IO.Path]::GetFullPath($base).TrimEnd([IO.Path]::DirectorySeparatorChar)
  if (-not $root.StartsWith($baseFull + [IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)) { throw "SOVEREIGNTY_RUNTIME_PATH_INVALID" }
  [IO.Directory]::CreateDirectory($root) | Out-Null
  return $root
}

function Read-SovereigntyRuntimeJson([string]$path) {
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return $null }
  try { return Get-Content -Raw -Encoding UTF8 -LiteralPath $path | ConvertFrom-Json }
  catch { throw "SOVEREIGNTY_RUNTIME_STATE_CORRUPT" }
}

function Write-SovereigntyRuntimeJson([string]$path,$value) {
  [IO.File]::WriteAllText($path,($value | ConvertTo-Json -Depth 12),[Text.UTF8Encoding]::new($false))
}

function Sovereignty-RuntimeCandidatePath([string]$root,[string]$candidateId) {
  $id = Assert-SovereigntyRuntimeName $candidateId "SOVEREIGNTY_RUNTIME_CANDIDATE_INVALID"
  return Join-Path $root ("candidate-" + $id + ".json")
}

function Perform-SovereigntyRuntime([string]$operation,$payload) {
  $root = Sovereignty-RuntimeServiceRoot ([string]$payload.service)
  $activePath = Join-Path $root "active.json"
  switch ($operation) {
    "health" {
      return @{ action="sovereignty.runtime.health"; runtime="windows-powershell-local"; powershell_version=[string]$PSVersionTable.PSVersion; root_ready=$true }
    }
    "prepare" {
      $sha = ([string]$payload.source_sha).Trim().ToLowerInvariant()
      if (-not (Test-SovereigntyHex $sha 40)) { throw "SOVEREIGNTY_RUNTIME_SOURCE_SHA_INVALID" }
      $repository = ([string]$payload.artifact.ref).Trim()
      if ([string]::IsNullOrWhiteSpace($repository)) { $repository = "meliturgos-cloudflare" }
      $provenance = Read-SovereigntySourceProvenance $repository
      if ([string]$provenance.source_sha -ne $sha) { throw "SOVEREIGNTY_RUNTIME_SOURCE_SHA_MISMATCH" }
      $planId = "plan-" + [guid]::NewGuid().ToString("N")
      Write-SovereigntyRuntimeJson (Join-Path $root ($planId + ".json")) @{ plan_id=$planId; source_sha=$sha; repository=$repository }
      return @{ action="sovereignty.runtime.prepare"; plan_id=$planId; source_sha=$sha }
    }
    "deploy_candidate" {
      $sha = ([string]$payload.source_sha).Trim().ToLowerInvariant()
      $planId = Assert-SovereigntyRuntimeName ([string]$payload.prepared.plan_id) "SOVEREIGNTY_RUNTIME_PLAN_INVALID"
      $plan = Read-SovereigntyRuntimeJson (Join-Path $root ($planId + ".json"))
      if ($null -eq $plan) { throw "SOVEREIGNTY_RUNTIME_PLAN_NOT_FOUND" }
      if ([string]$plan.source_sha -ne $sha) { throw "SOVEREIGNTY_RUNTIME_PLAN_SHA_MISMATCH" }
      $prior = Read-SovereigntyRuntimeJson $activePath
      $priorId = $null
      if ($null -ne $prior) { $priorId = [string]$prior.candidate_id }
      $candidateId = "cand-" + [guid]::NewGuid().ToString("N")
      Write-SovereigntyRuntimeJson (Sovereignty-RuntimeCandidatePath $root $candidateId) @{ candidate_id=$candidateId; source_sha=$sha; repository=[string]$plan.repository; prior_active_id=$priorId; status="CANDIDATE" }
      return @{ action="sovereignty.runtime.deploy_candidate"; candidate_id=$candidateId; source_sha=$sha }
    }
    "smoke" {
      $candidateId = Assert-SovereigntyRuntimeName ([string]$payload.candidate_id) "SOVEREIGNTY_RUNTIME_CANDIDATE_INVALID"
      $sha = ([string]$payload.source_sha).Trim().ToLowerInvariant()
      $candidate = Read-SovereigntyRuntimeJson (Sovereignty-RuntimeCandidatePath $root $candidateId)
      if ($null -eq $candidate) { throw "SOVEREIGNTY_RUNTIME_CANDIDATE_NOT_FOUND" }
      if ([string]$candidate.source_sha -ne $sha) { throw "SOVEREIGNTY_RUNTIME_CANDIDATE_SHA_MISMATCH" }
      $provenance = Read-SovereigntySourceProvenance ([string]$candidate.repository)
      if ([string]$provenance.source_sha -ne $sha) { throw "SOVEREIGNTY_RUNTIME_PROVENANCE_MISMATCH" }
      return @{ action="sovereignty.runtime.smoke"; candidate_id=$candidateId; passed=$true }
    }
    "promote" {
      $candidateId = Assert-SovereigntyRuntimeName ([string]$payload.candidate_id) "SOVEREIGNTY_RUNTIME_CANDIDATE_INVALID"
      $sha = ([string]$payload.source_sha).Trim().ToLowerInvariant()
      $path = Sovereignty-RuntimeCandidatePath $root $candidateId
      $candidate = Read-SovereigntyRuntimeJson $path
      if ($null -eq $candidate) { throw "SOVEREIGNTY_RUNTIME_CANDIDATE_NOT_FOUND" }
      if ([string]$candidate.source_sha -ne $sha) { throw "SOVEREIGNTY_RUNTIME_CANDIDATE_SHA_MISMATCH" }
      $candidate.status = "ACTIVE"
      Write-SovereigntyRuntimeJson $path $candidate
      Write-SovereigntyRuntimeJson $activePath @{ candidate_id=$candidateId; source_sha=$sha }
      return @{ action="sovereignty.runtime.promote"; candidate_id=$candidateId; promoted=$true; release_id=("local-" + $candidateId) }
    }
    "rollback" {
      $candidateId = Assert-SovereigntyRuntimeName ([string]$payload.candidate_id) "SOVEREIGNTY_RUNTIME_CANDIDATE_INVALID"
      $path = Sovereignty-RuntimeCandidatePath $root $candidateId
      $candidate = Read-SovereigntyRuntimeJson $path
      if ($null -eq $candidate) { throw "SOVEREIGNTY_RUNTIME_CANDIDATE_NOT_FOUND" }
      $priorId = ([string]$candidate.prior_active_id).Trim()
      if (-not [string]::IsNullOrWhiteSpace($priorId)) {
        $prior = Read-SovereigntyRuntimeJson (Sovereignty-RuntimeCandidatePath $root $priorId)
        if ($null -ne $prior) { Write-SovereigntyRuntimeJson $activePath @{ candidate_id=$priorId; source_sha=[string]$prior.source_sha } }
      } elseif (Test-Path -LiteralPath $activePath) { Remove-Item -LiteralPath $activePath -Force }
      $candidate.status = "ROLLED_BACK"
      Write-SovereigntyRuntimeJson $path $candidate
      return @{ action="sovereignty.runtime.rollback"; candidate_id=$candidateId; rolled_back=$true }
    }
    default { throw "SOVEREIGNTY_RUNTIME_OPERATION_NOT_SUPPORTED" }
  }
}


function Test-SovereigntyLocalAiEndpoint([int]$timeoutSec=3) {
  try {
    return Invoke-RestMethod -Uri "http://127.0.0.1:11434/api/tags" -Method "GET" -TimeoutSec $timeoutSec -ErrorAction Stop
  } catch {
    return $null
  }
}

function Resolve-SovereigntyOllamaExe {
  try {
    $cmd = Get-Command ollama.exe -ErrorAction SilentlyContinue
    if ($null -ne $cmd -and -not [string]::IsNullOrWhiteSpace([string]$cmd.Source)) {
      return [string]$cmd.Source
    }
  } catch {}
  $candidates = @(
    (Join-Path $env:LOCALAPPDATA "Programs\Ollama\ollama.exe"),
    (Join-Path $env:LOCALAPPDATA "Ollama\ollama.exe"),
    (Join-Path $env:ProgramFiles "Ollama\ollama.exe")
  )
  foreach ($candidate in $candidates) {
    if (-not [string]::IsNullOrWhiteSpace([string]$candidate) -and (Test-Path -LiteralPath $candidate -PathType Leaf)) {
      return [string]$candidate
    }
  }
  return $null
}

function Read-SovereigntyAiBootstrapStatus {
  try {
    $path = Join-Path (Sovereignty-Root) "ai-bootstrap-status.json"
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return $null }
    return Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json
  } catch {
    return $null
  }
}

function Start-SovereigntyAiBootstrap([string]$requestedModel) {
  if ([string]$env:MEL_LOCAL_AI_AUTO_INSTALL -eq "0") { return "DISABLED" }

  $model = ([string]$requestedModel).Trim()
  if ([string]::IsNullOrWhiteSpace($model)) { $model = "qwen2.5:1.5b" }
  if ($model -notmatch '^[A-Za-z0-9_.:/-]{1,120}$') { throw "SOVEREIGNTY_AI_BOOTSTRAP_MODEL_INVALID" }

  $root = Sovereignty-Root
  $statusPath = Join-Path $root "ai-bootstrap-status.json"
  $scriptPath = Join-Path $root "ai-bootstrap.ps1"
  $stdoutPath = Join-Path $root "ai-bootstrap.stdout.log"
  $stderrPath = Join-Path $root "ai-bootstrap.stderr.log"
  $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $status = Read-SovereigntyAiBootstrapStatus
  $priorAttempt = 0
  $statusVersion = ""
  if ($null -ne $status) {
    try { $priorAttempt = [int]$status.attempt } catch {}
    $statusVersion = ([string]$status.engine_version).Trim()
  }

  if ($null -ne $status -and [string]$status.state -eq "FAILED" -and $statusVersion -eq $Version) {
    $failedAt = 0L
    try { $failedAt = [int64]$status.updated_at_unix_ms } catch {}
    $failedCode = ([string]$status.code).Trim()
    if ([string]::IsNullOrWhiteSpace($failedCode)) { $failedCode = "UNKNOWN" }
    if ($failedAt -gt 0 -and ($nowMs - $failedAt) -lt (5*60*1000)) {
      return ("FAILED:" + $failedCode)
    }
  }

  if ($null -ne $status -and [string]$status.state -eq "RUNNING") {
    $started = 0L
    $bootstrapPid = 0
    try { $started = [int64]$status.started_at_unix_ms } catch {}
    try { $bootstrapPid = [int]$status.process_id } catch {}
    $ageMs = if ($started -gt 0) { $nowMs - $started } else { [int64]::MaxValue }

    if ($statusVersion -eq $Version) {
      $processAlive = $false
      if ($bootstrapPid -gt 0) {
        try { $processAlive = $null -ne (Get-Process -Id $bootstrapPid -ErrorAction SilentlyContinue) } catch {}
      }
      if ($processAlive -and $ageMs -lt (30*60*1000)) {
        return "IN_PROGRESS"
      }
      if ($bootstrapPid -le 0 -and $ageMs -lt 30000) {
        return "IN_PROGRESS"
      }
      if ($priorAttempt -ge 3) {
        Start-Sleep -Milliseconds 250
        $terminal = Read-SovereigntyAiBootstrapStatus
        if ($null -ne $terminal -and $statusVersion -eq $Version) {
          $terminalState = ([string]$terminal.state).Trim().ToUpperInvariant()
          $terminalCode = ([string]$terminal.code).Trim()
          if ($terminalState -eq "FAILED" -and -not [string]::IsNullOrWhiteSpace($terminalCode)) {
            return ("FAILED:" + $terminalCode)
          }
          if ($terminalState -eq "READY") {
            return "READY"
          }
        }

        $lastStage = ([string]$status.code).Trim().ToUpperInvariant()
        if ([string]::IsNullOrWhiteSpace($lastStage)) { $lastStage = "UNKNOWN" }
        $lastStage = ($lastStage -replace '[^A-Z0-9_.:-]','_')
        $fallbackCode = "OLLAMA_BOOTSTRAP_PROCESS_EXITED_AT_" + $lastStage
        @{
          schema = "mel.local-ai-bootstrap/v2"
          state = "FAILED"
          code = $fallbackCode
          model = $model
          engine_version = $Version
          attempt = $priorAttempt
          process_id = $bootstrapPid
          started_at_unix_ms = $started
          updated_at = (Get-Date).ToUniversalTime().ToString("o")
          updated_at_unix_ms = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $statusPath -Encoding UTF8
        return ("FAILED:" + $fallbackCode)
      }
    } else {
      $priorAttempt = 0
    }
  }

  $attempt = [Math]::Min(3,[Math]::Max(1,$priorAttempt + 1))
  $startedAt = $nowMs

  $payload = @'
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$model = "__MODEL__"
$engineVersion = "__ENGINE_VERSION__"
$attempt = __ATTEMPT__
$startedAt = [int64]__STARTED_AT__
$statusPath = Join-Path $PSScriptRoot "ai-bootstrap-status.json"

function Write-MelAiBootstrapStatus([string]$state,[string]$code) {
  $row = @{
    schema = "mel.local-ai-bootstrap/v2"
    state = $state
    code = $code
    model = $model
    engine_version = $engineVersion
    attempt = $attempt
    process_id = $PID
    started_at_unix_ms = $startedAt
    updated_at = (Get-Date).ToUniversalTime().ToString("o")
    updated_at_unix_ms = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  }
  $row | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $statusPath -Encoding UTF8
}

function Resolve-MelOllamaExe {
  try {
    $cmd = Get-Command ollama.exe -ErrorAction SilentlyContinue
    if ($null -ne $cmd -and -not [string]::IsNullOrWhiteSpace([string]$cmd.Source)) { return [string]$cmd.Source }
  } catch {}
  foreach ($candidate in @(
    (Join-Path $env:LOCALAPPDATA "Programs\Ollama\ollama.exe"),
    (Join-Path $env:LOCALAPPDATA "Ollama\ollama.exe"),
    (Join-Path $env:ProgramFiles "Ollama\ollama.exe")
  )) {
    if (-not [string]::IsNullOrWhiteSpace([string]$candidate) -and (Test-Path -LiteralPath $candidate -PathType Leaf)) { return [string]$candidate }
  }
  return $null
}

function Read-MelOllamaTags {
  try { return Invoke-RestMethod -Uri "http://127.0.0.1:11434/api/tags" -Method Get -TimeoutSec 4 -ErrorAction Stop }
  catch { return $null }
}

try {
  Write-MelAiBootstrapStatus "RUNNING" "STARTED"
  $ollama = Resolve-MelOllamaExe

  if ([string]::IsNullOrWhiteSpace([string]$ollama)) {
    $installer = Join-Path $env:TEMP "MEL-OllamaSetup.exe"
    Write-MelAiBootstrapStatus "RUNNING" "DOWNLOADING_INSTALLER"
    Invoke-WebRequest -Uri "https://ollama.com/download/OllamaSetup.exe" -UseBasicParsing -OutFile $installer -TimeoutSec 180
    $sig = Get-AuthenticodeSignature -FilePath $installer
    $subject = if ($null -ne $sig.SignerCertificate) { [string]$sig.SignerCertificate.Subject } else { "" }
    if ($sig.Status -ne "Valid" -or $subject -notmatch '(^|, )O=Ollama Inc\.(,|$)') {
      try { Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue } catch {}
      throw "OLLAMA_INSTALLER_SIGNATURE_INVALID"
    }
    Write-MelAiBootstrapStatus "RUNNING" "INSTALLING_ENGINE"
    $proc = Start-Process -FilePath $installer -ArgumentList "/VERYSILENT /NORESTART /SUPPRESSMSGBOXES" -PassThru
    if (-not $proc.WaitForExit(300000)) {
      try { $proc.Kill() } catch {}
      throw "OLLAMA_INSTALL_TIMEOUT"
    }
    $exitCode = $proc.ExitCode
    try { Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue } catch {}
    if ($exitCode -ne 0) { throw ("OLLAMA_INSTALL_FAILED:" + $exitCode) }
    $ollama = Resolve-MelOllamaExe
  }

  if ([string]::IsNullOrWhiteSpace([string]$ollama)) { throw "OLLAMA_EXE_NOT_FOUND" }

  $tags = Read-MelOllamaTags
  if ($null -eq $tags) {
    Write-MelAiBootstrapStatus "RUNNING" "STARTING_ENGINE"
    try { Start-Process -FilePath $ollama -ArgumentList @("serve") -WindowStyle Hidden } catch {}
    for ($i=0; $i -lt 30 -and $null -eq $tags; $i++) {
      Start-Sleep -Seconds 2
      $tags = Read-MelOllamaTags
    }
  }
  if ($null -eq $tags) { throw "OLLAMA_SERVER_NOT_READY" }

  $installed = @($tags.models | ForEach-Object { ([string]$_.name).Trim() } | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
  if ($installed -notcontains $model) {
    Write-MelAiBootstrapStatus "RUNNING" "PULLING_MODEL"
    $pull = Start-Process -FilePath $ollama -ArgumentList @("pull",$model) -PassThru -WindowStyle Hidden
    if (-not $pull.WaitForExit(720000)) {
      try { $pull.Kill() } catch {}
      throw "OLLAMA_MODEL_PULL_TIMEOUT"
    }
    if ($pull.ExitCode -ne 0) { throw ("OLLAMA_MODEL_PULL_FAILED:" + $pull.ExitCode) }
    $tags = Read-MelOllamaTags
    $installed = @($tags.models | ForEach-Object { ([string]$_.name).Trim() } | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
    if ($installed -notcontains $model) { throw "OLLAMA_MODEL_PULL_NOT_VISIBLE" }
  }

  Write-MelAiBootstrapStatus "READY" "LOCAL_AI_READY"
  exit 0
}
catch {
  Write-MelAiBootstrapStatus "FAILED" ([string]$_.Exception.Message)
  exit 1
}
'@
  $payload = $payload.Replace("__MODEL__",$model)
  $payload = $payload.Replace("__ENGINE_VERSION__",$Version)
  $payload = $payload.Replace("__ATTEMPT__",[string]$attempt)
  $payload = $payload.Replace("__STARTED_AT__",[string]$startedAt)
  [IO.File]::WriteAllText($scriptPath,$payload,[Text.UTF8Encoding]::new($false))

  $tokens = $null
  $parseErrors = $null
  [void][System.Management.Automation.Language.Parser]::ParseFile($scriptPath,[ref]$tokens,[ref]$parseErrors)
  if ($null -ne $parseErrors -and $parseErrors.Count -gt 0) {
    @{
      schema = "mel.local-ai-bootstrap/v2"
      state = "FAILED"
      code = "OLLAMA_BOOTSTRAP_SCRIPT_PARSE_FAILED"
      model = $model
      engine_version = $Version
      attempt = $attempt
      started_at_unix_ms = $startedAt
      updated_at_unix_ms = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $statusPath -Encoding UTF8
    return "FAILED:OLLAMA_BOOTSTRAP_SCRIPT_PARSE_FAILED"
  }

  @{
    schema = "mel.local-ai-bootstrap/v2"
    state = "RUNNING"
    code = "LAUNCHING"
    model = $model
    engine_version = $Version
    attempt = $attempt
    started_at_unix_ms = $startedAt
    updated_at_unix_ms = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $statusPath -Encoding UTF8

  try {
    try { Remove-Item -LiteralPath $stdoutPath -Force -ErrorAction SilentlyContinue } catch {}
    try { Remove-Item -LiteralPath $stderrPath -Force -ErrorAction SilentlyContinue } catch {}
    $bootstrapProcess = Start-Process -FilePath "powershell.exe" -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath -ArgumentList @(
      "-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass","-File",$scriptPath
    )
    if ($null -eq $bootstrapProcess -or $bootstrapProcess.Id -le 0) {
      throw "OLLAMA_BOOTSTRAP_LAUNCH_NO_PROCESS"
    }
    # The child process owns ai-bootstrap-status.json after launch.
    # Do not rewrite a stale RUNNING snapshot here: it can overwrite a fast
    # FAILED status emitted by the child and hide the real bootstrap error.
    return "STARTED"
  } catch {
    @{
      schema = "mel.local-ai-bootstrap/v2"
      state = "FAILED"
      code = "OLLAMA_BOOTSTRAP_LAUNCH_FAILED"
      model = $model
      engine_version = $Version
      attempt = $attempt
      started_at_unix_ms = $startedAt
      updated_at_unix_ms = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $statusPath -Encoding UTF8
    return "FAILED:OLLAMA_BOOTSTRAP_LAUNCH_FAILED"
  }
}


function Assert-OllamaCloudDisabled {
  # Only the running local Ollama server can confirm that its cloud features
  # are disabled. Config files alone do not prove a restart applied them.
  $handler = New-Object System.Net.Http.HttpClientHandler
  $handler.AllowAutoRedirect = $false
  $handler.UseProxy = $false
  $client = [System.Net.Http.HttpClient]::new($handler)
  $client.Timeout = [TimeSpan]::FromSeconds(4)
  try {
    $reply = $client.GetAsync("http://127.0.0.1:11434/api/status").GetAwaiter().GetResult()
    try {
      if (-not $reply.IsSuccessStatusCode) { throw "OLLAMA_STATUS_UNVERIFIED" }
      $status = ConvertFrom-Json -InputObject ($reply.Content.ReadAsStringAsync().GetAwaiter().GetResult())
      if ($null -eq $status.cloud -or $status.cloud.disabled -isnot [bool] -or -not $status.cloud.disabled) {
        throw "OLLAMA_CLOUD_NOT_DISABLED"
      }
    } finally { $reply.Dispose() }
  } catch { throw "SOVEREIGNTY_AI_LOCAL_ONLY_CLOUD_UNVERIFIED" }
  finally { $client.Dispose() }
}

function Get-StrictLocalOllamaJson {
  param([ValidateSet("tags","ps")][string]$Route)
  $handler = New-Object System.Net.Http.HttpClientHandler
  $handler.AllowAutoRedirect = $false
  $handler.UseProxy = $false
  $client = [System.Net.Http.HttpClient]::new($handler)
  $client.Timeout = [TimeSpan]::FromSeconds(4)
  try {
    $reply = $client.GetAsync("http://127.0.0.1:11434/api/" + $Route).GetAwaiter().GetResult()
    try {
      if (-not $reply.IsSuccessStatusCode) { throw "SOVEREIGNTY_AI_LOCAL_METADATA_UNAVAILABLE" }
      return ConvertFrom-Json -InputObject ($reply.Content.ReadAsStringAsync().GetAwaiter().GetResult())
    } finally { $reply.Dispose() }
  } finally { $client.Dispose() }
}

function Get-SovereigntyLocalAiState {
  param([switch]$NoBootstrap,[string]$Profile="light",[switch]$RequireLocalOnly,
    [string]$PinnedModel="",[string]$PinnedDigest="",[switch]$AfterInference)
  $pinned = -not [string]::IsNullOrWhiteSpace($PinnedDigest) -or -not [string]::IsNullOrWhiteSpace($PinnedModel)
  if ($AfterInference -and -not $pinned) { throw "SOVEREIGNTY_AI_PINNED_MODEL_INVALID" }
  if ($pinned -and (-not $NoBootstrap -or -not $RequireLocalOnly -or $Profile -cnotin @("light","balanced","performance") -or
      $PinnedModel -cnotmatch '^[A-Za-z0-9_.:/-]{1,120}$' -or $PinnedModel -match 'cloud' -or
      $PinnedDigest -cnotmatch '^[a-f0-9]{64}$')) {
    throw "SOVEREIGNTY_AI_PINNED_MODEL_INVALID"
  }
  if ($RequireLocalOnly -and -not $NoBootstrap) { throw "SOVEREIGNTY_AI_LOCAL_ONLY_NO_BOOTSTRAP_REQUIRED" }
  $base = "http://127.0.0.1:11434"
  $requested = ([string]$env:MEL_LOCAL_AI_MODEL).Trim()
  $bootstrapModel = if ([string]::IsNullOrWhiteSpace($requested)) { "qwen2.5:1.5b" } else { $requested }

  if ($pinned -and -not [string]::IsNullOrWhiteSpace($requested) -and $requested -cne $PinnedModel) {
    throw "SOVEREIGNTY_AI_MODEL_NOT_ALLOWED"
  }
  $tags = if ($RequireLocalOnly) { Get-StrictLocalOllamaJson -Route "tags" } else { Test-SovereigntyLocalAiEndpoint 4 }
  if ($null -eq $tags) {
    # Chat fallback MUST NOT launch an installation, server or model pull.
    if ($NoBootstrap) { throw "SOVEREIGNTY_AI_LOCAL_ENGINE_UNAVAILABLE" }
    $bootstrap = Start-SovereigntyAiBootstrap $bootstrapModel
    if ($bootstrap -eq "DISABLED") { throw "SOVEREIGNTY_AI_LOCAL_ENGINE_UNAVAILABLE" }
    if ([string]$bootstrap -like "FAILED:*") { throw ("SOVEREIGNTY_AI_LOCAL_BOOTSTRAP_FAILED:" + ([string]$bootstrap).Substring(7)) }
    throw "SOVEREIGNTY_AI_LOCAL_BOOTSTRAP_PENDING"
  }

  $models = @()
  foreach ($row in @($tags.models)) {
    $name = ([string]$row.name).Trim()
    if (-not [string]::IsNullOrWhiteSpace($name)) { $models += ,$name }
  }

  if ($models.Count -lt 1) {
    if ($NoBootstrap) { throw "SOVEREIGNTY_AI_LOCAL_MODEL_MISSING" }
    $bootstrap = Start-SovereigntyAiBootstrap $bootstrapModel
    if ($bootstrap -eq "DISABLED") { throw "SOVEREIGNTY_AI_LOCAL_MODEL_MISSING" }
    if ([string]$bootstrap -like "FAILED:*") { throw ("SOVEREIGNTY_AI_LOCAL_BOOTSTRAP_FAILED:" + ([string]$bootstrap).Substring(7)) }
    throw "SOVEREIGNTY_AI_LOCAL_BOOTSTRAP_PENDING"
  }

  $model = $null
  if ($NoBootstrap) {
    # No cold download in the 12s conversation timeout. Use only models
    # already installed whose reported size is known and profile-appropriate.
    $limitMb = switch ($Profile) { "light" { 1536 } "balanced" { 4096 } "performance" { 8192 } default { 0 } }
    if ($limitMb -le 0) { throw "SOVEREIGNTY_AI_LOCAL_PROFILE_INVALID" }
    $maxBytes = [int64]$limitMb * 1024 * 1024
    $eligible = @($tags.models | Where-Object {
      $name = ([string]$_.name).Trim()
      $size = 0L
      try { $size = [long]$_.size } catch {}
      -not [string]::IsNullOrWhiteSpace($name) -and $size -gt 0 -and $size -le $maxBytes
    } | Sort-Object -Property @{Expression={[long]$_.size}})
    if ($RequireLocalOnly) {
      $eligible = @($eligible | Where-Object {
        ([string]$_.name) -notmatch 'cloud' -and
        ($null -eq $_.PSObject.Properties['remote_host'] -or [string]::IsNullOrWhiteSpace([string]$_.PSObject.Properties['remote_host'].Value)) -and
        ($null -eq $_.PSObject.Properties['remote_model'] -or [string]::IsNullOrWhiteSpace([string]$_.PSObject.Properties['remote_model'].Value))
      })
    }
    if (-not [string]::IsNullOrWhiteSpace($requested)) {
      $eligible = @($eligible | Where-Object { [string]$_.name -eq $requested })
    }
    if ($pinned) {
      $eligible = @($eligible | Where-Object { [string]$_.name -ceq $PinnedModel })
      if ($eligible.Count -ne 1 -or $null -eq $eligible[0].PSObject.Properties['digest'] -or
          ([string]$eligible[0].digest -creplace '^sha256:','') -cne $PinnedDigest) {
        throw "SOVEREIGNTY_AI_PINNED_MODEL_MISMATCH"
      }
    }
    if ($eligible.Count -lt 1) { throw "SOVEREIGNTY_AI_LOCAL_MODEL_OVER_BUDGET_OR_NOT_INSTALLED" }
    $model = [string]$eligible[0].name

    # Budget one model load before invocation. After completion the model may
    # still be resident, so check the free reserve without charging it twice.
    try {
      $os = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop
      $freeMb = [double]$os.FreePhysicalMemory / 1024.0
      $needMb = 1024.0
      if (-not $AfterInference) { $needMb += [double]$eligible[0].size / (1024.0*1024.0) }
      if ([double]::IsNaN($freeMb) -or [double]::IsInfinity($freeMb) -or $freeMb -lt $needMb) {
        throw "SOVEREIGNTY_AI_LOCAL_INSUFFICIENT_RAM"
      }
    } catch {
      if ([string]$_.Exception.Message -eq "SOVEREIGNTY_AI_LOCAL_INSUFFICIENT_RAM") { throw }
      throw "SOVEREIGNTY_AI_LOCAL_RAM_UNVERIFIED"
    }
  } elseif (-not [string]::IsNullOrWhiteSpace($requested)) {
    $model = $models | Where-Object { [string]$_ -eq $requested } | Select-Object -First 1
    if ([string]::IsNullOrWhiteSpace([string]$model)) {
      $bootstrap = Start-SovereigntyAiBootstrap $requested
      if ($bootstrap -eq "DISABLED") { throw "SOVEREIGNTY_AI_MODEL_NOT_INSTALLED" }
      if ([string]$bootstrap -like "FAILED:*") { throw ("SOVEREIGNTY_AI_LOCAL_BOOTSTRAP_FAILED:" + ([string]$bootstrap).Substring(7)) }
      throw "SOVEREIGNTY_AI_LOCAL_BOOTSTRAP_PENDING"
    }
  } else {
    $model = [string]$models[0]
  }

  return @{ endpoint=$base; model=[string]$model; installed_models=$models; model_digest=$(if ($pinned) { $PinnedDigest } else { $null }) }
}


function Get-LocalComputeProfile {
  if ($script:CompanionContext.IsLaboratory) {
    try { $live=Read-CompanionLabConsent $script:CompanionContext.DataDirectory $script:CompanionContext $script:CompanionContext.CommandBinding.device_id } catch { throw 'LOCAL_COMPUTE_DISABLED' }
    if (!$live.remote_access_enabled -or !$live.local_compute_enabled) { throw 'LOCAL_COMPUTE_DISABLED' }
    return $live.local_compute_profile
  }
  # Re-read the atomic owner config before each local inference. An outdated
  # process snapshot or remote-control permission cannot enable CPU/GPU work.
  try {
    $saved = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
    $profile = ([string]$saved.local_compute_profile).Trim()
    if ($saved.local_compute_enabled -ne $true -or @("light","balanced","performance") -notcontains $profile) {
      throw "LOCAL_COMPUTE_DISABLED"
    }
    return $profile
  } catch { throw "LOCAL_COMPUTE_DISABLED" }
}

function Get-LocalGpuConsent {
  if ($script:CompanionContext.IsLaboratory) {
    try { $live=Read-CompanionLabConsent $script:CompanionContext.DataDirectory $script:CompanionContext $script:CompanionContext.CommandBinding.device_id } catch { throw 'LOCAL_COMPUTE_DISABLED' }
    if (!$live.remote_access_enabled -or !$live.local_compute_enabled) { throw 'LOCAL_COMPUTE_DISABLED' }
    return $live.local_compute_gpu_enabled
  }
  try {
    $saved = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
    return ($saved.local_compute_enabled -eq $true -and $saved.local_compute_gpu_enabled -eq $true)
  } catch { return $false }
}

function Invoke-OllamaWithCooperativeCancel([string]$uri,[string]$json,[int]$timeoutSec,[string]$profile,[bool]$gpuConsent,[long]$deadlineMs,[bool]$strictLocal=$false,[string]$commandId="",[bool]$guardLightCpu=$false) {
  # Native PowerShell Invoke-RestMethod is blocking. Use cancellable local
  # HttpClient I/O and re-check the owner's config while Ollama generates.
  # Cancellation is requested at the HTTP transport, not falsely asserted
  # as proof that the model has stopped processing.
  $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $maxMs = [long]([Math]::Max(1,[Math]::Min(80,$timeoutSec)) * 1000)
  $endMs = if ($deadlineMs -gt 0) { [Math]::Min($deadlineMs,$nowMs+$maxMs) } else { $nowMs+$maxMs }
  if ($endMs -le $nowMs) { throw "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED" }
  if ($strictLocal) {
    if ($uri -cne "http://127.0.0.1:11434/api/chat") { throw "SOVEREIGNTY_AI_LOCAL_ONLY_ENDPOINT_INVALID" }
    $handler = New-Object System.Net.Http.HttpClientHandler
    $handler.AllowAutoRedirect = $false
    $handler.UseProxy = $false
    $client = [System.Net.Http.HttpClient]::new($handler)
  } else { $client = New-Object System.Net.Http.HttpClient }
  $cts = New-Object System.Threading.CancellationTokenSource
  $content = [System.Net.Http.StringContent]::new($json,[Text.Encoding]::UTF8,"application/json")
  try {
    # The owner's consent can change between initial admission and POST.
    $liveProfile = $null
    try { $liveProfile = Get-LocalComputeProfile } catch {}
    if ($liveProfile -ne $profile -or (Get-LocalGpuConsent) -ne $gpuConsent) {
      $cts.Cancel()
      throw "SOVEREIGNTY_AI_LOCAL_CONSENT_REVOKED"
    }
    if ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge $endMs) {
      $cts.Cancel()
      throw "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED"
    }
    if ($strictLocal) { Assert-OllamaCloudDisabled }
    if ($commandId) {
      try { Assert-ActiveRemoteCommand $commandId }
      catch {
          $cts.Cancel()
          if ($_.Exception.Message -eq "COMPUTER_CONTROL_CHECK_UNAVAILABLE") { throw "SOVEREIGNTY_AI_OWNER_AUTHORITY_CHECK_UNAVAILABLE" }
          throw "SOVEREIGNTY_AI_OWNER_AUTHORITY_REVOKED"
        }
    }
    if ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge $endMs) { throw "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED" }
    $cpuBaseline = $null
    $nextCpuCheck = 0L
    if ($guardLightCpu) {
      # Only a strict MAX2 command with a live authority check may use v3.
      $pinnedMax2 = $strictLocal -and -not [string]::IsNullOrWhiteSpace($commandId)
      if ($profile -cnotin @("light","balanced","performance") -or ($profile -cne "light" -and -not $pinnedMax2)) {
        throw "LOCAL_COMPUTE_REQUIRED_LIGHT_PROFILE_UNAVAILABLE"
      }
      $cpuBaseline = Read-Max2CpuCounters
      Start-Sleep -Milliseconds 300
      $current = Read-Max2CpuCounters
      Assert-Max2LightCpuSample $cpuBaseline $current $pinnedMax2
      $cpuBaseline = $current
      # The extra sampling interval must not extend previously observed
      # owner authority or cloud-disable evidence across the POST boundary.
      if ($strictLocal) { Assert-OllamaCloudDisabled }
      if ($commandId) {
        try { Assert-ActiveRemoteCommand $commandId }
        catch {
          $cts.Cancel()
          if ($_.Exception.Message -eq "COMPUTER_CONTROL_CHECK_UNAVAILABLE") { throw "SOVEREIGNTY_AI_OWNER_AUTHORITY_CHECK_UNAVAILABLE" }
          throw "SOVEREIGNTY_AI_OWNER_AUTHORITY_REVOKED"
        }
      }
      # Recheck after the preflight sample; do not send after consent or expiry.
      if ((Get-LocalComputeProfile) -ne $profile -or (Get-LocalGpuConsent) -ne $gpuConsent) {
        throw "SOVEREIGNTY_AI_LOCAL_CONSENT_REVOKED"
      }
      if ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge $endMs) {
        throw "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED"
      }
      $nextCpuCheck = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + 300
    }
    $nextAuthorityCheck = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + 2000
    $pending = $client.PostAsync($uri,$content,$cts.Token)
    while (-not $pending.IsCompleted) {
      $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
      if ($nowMs -ge $endMs) {
        $cts.Cancel()
        throw "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED"
      }
      $liveProfile = $null
      try { $liveProfile = Get-LocalComputeProfile } catch {}
      if ($liveProfile -ne $profile -or (Get-LocalGpuConsent) -ne $gpuConsent) {
        $cts.Cancel()
        throw "SOVEREIGNTY_AI_LOCAL_CONSENT_REVOKED"
      }
      if ($commandId -and $nowMs -ge $nextAuthorityCheck) {
        try { Assert-ActiveRemoteCommand $commandId }
        catch {
          $cts.Cancel()
          if ($_.Exception.Message -eq "COMPUTER_CONTROL_CHECK_UNAVAILABLE") { throw "SOVEREIGNTY_AI_OWNER_AUTHORITY_CHECK_UNAVAILABLE" }
          throw "SOVEREIGNTY_AI_OWNER_AUTHORITY_REVOKED"
        }
        $nextAuthorityCheck = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + 2000
      }
      if ($guardLightCpu -and $nowMs -ge $nextCpuCheck) {
        try {
          $current = Read-Max2CpuCounters
          Assert-Max2LightCpuSample $cpuBaseline $current $pinnedMax2
          $cpuBaseline = $current
        } catch { $cts.Cancel(); throw }
        $nextCpuCheck = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + 300
      }
      Start-Sleep -Milliseconds 300
    }
    $httpResponse = $pending.GetAwaiter().GetResult()
    try {
      if (-not $httpResponse.IsSuccessStatusCode) { throw "SOVEREIGNTY_AI_LOCAL_HTTP_FAILED" }
      $responseText = $httpResponse.Content.ReadAsStringAsync().GetAwaiter().GetResult()
      if ($commandId) {
        try { Assert-ActiveRemoteCommand $commandId }
        catch {
          $cts.Cancel()
          if ($_.Exception.Message -eq "COMPUTER_CONTROL_CHECK_UNAVAILABLE") { throw "SOVEREIGNTY_AI_OWNER_AUTHORITY_CHECK_UNAVAILABLE" }
          throw "SOVEREIGNTY_AI_OWNER_AUTHORITY_REVOKED"
        }
      }
      # The network task may finish between two 300ms polls. A completed
      # HTTP request must not bypass the same owner and deadline checks.
      if ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge $endMs) {
        $cts.Cancel()
        throw "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED"
      }
      $liveProfile = $null
      try { $liveProfile = Get-LocalComputeProfile } catch {}
      if ($liveProfile -ne $profile -or (Get-LocalGpuConsent) -ne $gpuConsent) {
        $cts.Cancel()
        throw "SOVEREIGNTY_AI_LOCAL_CONSENT_REVOKED"
      }
      if ($guardLightCpu) {
        # Reject an unmeasurable or overloaded final interval. This does not
        # prove that Ollama stopped when HTTP cancellation was requested.
        try { Assert-Max2LightCpuSample $cpuBaseline (Read-Max2CpuCounters) $pinnedMax2 }
        catch { $cts.Cancel(); throw }
      }
      return ConvertFrom-Json -InputObject $responseText
    } finally { $httpResponse.Dispose() }
  } finally {
    $cts.Dispose()
    $content.Dispose()
    $client.Dispose()
  }
}

function Read-Max2CpuCounters {
  try {
    $sample = [MelNative]::ReadMax2CpuCounters()
    if ($null -eq $sample -or $sample.Count -ne 3) { throw "CPU_SAMPLE_INVALID" }
    return ,$sample
  } catch { throw "SOVEREIGNTY_AI_LOCAL_CPU_SAMPLE_UNAVAILABLE" }
}

function Assert-Max2LightCpuSample($previous,$current,[bool]$pinnedMax2=$false) {
  if ($null -eq $previous -or $null -eq $current -or $previous.Count -ne 3 -or $current.Count -ne 3) {
    throw "SOVEREIGNTY_AI_LOCAL_CPU_SAMPLE_UNAVAILABLE"
  }
  $idle = [long]$current[0] - [long]$previous[0]
  $kernel = [long]$current[1] - [long]$previous[1]
  $user = [long]$current[2] - [long]$previous[2]
  $total = $kernel + $user
  if ($idle -lt 0 -or $kernel -lt 0 -or $user -lt 0 -or $total -le 0 -or $idle -gt $total) {
    throw "SOVEREIGNTY_AI_LOCAL_CPU_SAMPLE_UNAVAILABLE"
  }
  # Kernel ticks include idle. The total load guard is independent of
  # the selected thread budget. Other callers keep their original ceiling.
  $load = 100.0 * ($total - $idle) / $total
  if (($pinnedMax2 -and $load -ge 80.0) -or (-not $pinnedMax2 -and $load -ge 70.0)) {
    throw "SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED"
  }
}

function Assert-SovereigntyAiPreflight([string]$operation,$payload,[string]$profile) {
  # An expired queued request must not bootstrap or download a local model.
  # Older direct owner commands without deadlines retain their existing
  # behavior, while server-originated jobs always carry a bounded deadline.
  if ($operation -ne "invoke") { return }
  # Pin the owner's exact profile. Broader profiles require the MAX2
  # local-only model digest and cannot be requested by generic chat.
  if ($null -ne $payload -and $payload.PSObject.Properties.Name -contains "required_compute_profile") {
    if ($payload.required_compute_profile -isnot [string] -or $payload.required_compute_profile -cne $profile -or
        $profile -cnotin @("light","balanced","performance") -or
        ($profile -cne "light" -and ($null -eq $payload.PSObject.Properties['local_only'] -or
         $payload.local_only -isnot [bool] -or -not $payload.local_only -or
         $null -eq $payload.PSObject.Properties['model_digest'] -or $payload.model_digest -isnot [string] -or
         $payload.model_digest -cnotmatch '^[a-f0-9]{64}$'))) {
      throw "LOCAL_COMPUTE_REQUIRED_LIGHT_PROFILE_UNAVAILABLE"
    }
  } elseif ($profile -cne "light" -and $null -ne $payload -and $null -ne $payload.PSObject.Properties['model_digest']) {
    throw "LOCAL_COMPUTE_REQUIRED_LIGHT_PROFILE_UNAVAILABLE"
  }
  $deadline = 0L
  try { $deadline = [long]$payload.owner_inference_deadline_ms } catch {}
  if ($deadline -gt 0 -and [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge $deadline) {
    throw "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED"
  }
  if ((Get-LocalComputeProfile) -ne $profile) { throw "LOCAL_COMPUTE_PROFILE_CHANGED" }
}

function Perform-SovereigntyAi([string]$operation,$payload,[string]$commandId="") {
  # Check owner consent and any deadline before Ollama bootstrap/install.
  $profile = Get-LocalComputeProfile
  Assert-SovereigntyAiPreflight -operation $operation -payload $payload -profile $profile
  $strictLocal = ($operation -eq "invoke" -and $null -ne $payload.PSObject.Properties['local_only'] -and $payload.local_only -is [bool] -and $payload.local_only)
  if ($strictLocal) { Assert-OllamaCloudDisabled }
  $pinnedDigest = ""
  $pinnedModel = ""
  if ($operation -eq "invoke" -and $null -ne $payload.PSObject.Properties['model_digest']) {
    if (-not $strictLocal -or $payload.model_digest -isnot [string] -or
        [string]$payload.model_digest -cnotmatch '^[a-f0-9]{64}$' -or
        $null -eq $payload.PSObject.Properties['model'] -or
        $payload.model -isnot [string] -or [string]$payload.model -cnotmatch '^[A-Za-z0-9_.:/-]{1,120}$') {
      throw "SOVEREIGNTY_AI_PINNED_MODEL_INVALID"
    }
    $pinnedDigest = [string]$payload.model_digest
    $pinnedModel = [string]$payload.model
    Assert-ActiveRemoteCommand $commandId
  }
  $state = Get-SovereigntyLocalAiState -NoBootstrap:($operation -eq "invoke") -Profile $profile -RequireLocalOnly:$strictLocal -PinnedModel $pinnedModel -PinnedDigest $pinnedDigest
  # Bootstrap is a separate operation and can take time: do not begin
  # generation after the caller's deadline or after an owner opt-out.
  Assert-SovereigntyAiPreflight -operation $operation -payload $payload -profile $profile
  switch ($operation) {
    "health" {
      return @{
        action="sovereignty.ai.health"
        backend="ollama-localhost"
        ready=$true
        model=[string]$state.model
        installed_model_count=@($state.installed_models).Count
        network_scope="localhost-only"
      }
    }
    "invoke" {
      $messages = @()
      $totalChars = 0
      foreach ($raw in @($payload.messages)) {
        $role = ([string]$raw.role).Trim().ToLowerInvariant()
        if (@("system","user","assistant") -notcontains $role) { throw "SOVEREIGNTY_AI_ROLE_INVALID" }
        $content = [string]$raw.content
        if ($content.Length -gt 12000) { throw "SOVEREIGNTY_AI_MESSAGE_TOO_LARGE" }
        $totalChars += $content.Length
        if ($totalChars -gt 32000) { throw "SOVEREIGNTY_AI_INPUT_TOO_LARGE" }
        $messages += ,@{ role=$role; content=$content }
      }
      if ($messages.Count -lt 1) { throw "SOVEREIGNTY_AI_INPUT_REQUIRED" }
      $requestedModel = ([string]$payload.model).Trim()
      if (-not [string]::IsNullOrWhiteSpace($requestedModel) -and $requestedModel -ne [string]$state.model) {
        throw "SOVEREIGNTY_AI_MODEL_NOT_ALLOWED"
      }
      $temperature = 0.0
      try { $temperature = [double]$payload.temperature } catch {}
      $temperature = [Math]::Max(0.0,[Math]::Min(2.0,$temperature))
      $maxTokens = 180
      try { $maxTokens = [int]$payload.max_tokens } catch {}
      $maxTokens = [Math]::Max(1,[Math]::Min(512,$maxTokens))
      # Ollama is an existing local inference engine. Bound its CPU threads,
      # context and idle residency; GPU % remains unverified (not a hard cap).
      $logicalCores = [Math]::Max(1,[Environment]::ProcessorCount)
      $threadFraction = switch ($profile) { "light" { 0.15 } "balanced" { 0.35 } default { 0.60 } }
      $threads = [Math]::Max(1,[Math]::Min(8,[int][Math]::Ceiling($logicalCores*$threadFraction)))
      $gpuConsent = Get-LocalGpuConsent
      # num_gpu counts offloaded model layers, not GPU utilization %. When GPU
      # consent is off, force Ollama onto CPU instead of silently auto-offloading.
      $gpuLayers = if (-not $gpuConsent) { 0 } else {
        switch ($profile) { "light" { 1 } "balanced" { 2 } default { 4 } }
      }
      $contextTokens = switch ($profile) { "light" { 1024 } "balanced" { 2048 } default { 4096 } }
      $idleRetention = switch ($profile) { "light" { "0s" } "balanced" { "20s" } default { "60s" } }
      $timeout = switch ($profile) { "light" { 35 } "balanced" { 60 } default { 80 } }
      $max2Format = @{}
      if ($null -ne $payload.PSObject.Properties['schema_mode']) {
        if ([string]$payload.schema_mode -cne 'implement-v1' -or -not $pinnedDigest -or -not $strictLocal -or $profile -cnotin @('light','balanced','performance')) { throw 'MAX2_STRUCTURED_PLAN_MODE_INVALID' }
        $keys = @('DECISION','FICHIERS','CHANGEMENTS','REUTILISATION','TESTS','RISQUES','ROLLBACK','CRITERES_DE_FIN','LIVE_CHECKS')
        $props = @{}
        foreach ($key in $keys) { $props[$key] = @{type='string'}; if ($key -notin @('DECISION','FICHIERS','LIVE_CHECKS')) { $props[$key].maxLength=48 } }
        $props.DECISION.enum=@('IMPLEMENT'); $props.LIVE_CHECKS.enum=@('')
        $max2Format = @{type='object';properties=$props;required=$keys;additionalProperties=$false}
      }
      $body = @{
        model=[string]$state.model
        messages=$messages
        stream=$false
        keep_alive=$idleRetention
        options=@{ temperature=$temperature; num_predict=$maxTokens; num_thread=$threads; num_ctx=$contextTokens; num_gpu=$gpuLayers }
      }
      # MAX3 admits one bounded code replacement, not a reasoning transcript.
      # MiMo's default reasoning can exhaust num_predict before message.content.
      if ($strictLocal -and $pinnedDigest -and $pinnedModel -ceq 'mimo-v2.6:9b-q4_K_M' -and
          $null -ne $payload.PSObject.Properties['max3_job_id'] -and
          -not [string]::IsNullOrWhiteSpace([string]$payload.max3_job_id)) {
        $body.think = $false
      }
      if ($max2Format.Count -gt 0) { $body.format=$max2Format }
      $body=$body | ConvertTo-Json -Depth 10 -Compress
      # The owner may have revoked consent while we prepared the request.
      if ((Get-LocalComputeProfile) -ne $profile) { throw "LOCAL_COMPUTE_PROFILE_CHANGED" }
      if ((Get-LocalGpuConsent) -ne $gpuConsent) { throw "LOCAL_GPU_CONSENT_CHANGED" }
      $deadlineMs = 0L
      try { $deadlineMs = [long]$payload.owner_inference_deadline_ms } catch {}
      try {
        $response = Invoke-OllamaWithCooperativeCancel -uri ($state.endpoint + "/api/chat") -json $body -timeoutSec $timeout -profile $profile -gpuConsent $gpuConsent -deadlineMs $deadlineMs -strictLocal $strictLocal -commandId $(if ($pinnedDigest) { $commandId } else { "" }) -guardLightCpu:($null -ne $payload.PSObject.Properties['required_compute_profile'])
      } catch {
        $code = [string]$_.Exception.Message
        if ($code -eq "SOVEREIGNTY_AI_OWNER_AUTHORITY_REVOKED" -or $code -eq "SOVEREIGNTY_AI_OWNER_AUTHORITY_CHECK_UNAVAILABLE" -or $code -eq "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED" -or $code -eq "SOVEREIGNTY_AI_LOCAL_CONSENT_REVOKED" -or $code -eq "SOVEREIGNTY_AI_LOCAL_CPU_SAMPLE_UNAVAILABLE" -or $code -eq "SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED") { throw $code }
        throw "SOVEREIGNTY_AI_LOCAL_INVOKE_FAILED"
      }
      if ($strictLocal) {
        if (($null -ne $response.PSObject.Properties['remote_host'] -and -not [string]::IsNullOrWhiteSpace([string]$response.remote_host)) -or
            ($null -ne $response.PSObject.Properties['remote_model'] -and -not [string]::IsNullOrWhiteSpace([string]$response.remote_model))) {
          throw "SOVEREIGNTY_AI_LOCAL_ONLY_REMOTE_RESULT"
        }
      }
      if ($pinnedDigest) {
        # Verify the exact installed manifest again after the bounded inference.
        # This is local engine evidence, not independent GPU or neuron proof.
        if ($null -eq $response.PSObject.Properties['model'] -or [string]$response.model -cne $pinnedModel -or
            $null -eq $response.PSObject.Properties['done'] -or $response.done -isnot [bool] -or -not $response.done -or
            $null -eq $response.PSObject.Properties['done_reason'] -or [string]$response.done_reason -cne "stop") {
          throw "SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE"
        }
        Assert-OllamaCloudDisabled
        $after = Get-SovereigntyLocalAiState -NoBootstrap -Profile $profile -RequireLocalOnly -PinnedModel $pinnedModel -PinnedDigest $pinnedDigest -AfterInference
        if ([string]$after.model_digest -cne $pinnedDigest -or (Get-LocalComputeProfile) -cne $profile -or
            (Get-LocalGpuConsent) -ne $gpuConsent) { throw "SOVEREIGNTY_AI_PINNED_MODEL_MISMATCH" }
        Assert-SovereigntyAiPreflight -operation $operation -payload $payload -profile $profile
      }
      $text = ([string]$response.message.content).Trim()
      if ([string]::IsNullOrWhiteSpace($text)) { throw "SOVEREIGNTY_AI_LOCAL_EMPTY_RESPONSE" }
      if ($text.Length -gt 32000) { $text = $text.Substring(0,32000) }
      # Metrics are observed from this completed inference, not estimates.
      $generatedTokens = 0L
      $evalDurationNs = 0L
      try { $generatedTokens = [Math]::Max(0L,[long]$response.eval_count) } catch {}
      try { $evalDurationNs = [Math]::Max(0L,[long]$response.eval_duration) } catch {}
      $tokensPerSecond = 0.0
      if ($generatedTokens -gt 0 -and $evalDurationNs -gt 0) {
        $tokensPerSecond = [Math]::Round(($generatedTokens * 1000000000.0) / $evalDurationNs,2)
      }
      # Ollama's /api/ps reports loaded-model VRAM residency. This is NOT
      # proof of GPU compute utilization and can be absent after keep_alive=0.
      $gpuVramBytes = 0L
      $gpuEvidence = "UNVERIFIED"
      try {
        $resident = if ($strictLocal) { Get-StrictLocalOllamaJson -Route "ps" } else {
          Invoke-RestMethod -Uri ($state.endpoint + "/api/ps") -Method "GET" -TimeoutSec 3 -ErrorAction Stop
        }
        foreach ($modelRow in @($resident.models)) {
          if ([string]$modelRow.name -eq [string]$state.model) {
            $candidateVram = [Math]::Max(0L,[long]$modelRow.size_vram)
            if ($candidateVram -gt 0) {
              $gpuVramBytes = $candidateVram
              $gpuEvidence = "OLLAMA_VRAM_RESIDENCY_REPORTED"
            }
            break
          }
        }
      } catch {}
      $result = @{
        action="sovereignty.ai.invoke"
        backend="ollama-localhost"
        model=[string]$state.model
        text=$text
        network_scope="localhost-only"
        ollama_cloud_disabled=$strictLocal
        inference_metrics=@{
          output_tokens=$generatedTokens
          eval_duration_ns=$evalDurationNs
          tokens_per_second=$tokensPerSecond
          gpu_vram_bytes=$gpuVramBytes
          gpu_evidence=$gpuEvidence
        }
      }
      if ($pinnedDigest) {
        Assert-ActiveRemoteCommand $commandId
        Assert-SovereigntyAiPreflight -operation $operation -payload $payload -profile $profile
        if ((Get-LocalGpuConsent) -ne $gpuConsent) { throw "LOCAL_GPU_CONSENT_CHANGED" }
        $result.model_digest = $pinnedDigest
      }
      return $result
    }
    default { throw "SOVEREIGNTY_AI_OPERATION_NOT_SUPPORTED" }
  }
}


function PcControl-LimitText([string]$text,[int]$max=65536) {
  if ($null -eq $text) { return "" }
  if ($text.Length -le $max) { return $text }
  return $text.Substring(0,$max) + "\n...[TRUNCATED]"
}

function PcControl-ResolveLocalPath([string]$path) {
  if ([string]::IsNullOrWhiteSpace($path)) { throw "PC_PATH_REQUIRED" }
  $full = [IO.Path]::GetFullPath($path)
  if ($full.StartsWith("\\")) { throw "PC_NETWORK_PATH_NOT_ALLOWED" }
  return $full
}

function PcControl-SerialList {
  $ports = @([IO.Ports.SerialPort]::GetPortNames() | Sort-Object)
  return @{ action="serial.list"; ports=$ports; count=$ports.Count }
}

function PcControl-SerialInspect($payload) {
  $portName = ([string]$payload.port).Trim().ToUpperInvariant()
  if ($portName -notmatch '^COM\d{1,3}$') { throw "SERIAL_PORT_INVALID" }
  $available = @([IO.Ports.SerialPort]::GetPortNames())
  if ($available -notcontains $portName) { throw "SERIAL_PORT_NOT_FOUND" }
  $pnp = @(Get-CimInstance Win32_PnPEntity -ErrorAction SilentlyContinue |
    Where-Object { ([string]$_.Name) -like "*($portName)*" -or ([string]$_.Caption) -like "*($portName)*" } |
    Select-Object -First 5 Name,Caption,PNPDeviceID,Manufacturer,Status)
  $serial = @(Get-CimInstance Win32_SerialPort -ErrorAction SilentlyContinue |
    Where-Object { ([string]$_.DeviceID).ToUpperInvariant() -eq $portName } |
    Select-Object -First 5 DeviceID,Name,PNPDeviceID,Status)
  return @{ action="serial.inspect"; port=$portName; present=$true; pnp=$pnp; serial=$serial; flash_performed=$false }
}

function PcControl-SerialRead($payload) {
  $portName = ([string]$payload.port).Trim().ToUpperInvariant()
  if ($portName -notmatch '^COM\d{1,3}$') { throw "SERIAL_PORT_INVALID" }
  $available = @([IO.Ports.SerialPort]::GetPortNames())
  if ($available -notcontains $portName) { throw "SERIAL_PORT_NOT_FOUND" }

  $baud = 115200
  if ($payload.baud) { $baud = [Math]::Max(1200,[Math]::Min(2000000,[int]$payload.baud)) }
  $durationMs = 5000
  if ($payload.duration_ms) { $durationMs = [Math]::Max(250,[Math]::Min(30000,[int]$payload.duration_ms)) }

  $serial = New-Object IO.Ports.SerialPort $portName,$baud,'None',8,'One'
  $serial.ReadTimeout = 200
  $serial.WriteTimeout = 1000
  $serial.DtrEnable = $false
  $serial.RtsEnable = $false
  $builder = New-Object Text.StringBuilder
  try {
    $serial.Open()
    $deadline = [DateTime]::UtcNow.AddMilliseconds($durationMs)
    while ([DateTime]::UtcNow -lt $deadline) {
      $chunk = $serial.ReadExisting()
      if (-not [string]::IsNullOrEmpty($chunk)) {
        [void]$builder.Append($chunk)
        if ($builder.Length -ge 65536) { break }
      }
      Start-Sleep -Milliseconds 50
    }
    $captured = $builder.ToString()
    return @{ action="serial.read"; port=$portName; baud=$baud; duration_ms=$durationMs; chars=$captured.Length; text=(PcControl-LimitText $captured 65536) }
  } finally {
    try { if ($serial.IsOpen) { $serial.Close() } } catch {}
    $serial.Dispose()
  }
}


function PcControl-SerialHardReset($payload) {
  $portName = ([string]$payload.port).Trim().ToUpperInvariant()
  if ($portName -notmatch '^COM\d{1,3}$') { throw "SERIAL_PORT_INVALID" }
  $available = @([IO.Ports.SerialPort]::GetPortNames())
  if ($available -notcontains $portName) { throw "SERIAL_PORT_NOT_FOUND" }

  $baud = 115200
  $durationMs = 5000
  if ($payload.duration_ms) { $durationMs = [Math]::Max(1000,[Math]::Min(8000,[int]$payload.duration_ms)) }

  $serial = New-Object IO.Ports.SerialPort $portName,$baud,'None',8,'One'
  $serial.ReadTimeout = 200
  $serial.WriteTimeout = 1000
  # ESP32-S3 auto-reset signals are active-low: DTR controls GPIO0 and RTS controls EN.
  # Keep DTR deasserted (GPIO0 high = normal boot) and pulse RTS only.
  # No serial bytes are written; flash and NVS are untouched.
  $serial.DtrEnable = $false
  $serial.RtsEnable = $false
  $builder = New-Object Text.StringBuilder
  try {
    $serial.Open()
    try { $serial.DiscardInBuffer() } catch {}
    $serial.DtrEnable = $false
    $serial.RtsEnable = $true
    Start-Sleep -Milliseconds 120
    $serial.RtsEnable = $false
    Start-Sleep -Milliseconds 120

    $deadline = [DateTime]::UtcNow.AddMilliseconds($durationMs)
    while ([DateTime]::UtcNow -lt $deadline) {
      $chunk = $serial.ReadExisting()
      if (-not [string]::IsNullOrEmpty($chunk)) {
        [void]$builder.Append($chunk)
        if ($builder.Length -ge 65536) { break }
      }
      Start-Sleep -Milliseconds 50
    }
    $captured = $builder.ToString()
    return @{
      action="serial.hard_reset"
      port=$portName
      baud=$baud
      duration_ms=$durationMs
      reset_mode="RTS_EN_PULSE_DTR_HIGH_NORMAL_BOOT"
      flash_written=$false
      nvs_modified=$false
      chars=$captured.Length
      text=(PcControl-LimitText $captured 65536)
    }
  } finally {
    try {
      if ($serial.IsOpen) {
        $serial.DtrEnable = $false
        $serial.RtsEnable = $false
        $serial.Close()
      }
    } catch {}
    $serial.Dispose()
  }
}
function PcControl-ProcessList {
  $rows = @(Get-Process -ErrorAction SilentlyContinue | Sort-Object ProcessName | Select-Object -First 300 | ForEach-Object {
    @{ id=$_.Id; name=$_.ProcessName; cpu=[double]($_.CPU); memory=[long]($_.WorkingSet64) }
  })
  return @{ action="process.list"; processes=$rows; count=$rows.Count }
}

function PcControl-ProcessStart($payload) {
  $file = [string]$payload.file
  if ([string]::IsNullOrWhiteSpace($file)) { throw "PROCESS_FILE_REQUIRED" }
  $args = [string]$payload.arguments
  $working = [string]$payload.working_directory
  $psi = New-Object Diagnostics.ProcessStartInfo
  $psi.FileName = $file
  if (-not [string]::IsNullOrWhiteSpace($args)) { $psi.Arguments = $args }
  if (-not [string]::IsNullOrWhiteSpace($working)) { $psi.WorkingDirectory = (PcControl-ResolveLocalPath $working) }
  $psi.UseShellExecute = $true
  $p = [Diagnostics.Process]::Start($psi)
  if ($null -eq $p) { throw "PROCESS_START_FAILED" }
  return @{ action="process.start"; pid=$p.Id; file=$file }
}

function PcControl-ProcessKill($payload) {
  $pidValue = [int]$payload.pid
  if ($pidValue -le 0 -or $pidValue -eq $PID) { throw "PROCESS_ID_INVALID" }
  $p = Get-Process -Id $pidValue -ErrorAction Stop
  $name = $p.ProcessName
  Stop-Process -Id $pidValue -Force -ErrorAction Stop
  return @{ action="process.kill"; pid=$pidValue; name=$name; killed=$true }
}

function PcControl-FileList($payload) {
  $path = PcControl-ResolveLocalPath ([string]$payload.path)
  if (-not (Test-Path -LiteralPath $path -PathType Container)) { throw "DIRECTORY_NOT_FOUND" }
  $items = @(Get-ChildItem -LiteralPath $path -Force -ErrorAction Stop | Select-Object -First 500 | ForEach-Object {
    $itemLength = 0
    if (-not $_.PSIsContainer) { $itemLength = [long]$_.Length }
    @{ name=$_.Name; full_name=$_.FullName; directory=$_.PSIsContainer; length=$itemLength; modified=$_.LastWriteTimeUtc.ToString("o") }
  })
  return @{ action="file.list"; path=$path; items=$items; count=$items.Count }
}

function PcControl-FileReadText($payload) {
  $path = PcControl-ResolveLocalPath ([string]$payload.path)
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "FILE_NOT_FOUND" }
  $text = [IO.File]::ReadAllText($path,[Text.Encoding]::UTF8)
  return @{ action="file.read_text"; path=$path; text=(PcControl-LimitText $text 131072); chars=$text.Length }
}

function PcControl-FileWriteText($payload) {
  $path = PcControl-ResolveLocalPath ([string]$payload.path)
  $text = [string]$payload.text
  if ($text.Length -gt 1048576) { throw "FILE_TEXT_TOO_LARGE" }
  $parent = Split-Path -Parent $path
  if (-not [string]::IsNullOrWhiteSpace($parent)) { [IO.Directory]::CreateDirectory($parent) | Out-Null }
  $utf8 = New-Object Text.UTF8Encoding $false
  [IO.File]::WriteAllText($path,$text,$utf8)
  return @{ action="file.write_text"; path=$path; chars=$text.Length }
}

function PcControl-SystemInfo {
  $os = Get-CimInstance Win32_OperatingSystem
  $cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
  $cs = Get-CimInstance Win32_ComputerSystem
  return @{ action="system.info"; hostname=$env:COMPUTERNAME; user=$env:USERNAME; os=$os.Caption; version=$os.Version; architecture=$os.OSArchitecture; cpu=$cpu.Name; logical_processors=[int]$cs.NumberOfLogicalProcessors; memory_bytes=[long]$cs.TotalPhysicalMemory; powershell=$PSVersionTable.PSVersion.ToString() }
}

function Assert-LocalPowerShellOptIn {
  # Direct owner-requested system.exec is a separate capability from general
  # PC access. Re-read the persisted owner allowlist; never trust a startup
  # snapshot or the server's previously received heartbeat.
  try {
    if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) { throw "CONFIG_MISSING" }
    $current = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
    $allowed = @($current.allowed_apps | ForEach-Object { ([string]$_).Trim().ToLowerInvariant() })
    if ($allowed -notcontains "powershell") { throw "OPT_IN_MISSING" }
  } catch {
    throw "LOCAL_POWERSHELL_OPT_IN_REQUIRED"
  }
}

function Stop-PcControlProcessTree([Diagnostics.Process]$Process) {
  if ($null -eq $Process) { return }
  $processId = 0
  try { $processId = [int]$Process.Id } catch { return }
  if ($processId -le 0) { return }

  # .NET Framework Process.Kill() terminates only the root process. A
  # timed-out PowerShell command may have launched descendants that still
  # hold stdout/stderr handles open. Use taskkill's PID-scoped tree operation
  # so only this command's process tree is terminated.
  $taskkill = Join-Path $env:WINDIR 'System32\taskkill.exe'
  if (-not (Test-Path -LiteralPath $taskkill -PathType Leaf)) {
    try { if (-not $Process.HasExited) { $Process.Kill() } } catch {}
    throw 'SYSTEM_EXEC_TREE_KILL_UNAVAILABLE'
  }
  $killer = $null
  try {
    $killer = Start-Process -FilePath $taskkill -ArgumentList @('/PID',[string]$processId,'/T','/F') -PassThru -WindowStyle Hidden -ErrorAction Stop
    if (-not $killer.WaitForExit(5000)) {
      try { $killer.Kill() } catch {}
      throw 'SYSTEM_EXEC_TREE_KILL_TIMEOUT'
    }
    # taskkill can return nonzero when the root exits between the timeout
    # and cleanup. The process tree is still checked below by the caller.
  } catch {
    try { if (-not $Process.HasExited) { $Process.Kill() } } catch {}
    throw
  } finally {
    if ($killer) { try { $killer.Dispose() } catch {} }
  }
  try { [void]$Process.WaitForExit(3000) } catch {}
}

function Convert-PcControlCreationDateUtc($Value) {
  if ($null -eq $Value) { throw 'PROCESS_CREATION_DATE_MISSING' }
  if ($Value -is [DateTime]) { return $Value.ToUniversalTime() }
  $text = [string]$Value
  if ($text -match '^\d{14}\.\d{6}[+-]\d{3}$') {
    try {
      $parsedDmtf = [Management.ManagementDateTimeConverter]::ToDateTime($text)
      return $parsedDmtf.ToUniversalTime()
    } catch {
      throw 'PROCESS_CREATION_DATE_INVALID_DMTF'
    }
  }
  try {
    $parsedDate = [DateTime]::Parse($text,[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::AssumeLocal)
    return $parsedDate.ToUniversalTime()
  } catch {
    throw 'PROCESS_CREATION_DATE_INVALID'
  }
}

function Stop-PcControlProcessDescendants([int]$RootProcessId,[DateTime]$RootStartedAt,[DateTime]$RootExitedAt) {
  if ($RootProcessId -le 0 -or $RootExitedAt -lt $RootStartedAt) {
    Write-Verbose "ProcessTreeCleanup invalid root window: pid=$RootProcessId start=$RootStartedAt exit=$RootExitedAt"
    return 0
  }
  $rootStartUtc = $RootStartedAt.ToUniversalTime()
  $rootExitUtc = $RootExitedAt.ToUniversalTime()
  Write-Verbose ("ProcessTreeCleanup root pid={0} startUtc={1} exitUtc={2}" -f $RootProcessId, $rootStartUtc.ToString('o'), $rootExitUtc.ToString('o'))
  $all = @(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop)
  $frontier = @($RootProcessId)
  $descendants = New-Object System.Collections.ArrayList
  $seen = New-Object 'System.Collections.Generic.HashSet[int]'
  for ($depth = 0; $depth -lt 16 -and $frontier.Count -gt 0; $depth++) {
    $next = @()
    foreach ($parentId in $frontier) {
      foreach ($child in @($all | Where-Object { [int]$_.ParentProcessId -eq [int]$parentId })) {
        $childId = [int]$child.ProcessId
        if ($childId -le 0 -or $seen.Contains($childId)) { continue }
        try {
          $createdUtc = Convert-PcControlCreationDateUtc $child.CreationDate
        } catch {
          Write-Verbose "ProcessTreeCleanup skip unreadable CreationDate pid=$childId"
          continue
        }
        Write-Verbose ("ProcessTreeCleanup candidate pid={0} parent={1} createdUtc={2}" -f $childId, $parentId, $createdUtc.ToString('o'))
        # Parent PID reuse is possible after the command exits. Only include
        # processes created inside this command's exact lifetime.
        if ($createdUtc -lt $rootStartUtc -or $createdUtc -gt $rootExitUtc) {
          Write-Verbose "ProcessTreeCleanup reject pid=$childId outside root lifetime"
          continue
        }
        [void]$seen.Add($childId)
        [void]$descendants.Add([pscustomobject]@{ Id=$childId; CreatedAtUtc=$createdUtc })
        $next += $childId
      }
    }
    $frontier = @($next)
  }
  # Re-check creation time immediately before killing to avoid terminating a
  # different process if Windows reused the PID after the initial snapshot.
  foreach ($entry in @($descendants)) {
    try {
      $current = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$([int]$entry.Id)" -ErrorAction Stop
      if ($null -eq $current) { continue }
      $currentCreatedUtc = Convert-PcControlCreationDateUtc $current.CreationDate
      if ($currentCreatedUtc -ne $entry.CreatedAtUtc) {
        Write-Verbose "ProcessTreeCleanup skip reused pid=$($entry.Id)"
        continue
      }
      Stop-Process -Id ([int]$entry.Id) -Force -ErrorAction SilentlyContinue
    } catch {}
  }
  Write-Verbose "ProcessTreeCleanup stopped candidates=$($descendants.Count)"
  return $descendants.Count
}

if (-not ('MelPcBoundedReader' -as [type])) {
  Add-Type -TypeDefinition $ProcessRuntime -Language CSharp -ErrorAction Stop
}

function PcControl-SystemExec($payload,[string]$commandId="") {
  $payloadValues = @{}
  if ($payload -is [System.Collections.IDictionary]) {
    foreach ($name in @('command','timeout_ms','require_success_exit','require_local_powershell_permission')) {
      if ($payload.Contains($name)) { $payloadValues[$name] = $payload[$name] }
    }
  } elseif ($null -ne $payload) {
    foreach ($name in @('command','timeout_ms','require_success_exit','require_local_powershell_permission')) {
      $property = $payload.PSObject.Properties[$name]
      if ($null -ne $property) { $payloadValues[$name] = $property.Value }
    }
  }
  $command = [string]$payloadValues['command']
  if ([string]::IsNullOrWhiteSpace($command)) { throw "SYSTEM_COMMAND_REQUIRED" }
  if ($command.Length -gt 8192) { throw "SYSTEM_COMMAND_TOO_LONG" }
  $requiresLocalPowerShellOptIn = $payloadValues['require_local_powershell_permission'] -eq $true
  $requireSuccessExit = $payloadValues['require_success_exit'] -eq $true
  if ($requiresLocalPowerShellOptIn) {
    if ([string]::IsNullOrWhiteSpace($commandId)) { throw "COMPUTER_CONTROL_COMMAND_REQUIRED" }
    Assert-LocalPowerShellOptIn
  }
  $timeoutMs = 20000
  if ($payloadValues['timeout_ms']) {
    $timeoutMs = [Math]::Max(500,[Math]::Min(600000,[int]$payloadValues['timeout_ms']))
  }
  $psi = New-Object Diagnostics.ProcessStartInfo
  $psi.FileName = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
  $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
  $psi.Arguments = "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand " + $encoded
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  if (-not [string]::IsNullOrWhiteSpace($commandId)) { Assert-ActiveRemoteCommand $commandId }
  if ($requiresLocalPowerShellOptIn) { Assert-LocalPowerShellOptIn }

  # Compile and create the kill-on-close Job Object before Process.Start().
  $job = [IntPtr]::Zero
  try { $job = [MelPcJobObject]::CreateKillOnClose() }
  catch { throw "SYSTEM_EXEC_JOB_OBJECT_CREATE_FAILED" }
  if ($job -eq [IntPtr]::Zero) { throw "SYSTEM_EXEC_JOB_OBJECT_CREATE_FAILED" }

  $p = $null
  $executionClock = [Diagnostics.Stopwatch]::StartNew()
  $authorizationClock = [Diagnostics.Stopwatch]::StartNew()
  try {
    $p = [Diagnostics.Process]::Start($psi)
    if ($null -eq $p) { throw "SYSTEM_EXEC_START_FAILED" }
    if (-not [MelPcJobObject]::Assign($job,$p.Handle)) {
      try { $p.Kill(); [void]$p.WaitForExit(3000) } catch {}
      throw "SYSTEM_EXEC_JOB_OBJECT_ASSIGNMENT_FAILED"
    }
    if ($requiresLocalPowerShellOptIn) { Assert-LocalPowerShellOptIn }
    if (-not [string]::IsNullOrWhiteSpace($commandId)) { Assert-ActiveRemoteCommand $commandId }

    $outTask = [MelPcBoundedReader]::ReadAsync($p.StandardOutput,65536)
    $errTask = [MelPcBoundedReader]::ReadAsync($p.StandardError,32768)
    $timedOut = $false
    while (-not $p.HasExited) {
      $remainingMs = $timeoutMs - $executionClock.ElapsedMilliseconds
      if ($remainingMs -le 0) { $timedOut = $true; break }
      if ($p.WaitForExit([int][Math]::Min(250,$remainingMs))) { break }
      Update-CompanionSupervision -DuringCommand -SkipNetworkHeartbeat:($remainingMs -lt 6000)
      if ($requiresLocalPowerShellOptIn) { Assert-LocalPowerShellOptIn }
      if (-not [string]::IsNullOrWhiteSpace($commandId) -and $authorizationClock.ElapsedMilliseconds -ge 1000) {
        Assert-ActiveRemoteCommand $commandId
        $authorizationClock.Restart()
      }
    }
    if ($timedOut) {
      [void][MelPcJobObject]::Terminate($job,1)
      if (-not $p.WaitForExit(5000)) { try { $p.Kill() } catch {} }
      throw "SYSTEM_EXEC_TIMEOUT"
    }
    $p.WaitForExit()
    [void][MelPcJobObject]::Terminate($job,0)
    [MelPcJobObject]::Close($job)
    $job = [IntPtr]::Zero
    if (-not [System.Threading.Tasks.Task]::WaitAll([System.Threading.Tasks.Task[]]@($outTask,$errTask),3000)) {
      throw "SYSTEM_EXEC_PIPE_DRAIN_TIMEOUT"
    }
    $out = $outTask.GetAwaiter().GetResult()
    $err = $errTask.GetAwaiter().GetResult()
    # Revalidate after the process and its descendants stop, before reporting success.
    if ($requiresLocalPowerShellOptIn) { Assert-LocalPowerShellOptIn }
    if (-not [string]::IsNullOrWhiteSpace($commandId)) { Assert-ActiveRemoteCommand $commandId }
    if ($requiresLocalPowerShellOptIn) { Assert-LocalPowerShellOptIn }
    if ($requireSuccessExit -and $p.ExitCode -ne 0) {
      throw "SYSTEM_EXEC_NONZERO_EXIT_CODE_$($p.ExitCode)"
    }
    return @{
      action="system.exec"
      exit_code=$p.ExitCode
      duration_ms=[long]$executionClock.ElapsedMilliseconds
      stdout=$out.Text
      stderr=$err.Text
      stdout_truncated=[bool]$out.Truncated
      stderr_truncated=[bool]$err.Truncated
      output_limited=([bool]($out.Truncated -or $err.Truncated))
    }
  } catch {
    if ($job -ne [IntPtr]::Zero) { [void][MelPcJobObject]::Terminate($job,1) }
    if ($p -and -not $p.HasExited) { try { $p.Kill(); [void]$p.WaitForExit(3000) } catch {} }
    throw
  } finally {
    $executionClock.Stop()
    if ($job -ne [IntPtr]::Zero) { [MelPcJobObject]::Close($job) }
    if ($p) { $p.Dispose() }
  }
}

function Perform-PcControl([string]$action,$payload,[string]$commandId="") {
  switch ($action) {
    "serial.list" { return PcControl-SerialList }
    "serial.read" { return PcControl-SerialRead $payload }
    "serial.inspect" { return PcControl-SerialInspect $payload }
    "serial.hard_reset" { return PcControl-SerialHardReset $payload }
    "process.list" { return PcControl-ProcessList }
    "process.start" { return PcControl-ProcessStart $payload }
    "process.kill" { return PcControl-ProcessKill $payload }
    "file.list" { return PcControl-FileList $payload }
    "file.read_text" { return PcControl-FileReadText $payload }
    "file.write_text" { return PcControl-FileWriteText $payload }
    "system.info" { return PcControl-SystemInfo }
    "system.exec" { return PcControl-SystemExec $payload $commandId }
    default { throw "PC_CONTROL_ACTION_NOT_SUPPORTED" }
  }
}

function Assert-ActiveRemoteCommand([string]$commandId) {
  # A command already claimed may be cancelled by the owner while the engine
  # is busy. Check the server before each desktop step, and fail closed if
  # the connection or authorization probe cannot be verified.
  if ($script:MelExitRequested) { throw "COMPUTER_LOCAL_STOP_ACTIVE" }
  Assert-LocalRemoteAccess
  if ([string]::IsNullOrWhiteSpace($commandId)) { throw "COMPUTER_CONTROL_COMMAND_REQUIRED" }
  try {
    $path = "/api/computer/v1/control-state?command_id=$([uri]::EscapeDataString($commandId))"
    if ($script:CompanionContext.IsLaboratory) {
      $state = Invoke-MelJson -Path $path -Method GET -TimeoutSec 5
    } else {
      $uri = "$Server$path"
      $state = Invoke-RestMethod -Uri $uri -Method GET -Headers (Headers) -TimeoutSec 5
    }
  } catch {
    throw "COMPUTER_CONTROL_CHECK_UNAVAILABLE"
  }
  if ($null -ne $state -and $null -ne $state.PSObject.Properties["code"] -and $state.code -eq "MAX2_LOCAL_COMMAND_AUTHORITY_CHECK_UNAVAILABLE") { throw "COMPUTER_CONTROL_CHECK_UNAVAILABLE" }
  if ($null -eq $state -or $state -is [array] -or
      $state.ok -isnot [bool] -or -not $state.ok -or
      $state.permitted -isnot [bool] -or -not $state.permitted) {
    throw "COMPUTER_REMOTE_COMMAND_REVOKED"
  }
}

function Assert-LocalRemoteAccess {
  if ($script:CompanionContext.IsLaboratory) {
    try { $live=Read-CompanionLabConsent $script:CompanionContext.DataDirectory $script:CompanionContext $script:CompanionContext.CommandBinding.device_id } catch { throw 'REMOTE_ACCESS_DISABLED_LOCALLY' }
    if (!$live.remote_access_enabled -or !$live.local_compute_enabled) { throw 'REMOTE_ACCESS_DISABLED_LOCALLY' }
    return
  }
  # Never rely on a process-start snapshot: the owner may revoke access at any time.
  try {
    if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) { throw "REMOTE_ACCESS_DISABLED_LOCALLY" }
    $current = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
    if ($null -eq $current -or $current -is [array] -or
        $current.remote_access_enabled -isnot [bool] -or -not $current.remote_access_enabled) { throw "REMOTE_ACCESS_DISABLED_LOCALLY" }
  } catch {
    throw "REMOTE_ACCESS_DISABLED_LOCALLY"
  }
}

function Assert-UnattendedCapturePermission {
  # Consent is the owner's persisted local switch; a per-command dialog would
  # make remote access impossible when the Windows PC is unattended.
  # This switch is false by default and can be revoked locally; owner HALT
  # is enforced by the server command claim path.
  if ($script:MelExitRequested) { throw "SCREENSHOT_LOCAL_STOP_ACTIVE" }
  Assert-LocalRemoteAccess
}

function Assert-ForegroundBrowser {
  $hwnd = [MelNative]::GetForegroundWindow()
  if ($hwnd -eq [IntPtr]::Zero) { throw "BROWSER_FOREGROUND_REQUIRED" }
  [uint32]$pidValue = 0
  [void][MelNative]::GetWindowThreadProcessId($hwnd, [ref]$pidValue)
  if ($pidValue -eq 0) { throw "BROWSER_FOREGROUND_REQUIRED" }
  try { $name = (Get-Process -Id $pidValue -ErrorAction Stop).ProcessName.ToLowerInvariant() }
  catch { throw "BROWSER_FOREGROUND_REQUIRED" }
  if (@('chrome','msedge','firefox','brave','vivaldi','opera') -notcontains $name) {
    throw "BROWSER_FOREGROUND_REQUIRED"
  }
  return $name
}

function Assert-BrowserShortcutTarget([IntPtr]$window, [string]$browser) {
  # Recheck local consent and the same exact window before injecting any keys.
  Assert-LocalRemoteAccess
  if ($script:MelExitRequested) { throw "BROWSER_SHORTCUT_LOCAL_STOP_ACTIVE" }
  if ($window -eq [IntPtr]::Zero -or [MelNative]::GetForegroundWindow() -ne $window -or
      (Assert-ForegroundBrowser) -ne $browser) { throw "BROWSER_SHORTCUT_FOCUS_CHANGED" }
}

function Assert-BrowserClickTarget([IntPtr]$window, [string]$browser, [int]$x, [int]$y) {
  Assert-LocalRemoteAccess
  if ($script:MelExitRequested) { throw "BROWSER_POINTER_LOCAL_STOP_ACTIVE" }
  if ($window -eq [IntPtr]::Zero -or [MelNative]::GetForegroundWindow() -ne $window -or
      (Assert-ForegroundBrowser) -ne $browser) { throw "BROWSER_CLICK_FOCUS_CHANGED" }
  $rect = New-Object MelNative+RECT
  if (-not [MelNative]::GetWindowRect($window, [ref]$rect)) { throw "BROWSER_CLICK_BOUNDS_REQUIRED" }
  # Avoid injecting mouse input onto the native non-client frame/borders.
  # Browser-specific toolbar controls can still occupy client pixels.
  $client = New-Object MelNative+RECT
  $origin = New-Object MelNative+POINT
  if (-not [MelNative]::GetClientRect($window, [ref]$client) -or
      $client.Right -le $client.Left -or $client.Bottom -le $client.Top -or
      -not [MelNative]::ClientToScreen($window, [ref]$origin)) {
    throw "BROWSER_CLICK_CLIENT_BOUNDS_REQUIRED"
  }
  $virtual = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $left = [Math]::Max([Math]::Max($rect.Left, $virtual.Left), [long]$origin.X)
  $top = [Math]::Max([Math]::Max($rect.Top, $virtual.Top), [long]$origin.Y)
  $right = [Math]::Min([Math]::Min($rect.Right, $virtual.Right), ([long]$origin.X + [long]$client.Right))
  $bottom = [Math]::Min([Math]::Min($rect.Bottom, $virtual.Bottom), ([long]$origin.Y + [long]$client.Bottom))
  if ($right -le $left -or $bottom -le $top) { throw "BROWSER_CLICK_BOUNDS_REQUIRED" }
  if ($x -lt $left -or $x -ge $right -or $y -lt $top -or $y -ge $bottom) {
    throw "BROWSER_CLICK_OUTSIDE_WINDOW"
  }
  # An unrelated always-on-top window can cover browser pixels without changing
  # foreground focus. Ensure the actual hit-tested point belongs to this browser.
  $hitPoint = New-Object MelNative+POINT
  $hitPoint.X = $x
  $hitPoint.Y = $y
  $hit = [MelNative]::WindowFromPoint($hitPoint)
  if ($hit -eq [IntPtr]::Zero -or [MelNative]::GetAncestor($hit, 2) -ne $window) {
    throw "BROWSER_POINTER_OCCLUDED"
  }
}

function Type-BrowserText([string]$text, [IntPtr]$window, [string]$browser) {
  if ([string]::IsNullOrEmpty($text) -or $text.Length -gt 4096) { throw "BROWSER_TYPE_TEXT_INVALID" }
  if ($script:MelExitRequested) { throw "BROWSER_TYPE_LOCAL_STOP_ACTIVE" }
  Assert-BrowserShortcutTarget $window $browser
  # Snapshot all clipboard formats locally; never send clipboard contents to MEL.
  try { $priorClipboard = [System.Windows.Forms.Clipboard]::GetDataObject() }
  catch { throw "BROWSER_TYPE_CLIPBOARD_UNAVAILABLE" }
  $changed = $false
  [uint32]$writtenSequence = 0
  try {
    [System.Windows.Forms.Clipboard]::SetText($text)
    $changed = $true
    $writtenSequence = [MelNative]::GetClipboardSequenceNumber()
    # Clipboard operations may take long enough for the foreground window to change.
    if ($script:MelExitRequested) { throw "BROWSER_TYPE_LOCAL_STOP_ACTIVE" }
    Assert-BrowserShortcutTarget $window $browser
    [System.Windows.Forms.SendKeys]::SendWait("^v")
  } finally {
    if ($changed) {
      try {
        # Do not overwrite clipboard content that another app or the owner changed
        # while MEL was pasting. Sequence and text must still match MEL's write.
        if ($writtenSequence -ne 0 -and
            [MelNative]::GetClipboardSequenceNumber() -eq $writtenSequence -and
            [System.Windows.Forms.Clipboard]::ContainsText() -and
            [System.Windows.Forms.Clipboard]::GetText() -ceq $text) {
          if ($null -ne $priorClipboard) {
            [System.Windows.Forms.Clipboard]::SetDataObject($priorClipboard, $true)
          } else {
            [System.Windows.Forms.Clipboard]::Clear()
          }
        }
      } catch { throw "BROWSER_TYPE_CLIPBOARD_RESTORE_FAILED" }
    }
  }
}

# Lecture de la fenêtre active via UI Automation : boutons, champs, menus,
# liens… avec leur centre en coordonnées écran. Permet à MEL de cliquer au bon
# endroit sans deviner des coordonnées sur une image. Budget borné (temps et
# nombre d'éléments) ; la valeur des champs est tronquée à 200 caractères.
# Some providers retain closed menu items with IsOffscreen=false.
# Require positive UIA hit-test evidence for transient menu controls only.
function Test-UiMenuVisible($element,$rect) {
  try {
    $point=[System.Windows.Point]::new(($rect.X+$rect.Width/2),($rect.Y+$rect.Height/2))
    $hit=[System.Windows.Automation.AutomationElement]::FromPoint($point)
    $walker=[System.Windows.Automation.TreeWalker]::RawViewWalker
    for ($depth=0; $null -ne $hit -and $depth -lt 24; $depth++) {
      if ($hit.Equals($element)) { return $true }
      $hit=$walker.GetParent($hit)
    }
  } catch {}
  return $false
}

# UIA Name, Value and AutomationId are untrusted plaintext, even on Text controls.
function Protect-ObservationText([string]$Text) {
  $safe = [regex]::Replace($Text, '(?i)\b(?:cfut|cfat|ghp|gho|ghu|ghs|ghr|github_pat|sk_live|sk_test|sk-proj)[_-][A-Za-z0-9_-]{8,}', '[REDACTED]')
  $safe = [regex]::Replace($safe, '(?i)\bBearer[ \t]+[A-Za-z0-9._~+/=-]{8,}', 'Bearer [REDACTED]')
  $safe = [regex]::Replace($safe, '\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b', '[REDACTED]')
  $safe = [regex]::Replace($safe, '-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*', '[REDACTED]')
  $safe = [regex]::Replace($safe, '(?i)((?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|client[_ -]?secret|password)\s*[:=]\s*["'']?)[^\s"''<>;,]{8,}', '$1[REDACTED]')
  return $safe
}

function Test-SensitiveObservationText([string]$Text) {
  return ((Protect-ObservationText $Text) -cne $Text -or
    $Text -match '(?i)\b(?:API Tokens?\s*\|\s*Cloudflare|Actions secrets(?=\s*[·-])|Your API Token|API token was successfully created|dash\.cloudflare\.com/profile/api-tokens|github\.com/[^/\s]+/[^/\s]+/settings/secrets)\b')
}

function Assert-ObservationCapturePrivacy {
  # Inspect immediately before capture and again before upload. This is a
  # conservative guard for recognized surfaces, not OCR or universal DLP.
  $snapshot = Get-UiSnapshot
  if ($snapshot.sensitive_content_detected -eq $true) {
    throw 'COMPANION_SCREENSHOT_SENSITIVE_CONTENT'
  }
}

function Get-UiSnapshot([IntPtr]$hwnd = [IntPtr]::Zero, [int]$maxElements = 150, [int]$budgetMs = 4000, [string]$elementName = "", [int]$pageOffset = -1, [string]$pageWindow = "") {
  Initialize-UiAutomation
  $trackForeground = $hwnd -eq [IntPtr]::Zero
  if ($trackForeground) { $hwnd = [MelNative]::GetForegroundWindow() }
  if ($hwnd -eq [IntPtr]::Zero) { throw "UI_SNAPSHOT_NO_FOREGROUND_WINDOW" }
  if ($pageOffset -gt 0 -and $pageWindow -cne $hwnd.ToInt64().ToString()) {
    throw "UI_SNAPSHOT_PAGE_WINDOW_CHANGED"
  }
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  if ($null -eq $root) { throw "UI_SNAPSHOT_WINDOW_UNREADABLE" }
  $inputContext = if ($trackForeground -and -not $elementName -and $pageOffset -lt 0) { Get-SignedInputContext $hwnd } else { "" }
  $clock = [System.Diagnostics.Stopwatch]::StartNew()
  $useful = @('Button','Edit','MenuItem','Hyperlink','ListItem','TabItem','CheckBox','RadioButton','ComboBox','TreeItem','Document','SplitButton','Slider','Spinner','DataItem','Text','HeaderItem','Menu','MenuBar','ToolBar')
  $items = New-Object System.Collections.Generic.List[object]
  $sensitiveContentDetected = $false
  $condition = [System.Windows.Automation.PropertyCondition]::new(
    [System.Windows.Automation.AutomationElement]::IsOffscreenProperty, $false)
  if ($elementName) {
    $nameCondition = [System.Windows.Automation.PropertyCondition]::new(
      [System.Windows.Automation.AutomationElement]::NameProperty, $elementName)
    $condition = [System.Windows.Automation.AndCondition]::new($condition, $nameCondition)
  }
  $descendants = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
  # The focused editor may be exposed by UIA independently of the window's
  # descendant tree (e.g. modern, cross-process Windows app hosts).
  $focused = $null
  $prioritizeFocused = $false
  if (-not $elementName -and $pageOffset -lt 0) {
    try {
      $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
      if ($null -ne $focused) {
        $focusedControl = $focused.Current
        $focusedType = [string]$focusedControl.ControlType.ProgrammaticName
        if ($focusedControl.ProcessId -eq $root.Current.ProcessId -and
            $focusedType -in @('ControlType.Edit','ControlType.Document')) {
          $prioritizeFocused = $true
        }
      }
    } catch {}
  }
  $truncated = $false
  $virtual=[System.Windows.Forms.SystemInformation]::VirtualScreen
  $firstIndex = if ($pageOffset -ge 0) { $pageOffset } elseif ($prioritizeFocused) { -1 } else { 0 }
  for ($index = $firstIndex; $index -lt $descendants.Count; $index++) {
    if ($items.Count -ge $maxElements -or $clock.ElapsedMilliseconds -ge $budgetMs) {
      $truncated = $true
      break
    }
    $el = if ($index -eq -1) { $focused } else { $descendants[$index] }
    if ($index -ge 0 -and $prioritizeFocused -and $el.Equals($focused)) { continue }
    try {
      $cur = $el.Current
      $type = ([string]$cur.ControlType.ProgrammaticName) -replace '^ControlType\.', ''
      $rect = $cur.BoundingRectangle
      $rawName = [string]$cur.Name
      $rawId = [string]$cur.AutomationId
      if ($cur.IsPassword -or (Test-SensitiveObservationText $rawName) -or (Test-SensitiveObservationText $rawId)) { $sensitiveContentDetected = $true }
      $name = Protect-ObservationText $rawName
      $safeId = Protect-ObservationText $rawId
      if ($name.Length -gt 120) { $name = $name.Substring(0, 120) }
      $visible = (-not $cur.IsOffscreen) -and (-not $rect.IsEmpty) -and $rect.Width -gt 1 -and $rect.Height -gt 1 -and
        $rect.Right -gt $virtual.Left -and $rect.Bottom -gt $virtual.Top -and
        $rect.Left -lt $virtual.Right -and $rect.Top -lt $virtual.Bottom
      if ($visible -and $type -in @('Menu','MenuItem')) {
        $visible=Test-UiMenuVisible $el $rect
      }
      $relevant = ($useful -contains $type) -and ($name.Length -gt 0 -or $type -in @('Edit','Document','ComboBox'))
      if ($visible -and $relevant -and -not ($type -eq 'Text' -and $name.Length -lt 2)) {
        $value = ''
        $valueTruncated = $false
        if (-not $cur.IsPassword -and $type -in @('Edit','Document','ComboBox')) {
          try {
            $pattern = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
            $value = [string]$pattern.Current.Value
          } catch {}
          if ($type -in @('Document','Edit') -and -not $value) {
            try {
              $textPattern = $el.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)
              $value = [string]$textPattern.DocumentRange.GetText(501)
            } catch {}
          }
          # Normalize only an isolated embedded-object marker in an Edit
          # whose ValuePattern independently reports an empty string.
          if ($type -eq 'Edit' -and $value -ceq [string][char]0xFFFC) {
            try {
              $editValue=$el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
              if ([string]$editValue.Current.Value -ceq '') { $value='' }
            } catch {}
          }
          if (Test-SensitiveObservationText $value) { $sensitiveContentDetected = $true }
          $value = Protect-ObservationText $value
          if ($rawName -match '(?i)password|passcode|mot de passe|secret|token' -or $rawId -match '(?i)password|passcode|mot de passe|secret|token') { $value = ''; $sensitiveContentDetected = $true }
          if ($value.Length -gt 500) { $value = $value.Substring(0, 500); $valueTruncated = $true }
        }
        $items.Add([ordered]@{
          i = $items.Count + 1
          type = $type
          name = $name
          id = $safeId
          x = [int]($rect.X + $rect.Width / 2)
          y = [int]($rect.Y + $rect.Height / 2)
          w = [int]$rect.Width
          h = [int]$rect.Height
          enabled = [bool]$cur.IsEnabled
          focused = [bool]$cur.HasKeyboardFocus
          is_password = [bool]$cur.IsPassword
          value = $value
          value_truncated = $valueTruncated
        })
      }
    } catch {
      # Never retain raw UIA exception messages, which can include control text.
    }
  }
  if ($trackForeground -and [MelNative]::GetForegroundWindow() -ne $hwnd) {
    throw "UI_SNAPSHOT_FOREGROUND_CHANGED"
  }
  if ($pageOffset -lt 0 -and $items.Count -eq 0 -and (-not $elementName -or $descendants.Count -gt 0)) {
    # Window inventory remains useful when the foreground exposes no UIA controls.
    $truncated = $true
  }
  $title = ''
  $process = ''
  try {
    $title = [string]$root.Current.Name
    $process = [string](Get-Process -Id $root.Current.ProcessId -ErrorAction Stop).ProcessName
    if (Test-SensitiveObservationText $title) { $sensitiveContentDetected = $true }
    $title = Protect-ObservationText $title
  } catch {}
  $windows = @()
  try {
    $windowHandles = [MelNative]::ListTitledWindows()
    foreach ($listedWindow in ($windowHandles | Select-Object -First 15)) {
      [uint32]$listedPid = 0
      [void][MelNative]::GetWindowThreadProcessId($listedWindow,[ref]$listedPid)
      $listedProcess = Get-Process -Id $listedPid -ErrorAction SilentlyContinue
      $listedTitle = New-Object System.Text.StringBuilder 181
      if ($listedProcess -and [MelNative]::GetWindowText($listedWindow,$listedTitle,$listedTitle.Capacity) -gt 0) {
        $windowRect=New-Object MelNative+RECT
        if (Test-SensitiveObservationText $listedTitle.ToString()) { $sensitiveContentDetected = $true }
        $entry=[ordered]@{ process=[string]$listedProcess.ProcessName; title=(Protect-ObservationText $listedTitle.ToString());
          window_handle=$listedWindow.ToInt64().ToString(); foreground=($listedWindow -eq [MelNative]::GetForegroundWindow())
          minimized=[MelNative]::IsIconic($listedWindow); maximized=[MelNative]::IsZoomed($listedWindow) }
        if([MelNative]::GetWindowRect($listedWindow,[ref]$windowRect)){
          $entry.geometry=@{x=$windowRect.Left;y=$windowRect.Top;width=($windowRect.Right-$windowRect.Left);height=($windowRect.Bottom-$windowRect.Top)}
        }
        $windows += $entry
      }
    }
  } catch {}
  $pageInfo = $null
  if ($pageOffset -ge 0) {
    $nextOffset = if ($truncated -and $index -gt $pageOffset -and $index -le 10000) { $index } else { $null }
    $pageInfo = @{ offset=$pageOffset; window_handle=$hwnd.ToInt64().ToString(); next_offset=$nextOffset }
  }
  if ($sensitiveContentDetected -or -not $inputContext -or (Get-SignedInputContext $hwnd) -cne $inputContext) { $inputContext = "" }
  return [ordered]@{
    input_context = $inputContext
    window_title = $title
    process = $process
    elements = $items.ToArray()
    sensitive_content_detected = $sensitiveContentDetected
    truncated = $truncated
    elapsed_ms = [int]$clock.ElapsedMilliseconds
    element_page = $pageInfo
    open_windows_truncated = ($windowHandles.Count -gt 15)
    open_windows = @($windows)
  }
}

function Perform-Step($step, [string]$commandId, [string]$planSchema="") {
  $action = [string]$step.action
  if ($script:CompanionContext.IsLaboratory -and
      ($planSchema -cne "mel.sovereignty.local-command/v1" -or
       $action -cnotin @("sovereignty.ai.invoke","sovereignty.source_control.max3_audit"))) {
    throw "MAX3_LAB_ACTION_NOT_ALLOWED"
  }
  if ($planSchema -eq "mel.devices.pc-control.v1") {
    Assert-LocalRemoteAccess
    if (-not ($step.PSObject.Properties.Name -contains "payload")) { throw "PC_CONTROL_PAYLOAD_REQUIRED" }
    return Perform-PcControl $action $step.payload $commandId
  }
  if ($action.StartsWith("sovereignty.")) {
    if ($planSchema -ne "mel.sovereignty.local-command/v1") { throw "SOVEREIGNTY_COMMAND_SCHEMA_REQUIRED" }
    if ($action.StartsWith("sovereignty.ai.")) {
      $op = $action.Substring("sovereignty.ai.".Length)
      return Perform-SovereigntyAi $op $step.payload $commandId
    }
    if ($action.StartsWith("sovereignty.runtime.")) {
      $op = $action.Substring("sovereignty.runtime.".Length)
      return Perform-SovereigntyRuntime $op $step.payload
    }
    if ($action.StartsWith("sovereignty.source_control.")) {
      $op = $action.Substring("sovereignty.source_control.".Length)
      if ($script:CompanionContext.IsLaboratory) {
        if ($op -cne "max3_audit") { throw "MAX3_LAB_ACTION_NOT_ALLOWED" }
        return Invoke-Max3GitProcess $step.payload $commandId "" ""
      }
      return Perform-SovereigntySourceControl $op $step.payload $commandId
    }
    if ($action.StartsWith("sovereignty.ci.")) {
      $op = $action.Substring("sovereignty.ci.".Length)
      return Perform-SovereigntyCi $op $step.payload
    }
    if ($action.StartsWith("sovereignty.storage.")) {
      $op = $action.Substring("sovereignty.storage.".Length)
      return Perform-SovereigntyStorage $op $step.payload
    }
    if ($action.StartsWith("sovereignty.database.")) {
      $op = $action.Substring("sovereignty.database.".Length)
      return Perform-SovereigntyDatabase $op $step.payload
    }
    if ($action.StartsWith("sovereignty.observability.")) {
      $op = $action.Substring("sovereignty.observability.".Length)
      return Perform-SovereigntyObservability $op $step.payload
    }
    if ($action.StartsWith("sovereignty.scheduler.")) {
      $op = $action.Substring("sovereignty.scheduler.".Length)
      return Perform-SovereigntyScheduler $op $step.payload
    }
    if ($action.StartsWith("sovereignty.secrets.")) {
      $op = $action.Substring("sovereignty.secrets.".Length)
      return Perform-SovereigntySecrets $op $step.payload
    }
    throw "SOVEREIGNTY_ACTION_NOT_SUPPORTED"
  }
  # Legacy desktop actions need the same live local authorization as PC control.
  Assert-LocalRemoteAccess
  $action = [string]$step.action
  switch ($action) {
    "ui.snapshot" {
      Assert-UnattendedCapturePermission
      if ([string]$step.observation_surface -ceq "express") {
        $watch = $script:ExpressUiWatch
        $cursor = $step.event_cursor
        $waitMs = [int]$step.wait_for_ui_change_ms
        if ($watch -and $watch.Available -and $cursor -and $watch.Epoch -ceq [string]$cursor.epoch -and
            $waitMs -gt 0 -and $waitMs -le 1500) {
          $waitClock = [System.Diagnostics.Stopwatch]::StartNew()
          while ($watch.Sequence -eq [long]$cursor.sequence -and $waitClock.ElapsedMilliseconds -lt $waitMs -and
              -not $script:MelExitRequested) {
            [System.Windows.Forms.Application]::DoEvents()
            if ($watch.Sequence -ne [long]$cursor.sequence -or $script:MelExitRequested) { break }
            $remaining = $waitMs - [int]$waitClock.ElapsedMilliseconds
            if ($remaining -gt 0) { Start-Sleep -Milliseconds ([Math]::Min(15, $remaining)) }
          }
          Assert-UnattendedCapturePermission
          Assert-ActiveRemoteCommand $commandId
        }
        return (Get-ExpressUiSnapshot)
      }
      if ([string]$step.observation_surface -ceq "monitors") {
        Assert-ActiveRemoteCommand $commandId
        $clock = [System.Diagnostics.Stopwatch]::StartNew()
        $screens = [System.Windows.Forms.Screen]::AllScreens
        $monitors = @($screens | Select-Object -First 16 | ForEach-Object {
          @{
            x=$_.Bounds.X; y=$_.Bounds.Y
            width=$_.Bounds.Width; height=$_.Bounds.Height
            primary=$_.Primary
          }
        })
        return @{ action=$action; observation_surface="monitors"; monitors=$monitors;
          truncated=($screens.Count -gt 16); elapsed_ms=$clock.ElapsedMilliseconds }
      }
      $uiChange = $null
      $waitMs = [int]$step.wait_for_ui_change_ms
      if ($waitMs -gt 0 -and $waitMs -le 1500) {
        $watch = [MelNative+UiChangeWatch]::new()
        try {
          $clock = [System.Diagnostics.Stopwatch]::StartNew()
          while ($watch.Available -and -not $watch.Change -and $clock.ElapsedMilliseconds -lt $waitMs -and -not $script:MelExitRequested) {
            [System.Windows.Forms.Application]::DoEvents()
            if (-not $watch.Change) { Start-Sleep -Milliseconds 15 }
          }
          $uiChange = if ($watch.Change) { $watch.Change } elseif ($watch.Available) { "timeout" } else { "unavailable" }
        } finally { $watch.Dispose() }
        Assert-UnattendedCapturePermission
        Assert-ActiveRemoteCommand $commandId
      }
      $elementName = [string]$step.element_name
      if ($elementName.Length -gt 120) { throw "UI_SNAPSHOT_ELEMENT_NAME_INVALID" }
      $surface = [string]$step.observation_surface
      $rootWindow = [IntPtr]::Zero
      if ($surface -ceq "taskbar") {
        $rootWindow = [MelNative]::FindWindow("Shell_TrayWnd", $null)
        [uint32]$taskbarPid = 0
        if ($rootWindow -eq [IntPtr]::Zero -or [MelNative]::GetWindowThreadProcessId($rootWindow, [ref]$taskbarPid) -eq 0 -or
            (Get-Process -Id $taskbarPid -ErrorAction Stop).ProcessName -ne "explorer") {
          throw "UI_SNAPSHOT_TASKBAR_UNAVAILABLE"
        }
      }
      if ($surface -ceq "desktop") {
        $rootWindow = [MelNative]::FindDesktopIconView()
        if ($rootWindow -eq [IntPtr]::Zero) { throw "UI_SNAPSHOT_DESKTOP_UNAVAILABLE" }
      }
      if ($surface -ceq "start_menu") {
        $rootWindow = [MelNative]::GetForegroundWindow()
        [uint32]$startPid = 0
        if ($rootWindow -eq [IntPtr]::Zero -or
            [MelNative]::GetWindowThreadProcessId($rootWindow, [ref]$startPid) -eq 0 -or
            (Get-Process -Id $startPid -ErrorAction SilentlyContinue).ProcessName -ne "StartMenuExperienceHost") {
          throw "UI_SNAPSHOT_START_MENU_UNAVAILABLE"
        }
      }
      if ($surface -ceq "context_menu") {
        $menuForeground = [MelNative]::GetForegroundWindow()
        $rootWindow = [MelNative]::FindForegroundNativeMenu($menuForeground)
        if ($rootWindow -eq [IntPtr]::Zero) { throw "UI_SNAPSHOT_CONTEXT_MENU_UNAVAILABLE" }
      }
      $pageOffset = if ($null -ne $step.element_page_offset) { [int]$step.element_page_offset } else { -1 }
      if ($pageOffset -lt -1 -or $pageOffset -gt 10000 -or ($pageOffset -ge 0 -and $rootWindow -ne [IntPtr]::Zero)) {
        throw "UI_SNAPSHOT_PAGE_INVALID"
      }
      try { $snapshot = Get-UiSnapshot $rootWindow 150 4000 $elementName $pageOffset ([string]$step.element_page_window) }
      catch {
        if ($pageOffset -ge 0 -or $rootWindow -ne [IntPtr]::Zero -or $_.Exception.Message -ne 'UI_SNAPSHOT_FOREGROUND_CHANGED') { throw }
        Assert-UnattendedCapturePermission
        Assert-ActiveRemoteCommand $commandId
        $snapshot = Get-UiSnapshot ([IntPtr]::Zero) 150 4000 $elementName
      }
      if ($surface -ceq "start_menu" -and [MelNative]::GetForegroundWindow() -ne $rootWindow) {
        throw "UI_SNAPSHOT_START_MENU_CHANGED"
      }
      if ($surface -ceq "context_menu" -and [MelNative]::FindForegroundNativeMenu($menuForeground) -ne $rootWindow) {
        throw "UI_SNAPSHOT_CONTEXT_MENU_CHANGED"
      }
      if ($surface -ceq "desktop" -and [MelNative]::FindDesktopIconView() -ne $rootWindow) {
        throw "UI_SNAPSHOT_DESKTOP_CHANGED"
      }
      return @{ action=$action; observation_surface=$surface; element_name=$elementName; ui_change=$uiChange; input_context=$snapshot.input_context; window_title=$snapshot.window_title; process=$snapshot.process; elements=$snapshot.elements; sensitive_content_detected=$snapshot.sensitive_content_detected; truncated=$snapshot.truncated; elapsed_ms=$snapshot.elapsed_ms; open_windows_truncated=$snapshot.open_windows_truncated; open_windows=$snapshot.open_windows; element_page=$snapshot.element_page }
    }
    "screen.capture" {
      Assert-UnattendedCapturePermission
      $foregroundOnly = [string]$step.screenshot_scope -ceq "foreground"
      $shot = Upload-Screenshot $commandId -ForegroundOnly:$foregroundOnly
      if ([string]$shot.key -eq '' -or [string]$shot.view_url -eq '' -or
          [string]$shot.key -notlike "computer/screenshots/$ComputerId/*" -or
          $null -eq $shot.screen_bounds -or [int]$shot.screen_bounds.width -le 0 -or
          [int]$shot.screen_bounds.height -le 0) { throw "SCREENSHOT_UPLOAD_UNCONFIRMED" }
      return @{ action=$action; screenshot_scope=[string]$step.screenshot_scope; screenshot_key=$shot.key; view_url=$shot.view_url; screen_bounds=$shot.screen_bounds }
    }
    "cursor.move" {
      if (-not [MelNative]::SetCursorPos([int]$step.x, [int]$step.y)) { throw "CURSOR_MOVE_FAILED" }
      return @{ action=$action; x=[int]$step.x; y=[int]$step.y }
    }
    "pointer.click" {
      [MelNative]::mouse_event($MOUSE_LEFTDOWN,0,0,0,[UIntPtr]::Zero)
      Start-Sleep -Milliseconds 35
      [MelNative]::mouse_event($MOUSE_LEFTUP,0,0,0,[UIntPtr]::Zero)
      return @{ action=$action }
    }
    "pointer.scroll" {
      $delta = [int]$step.delta_y
      if ($delta -eq 0) { $delta = -120 }
      [MelNative]::mouse_event($MOUSE_WHEEL,0,0,$delta,[UIntPtr]::Zero)
      return @{ action=$action; delta_y=$delta }
    }
    "keyboard.press" {
      [System.Windows.Forms.SendKeys]::SendWait((Key-Token ([string]$step.key)))
      return @{ action=$action; key=[string]$step.key }
    }
    "keyboard.type" {
      Type-Text ([string]$step.text)
      return @{ action=$action; chars=([string]$step.text).Length }
    }
    "browser.toggle-fullscreen" {
      # Only explicit owner approval for the exact inspected browser window.
      [long]$expectedHandle = 0
      if (-not [long]::TryParse([string]$step.window_handle, [ref]$expectedHandle) -or $expectedHandle -le 0) {
        throw "BROWSER_FULLSCREEN_WINDOW_HANDLE_REQUIRED"
      }
      $window = [MelNative]::GetForegroundWindow()
      if ($window -eq [IntPtr]::Zero -or $window.ToInt64() -ne $expectedHandle) { throw "BROWSER_FULLSCREEN_FOCUS_CHANGED" }
      $browser = Assert-ForegroundBrowser
      Assert-BrowserShortcutTarget $window $browser
      [System.Windows.Forms.SendKeys]::SendWait("{F11}")
      return @{ action=$action; browser=$browser; window_handle=$expectedHandle; shortcut_sent=$true }
    }
    "browser.bookmark-page" {
      # Ctrl+D may bookmark the current page. Only on the approved inspected
      # browser HWND with an explicit, sensitive owner step approval.
      [long]$expectedHandle = 0
      if (-not [long]::TryParse([string]$step.window_handle, [ref]$expectedHandle) -or $expectedHandle -le 0) {
        throw "BROWSER_BOOKMARK_PAGE_WINDOW_HANDLE_REQUIRED"
      }
      $window = [MelNative]::GetForegroundWindow()
      if ($window -eq [IntPtr]::Zero -or $window.ToInt64() -ne $expectedHandle) { throw "BROWSER_BOOKMARK_PAGE_FOCUS_CHANGED" }
      $browser = Assert-ForegroundBrowser
      Assert-BrowserShortcutTarget $window $browser
      [System.Windows.Forms.SendKeys]::SendWait("^d")
      # Acknowledges only the shortcut sent, never a verified bookmark.
      return @{ action=$action; browser=$browser; window_handle=$expectedHandle; shortcut_sent=$true }
    }
    "browser.reopen-tab" {
      # Ctrl+Shift+T may restore the last closed tab or browser window,
      # including previous session content. Only explicit owner approval.
      [long]$expectedHandle = 0
      if (-not [long]::TryParse([string]$step.window_handle, [ref]$expectedHandle) -or $expectedHandle -le 0) {
        throw "BROWSER_REOPEN_TAB_WINDOW_HANDLE_REQUIRED"
      }
      $window = [MelNative]::GetForegroundWindow()
      if ($window -eq [IntPtr]::Zero -or $window.ToInt64() -ne $expectedHandle) { throw "BROWSER_REOPEN_TAB_FOCUS_CHANGED" }
      $browser = Assert-ForegroundBrowser
      Assert-BrowserShortcutTarget $window $browser
      [System.Windows.Forms.SendKeys]::SendWait("^+t")
      # The browser controls which tab/window is actually restored.
      return @{ action=$action; browser=$browser; window_handle=$expectedHandle; shortcut_sent=$true }
    }
    "browser.focus-address" {
      # This only selects the address bar. It never reads, types or opens a URL.
      [long]$expectedHandle = 0
      if (-not [long]::TryParse([string]$step.window_handle, [ref]$expectedHandle) -or $expectedHandle -le 0) {
        throw "BROWSER_FOCUS_ADDRESS_WINDOW_HANDLE_REQUIRED"
      }
      $window = [MelNative]::GetForegroundWindow()
      if ($window -eq [IntPtr]::Zero -or $window.ToInt64() -ne $expectedHandle) { throw "BROWSER_FOCUS_ADDRESS_FOCUS_CHANGED" }
      $browser = Assert-ForegroundBrowser
      Assert-BrowserShortcutTarget $window $browser
      [System.Windows.Forms.SendKeys]::SendWait("^l")
      return @{ action=$action; browser=$browser; window_handle=$expectedHandle; shortcut_sent=$true }
    }
    "browser.open-downloads" {
      # The browser controls which downloads page is shown; do not read files.
      [long]$expectedHandle = 0
      if (-not [long]::TryParse([string]$step.window_handle, [ref]$expectedHandle) -or $expectedHandle -le 0) {
        throw "BROWSER_PANEL_WINDOW_HANDLE_REQUIRED"
      }
      $window = [MelNative]::GetForegroundWindow()
      if ($window -eq [IntPtr]::Zero -or $window.ToInt64() -ne $expectedHandle) { throw "BROWSER_PANEL_FOCUS_CHANGED" }
      $browser = Assert-ForegroundBrowser
      Assert-BrowserShortcutTarget $window $browser
      [System.Windows.Forms.SendKeys]::SendWait("^j")
      return @{ action=$action; browser=$browser; window_handle=$expectedHandle; shortcut_sent=$true }
    }
    "browser.open-history" {
      [long]$expectedHandle = 0
      if (-not [long]::TryParse([string]$step.window_handle, [ref]$expectedHandle) -or $expectedHandle -le 0) {
        throw "BROWSER_PANEL_WINDOW_HANDLE_REQUIRED"
      }
      $window = [MelNative]::GetForegroundWindow()
      if ($window -eq [IntPtr]::Zero -or $window.ToInt64() -ne $expectedHandle) { throw "BROWSER_PANEL_FOCUS_CHANGED" }
      $browser = Assert-ForegroundBrowser
      Assert-BrowserShortcutTarget $window $browser
      [System.Windows.Forms.SendKeys]::SendWait("^h")
      return @{ action=$action; browser=$browser; window_handle=$expectedHandle; shortcut_sent=$true }
    }
    "browser.zoom-in" {
      # Ctrl+Numpad + is handled by Chromium, Firefox and Edge zoom controls.
      [long]$expectedHandle = 0
      if (-not [long]::TryParse([string]$step.window_handle, [ref]$expectedHandle) -or $expectedHandle -le 0) {
        throw "BROWSER_ZOOM_WINDOW_HANDLE_REQUIRED"
      }
      $window = [MelNative]::GetForegroundWindow()
      if ($window -eq [IntPtr]::Zero -or $window.ToInt64() -ne $expectedHandle) { throw "BROWSER_ZOOM_FOCUS_CHANGED" }
      $browser = Assert-ForegroundBrowser
      Assert-BrowserShortcutTarget $window $browser
      [System.Windows.Forms.SendKeys]::SendWait("^{ADD}")
      return @{ action=$action; browser=$browser; window_handle=$expectedHandle; shortcut_sent=$true }
    }
    "browser.zoom-out" {
      [long]$expectedHandle = 0
      if (-not [long]::TryParse([string]$step.window_handle, [ref]$expectedHandle) -or $expectedHandle -le 0) {
        throw "BROWSER_ZOOM_WINDOW_HANDLE_REQUIRED"
      }
      $window = [MelNative]::GetForegroundWindow()
      if ($window -eq [IntPtr]::Zero -or $window.ToInt64() -ne $expectedHandle) { throw "BROWSER_ZOOM_FOCUS_CHANGED" }
      $browser = Assert-ForegroundBrowser
      Assert-BrowserShortcutTarget $window $browser
      [System.Windows.Forms.SendKeys]::SendWait("^{SUBTRACT}")
      return @{ action=$action; browser=$browser; window_handle=$expectedHandle; shortcut_sent=$true }
    }
    "browser.zoom-reset" {
      [long]$expectedHandle = 0
      if (-not [long]::TryParse([string]$step.window_handle, [ref]$expectedHandle) -or $expectedHandle -le 0) {
        throw "BROWSER_ZOOM_WINDOW_HANDLE_REQUIRED"
      }
      $window = [MelNative]::GetForegroundWindow()
      if ($window -eq [IntPtr]::Zero -or $window.ToInt64() -ne $expectedHandle) { throw "BROWSER_ZOOM_FOCUS_CHANGED" }
      $browser = Assert-ForegroundBrowser
      Assert-BrowserShortcutTarget $window $browser
      [System.Windows.Forms.SendKeys]::SendWait("^0")
      return @{ action=$action; browser=$browser; window_handle=$expectedHandle; shortcut_sent=$true }
    }
    "browser.navigate" {
      $url = [string]$step.url
      $uri = $null
      if (-not [Uri]::TryCreate($url, [UriKind]::Absolute, [ref]$uri) -or $uri.Scheme -ne "https" -or $uri.UserInfo -ne "") { throw "BROWSER_NAVIGATION_URL_INVALID" }
      # The cloud policy has already checked the origin allowlist and step approval.
      # Opening a URL is distinct from running shell commands or file paths.
      Start-Process -FilePath $uri.AbsoluteUri
      return @{ action=$action; url=$uri.AbsoluteUri }
    }
    "browser.close-tab" {
      # Exact inspected browser window is required even for legacy shortcuts.
      [long]$expectedHandle = 0
      if (-not [long]::TryParse([string]$step.window_handle, [ref]$expectedHandle) -or $expectedHandle -le 0) {
        throw "BROWSER_SHORTCUT_WINDOW_HANDLE_REQUIRED"
      }
      $window = [MelNative]::GetForegroundWindow()
      if ($window -eq [IntPtr]::Zero -or $window.ToInt64() -ne $expectedHandle) { throw "BROWSER_SHORTCUT_FOCUS_CHANGED" }
      $browser = Assert-ForegroundBrowser
      Assert-BrowserShortcutTarget $window $browser
      [System.Windows.Forms.SendKeys]::SendWait("^w")
      return @{ action=$action; browser=$browser; window_handle=$expectedHandle }
    }
    "browser.new-tab" {
      # Exact inspected browser window is required even for legacy shortcuts.
      [long]$expectedHandle = 0
      if (-not [long]::TryParse([string]$step.window_handle, [ref]$expectedHandle) -or $expectedHandle -le 0) {
        throw "BROWSER_SHORTCUT_WINDOW_HANDLE_REQUIRED"
      }
      $window = [MelNative]::GetForegroundWindow()
      if ($window -eq [IntPtr]::Zero -or $window.ToInt64() -ne $expectedHandle) { throw "BROWSER_SHORTCUT_FOCUS_CHANGED" }
      $browser = Assert-ForegroundBrowser
      Assert-BrowserShortcutTarget $window $browser
      [System.Windows.Forms.SendKeys]::SendWait("^t")
      return @{ action=$action; browser=$browser; window_handle=$expectedHandle }
    }
    "browser.back" {
      # Exact inspected browser window is required even for legacy shortcuts.
      [long]$expectedHandle = 0
      if (-not [long]::TryParse([string]$step.window_handle, [ref]$expectedHandle) -or $expectedHandle -le 0) {
        throw "BROWSER_SHORTCUT_WINDOW_HANDLE_REQUIRED"
      }
      $window = [MelNative]::GetForegroundWindow()
      if ($window -eq [IntPtr]::Zero -or $window.ToInt64() -ne $expectedHandle) { throw "BROWSER_SHORTCUT_FOCUS_CHANGED" }
      $browser = Assert-ForegroundBrowser
      Assert-BrowserShortcutTarget $window $browser
      [System.Windows.Forms.SendKeys]::SendWait("%{LEFT}")
      return @{ action=$action; browser=$browser; window_handle=$expectedHandle }
    }
    "browser.forward" {
      # Exact inspected browser window is required even for legacy shortcuts.
      [long]$expectedHandle = 0
      if (-not [long]::TryParse([string]$step.window_handle, [ref]$expectedHandle) -or $expectedHandle -le 0) {
        throw "BROWSER_SHORTCUT_WINDOW_HANDLE_REQUIRED"
      }
      $window = [MelNative]::GetForegroundWindow()
      if ($window -eq [IntPtr]::Zero -or $window.ToInt64() -ne $expectedHandle) { throw "BROWSER_SHORTCUT_FOCUS_CHANGED" }
      $browser = Assert-ForegroundBrowser
      Assert-BrowserShortcutTarget $window $browser
      [System.Windows.Forms.SendKeys]::SendWait("%{RIGHT}")
      return @{ action=$action; browser=$browser; window_handle=$expectedHandle }
    }
    "browser.reload" {
      # Exact inspected browser window is required even for legacy shortcuts.
      [long]$expectedHandle = 0
      if (-not [long]::TryParse([string]$step.window_handle, [ref]$expectedHandle) -or $expectedHandle -le 0) {
        throw "BROWSER_SHORTCUT_WINDOW_HANDLE_REQUIRED"
      }
      $window = [MelNative]::GetForegroundWindow()
      if ($window -eq [IntPtr]::Zero -or $window.ToInt64() -ne $expectedHandle) { throw "BROWSER_SHORTCUT_FOCUS_CHANGED" }
      $browser = Assert-ForegroundBrowser
      Assert-BrowserShortcutTarget $window $browser
      [System.Windows.Forms.SendKeys]::SendWait("{F5}")
      return @{ action=$action; browser=$browser; window_handle=$expectedHandle }
    }
    "browser.click" {
      # Exact inspection window handle and virtual-screen coordinates required.
      [long]$expectedHandle = 0
      if (-not [long]::TryParse([string]$step.window_handle, [ref]$expectedHandle) -or $expectedHandle -le 0) {
        throw "BROWSER_CLICK_WINDOW_HANDLE_REQUIRED"
      }
      $window = [MelNative]::GetForegroundWindow()
      if ($window -eq [IntPtr]::Zero -or $window.ToInt64() -ne $expectedHandle) { throw "BROWSER_CLICK_FOCUS_CHANGED" }
      $browser = Assert-ForegroundBrowser
      $x = [int]$step.x
      $y = [int]$step.y
      Assert-BrowserClickTarget $window $browser $x $y
      if (-not [MelNative]::SetCursorPos($x, $y)) { throw "BROWSER_CLICK_CURSOR_MOVE_FAILED" }
      # The owner can switch tabs/windows during cursor movement.
      Assert-BrowserClickTarget $window $browser $x $y
      $point = New-Object MelNative+POINT
      if (-not [MelNative]::GetCursorPos([ref]$point) -or $point.X -ne $x -or $point.Y -ne $y) {
        throw "BROWSER_CLICK_CURSOR_POSITION_CHANGED"
      }
      Assert-BrowserClickTarget $window $browser $x $y
      try {
        [MelNative]::mouse_event($MOUSE_LEFTDOWN,0,0,0,[UIntPtr]::Zero)
        Start-Sleep -Milliseconds 35
      } finally {
        # Always release the button even if execution is interrupted.
        [MelNative]::mouse_event($MOUSE_LEFTUP,0,0,0,[UIntPtr]::Zero)
      }
      return @{ action=$action; browser=$browser; x=$x; y=$y; window_handle=$expectedHandle; coordinate_space="virtual-screen-pixels" }
    }
    "browser.scroll" {
      # Scroll only the currently approved and visible browser window.
      [long]$expectedHandle = 0
      if (-not [long]::TryParse([string]$step.window_handle, [ref]$expectedHandle) -or $expectedHandle -le 0) {
        throw "BROWSER_SCROLL_WINDOW_HANDLE_REQUIRED"
      }
      [int]$delta = 0
      if (-not [int]::TryParse([string]$step.delta_y, [ref]$delta) -or
          $delta -eq 0 -or [Math]::Abs([long]$delta) -gt 1440) { throw "BROWSER_SCROLL_DELTA_INVALID" }
      $window = [MelNative]::GetForegroundWindow()
      if ($window -eq [IntPtr]::Zero -or $window.ToInt64() -ne $expectedHandle) { throw "BROWSER_SCROLL_FOCUS_CHANGED" }
      $browser = Assert-ForegroundBrowser
      $x = [int]$step.x
      $y = [int]$step.y
      Assert-BrowserClickTarget $window $browser $x $y
      if (-not [MelNative]::SetCursorPos($x, $y)) { throw "BROWSER_SCROLL_CURSOR_MOVE_FAILED" }
      # The window may change during cursor movement: recheck before wheel input.
      Assert-BrowserClickTarget $window $browser $x $y
      $point = New-Object MelNative+POINT
      if (-not [MelNative]::GetCursorPos([ref]$point) -or $point.X -ne $x -or $point.Y -ne $y) {
        throw "BROWSER_SCROLL_CURSOR_POSITION_CHANGED"
      }
      Assert-BrowserClickTarget $window $browser $x $y
      [MelNative]::mouse_event($MOUSE_WHEEL,0,0,$delta,[UIntPtr]::Zero)
      return @{ action=$action; browser=$browser; x=$x; y=$y; delta_y=$delta; window_handle=$expectedHandle; coordinate_space="virtual-screen-pixels" }
    }
    "browser.type" {
      [long]$expectedHandle = 0
      if (-not [long]::TryParse([string]$step.window_handle, [ref]$expectedHandle) -or $expectedHandle -le 0) {
        throw "BROWSER_TYPE_WINDOW_HANDLE_REQUIRED"
      }
      $window = [MelNative]::GetForegroundWindow()
      if ($window -eq [IntPtr]::Zero -or $window.ToInt64() -ne $expectedHandle) { throw "BROWSER_TYPE_FOCUS_CHANGED" }
      $browser = Assert-ForegroundBrowser
      Assert-BrowserShortcutTarget $window $browser
      $text = [string]$step.text
      Type-BrowserText $text $window $browser
      return @{ action=$action; browser=$browser; chars=$text.Length; window_handle=$expectedHandle; text_exposed=$false }
    }
    "browser.press" {
      # Only navigation keys, scoped to the same foreground browser inspected by the owner.
      [long]$expectedHandle = 0
      if (-not [long]::TryParse([string]$step.window_handle, [ref]$expectedHandle) -or $expectedHandle -le 0) {
        throw "BROWSER_PRESS_WINDOW_HANDLE_REQUIRED"
      }
      $key = ([string]$step.key).Trim().ToUpperInvariant()
      if (@('ENTER','RETURN','TAB','ESC','ESCAPE','BACKSPACE','DELETE',
            'UP','DOWN','LEFT','RIGHT','HOME','END','PGUP','PGDN') -notcontains $key) {
        throw "BROWSER_PRESS_KEY_NOT_ALLOWED"
      }
      $window = [MelNative]::GetForegroundWindow()
      if ($window -eq [IntPtr]::Zero -or $window.ToInt64() -ne $expectedHandle) { throw "BROWSER_PRESS_FOCUS_CHANGED" }
      $browser = Assert-ForegroundBrowser
      if ($script:MelExitRequested) { throw "BROWSER_PRESS_LOCAL_STOP_ACTIVE" }
      Assert-BrowserShortcutTarget $window $browser
      $token = Key-Token $key
      Assert-BrowserShortcutTarget $window $browser
      [System.Windows.Forms.SendKeys]::SendWait($token)
      return @{ action=$action; browser=$browser; key=$key; window_handle=$expectedHandle }
    }
    "browser.find" {
      # Find is consented per step; only use the exact inspected foreground HWND.
      [long]$expectedHandle = 0
      if (-not [long]::TryParse([string]$step.window_handle, [ref]$expectedHandle) -or $expectedHandle -le 0) {
        throw "BROWSER_FIND_WINDOW_HANDLE_REQUIRED"
      }
      $needle = [string]$step.text
      if ([string]::IsNullOrWhiteSpace($needle) -or $needle.Length -gt 256 -or
          [regex]::IsMatch($needle, '[\x00-\x1F\x7F]')) {
        throw "BROWSER_FIND_TEXT_INVALID"
      }
      $window = [MelNative]::GetForegroundWindow()
      if ($window -eq [IntPtr]::Zero -or $window.ToInt64() -ne $expectedHandle) {
        throw "BROWSER_FIND_FOCUS_CHANGED"
      }
      $browser = Assert-ForegroundBrowser
      Assert-BrowserShortcutTarget $window $browser
      [System.Windows.Forms.SendKeys]::SendWait("^f")
      # A user may change windows while the browser opens the search bar.
      Assert-BrowserShortcutTarget $window $browser
      Type-BrowserText $needle $window $browser
      return @{ action=$action; browser=$browser; chars=$needle.Length; window_handle=$expectedHandle; query_exposed=$false }
    }
    "browser.next-tab" {
      # Per-step consent and exact inspected browser HWND, including local STOP.
      [long]$expectedHandle = 0
      if (-not [long]::TryParse([string]$step.window_handle, [ref]$expectedHandle) -or $expectedHandle -le 0) {
        throw "BROWSER_TAB_CYCLE_WINDOW_HANDLE_REQUIRED"
      }
      $window = [MelNative]::GetForegroundWindow()
      if ($window -eq [IntPtr]::Zero -or $window.ToInt64() -ne $expectedHandle) { throw "BROWSER_TAB_CYCLE_FOCUS_CHANGED" }
      $browser = Assert-ForegroundBrowser
      Assert-BrowserShortcutTarget $window $browser
      [System.Windows.Forms.SendKeys]::SendWait("^{TAB}")
      return @{ action=$action; browser=$browser; window_handle=$expectedHandle }
    }
    "browser.previous-tab" {
      [long]$expectedHandle = 0
      if (-not [long]::TryParse([string]$step.window_handle, [ref]$expectedHandle) -or $expectedHandle -le 0) {
        throw "BROWSER_TAB_CYCLE_WINDOW_HANDLE_REQUIRED"
      }
      $window = [MelNative]::GetForegroundWindow()
      if ($window -eq [IntPtr]::Zero -or $window.ToInt64() -ne $expectedHandle) { throw "BROWSER_TAB_CYCLE_FOCUS_CHANGED" }
      $browser = Assert-ForegroundBrowser
      Assert-BrowserShortcutTarget $window $browser
      [System.Windows.Forms.SendKeys]::SendWait("^+{TAB}")
      return @{ action=$action; browser=$browser; window_handle=$expectedHandle }
    }
    "browser.select-tab" {
      # Ctrl+1..8 select tab positions; Ctrl+9 selects the last tab.
      [long]$expectedHandle = 0
      if (-not [long]::TryParse([string]$step.window_handle, [ref]$expectedHandle) -or $expectedHandle -le 0) {
        throw "BROWSER_SELECT_TAB_WINDOW_HANDLE_REQUIRED"
      }
      [int]$tabIndex = 0
      if (-not [int]::TryParse([string]$step.tab_index, [ref]$tabIndex) -or
          $tabIndex -lt 1 -or $tabIndex -gt 9) {
        throw "BROWSER_SELECT_TAB_INDEX_INVALID"
      }
      $window = [MelNative]::GetForegroundWindow()
      if ($window -eq [IntPtr]::Zero -or $window.ToInt64() -ne $expectedHandle) { throw "BROWSER_SELECT_TAB_FOCUS_CHANGED" }
      $browser = Assert-ForegroundBrowser
      Assert-BrowserShortcutTarget $window $browser
      $shortcut = "^$tabIndex"
      [System.Windows.Forms.SendKeys]::SendWait($shortcut)
      return @{ action=$action; browser=$browser; tab_index=$tabIndex; window_handle=$expectedHandle }
    }
    "browser.find-next" {
      [long]$expectedHandle = 0
      if (-not [long]::TryParse([string]$step.window_handle, [ref]$expectedHandle) -or $expectedHandle -le 0) {
        throw "BROWSER_FIND_CYCLE_WINDOW_HANDLE_REQUIRED"
      }
      $window = [MelNative]::GetForegroundWindow()
      if ($window -eq [IntPtr]::Zero -or $window.ToInt64() -ne $expectedHandle) { throw "BROWSER_FIND_CYCLE_FOCUS_CHANGED" }
      $browser = Assert-ForegroundBrowser
      Assert-BrowserShortcutTarget $window $browser
      [System.Windows.Forms.SendKeys]::SendWait("{F3}")
      return @{ action=$action; browser=$browser; window_handle=$expectedHandle }
    }
    "browser.find-previous" {
      [long]$expectedHandle = 0
      if (-not [long]::TryParse([string]$step.window_handle, [ref]$expectedHandle) -or $expectedHandle -le 0) {
        throw "BROWSER_FIND_CYCLE_WINDOW_HANDLE_REQUIRED"
      }
      $window = [MelNative]::GetForegroundWindow()
      if ($window -eq [IntPtr]::Zero -or $window.ToInt64() -ne $expectedHandle) { throw "BROWSER_FIND_CYCLE_FOCUS_CHANGED" }
      $browser = Assert-ForegroundBrowser
      Assert-BrowserShortcutTarget $window $browser
      [System.Windows.Forms.SendKeys]::SendWait("+{F3}")
      return @{ action=$action; browser=$browser; window_handle=$expectedHandle }
    }
    "browser.capture" {
      # Capture only the owner-inspected browser HWND, never whichever browser
      # happened to become foreground after remote approval.
      [long]$expectedHandle = 0
      if (-not [long]::TryParse([string]$step.window_handle, [ref]$expectedHandle) -or $expectedHandle -le 0) {
        throw "BROWSER_CAPTURE_WINDOW_HANDLE_REQUIRED"
      }
      $window = [MelNative]::GetForegroundWindow()
      if ($window -eq [IntPtr]::Zero -or $window.ToInt64() -ne $expectedHandle) { throw "BROWSER_CAPTURE_FOCUS_CHANGED" }
      $browser = Assert-ForegroundBrowser
      Assert-UnattendedCapturePermission
      # Local consent dialogs and owner interaction can change foreground focus.
      # Recheck the same HWND and STOP before reading pixels or uploading them.
      Assert-BrowserShortcutTarget $window $browser
      $rect = New-Object MelNative+RECT
      if ($window -eq [IntPtr]::Zero -or -not [MelNative]::GetWindowRect($window, [ref]$rect)) { throw "BROWSER_CAPTURE_WINDOW_REQUIRED" }
      $virtual = [System.Windows.Forms.SystemInformation]::VirtualScreen
      $left = [Math]::Max($rect.Left, $virtual.Left)
      $top = [Math]::Max($rect.Top, $virtual.Top)
      $right = [Math]::Min($rect.Right, $virtual.Right)
      $bottom = [Math]::Min($rect.Bottom, $virtual.Bottom)
      if ($right -le $left -or $bottom -le $top) { throw "BROWSER_CAPTURE_WINDOW_BOUNDS_INVALID" }
      if ([MelNative]::GetForegroundWindow() -ne $window -or (Assert-ForegroundBrowser) -ne $browser) { throw "BROWSER_CAPTURE_FOCUS_CHANGED" }
      $bounds = [System.Drawing.Rectangle]::new($left, $top, ($right - $left), ($bottom - $top))
      $shot = Upload-BrowserScreenshot $commandId $bounds $window $browser
      if ([string]$shot.key -eq '' -or [string]$shot.view_url -eq '' -or
          [string]$shot.key -notlike "computer/screenshots/$ComputerId/*") { throw "SCREENSHOT_UPLOAD_UNCONFIRMED" }
      return @{ action=$action; browser=$browser; window_handle=$expectedHandle; screenshot_key=$shot.key; view_url=$shot.view_url; full_desktop_capture=$false; window_only_capture=$true }
    }
    "browser.inspect" {
      $browser = Assert-ForegroundBrowser
      $title = Active-Window
      if ([string]::IsNullOrWhiteSpace($title)) { throw "BROWSER_INSPECT_WINDOW_REQUIRED" }
      if ($title.Length -gt 512) { $title = $title.Substring(0,512) }
      $windowHandle = [MelNative]::GetForegroundWindow()
      if ($windowHandle -eq [IntPtr]::Zero -or (Assert-ForegroundBrowser) -ne $browser) { throw "BROWSER_INSPECT_WINDOW_REQUIRED" }
      $rect = New-Object MelNative+RECT
      if (-not [MelNative]::GetWindowRect($windowHandle, [ref]$rect)) { throw "BROWSER_INSPECT_BOUNDS_REQUIRED" }
      $virtual = [System.Windows.Forms.SystemInformation]::VirtualScreen
      $left = [Math]::Max($rect.Left, $virtual.Left)
      $top = [Math]::Max($rect.Top, $virtual.Top)
      $right = [Math]::Min($rect.Right, $virtual.Right)
      $bottom = [Math]::Min($rect.Bottom, $virtual.Bottom)
      if ($right -le $left -or $bottom -le $top) { throw "BROWSER_INSPECT_BOUNDS_REQUIRED" }
      # Report the same native client rectangle enforced by browser.click and
      # browser.scroll; visible_bounds above remains for backward compatibility.
      $client = New-Object MelNative+RECT
      $origin = New-Object MelNative+POINT
      if (-not [MelNative]::GetClientRect($windowHandle, [ref]$client) -or
          $client.Right -le $client.Left -or $client.Bottom -le $client.Top -or
          -not [MelNative]::ClientToScreen($windowHandle, [ref]$origin)) {
        throw "BROWSER_INSPECT_CLIENT_BOUNDS_REQUIRED"
      }
      $clientLeft = [Math]::Max([Math]::Max($rect.Left, $virtual.Left), [long]$origin.X)
      $clientTop = [Math]::Max([Math]::Max($rect.Top, $virtual.Top), [long]$origin.Y)
      $clientRight = [Math]::Min([Math]::Min($rect.Right, $virtual.Right), ([long]$origin.X + [long]$client.Right))
      $clientBottom = [Math]::Min([Math]::Min($rect.Bottom, $virtual.Bottom), ([long]$origin.Y + [long]$client.Bottom))
      if ($clientRight -le $clientLeft -or $clientBottom -le $clientTop) { throw "BROWSER_INSPECT_CLIENT_BOUNDS_REQUIRED" }
      if ([MelNative]::GetForegroundWindow() -ne $windowHandle -or (Assert-ForegroundBrowser) -ne $browser) { throw "BROWSER_INSPECT_FOCUS_CHANGED" }
      return @{
        action=$action; browser=$browser; foreground_title=$title; read_only=$true
        observed_at_utc=[DateTime]::UtcNow.ToString("o"); window_handle=$windowHandle.ToInt64()
        visible_bounds=@{ left=$left; top=$top; width=($right - $left); height=($bottom - $top) }
        interaction_bounds=@{ left=$clientLeft; top=$clientTop; width=($clientRight - $clientLeft); height=($clientBottom - $clientTop) }
        coordinate_space="virtual-screen-pixels"
      }
    }
    "app.open" {
      $exe = Resolve-App ([string]$step.app)
      Start-CommandOwnedApp ([string]$step.app) $exe
      return @{ action=$action; app=[string]$step.app }
    }
    "app.close" {
      $receipt = Close-AppGracefully ([string]$step.app) ([string]$step.window_handle) $commandId
      return @{ action=$action; app=[string]$step.app; windows_requested_close=$receipt.windows_requested_close; window_handle=$receipt.window_handle; pid=$receipt.pid; verification=$receipt.verification }
    }
    "file.open" {
      $path = Resolve-AllowedPath ([string]$step.path)
      if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "FILE_NOT_FOUND" }
      Start-Process -FilePath $path
      return @{ action=$action; path=$path }
    }
    "file.close" {
      $closed = Close-ForegroundFile ([string]$step.path)
      return @{ action=$action; path=$closed.path; active_window=$closed.active_window }
    }
    "clipboard.read" {
      $v = ""
      try { $v = [string](Get-Clipboard -Raw -ErrorAction Stop) } catch {}
      if ($v.Length -gt 4096) { $v = $v.Substring(0,4096) }
      return @{ action=$action; text=$v }
    }
    "clipboard.write" {
      Set-Clipboard -Value ([string]$step.text)
      return @{ action=$action; chars=([string]$step.text).Length }
    }
    "power.off" {
      return Invoke-ShutdownCommand $action
    }
    "power.restart" {
      return Invoke-ShutdownCommand $action
    }
    default { throw "ACTION_NOT_SUPPORTED" }
  }
}

# One command is executed at a time. Keep its terminal outcome until MEL confirms it.
# DPAPI protects the local record for the signed-in Windows user.
$script:ResultJournal = Join-Path $MelDir ("result-" + ($ComputerId -replace '[^a-zA-Z0-9_.-]','_') + ".bin")
$script:SignedReceiptJournal = $script:ResultJournal + ".signed"
$script:CommandQueueState = "starting"
$script:LocalStatusRemoteHalted = $null
$script:SignedReceiptRetryAt = [DateTime]::MinValue
function Save-CommandResult($body,[string]$Journal = $script:ResultJournal) {
  if ([System.IO.File]::Exists($Journal)) { throw "COMPUTER_RESULT_PENDING_ALREADY" }
  $folder = Split-Path -Parent $Journal
  [void][System.IO.Directory]::CreateDirectory($folder)
  $json = $body | ConvertTo-Json -Depth 12 -Compress
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
  $encrypted = [System.Security.Cryptography.ProtectedData]::Protect($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)
  $temp = $Journal + "." + [Guid]::NewGuid().ToString("N") + ".tmp"
  try {
    $stream = [System.IO.FileStream]::new($temp,[System.IO.FileMode]::CreateNew,[System.IO.FileAccess]::Write,[System.IO.FileShare]::None,4096,[System.IO.FileOptions]::WriteThrough)
    try {
      $stream.Write($encrypted,0,$encrypted.Length)
      $stream.Flush($true)
    } finally { $stream.Dispose() }
    if ([System.IO.File]::Exists($Journal)) { throw "COMPUTER_RESULT_PENDING_ALREADY" }
    [System.IO.File]::Move($temp,$Journal)
  } finally {
    if ([System.IO.File]::Exists($temp)) { [System.IO.File]::Delete($temp) }
  }
}
# One exclusive file handle covers both lanes, receipt drains and claims.
# Keep the lock file permanently; deleting it would allow split ownership.
# An inaccessible or ambiguous lock path never grants admission.
function Enter-ViaExecutionCycle {
  $script:ViaExecutionCycleLastFailureCode = 'NATIVE_LOCK_UNAVAILABLE'
  $path = $script:ResultJournal + ".lane-lock"
  $lease = $null
  try {
    try {
      $attributes = [IO.File]::GetAttributes($path)
      if ($attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) {
        $script:ViaExecutionCycleLastFailureCode = 'NATIVE_LOCK_PATH_INVALID'
        return $null
      }
    } catch {
      if ($_.Exception.GetBaseException() -isnot [IO.FileNotFoundException]) {
        $script:ViaExecutionCycleLastFailureCode = 'NATIVE_LOCK_UNAVAILABLE'
        return $null
      }
    }
    $lease = [IO.FileStream]::new($path,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
    $attributes = [IO.File]::GetAttributes($path)
    if ($attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) {
      $lease.Dispose()
      $script:ViaExecutionCycleLastFailureCode = 'NATIVE_LOCK_PATH_INVALID'
      return $null
    }
    $script:ViaExecutionCycleLastFailureCode = $null
    return $lease
  } catch {
    if ($null -ne $lease) { $lease.Dispose() }
    $base = $_.Exception.GetBaseException()
    $nativeError = [int]$base.HResult -band 0xffff
    # Only Win32 sharing/lock violations prove another process currently owns
    # the exact exclusive file handle. Access, path, device and I/O errors are
    # not contention and must never be retried.
    if (($base -is [IO.IOException]) -and $nativeError -in @(32,33)) {
      $script:ViaExecutionCycleLastFailureCode = 'NATIVE_LOCK_CONTENTION'
    } else {
      $script:ViaExecutionCycleLastFailureCode = 'NATIVE_LOCK_UNAVAILABLE'
    }
    return $null
  }
}
function Enter-ViaExecutionCycleWithRetry {
  $backoffMilliseconds = @(250,500,1000,2000)
  $cycleId = [Guid]::NewGuid().ToString('N')
  $attemptIds = New-Object 'System.Collections.Generic.List[string]'
  for ($attempt = 1; $attempt -le 5; $attempt++) {
    $attemptId = [Guid]::NewGuid().ToString('N')
    [void]$attemptIds.Add($attemptId)
    $lease = Enter-ViaExecutionCycle
    if ($null -ne $lease) {
      return [pscustomobject]@{
        status='ACQUIRED'; code=$null; cycle_id=$cycleId; logical_operation_id=$cycleId
        attempts=$attempt; attempt_ids=@($attemptIds); lease=$lease
      }
    }
    if ($script:ViaExecutionCycleLastFailureCode -cne 'NATIVE_LOCK_CONTENTION') {
      return [pscustomobject]@{
        status='UNAVAILABLE'; code=($script:ViaExecutionCycleLastFailureCode)
        cycle_id=$cycleId; logical_operation_id=$cycleId; attempts=$attempt; attempt_ids=@($attemptIds); lease=$null
      }
    }
    if ($attempt -lt 5) { Start-Sleep -Milliseconds $backoffMilliseconds[$attempt-1] }
  }
  return [pscustomobject]@{
    status='CONTENTION_RETRY_EXHAUSTED'; code='MAX2_CONTENTION_RETRY_EXHAUSTED'
    cycle_id=$cycleId; logical_operation_id=$cycleId; attempts=5; attempt_ids=@($attemptIds); lease=$null
  }
}
# Pure activation proposal codec: exact agreed candidate bytes, no OS access,
# authority, network, signing or action. The caller must supply independently
# verified observations and a real local grant; hashes alone grant nothing.
function Get-ViaLocalBindingDigest([string[]]$Lines) {
  $sha=[Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::ASCII.GetBytes(($Lines -join "`n") + "`n"))).Replace('-','').ToLowerInvariant() }
  finally { $sha.Dispose() }
}
# Native observations only: no action, permission, READY or terminal proof.
# Return decimal fields in the exact LITE canonical format. Never accept
# a process name, creation time, title digest or image digest from the client.
function Get-ViaLocalObservedWindow([IntPtr]$Window,[switch]$NotepadTarget) {
  if ($Window.ToInt64() -le 0 -or -not [MelNative]::IsWindowVisible($Window) -or
      [MelNative]::GetAncestor($Window,2) -ne $Window) { throw 'VIA_LOCAL_OBSERVATION_WINDOW' }
  [uint32]$ownerPid=0
  [uint32]$thread=[MelNative]::GetWindowThreadProcessId($Window,[ref]$ownerPid)
  if ($thread -eq 0 -or $ownerPid -eq 0 -or $ownerPid -gt [int]::MaxValue -or $thread -gt [int]::MaxValue) { throw 'VIA_LOCAL_OBSERVATION_IDENTITY' }
  $process=[Diagnostics.Process]::GetProcessById([int]$ownerPid)
  try {
    $self=[Diagnostics.Process]::GetCurrentProcess()
    try { $localSession=$self.SessionId } finally { $self.Dispose() }
    $session=$process.SessionId
    $created=$process.StartTime.ToUniversalTime().ToFileTimeUtc()
    if ($session -le 0 -or $session -ne $localSession -or $created -le 0 -or $process.HasExited) { throw 'VIA_LOCAL_OBSERVATION_SESSION' }
    $inv=[Globalization.CultureInfo]::InvariantCulture
    $result=[ordered]@{
      hwnd=$Window.ToInt64().ToString($inv);pid=$ownerPid.ToString($inv);thread=$thread.ToString($inv)
      session=$session.ToString($inv);creation_filetime=$created.ToString($inv)
    }
    if ($NotepadTarget) {
      if ($process.ProcessName -ine 'notepad' -or [MelNative]::IsIconic($Window)) { throw 'VIA_LOCAL_OBSERVATION_TARGET' }
      $image=[IO.Path]::GetFullPath($process.MainModule.FileName)
      if ([IO.Path]::GetFileName($image) -ine 'notepad.exe' -or [IO.DriveInfo]::new([IO.Path]::GetPathRoot($image)).DriveType -ne [IO.DriveType]::Fixed) { throw 'VIA_LOCAL_OBSERVATION_IMAGE' }
      for ($part=$image; -not [string]::IsNullOrEmpty($part); $part=[IO.Path]::GetDirectoryName($part)) {
        if ([IO.File]::GetAttributes($part) -band [IO.FileAttributes]::ReparsePoint) { throw 'VIA_LOCAL_OBSERVATION_IMAGE_PATH' }
      }
      $stream=[IO.FileStream]::new($image,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
      $sha=[Security.Cryptography.SHA256]::Create()
      try {
        if ($stream.Length -le 0 -or $stream.Length -gt 134217728) { throw 'VIA_LOCAL_OBSERVATION_IMAGE_SIZE' }
        $result.image_sha256=[BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','').ToLowerInvariant()
      } finally { $sha.Dispose();$stream.Dispose() }
      $length=[MelNative]::GetWindowTextLength($Window)
      if ($length -le 0 -or $length -gt 4096) { throw 'VIA_LOCAL_OBSERVATION_TITLE_LENGTH' }
      $title=[Text.StringBuilder]::new($length+1)
      if ([MelNative]::GetWindowText($Window,$title,$title.Capacity) -ne $length -or [MelNative]::GetWindowTextLength($Window) -ne $length) { throw 'VIA_LOCAL_OBSERVATION_TITLE_CHANGED' }
      $titleText=$title.ToString()
      if ($titleText.Length -ne $length -or $titleText.IndexOf([char]0) -ge 0) { throw 'VIA_LOCAL_OBSERVATION_TITLE' }
      $sha=[Security.Cryptography.SHA256]::Create()
      try { $result.title_sha256=[BitConverter]::ToString($sha.ComputeHash([Text.UTF8Encoding]::new($false,$true).GetBytes($titleText))).Replace('-','').ToLowerInvariant() }
      finally { $sha.Dispose() }
      $titleAgain=[Text.StringBuilder]::new($length+1)
      if ([MelNative]::GetWindowText($Window,$titleAgain,$titleAgain.Capacity) -ne $length -or
          $titleAgain.ToString() -cne $titleText -or [MelNative]::GetWindowTextLength($Window) -ne $length -or
          $process.MainModule.FileName -ine $image -or [MelNative]::IsIconic($Window)) { throw 'VIA_LOCAL_OBSERVATION_TARGET_CHANGED' }
    }
    [uint32]$againPid=0
    if ([MelNative]::GetWindowThreadProcessId($Window,[ref]$againPid) -ne $thread -or $againPid -ne $ownerPid -or
        $process.HasExited -or $process.SessionId -ne $session -or $process.StartTime.ToUniversalTime().ToFileTimeUtc() -ne $created -or
        -not [MelNative]::IsWindowVisible($Window) -or [MelNative]::GetAncestor($Window,2) -ne $Window) { throw 'VIA_LOCAL_OBSERVATION_CHANGED' }
    return $result
  } finally { $process.Dispose() }
}
function Get-ViaLocalActivationObservation([IntPtr]$Window) {
  $clock=[Diagnostics.Stopwatch]::StartNew()
  $foreground=[MelNative]::GetForegroundWindow()
  if ($foreground -eq [IntPtr]::Zero -or $foreground -eq $Window) { throw 'VIA_LOCAL_OBSERVATION_FOREGROUND' }
  $target=Get-ViaLocalObservedWindow $Window -NotepadTarget
  $before=Get-ViaLocalObservedWindow $foreground
  if ([MelNative]::GetForegroundWindow() -ne $foreground -or $clock.ElapsedMilliseconds -ge 1000) { throw 'VIA_LOCAL_OBSERVATION_STALE' }
  foreach ($name in @('hwnd','pid','thread','creation_filetime')) { $target['foreground_'+$name]=$before[$name] }
  $target.observed_unix_ms=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds().ToString([Globalization.CultureInfo]::InvariantCulture)
  return $target
}
# Independent post-observation only. Matching foreground does not itself
# prove execution causality, durable terminal state or permission.
function Get-ViaLocalActivationAfterObservation([System.Collections.IDictionary]$Expected) {
  $clock=[Diagnostics.Stopwatch]::StartNew()
  $window=[IntPtr]::new([long]$Expected['hwnd'])
  for ($sample=0;$sample -lt 2;$sample++) {
    if ([MelNative]::GetForegroundWindow() -ne $window) { throw 'VIA_LOCAL_OBSERVATION_EFFECT_ABSENT' }
    $actual=Get-ViaLocalObservedWindow $window -NotepadTarget
    foreach ($name in @('hwnd','pid','thread','session','creation_filetime','image_sha256','title_sha256')) {
      if ([string]$actual[$name] -cne [string]$Expected[$name]) { throw 'VIA_LOCAL_OBSERVATION_EFFECT_TARGET_CHANGED' }
    }
    if ([MelNative]::GetForegroundWindow() -ne $window -or $clock.ElapsedMilliseconds -ge 1000) { throw 'VIA_LOCAL_OBSERVATION_EFFECT_UNCONFIRMED' }
    if ($sample -eq 0) { Start-Sleep -Milliseconds 25 }
  }
  $actual.observed_unix_ms=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds().ToString([Globalization.CultureInfo]::InvariantCulture)
  return $actual
}

# Reuse the installed engine's UI Automation. This internal source is not
# an IPC endpoint, permission grant, relaunch decision or complete-response
# detector. The authenticated caller must select an independently approved
# conversation URL and correlate the result to its own observation ticket.
function Get-ViaLocalConversationObservation([IntPtr]$Window,[string]$ExpectedUrl) {
  if ($ExpectedUrl -cnotmatch '\Ahttps://chatgpt\.com/c/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\z' -or
      [MelNative]::GetForegroundWindow() -ne $Window) { throw 'VIA_CONVERSATION_TARGET' }
  $clock=[Diagnostics.Stopwatch]::StartNew()
  $before=Get-ViaLocalObservedWindow $Window
  $process=[Diagnostics.Process]::GetProcessById([int]$before.pid)
  try { if ($process.ProcessName -ine 'firefox') { throw 'VIA_CONVERSATION_BROWSER' } }
  finally { $process.Dispose() }
  Initialize-UiAutomation
  $root=[System.Windows.Automation.AutomationElement]::FromHandle($Window)
  if ($null -eq $root -or $root.Current.ProcessId -ne [int]$before.pid) { throw 'VIA_CONVERSATION_ROOT' }
  $docCondition=[System.Windows.Automation.PropertyCondition]::new(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Document)
  $docs=$root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$docCondition)
  if ($docs.Count -le 0 -or $docs.Count -gt 64 -or $clock.ElapsedMilliseconds -ge 2000) { throw 'VIA_CONVERSATION_DOCUMENTS' }
  $document=$null
  foreach ($candidate in $docs) {
    if ($clock.ElapsedMilliseconds -ge 2000 -or [MelNative]::GetForegroundWindow() -ne $Window) { throw 'VIA_CONVERSATION_CHANGED' }
    if ($candidate.Current.IsOffscreen -or $candidate.Current.IsPassword) { continue }
    $pattern=$null
    if (-not $candidate.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$pattern)) { continue }
    if ([string]$pattern.Current.Value -cne $ExpectedUrl) { continue }
    if ($null -ne $document) { throw 'VIA_CONVERSATION_AMBIGUOUS' }
    $document=$candidate
  }
  if ($null -eq $document) { throw 'VIA_CONVERSATION_URL_UNVERIFIED' }
  $runtime=($document.GetRuntimeId() -join ',')
  if (-not $runtime) { throw 'VIA_CONVERSATION_DOCUMENT_ID' }
  # Walk only this document. Never read edit values, password fields,
  # browser chrome, other tabs, or arbitrary DOM. Provider calls are
  # synchronous: the elapsed limit is cooperative, not a hard watchdog.
  $walker=[System.Windows.Automation.TreeWalker]::ControlViewWalker
  $stack=[Collections.Generic.Stack[System.Windows.Automation.AutomationElement]]::new()
  $child=$walker.GetFirstChild($document)
  if ($null -ne $child) { $stack.Push($child) }
  $items=[Collections.Generic.List[object]]::new()
  $bytes=0;$visited=0;$limitReached=$false
  while ($stack.Count -gt 0) {
    if ($visited -ge 1024 -or $clock.ElapsedMilliseconds -ge 2000 -or $bytes -ge 131072) { $limitReached=$true;break }
    if ([MelNative]::GetForegroundWindow() -ne $Window) { throw 'VIA_CONVERSATION_CHANGED' }
    $el=$stack.Pop();$visited++
    $next=$walker.GetNextSibling($el)
    if ($null -ne $next) { $stack.Push($next) }
    $cur=$el.Current
    if ($cur.IsPassword) { throw 'VIA_CONVERSATION_SENSITIVE' }
    $kind=([string]$cur.ControlType.ProgrammaticName) -replace '^ControlType\.',''
    if ($kind -in @('Edit','ComboBox','Menu','MenuItem','ToolBar','Document')) { continue }
    $child=$walker.GetFirstChild($el)
    if ($null -ne $child) { $stack.Push($child) }
    if ($kind -notin @('Text','ListItem','HeaderItem','Hyperlink','Button')) { continue }
    $name=[string]$cur.Name
    if (Test-SensitiveObservationText $name) { throw 'VIA_CONVERSATION_SENSITIVE' }
    if ($kind -eq 'Button' -or -not $name) { continue }
    if ($name.Length -gt 8192) { $limitReached=$true;break }
    $size=[Text.UTF8Encoding]::new($false,$true).GetByteCount($name)
    if ($bytes+$size -gt 131072) { $limitReached=$true;break }
    $bytes+=$size
    $items.Add([ordered]@{kind=$kind;text=$name})
  }
  $pattern=$null
  if ([MelNative]::GetForegroundWindow() -ne $Window -or $document.Current.IsOffscreen -or
      ($document.GetRuntimeId() -join ',') -cne $runtime -or
      -not $document.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern,[ref]$pattern) -or
      [string]$pattern.Current.Value -cne $ExpectedUrl) { throw 'VIA_CONVERSATION_DOCUMENT_CHANGED' }
  $after=Get-ViaLocalObservedWindow $Window
  foreach ($name in @('hwnd','pid','thread','session','creation_filetime')) {
    if ([string]$after[$name] -cne [string]$before[$name]) { throw 'VIA_CONVERSATION_WINDOW_CHANGED' }
  }
  if ([MelNative]::GetForegroundWindow() -ne $Window) { throw 'VIA_CONVERSATION_CHANGED' }
  # UIA does not prove message boundaries, authorship, generation completion,
  # restrictions or full response coverage. Never infer COMPLETE from
  # traversing a bounded accessible subtree, even with no truncation.
  return [ordered]@{
    source='FIREFOX_UIA_DOCUMENT';url=$ExpectedUrl;window=$after
    observed_unix_ms=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    elements=$items.ToArray();limit_reached=$limitReached
    coverage='PARTIAL_UNVERIFIED';generation_state='UNKNOWN';restriction_state='UNKNOWN'
    complete=$false;elapsed_ms=$clock.ElapsedMilliseconds
  }
}

# Proposed internal ticket envelope for the LITE observation adapter.
# RetainedMissions and RetainedTicket must come from the authoritative local
# owner/session controller, not an incoming request. This function does not
# provision that controller, authorize reads, or expose a transport.
# The resulting bytes remain local; they contain untrusted conversation data.
# An owner-controller keeps a fresh in-memory map of pending tickets; a
# successfully consumed ID is removed before the UIA call. Restart must
# discard the entire map. The original LITE revision/digests remain in LITE.
function Get-ViaLocalTicketedObservation([System.Collections.IDictionary]$RetainedMissions,[System.Collections.IDictionary]$PendingTickets,[string]$TicketId,[System.Collections.IDictionary]$ExpectedWindow) {
  if ($null -eq $PendingTickets -or $TicketId -cnotmatch '\A[0-9a-f]{64}\z' -or
      $PendingTickets.Keys -cnotcontains $TicketId) { throw 'VIA_OBSERVATION_TICKET_UNKNOWN' }
  $RetainedTicket=$PendingTickets[$TicketId]
  if ($null -eq $RetainedTicket -or $RetainedTicket.ticket_id -cne $TicketId) { throw 'VIA_OBSERVATION_TICKET_MISMATCH' }
  # This is single-STA engine state only, not a thread-safe authority store.
  # Consume even on failure. A new ticket requires a fresh controller decision.
  $PendingTickets.Remove($TicketId)
  if ($PendingTickets.Keys -ccontains $TicketId) { throw 'VIA_OBSERVATION_TICKET_CONSUMPTION' }
  if ($null -eq $ExpectedWindow -or $ExpectedWindow.Count -ne 5) { throw 'VIA_OBSERVATION_EXPECTED_WINDOW' }
  foreach ($name in @('hwnd','pid','thread','session','creation_filetime')) {
    if ($ExpectedWindow.Keys -cnotcontains $name -or $ExpectedWindow[$name] -isnot [string] -or
        $ExpectedWindow[$name] -cnotmatch '\A[1-9][0-9]{0,18}\z') { throw 'VIA_OBSERVATION_EXPECTED_WINDOW' }
  }
  $fields=@('ticket_id','mission','url','issued_unix_ms','expires_unix_ms')
  if ($null -eq $RetainedMissions -or $null -eq $RetainedTicket -or $RetainedTicket.Count -ne $fields.Count) { throw 'VIA_OBSERVATION_TICKET' }
  foreach ($name in $fields) {
    if ($RetainedTicket.Keys -cnotcontains $name -or $RetainedTicket[$name] -isnot [string]) { throw 'VIA_OBSERVATION_TICKET_FIELDS' }
  }
  $ticket=[string]$RetainedTicket.ticket_id;$mission=[string]$RetainedTicket.mission;$url=[string]$RetainedTicket.url
  if ($ticket -cnotmatch '\A[0-9a-f]{64}\z' -or $ticket -ceq ('0'*64) -or
      $mission -cnotin @('COMPANION','MEL_MAX','VIA_ONE') -or
      $RetainedMissions.Keys -cnotcontains $mission -or [string]$RetainedMissions[$mission] -cne $url -or
      $url -cnotmatch '\Ahttps://chatgpt\.com/c/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\z') { throw 'VIA_OBSERVATION_MISSION_BINDING' }
  [long]$issued=0;[long]$expires=0;$inv=[Globalization.CultureInfo]::InvariantCulture
  if ($RetainedTicket.issued_unix_ms -cnotmatch '\A[1-9][0-9]{0,18}\z' -or $RetainedTicket.expires_unix_ms -cnotmatch '\A[1-9][0-9]{0,18}\z' -or
      -not [long]::TryParse($RetainedTicket.issued_unix_ms,[Globalization.NumberStyles]::None,$inv,[ref]$issued) -or
      -not [long]::TryParse($RetainedTicket.expires_unix_ms,[Globalization.NumberStyles]::None,$inv,[ref]$expires) -or
      $expires -le $issued -or $expires-$issued -gt 30000) { throw 'VIA_OBSERVATION_TICKET_INTERVAL' }
  $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if ($now -lt $issued -or $now -ge $expires) { throw 'VIA_OBSERVATION_TICKET_EXPIRED' }
  $clock=[Diagnostics.Stopwatch]::StartNew()
  $window=[MelNative]::GetForegroundWindow()
  $identity=Get-ViaLocalObservedWindow $window
  foreach ($name in @('hwnd','pid','thread','session','creation_filetime')) {
    if ([string]$identity[$name] -cne [string]$ExpectedWindow[$name]) { throw 'VIA_OBSERVATION_EXPECTED_WINDOW_CHANGED' }
  }
  $observation=Get-ViaLocalConversationObservation $window $url
  foreach ($name in @('hwnd','pid','thread','session','creation_filetime')) {
    if ([string]$observation.window[$name] -cne [string]$ExpectedWindow[$name]) { throw 'VIA_OBSERVATION_EXPECTED_WINDOW_CHANGED' }
  }
  $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if ($clock.ElapsedMilliseconds -ge 5000 -or $now -lt $issued -or $now -ge $expires -or
      $observation.url -cne $url -or $observation.observed_unix_ms -lt $issued -or $observation.observed_unix_ms -gt $now -or
      $RetainedMissions.Keys -cnotcontains $mission -or [string]$RetainedMissions[$mission] -cne $url) { throw 'VIA_OBSERVATION_TICKET_STALE' }
  # The source cannot set COMPLETE, generate a relaunch, or establish that a
  # restriction is absent. A caller must not promote this partial envelope.
  $body=[ordered]@{
    protocol='via.companion.local-observation-preview.v1';ticket_id=$ticket;mission=$mission;url=$url
    issued_unix_ms=$issued;expires_unix_ms=$expires;observed_unix_ms=$observation.observed_unix_ms
    source='FIREFOX_UIA_DOCUMENT';coverage='PARTIAL_UNVERIFIED';generation_state='UNKNOWN';restriction_state='UNKNOWN';complete=$false
    window=$observation.window;limit_reached=$observation.limit_reached;elements=$observation.elements
  }
  $bytes=[Text.UTF8Encoding]::new($false,$true).GetBytes(($body | ConvertTo-Json -Depth 10 -Compress)+"`n")
  if ($bytes.Length -le 0 -or $bytes.Length -gt 262144) { throw 'VIA_OBSERVATION_ENVELOPE_SIZE' }
  $sha=[Security.Cryptography.SHA256]::Create()
  try { $digest=[BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-','').ToLowerInvariant() }
  finally { $sha.Dispose() }
  # Serialization and hashing are part of the freshness budget as well.
  $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if ($clock.ElapsedMilliseconds -ge 5000 -or $now -lt $issued -or $now -ge $expires -or
      [MelNative]::GetForegroundWindow() -ne $window -or
      $RetainedMissions.Keys -cnotcontains $mission -or [string]$RetainedMissions[$mission] -cne $url -or
      [string]$RetainedTicket.ticket_id -cne $ticket -or [string]$RetainedTicket.mission -cne $mission -or
      [string]$RetainedTicket.url -cne $url -or [string]$RetainedTicket.issued_unix_ms -cne $issued.ToString($inv) -or
      [string]$RetainedTicket.expires_unix_ms -cne $expires.ToString($inv)) { throw 'VIA_OBSERVATION_DELIVERY_STALE' }
  return [pscustomobject]@{bytes=$bytes;sha256=$digest;complete=$false}
}

# Private desktop-to-engine preview bridge. No public LITE endpoint, no
# disk spool and no generic remote action handler. Called only from the
# existing STA idle cycle under the shared execution lane.
function Read-ViaEnginePreviewBytes([IO.Stream]$Pipe,[Diagnostics.Stopwatch]$Clock,[int]$Count) {
  $bytes=New-Object byte[] $Count
  $offset=0
  while ($offset -lt $Count) {
    $left=[Math]::Max(0,5000-[int][Math]::Min(5000,$Clock.ElapsedMilliseconds))
    if ($left -eq 0) { throw 'VIA_ENGINE_PREVIEW_TIMEOUT' }
    $ar=$Pipe.BeginRead($bytes,$offset,$Count-$offset,$null,$null)
    if (-not $ar.AsyncWaitHandle.WaitOne($left)) { throw 'VIA_ENGINE_PREVIEW_TIMEOUT' }
    $n=$Pipe.EndRead($ar)
    if ($n -le 0) { throw 'VIA_ENGINE_PREVIEW_EOF' }
    $offset+=$n
  }
  return ,$bytes
}
function Read-ViaEnginePreviewFrame([IO.Stream]$Pipe,[Diagnostics.Stopwatch]$Clock) {
  $size=[BitConverter]::ToInt32((Read-ViaEnginePreviewBytes $Pipe $Clock 4),0)
  if ($size -le 0 -or $size -gt 4096) { throw 'VIA_ENGINE_PREVIEW_FRAME_SIZE' }
  return ,(Read-ViaEnginePreviewBytes $Pipe $Clock $size)
}
function Write-ViaEnginePreviewFrame([IO.Stream]$Pipe,[Diagnostics.Stopwatch]$Clock,[byte[]]$Bytes) {
  if ($Bytes.Length -le 0 -or $Bytes.Length -gt 400000) { throw 'VIA_ENGINE_PREVIEW_FRAME_SIZE' }
  $frame=New-Object byte[] ($Bytes.Length+4)
  [Buffer]::BlockCopy([BitConverter]::GetBytes([int]$Bytes.Length),0,$frame,0,4)
  [Buffer]::BlockCopy($Bytes,0,$frame,4,$Bytes.Length)
  $left=[Math]::Max(0,5000-[int][Math]::Min(5000,$Clock.ElapsedMilliseconds))
  if ($left -eq 0) { throw 'VIA_ENGINE_PREVIEW_TIMEOUT' }
  $ar=$Pipe.BeginWrite($frame,0,$frame.Length,$null,$null)
  if (-not $ar.AsyncWaitHandle.WaitOne($left)) { throw 'VIA_ENGINE_PREVIEW_TIMEOUT' }
  $Pipe.EndWrite($ar)
}
function Test-ViaEnginePreviewLocalSafety {
  if ($script:MelExitRequested -or $Headless -or -not [Environment]::UserInteractive -or
      [Threading.Thread]::CurrentThread.ApartmentState -ne [Threading.ApartmentState]::STA -or
      $script:LocalStatusRemoteHalted -ne $false) { return $false }
  try {
    $current=Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
    if ($current.remote_access_enabled -isnot [bool] -or $current.remote_access_enabled -ne $false) { return $false }
    try { [void][IO.File]::GetAttributes($SignedControlGrantPath);return $false }
    catch { if ($_.Exception.GetBaseException() -isnot [IO.FileNotFoundException]) { return $false } }
    return $true
  } catch { return $false }
}
function Invoke-ViaEnginePreviewOnce {
  if ($script:CompanionContext.IsLaboratory) { return }
  $name=[string]$env:MEL_VIA_OBSERVATION_ENGINE_PIPE
  if ($name -cnotmatch '\AVIA\.Companion\.EnginePreview\.[0-9a-f]{32}\z' -or $ParentPid -le 0 -or
      $script:MelExitRequested -or $Headless -or $script:LocalStatusRemoteHalted -ne $false) { return }
  $pipe=$null;$parent=$null;$self=$null
  try {
    $pipe=[IO.Pipes.NamedPipeClientStream]::new('.',$name,[IO.Pipes.PipeDirection]::InOut,[IO.Pipes.PipeOptions]::Asynchronous,[Security.Principal.TokenImpersonationLevel]::Identification)
    # No waiting for a request or polling thread. The desktop creates the
    # server only when a read has been admitted by its local controller.
    try { $pipe.Connect(5) } catch [TimeoutException] { return }
    $clock=[Diagnostics.Stopwatch]::StartNew()
    [uint32]$serverPid=0
    if (-not [MelNative]::GetNamedPipeServerProcessId($pipe.SafePipeHandle,[ref]$serverPid) -or $serverPid -ne $ParentPid) { return }
    if (-not (Test-ViaEnginePreviewLocalSafety)) { return }
    $parent=[Diagnostics.Process]::GetProcessById($ParentPid)
    $self=[Diagnostics.Process]::GetCurrentProcess()
    if ($parent.HasExited -or $parent.SessionId -le 0 -or $parent.SessionId -ne $self.SessionId -or
        $parent.StartTime.ToUniversalTime().ToFileTimeUtc().ToString([Globalization.CultureInfo]::InvariantCulture) -cne [string]$env:MEL_VIA_OBSERVATION_PARENT_CREATED) { return }
    if ($env:MEL_VIA_OBSERVATION_PARENT_HASH -cnotmatch '\A[0-9a-f]{64}\z' -or
        (Get-FileHash -LiteralPath $parent.MainModule.FileName -Algorithm SHA256).Hash.ToLowerInvariant() -cne $env:MEL_VIA_OBSERVATION_PARENT_HASH) { return }
    Write-ViaEnginePreviewFrame $pipe $clock ([Text.Encoding]::ASCII.GetBytes('VIA_ENGINE_PREVIEW_READY_V1'))
    $request=[Text.UTF8Encoding]::new($false,$true).GetString((Read-ViaEnginePreviewFrame $pipe $clock)) | ConvertFrom-Json
    if ($null -eq $request -or @($request.PSObject.Properties).Count -ne 3 -or
        $request.protocol -cne 'via.companion.engine-preview.v1' -or $null -eq $request.ticket -or $null -eq $request.window) { return }
    $ticket=[ordered]@{};$window=[ordered]@{}
    foreach ($property in $request.ticket.PSObject.Properties) { $ticket[$property.Name]=$property.Value }
    foreach ($property in $request.window.PSObject.Properties) { $window[$property.Name]=$property.Value }
    $id=[string]$ticket.ticket_id
    if ($id -cnotmatch '\A[0-9a-f]{64}\z') { return }
    $response=[ordered]@{protocol='via.companion.engine-preview-result.v1';ticket_id=$id;preview_b64='';sha256=''}
    try {
      if (-not (Test-ViaEnginePreviewLocalSafety) -or $parent.HasExited -or $clock.ElapsedMilliseconds -ge 5000) { throw 'VIA_ENGINE_PREVIEW_REVOKED' }
      $missions=[ordered]@{};$missions[[string]$ticket.mission]=[string]$ticket.url
      $pending=[ordered]@{};$pending[$id]=$ticket
      # The only producer is the authenticated launching desktop. The
      # client-facing bridge must independently retain mission, ticket,
      # window and scope before dispatch; no remote request may call this.
      $preview=Get-ViaLocalTicketedObservation $missions $pending $id $window
      if (-not (Test-ViaEnginePreviewLocalSafety) -or $parent.HasExited) { throw 'VIA_ENGINE_PREVIEW_REVOKED' }
      $response.preview_b64=[Convert]::ToBase64String($preview.bytes)
      $response.sha256=$preview.sha256
    } catch { $response.preview_b64='';$response.sha256='' }
    # Empty result is a matching drained refusal, not a complete response.
    Write-ViaEnginePreviewFrame $pipe $clock ([Text.UTF8Encoding]::new($false,$true).GetBytes(($response | ConvertTo-Json -Compress)))
  } catch { # No raw text or exception content is logged.
  } finally {
    if ($null -ne $pipe) { $pipe.Dispose() }
    if ($null -ne $parent) { $parent.Dispose() }
    if ($null -ne $self) { $self.Dispose() }
  }
}

function Get-ViaLocalActivationBinding([System.Collections.IDictionary]$Fields,[string]$NativeNonce) {
  $names=@('hwnd','pid','thread','session','creation_filetime','image_sha256','title_sha256','action_id','attempt',
    'slot_id','slot_revision','slot_until_unix_ms','observed_unix_ms','valid_until_unix_ms','grant_evidence_sha256',
    'client_sha256','native_sha256','engine_sha256','foreground_hwnd','foreground_pid','foreground_thread','foreground_creation_filetime')
  if ($null -eq $Fields -or $Fields.Count -ne $names.Count -or $NativeNonce -cnotmatch '\A[0-9a-f]{32}\z' -or
      $NativeNonce -ceq ('0'*32)) { throw 'VIA_LOCAL_BINDING_ARGUMENT' }
  $f=[ordered]@{}
  foreach ($name in $names) {
    if ($Fields.Keys -cnotcontains $name -or $Fields[$name] -isnot [string]) { throw 'VIA_LOCAL_BINDING_FIELD' }
    $value=$Fields[$name]
    if ($name -clike '*_sha256' -or $name -cin @('action_id','slot_id')) {
      if ($value -cnotmatch '\A[0-9a-f]{64}\z' -or $value -ceq ('0'*64)) { throw 'VIA_LOCAL_BINDING_HASH_INVALID' }
    } else {
      [long]$number=0
      if ($value -cnotmatch '\A[1-9][0-9]{0,18}\z' -or
          -not [long]::TryParse($value,[Globalization.NumberStyles]::None,[Globalization.CultureInfo]::InvariantCulture,[ref]$number) -or $number -le 0) { throw 'VIA_LOCAL_BINDING_NUMBER' }
      if ($name -cin @('pid','thread','session','foreground_pid','foreground_thread') -and $number -gt [int]::MaxValue) { throw 'VIA_LOCAL_BINDING_NUMBER' }
    }
    $f[$name]=$value
  }
  $observed=[long]$f.observed_unix_ms; $until=[long]$f.valid_until_unix_ms
  if ([long]$f.attempt -gt 4 -or $f.hwnd -ceq $f.foreground_hwnd -or $until -le $observed -or
      $until-$observed -gt 5000 -or $until -gt [long]$f.slot_until_unix_ms) { throw 'VIA_LOCAL_BINDING_CONTEXT' }
  $payload=Get-ViaLocalBindingDigest @('via.local-action.activation-payload.v1','windows.window.activate',$f.hwnd,'notepad')
  $target=Get-ViaLocalBindingDigest @('via.local-action.activation-target.v1',$f.hwnd,$f.pid,$f.thread,$f.session,$f.creation_filetime,'notepad',$f.image_sha256,$f.title_sha256)
  $context=Get-ViaLocalBindingDigest @('via.local-action.activation-context.v1',$f.action_id,$f.attempt,$payload,$target,$NativeNonce,
    $f.slot_id,$f.slot_revision,$f.slot_until_unix_ms,$f.observed_unix_ms,$f.valid_until_unix_ms,$f.grant_evidence_sha256,
    $f.client_sha256,$f.native_sha256,$f.engine_sha256,$f.foreground_hwnd,$f.foreground_pid,$f.foreground_thread,$f.foreground_creation_filetime,'LOCAL_ONLY')
  return [pscustomobject]@{payload_sha256=$payload;target_sha256=$target;context_sha256=$context;fields=$f}
}

# V2 immediate activation codec. Historical V1 remains readable but is never
# accepted by this entry point. Expiry is observation freshness, not a slot.
function Get-ViaLocalImmediateActivationBinding([System.Collections.IDictionary]$Fields,[string]$NativeNonce) {
  $names=@('hwnd','pid','thread','session','creation_filetime','image_sha256','title_sha256','action_id','attempt',
    'observed_unix_ms','valid_until_unix_ms','grant_evidence_sha256','client_sha256','native_sha256','engine_sha256',
    'foreground_hwnd','foreground_pid','foreground_thread','foreground_creation_filetime')
  if ($null -eq $Fields -or $Fields.Count -ne $names.Count -or $NativeNonce -cnotmatch '\A[0-9a-f]{32}\z' -or
      $NativeNonce -ceq ('0'*32)) { throw 'VIA_IMMEDIATE_BINDING_ARGUMENT' }
  $f=[ordered]@{}
  foreach ($name in $names) {
    if ($Fields.Keys -cnotcontains $name -or $Fields[$name] -isnot [string]) { throw 'VIA_IMMEDIATE_BINDING_FIELD' }
    $value=$Fields[$name]
    if ($name -clike '*_sha256' -or $name -ceq 'action_id') {
      if ($value -cnotmatch '\A[0-9a-f]{64}\z' -or $value -ceq ('0'*64)) { throw 'VIA_IMMEDIATE_BINDING_HASH' }
    } else {
      [long]$number=0
      if ($value -cnotmatch '\A[1-9][0-9]{0,18}\z' -or
          -not [long]::TryParse($value,[Globalization.NumberStyles]::None,[Globalization.CultureInfo]::InvariantCulture,[ref]$number) -or $number -le 0) { throw 'VIA_IMMEDIATE_BINDING_NUMBER' }
      if ($name -cin @('pid','thread','session','foreground_pid','foreground_thread') -and $number -gt [int]::MaxValue) { throw 'VIA_IMMEDIATE_BINDING_NUMBER' }
    }
    $f[$name]=$value
  }
  $observed=[long]$f.observed_unix_ms; $until=[long]$f.valid_until_unix_ms
  if ($f.attempt -cne '1' -or $f.hwnd -ceq $f.foreground_hwnd -or $until -le $observed -or
      $until-$observed -gt 5000) { throw 'VIA_IMMEDIATE_BINDING_CONTEXT' }
  $payload=Get-ViaLocalBindingDigest @('via.local-action.activation-payload.v1','windows.window.activate',$f.hwnd,'notepad')
  $target=Get-ViaLocalBindingDigest @('via.local-action.activation-target.v1',$f.hwnd,$f.pid,$f.thread,$f.session,$f.creation_filetime,'notepad',$f.image_sha256,$f.title_sha256)
  $context=Get-ViaLocalBindingDigest @('via.local-action.activation-context.v2',$f.action_id,$f.attempt,$payload,$target,$NativeNonce,
    $f.observed_unix_ms,$f.valid_until_unix_ms,$f.grant_evidence_sha256,$f.client_sha256,$f.native_sha256,$f.engine_sha256,
    $f.foreground_hwnd,$f.foreground_pid,$f.foreground_thread,$f.foreground_creation_filetime,'LOCAL_ONLY','IMMEDIATE_ATTENDED')
  return [pscustomobject]@{payload_sha256=$payload;target_sha256=$target;context_sha256=$context;fields=$f}
}

# These entry points reuse the original nonce state. No second scheduler or
# second nonce lane. Caller must independently verify real owner consent;
# sealing digests is not authorization. V1 and V2 never cross-consume.
function Seal-ViaLocalImmediatePreflight([System.Collections.IDictionary]$Fields,[string]$NativeNonce) {
  $state=Get-ViaLocalPreflightState $NativeNonce
  if ($null -ne $state.binding) { throw 'VIA_LOCAL_PREFLIGHT_ALREADY_SEALED' }
  $binding=Get-ViaLocalImmediateActivationBinding $Fields $NativeNonce
  $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if ([long]$binding.fields.observed_unix_ms -gt $now -or [long]$binding.fields.valid_until_unix_ms -le $now) { throw 'VIA_LOCAL_BINDING_STALE' }
  $state.binding=$binding
  return [pscustomobject]@{native_nonce=$NativeNonce;payload_sha256=$binding.payload_sha256;target_sha256=$binding.target_sha256;context_sha256=$binding.context_sha256}
}
# Internal BEFORE handoff: the existing sealed preflight, not request-supplied
# fields, is the source of the signed READY. The authenticated host must
# independently verify live peer, consent, target, binary pins and STOP.
# This helper never acquires the lane or admits an action.
function Get-ViaLocalImmediateReadyAttestation([string]$NativeNonce,$NativeSequence,$NativeRequest,
    [string]$ApprovedClientHash,[string]$AttestationX,[string]$AttestationY,
    [string]$ReceiptX,[string]$ReceiptY,[string]$StatusX,[string]$StatusY) {
  $state=Get-ViaLocalPreflightState $NativeNonce
  if ($null -eq $state.binding -or $state.ready_attempted -isnot [bool] -or $state.ready_attempted) { throw 'VIA_IMMEDIATE_READY_STATE' }
  $state.ready_attempted=$true
  try {
    if ($null -eq $NativeSequence -or $null -eq $NativeRequest) { throw 'VIA_IMMEDIATE_READY_ARGUMENT' }
    $type=$NativeSequence.GetType()
    if ($type.FullName -cne 'ViaLocalImmediateActionSequenceGuard' -or
        $NativeRequest.GetType() -ne $type.Assembly.GetType('ViaLocalImmediateActionRequestV2',$true)) { throw 'VIA_IMMEDIATE_READY_TYPE' }
    $binding=Get-ViaLocalImmediateActivationBinding $state.binding.fields $NativeNonce
    if ($binding.payload_sha256 -cne $state.binding.payload_sha256 -or $binding.target_sha256 -cne $state.binding.target_sha256 -or
        $binding.context_sha256 -cne $state.binding.context_sha256 -or $binding.fields.client_sha256 -cne $ApprovedClientHash) { throw 'VIA_IMMEDIATE_READY_BINDING' }
    $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    if ([long]$binding.fields.observed_unix_ms -gt $now -or [long]$binding.fields.valid_until_unix_ms -le $now) { throw 'VIA_IMMEDIATE_READY_EXPIRED' }
    $directory=[IO.Path]::GetFullPath($MelDir)
    if ([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($script:ResultJournal)) -ine $directory) { throw 'VIA_IMMEDIATE_READY_PATH' }
    $sign=$type.GetMethod('SignPreparedBeforeReadyFromStore',[Reflection.BindingFlags]'Instance,NonPublic,Public')
    if ($null -eq $sign) { throw 'VIA_IMMEDIATE_READY_METHOD' }
    $arguments=New-Object 'object[]' 12
    $arguments[0]=$NativeRequest;$arguments[1]=[string[]]@($binding.fields.Values);$arguments[2]=$NativeNonce
    $arguments[3]=$directory;$arguments[4]=[string]$ComputerId;$arguments[5]=$ApprovedClientHash
    $arguments[6]=$AttestationX;$arguments[7]=$AttestationY;$arguments[8]=$ReceiptX;$arguments[9]=$ReceiptY
    $arguments[10]=$StatusX;$arguments[11]=$StatusY
    for ($i=0;$i -lt $arguments.Length;$i++) {
      if ($null -ne $arguments[$i]) { $arguments[$i]=$arguments[$i].PSObject.BaseObject }
    }
    $frame=$sign.Invoke($NativeSequence.PSObject.BaseObject,$arguments)
    if ($frame -isnot [byte[]] -or $frame.Length -le 1 -or $frame.Length -gt 6144 -or $frame[$frame.Length-1] -ne 10) { throw 'VIA_IMMEDIATE_READY_FRAME' }
    return ,$frame
  } catch {
    # Never reuse a preflight after an uncertain or rejected signing attempt.
    $script:ViaLocalPreflight=$null
    throw
  }
}

function Consume-ViaLocalImmediatePreflight([System.Collections.IDictionary]$Fields,[string]$NativeNonce,[string]$ExpectedContextHash) {
  $state=Get-ViaLocalPreflightState $NativeNonce
  if ($null -eq $state.binding) { throw 'VIA_LOCAL_PREFLIGHT_NOT_SEALED' }
  $binding=Get-ViaLocalImmediateActivationBinding $Fields $NativeNonce
  $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if ([long]$binding.fields.observed_unix_ms -gt $now -or [long]$binding.fields.valid_until_unix_ms -le $now) { throw 'VIA_LOCAL_BINDING_STALE' }
  if ($binding.payload_sha256 -cne $state.binding.payload_sha256 -or $binding.target_sha256 -cne $state.binding.target_sha256 -or
      $binding.context_sha256 -cne $state.binding.context_sha256 -or $ExpectedContextHash -cne $state.binding.context_sha256) { throw 'VIA_LOCAL_PREFLIGHT_BINDING_MISMATCH' }
  $script:ViaLocalPreflight=$null
  return $binding
}

# In-process preflight state, single engine STA only. No marker, disk
# write, lane acquisition or action at issue/seal. Restart invalidates all
# outstanding nonces. These helpers are deliberately not exposed by IPC.
$script:ViaLocalPreflight=$null
function New-ViaLocalPreflightNonce {
  $prior=$script:ViaLocalPreflight
  if ($null -ne $prior -and $prior.clock.ElapsedMilliseconds -lt 5000) { throw 'VIA_LOCAL_PREFLIGHT_BUSY' }
  $script:ViaLocalPreflight=$null
  $nonce=[Guid]::NewGuid().ToString('N')
  $script:ViaLocalPreflight=[pscustomobject]@{nonce=$nonce;clock=[Diagnostics.Stopwatch]::StartNew();binding=$null;ready_attempted=$false}
  return $nonce
}
function Get-ViaLocalPreflightState([string]$NativeNonce) {
  $state=$script:ViaLocalPreflight
  if ($null -eq $state -or $state.nonce -cne $NativeNonce -or $state.clock.ElapsedMilliseconds -ge 5000) { throw 'VIA_LOCAL_PREFLIGHT_UNKNOWN_OR_EXPIRED' }
  return $state
}
# Internal caller must obtain verified fields and a real owner grant after
# issuance. Merely sealing hashes is not authentication or consent.
function Seal-ViaLocalPreflight([System.Collections.IDictionary]$Fields,[string]$NativeNonce) {
  $state=Get-ViaLocalPreflightState $NativeNonce
  if ($null -ne $state.binding) { throw 'VIA_LOCAL_PREFLIGHT_ALREADY_SEALED' }
  $binding=Get-ViaLocalActivationBinding $Fields $NativeNonce
  $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if ([long]$binding.fields.observed_unix_ms -gt $now -or [long]$binding.fields.valid_until_unix_ms -le $now) { throw 'VIA_LOCAL_BINDING_STALE' }
  $state.binding=$binding
  # Return only copies of scalar values, not the retained mutable dictionary.
  return [pscustomobject]@{native_nonce=$NativeNonce;payload_sha256=$binding.payload_sha256;target_sha256=$binding.target_sha256;context_sha256=$binding.context_sha256}
}
# Compare exact freshly checked fields against the independently retained
# preflight. Caller must perform real peer/owner/target/slot verification.
# This helper is called only under the engine's execution lease in production.
function Consume-ViaLocalPreflight([System.Collections.IDictionary]$Fields,[string]$NativeNonce,[string]$ExpectedContextHash) {
  $state=Get-ViaLocalPreflightState $NativeNonce
  if ($null -eq $state.binding) { throw 'VIA_LOCAL_PREFLIGHT_NOT_SEALED' }
  $binding=Get-ViaLocalActivationBinding $Fields $NativeNonce
  $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if ([long]$binding.fields.observed_unix_ms -gt $now -or [long]$binding.fields.valid_until_unix_ms -le $now) { throw 'VIA_LOCAL_BINDING_STALE' }
  if ($binding.payload_sha256 -cne $state.binding.payload_sha256 -or $binding.target_sha256 -cne $state.binding.target_sha256 -or
      $binding.context_sha256 -cne $state.binding.context_sha256 -or $ExpectedContextHash -cne $state.binding.context_sha256) { throw 'VIA_LOCAL_PREFLIGHT_BINDING_MISMATCH' }
  # Consume before disk write: any later failure forbids reuse of this nonce.
  $script:ViaLocalPreflight=$null
  return $binding
}

# Local-only preparation primitive for the future authenticated adapter.
# No production caller yet: this is NOT admission, consent, execution,
# terminal evidence, or permission to clear the quarantine marker.
# The adapter must independently bind the original action bytes, authenticate
# the peer and recheck STOP/consent/slot/target before any native side effect.
# This function owns the actual shared lane lock; caller owns the returned
# live handle, and must dispose it on every exit. The marker survives disposal.
function New-ViaLocalPendingBinding([System.Collections.IDictionary]$Fields,[string]$NativeNonce,[string]$ExpectedContextHash,[switch]$Immediate) {
  if ($null -eq $Fields -or [string]::IsNullOrWhiteSpace($ComputerId)) { throw 'VIA_LOCAL_BINDING_ARGUMENT' }
  # Use the same fixed local directory and file names as the existing engine.
  if (Test-ViaLocalSlotQuarantined) { throw 'VIA_LOCAL_BINDING_QUARANTINED' }
  $directory=[IO.Path]::GetFullPath($MelDir)
  if ([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($script:ResultJournal)) -ine $directory -or
      $script:SignedReceiptJournal -cne ($script:ResultJournal+'.signed')) { throw 'VIA_LOCAL_BINDING_JOURNAL_PATH' }
  $lease=Enter-ViaExecutionCycle
  if ($null -eq $lease) { throw 'VIA_LOCAL_BINDING_LANE_BUSY' }
  $handedOff=$false
  try {
    if ((Test-ViaLocalSlotQuarantined) -or (Test-ViaExecutionIntentPending)) { throw 'VIA_LOCAL_BINDING_PENDING' }
    foreach ($pending in @($script:ResultJournal,$script:SignedReceiptJournal,($script:SignedReceiptJournal+'.invalid'))) {
      try { [void][IO.File]::GetAttributes($pending); throw 'VIA_LOCAL_BINDING_PENDING' }
      catch { if ($_.Exception.GetBaseException() -isnot [IO.FileNotFoundException]) { throw } }
    }
    $leaf=[IO.Path]::GetFileName($script:ResultJournal)
    $quarantine=[IO.Directory]::EnumerateFileSystemEntries($directory,($leaf+'.quarantine-*'),[IO.SearchOption]::TopDirectoryOnly).GetEnumerator()
    try { if ($quarantine.MoveNext()) { throw 'VIA_LOCAL_BINDING_PENDING' } }
    finally { $quarantine.Dispose() }
    # Revalidate the exact retained nonce, not a nonce chosen by the client.
    # No native side effect is implemented here. A real adapter still must
    # authenticate, verify consent, STOP, target and slot under this lease.
    $session=[Diagnostics.Process]::GetCurrentProcess()
    try { $engineSession=$session.SessionId } finally { $session.Dispose() }
    if ($engineSession -le 0 -or [string]$Fields['session'] -cne $engineSession.ToString([Globalization.CultureInfo]::InvariantCulture)) { throw 'VIA_LOCAL_BINDING_SESSION' }
    $binding=if ($Immediate) { Consume-ViaLocalImmediatePreflight $Fields $NativeNonce $ExpectedContextHash }
      else { Consume-ViaLocalPreflight $Fields $NativeNonce $ExpectedContextHash }
    $nonce=$NativeNonce
    $record=[ordered]@{
      schema=$(if ($Immediate) { 'via.native-local-pending-binding.v2' } else { 'via.native-local-pending-binding.v1' }); state='PREPARED_UNCERTAIN_NO_REPLAY'
      device_id=[string]$ComputerId; action_id=$binding.fields.action_id; attempt=[int]$binding.fields.attempt
      payload_sha256=$binding.payload_sha256; target_sha256=$binding.target_sha256; context_sha256=$binding.context_sha256
      native_nonce=$nonce; engine_pid=[int]$PID; engine_session=[int]$engineSession
      issued_unix=[DateTimeOffset]::UtcNow.ToUnixTimeSeconds(); mode='LOCAL_ONLY'
      activation_fields=$binding.fields
    }
    $marker=Join-Path $directory 'via-local-slot-unreconciled.v1'
    # Existing create-only DPAPI journal writer; preserve any partial/conflicting
    # marker. Never delete or retry an uncertain binding in this primitive.
    Save-CommandResult $record $marker
    if ([IO.File]::GetAttributes($marker) -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) { throw 'VIA_LOCAL_BINDING_MARKER_PATH' }
    $stream=[IO.FileStream]::new($marker,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
    try {
      if ($stream.Length -le 0 -or $stream.Length -gt 65536) { throw 'VIA_LOCAL_BINDING_MARKER_SIZE' }
      $cipher=New-Object 'byte[]' ([int]$stream.Length); $offset=0
      while ($offset -lt $cipher.Length) {
        $count=$stream.Read($cipher,$offset,$cipher.Length-$offset)
        if ($count -le 0) { throw 'VIA_LOCAL_BINDING_MARKER_TRUNCATED' }
        $offset+=$count
      }
      $encoding=[Text.UTF8Encoding]::new($false,$true)
      $saved=$encoding.GetString([Security.Cryptography.ProtectedData]::Unprotect($cipher,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))
      $expected=$record | ConvertTo-Json -Depth 12 -Compress
      if ($stream.Length -ne $cipher.Length -or $saved -cne $expected) { throw 'VIA_LOCAL_BINDING_MARKER_MISMATCH' }
    } finally { $stream.Dispose() }
    $result=[pscustomobject]@{lease=$lease;binding=$record;producer_attempted=$false;producer_terminal_attempted=$false;producer_handle=$null;consent_lease=$null;owner_thread=[Threading.Thread]::CurrentThread.ManagedThreadId;closed=$false}
    $handedOff=$true
    return $result
  } finally { if (-not $handedOff) { $lease.Dispose() } }
}

# Internal adapter only. The caller must be the authenticated local producer,
# holding its original lane and independently verified live consent, peer,
# target, pins and STOP state. Never expose this to remote command dispatch.
# No execution, journal provisioning, marker removal, retry or signing here.
function Start-ViaLocalImmediateProducerAdmission($Prepared,$NativeJournal,$NativeSequence,$NativeRequest,
    [string]$ExpectedContextHash) {
  if ($null -eq $Prepared -or $null -eq $NativeJournal -or $null -eq $NativeSequence -or $null -eq $NativeRequest -or
      $Prepared.lease -isnot [IO.FileStream] -or $null -eq $Prepared.binding) { throw 'VIA_IMMEDIATE_PRODUCER_ARGUMENT' }
  if ($Prepared.producer_attempted -isnot [bool] -or $Prepared.producer_attempted) { throw 'VIA_IMMEDIATE_PRODUCER_ALREADY_ATTEMPTED' }
  # The in-memory handoff is one-use even if the native call fails. The
  # persistent quarantine survives failure/restart; no recovery by retry.
  $Prepared.producer_attempted=$true
  $lease=$Prepared.lease
  $record=$Prepared.binding
  $lane=[IO.Path]::GetFullPath($script:ResultJournal+'.lane-lock')
  if ($lease.SafeFileHandle.IsClosed -or $lease.SafeFileHandle.IsInvalid -or
      -not [string]::Equals([IO.Path]::GetFullPath($lease.Name),$lane,[StringComparison]::OrdinalIgnoreCase)) { throw 'VIA_IMMEDIATE_PRODUCER_LANE' }
  if ($record.schema -cne 'via.native-local-pending-binding.v2' -or
      $record.state -cne 'PREPARED_UNCERTAIN_NO_REPLAY' -or $record.mode -cne 'LOCAL_ONLY' -or
      $record.device_id -cne [string]$ComputerId -or $record.engine_pid -ne $PID -or
      $record.context_sha256 -cne $ExpectedContextHash -or $record.activation_fields -isnot [System.Collections.IDictionary]) { throw 'VIA_IMMEDIATE_PRODUCER_MARKER' }
  $self=[Diagnostics.Process]::GetCurrentProcess()
  try { if ($self.SessionId -le 0 -or $record.engine_session -ne $self.SessionId) { throw 'VIA_IMMEDIATE_PRODUCER_SESSION' } }
  finally { $self.Dispose() }
  $directory=[IO.Path]::GetFullPath($MelDir)
  if ([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($script:ResultJournal)) -ine $directory) { throw 'VIA_IMMEDIATE_PRODUCER_PATH' }
  $marker=Join-Path $directory 'via-local-slot-unreconciled.v1'
  if ([IO.File]::GetAttributes($marker) -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) { throw 'VIA_IMMEDIATE_PRODUCER_MARKER_PATH' }
  # Hold the read handle through admission; bind the exact DPAPI record,
  # including the original nonce, to the independently retained context.
  $stream=[IO.FileStream]::new($marker,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
  try {
    if ($stream.Length -le 0 -or $stream.Length -gt 65536) { throw 'VIA_IMMEDIATE_PRODUCER_MARKER_SIZE' }
    $cipher=New-Object 'byte[]' ([int]$stream.Length)
    $offset=0
    while ($offset -lt $cipher.Length) {
      $count=$stream.Read($cipher,$offset,$cipher.Length-$offset)
      if ($count -le 0) { throw 'VIA_IMMEDIATE_PRODUCER_MARKER_TRUNCATED' }
      $offset+=$count
    }
    $plain=[Security.Cryptography.ProtectedData]::Unprotect($cipher,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
    $saved=[Text.UTF8Encoding]::new($false,$true).GetString($plain)
    if ($stream.Length -ne $cipher.Length -or $saved -cne ($record | ConvertTo-Json -Depth 12 -Compress)) { throw 'VIA_IMMEDIATE_PRODUCER_MARKER_MISMATCH' }
    $bound=Get-ViaLocalImmediateActivationBinding $record.activation_fields ([string]$record.native_nonce)
    if ($bound.payload_sha256 -cne $record.payload_sha256 -or $bound.target_sha256 -cne $record.target_sha256 -or
        $bound.context_sha256 -cne $ExpectedContextHash -or $bound.fields.action_id -cne $record.action_id -or
        [int]$bound.fields.attempt -ne $record.attempt) { throw 'VIA_IMMEDIATE_PRODUCER_BINDING' }
    # The assembly is supplied by the already authenticated native host.
    # This helper never loads an assembly from a path or a request.
    $journalType=$NativeJournal.GetType()
    if ($journalType.FullName -cne 'ViaLocalActionJournal' -or
        $NativeSequence.GetType() -ne $journalType.Assembly.GetType('ViaLocalImmediateActionSequenceGuard',$true) -or
        $NativeRequest.GetType() -ne $journalType.Assembly.GetType('ViaLocalImmediateActionRequestV2',$true)) { throw 'VIA_IMMEDIATE_PRODUCER_TYPE' }
    $producerType=$journalType.Assembly.GetType('ViaLocalActionJournal+ProducerAdmission',$true)
    $consentType=$journalType.Assembly.GetType('ViaLocalImmediateConsentStore+ConsentLease',$true)
    $begin=$producerType.GetMethod('BeginPreparedWithCurrentConsent',[Reflection.BindingFlags]'Static,NonPublic,Public')
    if ($null -eq $begin) { throw 'VIA_IMMEDIATE_PRODUCER_METHOD' }
    $arguments=New-Object 'object[]' 9
    $arguments[0]=$NativeJournal;$arguments[1]=$lease;$arguments[2]=$NativeSequence;$arguments[3]=$NativeRequest
    $arguments[4]=[string[]]@($bound.fields.Values);$arguments[5]=[string]$record.native_nonce
    $arguments[6]=$directory;$arguments[7]=[string]$ComputerId;$arguments[8]=$null
    for ($i=0;$i -lt $arguments.Length;$i++) {
      if ($null -ne $arguments[$i]) { $arguments[$i]=$arguments[$i].PSObject.BaseObject }
    }
    # The native adapter checks the retained signed READY, original request
    # and protected consent revision, then owns the durable journal admission.
    # The original engine thread retains the consent lease through terminal
    # read-back; the authenticated host must dispose it on all exit paths.
    $handedOff=$false
    try {
      $producer=$begin.Invoke($null,$arguments)
      if ($null -eq $producer -or $producer.GetType() -ne $producerType -or
          $null -eq $arguments[8] -or $arguments[8].GetType() -ne $consentType) { throw 'VIA_IMMEDIATE_PRODUCER_LEASE' }
      $Prepared.consent_lease=$arguments[8]
      $Prepared.producer_handle=$producer
      $handedOff=$true
      return $producer
    } finally {
      if (-not $handedOff -and $arguments[8] -is [IDisposable]) { $arguments[8].Dispose() }
    }
  } finally { $stream.Dispose() }
}

# Original attended host cleanup. Release consent before the engine lane;
# never remove the durable marker or reset an uncertain admission.
function Close-ViaLocalImmediateProducer($Prepared) {
  if ($null -eq $Prepared -or $Prepared.closed -isnot [bool] -or
      $Prepared.owner_thread -isnot [int] -or
      $Prepared.owner_thread -ne [Threading.Thread]::CurrentThread.ManagedThreadId) { throw 'VIA_IMMEDIATE_CLOSE_THREAD_OR_STATE' }
  if ($Prepared.closed) { return }
  if ($Prepared.lease -isnot [IO.FileStream]) { throw 'VIA_IMMEDIATE_CLOSE_LANE' }
  if ($null -ne $Prepared.consent_lease) {
    $consent=$Prepared.consent_lease
    if ($consent -isnot [IDisposable] -or
        $consent.GetType().FullName -cne 'ViaLocalImmediateConsentStore+ConsentLease') { throw 'VIA_IMMEDIATE_CLOSE_CONSENT_TYPE' }
    # A failed consent release must not release the lane or report closure.
    $consent.Dispose()
    $Prepared.consent_lease=$null
  }
  $Prepared.lease.Dispose()
  $Prepared.lease=$null
  $Prepared.producer_handle=$null
  $Prepared.closed=$true
}

# Called only by the authenticated original attended producer after its
# single authorized native effect. Observe the real foreground twice using
# the existing engine primitive; never execute or fabricate a postcondition.
# The trusted producer must supply the actual effect-start timestamp.
function Complete-ViaLocalImmediateProducerObservation($Prepared,[long]$StartedUnixMs) {
  if ($null -eq $Prepared -or $Prepared.producer_attempted -ne $true -or
      $Prepared.producer_terminal_attempted -isnot [bool] -or $Prepared.producer_terminal_attempted -or
      $null -eq $Prepared.producer_handle -or $Prepared.lease -isnot [IO.FileStream]) { throw 'VIA_IMMEDIATE_EFFECT_STATE' }
  $Prepared.producer_terminal_attempted=$true
  $lease=$Prepared.lease
  if ($lease.SafeFileHandle.IsClosed -or $lease.SafeFileHandle.IsInvalid -or
      -not [string]::Equals([IO.Path]::GetFullPath($lease.Name),[IO.Path]::GetFullPath($script:ResultJournal+'.lane-lock'),[StringComparison]::OrdinalIgnoreCase)) { throw 'VIA_IMMEDIATE_EFFECT_LANE' }
  $record=$Prepared.binding
  if ($record.schema -cne 'via.native-local-pending-binding.v2' -or
      $record.mode -cne 'LOCAL_ONLY' -or $record.engine_pid -ne $PID -or
      $record.device_id -cne [string]$ComputerId) { throw 'VIA_IMMEDIATE_EFFECT_MARKER' }
  $bound=Get-ViaLocalImmediateActivationBinding $record.activation_fields ([string]$record.native_nonce)
  if ($bound.context_sha256 -cne $record.context_sha256 -or $bound.target_sha256 -cne $record.target_sha256 -or
      $bound.payload_sha256 -cne $record.payload_sha256 -or $StartedUnixMs -lt [long]$bound.fields.observed_unix_ms -or
      $StartedUnixMs -ge [long]$bound.fields.valid_until_unix_ms) { throw 'VIA_IMMEDIATE_EFFECT_BINDING' }
  $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  if ($now -lt $StartedUnixMs -or $now-$StartedUnixMs -gt 1000) { throw 'VIA_IMMEDIATE_EFFECT_TIME' }
  $producer=$Prepared.producer_handle
  if ($producer.GetType().FullName -cne 'ViaLocalActionJournal+ProducerAdmission') { throw 'VIA_IMMEDIATE_EFFECT_TYPE' }
  $complete=$producer.GetType().GetMethod('CompleteObservedActivation',[Reflection.BindingFlags]'Instance,NonPublic,Public')
  if ($null -eq $complete) { throw 'VIA_IMMEDIATE_EFFECT_METHOD' }
  $observed=Get-ViaLocalActivationAfterObservation $bound.fields
  $names=@('hwnd','pid','thread','session','creation_filetime','image_sha256','title_sha256','observed_unix_ms')
  $after=New-Object 'string[]' 8
  for ($i=0;$i -lt $names.Count;$i++) {
    if ($observed[$names[$i]] -isnot [string]) { throw 'VIA_IMMEDIATE_EFFECT_OBSERVATION' }
    $after[$i]=$observed[$names[$i]]
  }
  $arguments=New-Object 'object[]' 4
  $arguments[0]=[string[]]@($bound.fields.Values);$arguments[1]=[string]$record.native_nonce
  $arguments[2]=$StartedUnixMs;$arguments[3]=$after
  # Windows PowerShell may wrap arrays allocated via New-Object in PSObject.
  # Reflection requires CLR arrays, never the extended wrapper.
  for ($i=0;$i -lt $arguments.Length;$i++) {
    if ($null -ne $arguments[$i]) { $arguments[$i]=$arguments[$i].PSObject.BaseObject }
  }
  return $complete.Invoke($producer.PSObject.BaseObject,$arguments)
}

# Internal handoff only, after the original producer has committed its typed
# terminal. Caller retains the authenticated exchange, live STOP check and
# independently approved public pins. Never register as a command handler.
function Get-ViaLocalImmediateSignedReceipt($Prepared,$NativeSequence,$NativeRequest,
    [string]$ApprovedClientHash,[string]$ReceiptX,[string]$ReceiptY,
    [string]$StatusX,[string]$StatusY,[long]$LastJournalRevision) {
  if ($null -eq $Prepared -or $null -eq $NativeSequence -or $null -eq $NativeRequest -or
      $Prepared.producer_attempted -ne $true -or $Prepared.producer_terminal_attempted -ne $true -or
      $null -eq $Prepared.producer_handle -or $Prepared.lease -isnot [IO.FileStream]) { throw 'VIA_IMMEDIATE_SIGN_STATE' }
  $lease=$Prepared.lease
  if ($lease.SafeFileHandle.IsClosed -or $lease.SafeFileHandle.IsInvalid -or
      -not [string]::Equals([IO.Path]::GetFullPath($lease.Name),[IO.Path]::GetFullPath($script:ResultJournal+'.lane-lock'),[StringComparison]::OrdinalIgnoreCase)) { throw 'VIA_IMMEDIATE_SIGN_LANE' }
  $record=$Prepared.binding
  if ($record.schema -cne 'via.native-local-pending-binding.v2' -or
      $record.state -cne 'PREPARED_UNCERTAIN_NO_REPLAY' -or $record.mode -cne 'LOCAL_ONLY' -or
      $record.engine_pid -ne $PID -or $record.device_id -cne [string]$ComputerId) { throw 'VIA_IMMEDIATE_SIGN_MARKER' }
  $directory=[IO.Path]::GetFullPath($MelDir)
  if ([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($script:ResultJournal)) -ine $directory) { throw 'VIA_IMMEDIATE_SIGN_PATH' }
  $producer=$Prepared.producer_handle
  $type=$producer.GetType()
  if ($type.FullName -cne 'ViaLocalActionJournal+ProducerAdmission' -or
      $NativeSequence.GetType() -ne $type.Assembly.GetType('ViaLocalImmediateActionSequenceGuard',$true) -or
      $NativeRequest.GetType() -ne $type.Assembly.GetType('ViaLocalImmediateActionRequestV2',$true)) { throw 'VIA_IMMEDIATE_SIGN_TYPE' }
  $bound=Get-ViaLocalImmediateActivationBinding $record.activation_fields ([string]$record.native_nonce)
  if ($bound.payload_sha256 -cne $record.payload_sha256 -or $bound.target_sha256 -cne $record.target_sha256 -or
      $bound.context_sha256 -cne $record.context_sha256 -or $bound.fields.client_sha256 -cne $ApprovedClientHash) { throw 'VIA_IMMEDIATE_SIGN_BINDING' }
  $sign=$type.GetMethod('SignCompletedImmediateReceipt',[Reflection.BindingFlags]'Instance,NonPublic,Public')
  if ($null -eq $sign) { throw 'VIA_IMMEDIATE_SIGN_METHOD' }
  $arguments=New-Object 'object[]' 11
  $arguments[0]=$NativeSequence;$arguments[1]=$NativeRequest
  $arguments[2]=[string[]]@($bound.fields.Values);$arguments[3]=[string]$record.native_nonce
  $arguments[4]=$directory;$arguments[5]=$ApprovedClientHash
  $arguments[6]=$ReceiptX;$arguments[7]=$ReceiptY;$arguments[8]=$StatusX;$arguments[9]=$StatusY
  $arguments[10]=$LastJournalRevision
  for ($i=0;$i -lt $arguments.Length;$i++) {
    if ($null -ne $arguments[$i]) { $arguments[$i]=$arguments[$i].PSObject.BaseObject }
  }
  $frame=$sign.Invoke($producer.PSObject.BaseObject,$arguments)
  if ($frame -isnot [byte[]] -or $frame.Length -le 1 -or $frame.Length -gt 6144 -or $frame[$frame.Length-1] -ne 10) { throw 'VIA_IMMEDIATE_SIGN_FRAME' }
  return ,$frame
}

# Internal AFTER handoff. The authenticated host retains the original
# prepared state and sequence and independently revalidates peer and pins.
# Obtain a fresh foreground observation, never reuse the terminal digest.
function Get-ViaLocalImmediateAfterAttestation($Prepared,$NativeSequence,$NativeRequest,
    [string]$ApprovedClientHash,[string]$AttestationX,[string]$AttestationY,
    [string]$ReceiptX,[string]$ReceiptY,[string]$StatusX,[string]$StatusY) {
  if ($null -eq $Prepared -or $null -eq $NativeSequence -or $null -eq $NativeRequest -or
      $Prepared.producer_terminal_attempted -ne $true -or $null -eq $Prepared.producer_handle -or
      $Prepared.lease -isnot [IO.FileStream]) { throw 'VIA_IMMEDIATE_AFTER_STATE' }
  $lease=$Prepared.lease
  if ($lease.SafeFileHandle.IsClosed -or $lease.SafeFileHandle.IsInvalid -or
      -not [string]::Equals([IO.Path]::GetFullPath($lease.Name),[IO.Path]::GetFullPath($script:ResultJournal+'.lane-lock'),[StringComparison]::OrdinalIgnoreCase)) { throw 'VIA_IMMEDIATE_AFTER_LANE' }
  $record=$Prepared.binding
  if ($record.schema -cne 'via.native-local-pending-binding.v2' -or
      $record.state -cne 'PREPARED_UNCERTAIN_NO_REPLAY' -or $record.mode -cne 'LOCAL_ONLY' -or
      $record.engine_pid -ne $PID -or $record.device_id -cne [string]$ComputerId) { throw 'VIA_IMMEDIATE_AFTER_MARKER' }
  $directory=[IO.Path]::GetFullPath($MelDir)
  if ([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($script:ResultJournal)) -ine $directory) { throw 'VIA_IMMEDIATE_AFTER_PATH' }
  $type=$Prepared.producer_handle.GetType()
  if ($type.FullName -cne 'ViaLocalActionJournal+ProducerAdmission' -or
      $NativeSequence.GetType() -ne $type.Assembly.GetType('ViaLocalImmediateActionSequenceGuard',$true) -or
      $NativeRequest.GetType() -ne $type.Assembly.GetType('ViaLocalImmediateActionRequestV2',$true)) { throw 'VIA_IMMEDIATE_AFTER_TYPE' }
  $bound=Get-ViaLocalImmediateActivationBinding $record.activation_fields ([string]$record.native_nonce)
  if ($bound.payload_sha256 -cne $record.payload_sha256 -or $bound.target_sha256 -cne $record.target_sha256 -or
      $bound.context_sha256 -cne $record.context_sha256 -or $bound.fields.client_sha256 -cne $ApprovedClientHash) { throw 'VIA_IMMEDIATE_AFTER_BINDING' }
  $require=$type.GetMethod('RequireSignedReceiptAfterRequest',[Reflection.BindingFlags]'Instance,NonPublic,Public')
  $sign=$type.GetMethod('SignCompletedAfterAttestation',[Reflection.BindingFlags]'Instance,NonPublic,Public')
  if ($null -eq $require -or $null -eq $sign) { throw 'VIA_IMMEDIATE_AFTER_METHOD' }
  $null=$require.Invoke($Prepared.producer_handle.PSObject.BaseObject,[object[]]@($NativeSequence.PSObject.BaseObject,$NativeRequest.PSObject.BaseObject))
  $observed=Get-ViaLocalActivationAfterObservation $bound.fields
  $names=@('hwnd','pid','thread','session','creation_filetime','image_sha256','title_sha256','observed_unix_ms')
  $after=New-Object 'string[]' 8
  for ($i=0;$i -lt $names.Count;$i++) {
    if ($observed[$names[$i]] -isnot [string]) { throw 'VIA_IMMEDIATE_AFTER_OBSERVATION' }
    $after[$i]=$observed[$names[$i]]
  }
  $arguments=New-Object 'object[]' 13
  $arguments[0]=$NativeSequence;$arguments[1]=$NativeRequest;$arguments[2]=[string[]]@($bound.fields.Values)
  $arguments[3]=[string]$record.native_nonce;$arguments[4]=$after
  $arguments[5]=$directory;$arguments[6]=$ApprovedClientHash
  $arguments[7]=$AttestationX;$arguments[8]=$AttestationY
  $arguments[9]=$ReceiptX;$arguments[10]=$ReceiptY;$arguments[11]=$StatusX;$arguments[12]=$StatusY
  for ($i=0;$i -lt $arguments.Length;$i++) {
    if ($null -ne $arguments[$i]) { $arguments[$i]=$arguments[$i].PSObject.BaseObject }
  }
  $frame=$sign.Invoke($Prepared.producer_handle.PSObject.BaseObject,$arguments)
  if ($frame -isnot [byte[]] -or $frame.Length -le 1 -or $frame.Length -gt 6144 -or $frame[$frame.Length-1] -ne 10) { throw 'VIA_IMMEDIATE_AFTER_FRAME' }
  return ,$frame
}

# Historical V2 consultation only: original marker and terminal stay intact.
# The trusted native host supplies an independently retained marker digest,
# current binary pins, authenticated query and real terminal-evidence verifier.
# No execution, nonce consumption, lane acquisition or marker retirement.
function Get-ViaLocalImmediateTerminalEvidence($NativeJournal,$NativeQuery,$NativeVerifier,
    [string]$ExpectedMarkerHash,[string]$CurrentNativeHash,[string]$CurrentEngineHash) {
  if ($null -eq $NativeJournal -or $null -eq $NativeQuery -or $null -eq $NativeVerifier -or
      $ExpectedMarkerHash -cnotmatch '\A[0-9a-f]{64}\z' -or
      $CurrentNativeHash -cnotmatch '\A[0-9a-f]{64}\z' -or $CurrentEngineHash -cnotmatch '\A[0-9a-f]{64}\z') { throw 'VIA_IMMEDIATE_HISTORY_ARGUMENT' }
  if ([string]::IsNullOrWhiteSpace($MelDir) -or -not [IO.Path]::IsPathRooted($MelDir) -or
      [string]::IsNullOrWhiteSpace($ComputerId)) { throw 'VIA_IMMEDIATE_HISTORY_PATH' }
  $directory=[IO.Path]::GetFullPath($MelDir)
  $root=[IO.Path]::GetPathRoot($directory)
  if ($root -cnotmatch '^[A-Za-z]:\\$' -or ([IO.DriveInfo]::new($root)).DriveType -ne [IO.DriveType]::Fixed) { throw 'VIA_IMMEDIATE_HISTORY_PATH' }
  $part=[IO.DirectoryInfo]::new($directory)
  while ($null -ne $part) {
    if (-not $part.Exists -or ($part.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'VIA_IMMEDIATE_HISTORY_PATH' }
    $part=$part.Parent
  }
  $marker=Join-Path $directory 'via-local-slot-unreconciled.v1'
  if ([IO.File]::GetAttributes($marker) -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) { throw 'VIA_IMMEDIATE_HISTORY_MARKER_PATH' }
  $stream=[IO.FileStream]::new($marker,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
  $cipher=$null;$plain=$null
  try {
    if ($stream.Length -le 0 -or $stream.Length -gt 65536) { throw 'VIA_IMMEDIATE_HISTORY_MARKER_SIZE' }
    $cipher=New-Object 'byte[]' ([int]$stream.Length)
    $offset=0
    while ($offset -lt $cipher.Length) {
      $count=$stream.Read($cipher,$offset,$cipher.Length-$offset)
      if ($count -le 0) { throw 'VIA_IMMEDIATE_HISTORY_MARKER_TRUNCATED' }
      $offset+=$count
    }
    $sha=[Security.Cryptography.SHA256]::Create()
    try { $actual=[BitConverter]::ToString($sha.ComputeHash($cipher)).Replace('-','').ToLowerInvariant() }
    finally { $sha.Dispose() }
    if ($stream.Length -ne $cipher.Length -or $actual -cne $ExpectedMarkerHash) { throw 'VIA_IMMEDIATE_HISTORY_MARKER_PIN' }
    $plain=[Security.Cryptography.ProtectedData]::Unprotect($cipher,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
    $record=[Text.UTF8Encoding]::new($false,$true).GetString($plain) | ConvertFrom-Json -ErrorAction Stop
    $names=@('schema','state','device_id','action_id','attempt','payload_sha256','target_sha256','context_sha256',
      'native_nonce','engine_pid','engine_session','issued_unix','mode','activation_fields')
    if ($null -eq $record -or @($record.PSObject.Properties).Count -ne $names.Count) { throw 'VIA_IMMEDIATE_HISTORY_RECORD' }
    foreach ($name in $names) { if ($record.PSObject.Properties.Name -cnotcontains $name) { throw 'VIA_IMMEDIATE_HISTORY_RECORD' } }
    if ($record.schema -cne 'via.native-local-pending-binding.v2' -or $record.state -cne 'PREPARED_UNCERTAIN_NO_REPLAY' -or
        $record.mode -cne 'LOCAL_ONLY' -or $record.device_id -cne [string]$ComputerId -or
        $record.attempt -ne 1 -or $record.engine_pid -le 0 -or $record.engine_session -le 0 -or $record.issued_unix -le 0 -or
        $null -eq $record.activation_fields) { throw 'VIA_IMMEDIATE_HISTORY_RECORD' }
    $fields=[ordered]@{}
    foreach ($property in $record.activation_fields.PSObject.Properties) { $fields[$property.Name]=$property.Value }
    $bound=Get-ViaLocalImmediateActivationBinding $fields ([string]$record.native_nonce)
    if ($bound.payload_sha256 -cne $record.payload_sha256 -or $bound.target_sha256 -cne $record.target_sha256 -or
        $bound.context_sha256 -cne $record.context_sha256 -or $bound.fields.action_id -cne $record.action_id -or
        $bound.fields.session -cne $record.engine_session.ToString([Globalization.CultureInfo]::InvariantCulture)) { throw 'VIA_IMMEDIATE_HISTORY_BINDING' }
    $journalType=$NativeJournal.GetType()
    if ($journalType.FullName -cne 'ViaLocalActionJournal' -or
        $NativeQuery.GetType() -ne $journalType.Assembly.GetType('ViaLocalActionReceiptContract+Query',$true)) { throw 'VIA_IMMEDIATE_HISTORY_TYPE' }
    $read=$journalType.GetMethod('ReadVerifiedPreparedTerminal',[Reflection.BindingFlags]'Instance,NonPublic,Public')
    if ($null -eq $read -or $NativeVerifier.GetType() -ne $read.GetParameters()[5].ParameterType) { throw 'VIA_IMMEDIATE_HISTORY_VERIFIER' }
    $arguments=New-Object 'object[]' 6
    $arguments[0]=[string[]]@($bound.fields.Values);$arguments[1]=[string]$record.native_nonce
    $arguments[2]=$NativeQuery.PSObject.BaseObject;$arguments[3]=$CurrentNativeHash
    $arguments[4]=$CurrentEngineHash;$arguments[5]=$NativeVerifier.PSObject.BaseObject
    return $read.Invoke($NativeJournal.PSObject.BaseObject,$arguments)
  } finally {
    $stream.Dispose()
    if ($null -ne $cipher) { [Array]::Clear($cipher,0,$cipher.Length) }
    if ($null -ne $plain) { [Array]::Clear($plain,0,$plain.Length) }
  }
}

# A single durable pre-action intent is shared by the two polling lanes.
# Only its creating process can retire it on a matching terminal ACK.
# A restarted process must preserve it pending authorized reconciliation.
function Test-ViaExecutionIntentPending {
  try {
    [void][IO.File]::GetAttributes($script:ResultJournal + ".intent")
    return $true
  } catch {
    return ($_.Exception.GetBaseException() -isnot [IO.FileNotFoundException])
  }
}
function Start-ViaExecutionIntent([string]$Lane,[string]$RequestId) {
  if ($Lane -cnotin @("generic","signed") -or [string]::IsNullOrWhiteSpace($RequestId)) { throw "EXECUTION_INTENT_ID_INVALID" }
  if (Test-ViaExecutionIntentPending) { throw "EXECUTION_INTENT_PENDING" }
  $intent = @{schema="via.execution-intent.v1";device_id=$ComputerId;lane=$Lane;request_id=$RequestId;token=[Guid]::NewGuid().ToString("N")}
  Save-CommandResult $intent ($script:ResultJournal + ".intent")
  $script:LastGenericReceiptAckId = $null
  $script:LastSignedReceiptAckId = $null
  $script:OwnedExecutionIntent = $intent
}
function Complete-ViaExecutionIntent {
  $intent = $script:OwnedExecutionIntent
  if ($null -eq $intent) { return }
  $ackId = if ($intent.lane -ceq "generic") { $script:LastGenericReceiptAckId } else { $script:LastSignedReceiptAckId }
  if ([string]$ackId -cne [string]$intent.request_id) { return }
  $path = $script:ResultJournal + ".intent"
  $bytes = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($path),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  $stored = [Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
  if ($stored.schema -cne $intent.schema -or $stored.device_id -cne $intent.device_id -or $stored.lane -cne $intent.lane -or
      $stored.request_id -cne $intent.request_id -or $stored.token -cne $intent.token) { throw "EXECUTION_INTENT_MISMATCH" }
  [IO.File]::Delete($path)
  $script:OwnedExecutionIntent = $null
}
$script:OwnedExecutionIntent = $null
$script:LastGenericReceiptAckId = $null
$script:LastSignedReceiptAckId = $null
function Test-ViaCompanionClaimBlocked {
  return ($script:CompanionContext.IsVia -and ((Test-ViaLocalSlotQuarantined) -or (Test-ViaExecutionIntentPending)))
}

function Release-CompanionQueueBlockers {
  # Only the normal receipt reconciliation can retire evidence in a VIA profile.
  if ($script:CompanionContext.IsVia) { return }
  # Leftover intent, quarantine siblings and the native slot marker are evidence.
  # They must not stop the claim. Move them aside. Do not upload or replay them.
  $stamp = [Guid]::NewGuid().ToString("N")
  try {
    $marker = Join-Path $MelDir "via-local-slot-unreconciled.v1"
    if ([IO.File]::Exists($marker)) {
      $dest = $marker + ".released-" + $stamp
      if (-not [IO.File]::Exists($dest)) { [IO.File]::Move($marker, $dest) }
    }
  } catch {}
  try {
    $intent = $script:ResultJournal + ".intent"
    if ([IO.File]::Exists($intent)) {
      $dest = $intent + ".released-" + $stamp
      if (-not [IO.File]::Exists($dest)) { [IO.File]::Move($intent, $dest) }
    }
    $script:OwnedExecutionIntent = $null
  } catch {}
  try {
    $folder = [IO.Path]::GetDirectoryName($script:ResultJournal)
    $leaf = [IO.Path]::GetFileName($script:ResultJournal)
    foreach ($path in [IO.Directory]::EnumerateFiles($folder, ($leaf + ".quarantine-*"))) {
      $name = [IO.Path]::GetFileName($path)
      $dest = Join-Path $folder ($name.Replace(".quarantine-", ".released-quarantine-"))
      if (-not [IO.File]::Exists($dest)) { [IO.File]::Move($path, $dest) }
    }
  } catch {}
}


function Test-CompanionVersionNewer([string]$Current, [string]$Candidate) {
  $currentMatch = [regex]::Match($Current, '^\d+(?:\.\d+){0,3}')
  $candidateMatch = [regex]::Match($Candidate, '^\d+(?:\.\d+){0,3}')
  if (-not $currentMatch.Success -or -not $candidateMatch.Success) { return $false }
  $currentParts = $currentMatch.Value.Split('.')
  $candidateParts = $candidateMatch.Value.Split('.')
  $count = [Math]::Max($currentParts.Count, $candidateParts.Count)
  for ($i = 0; $i -lt $count; $i++) {
    $currentPart = 0
    $candidatePart = 0
    if ($i -lt $currentParts.Count) { [void][int]::TryParse($currentParts[$i], [ref]$currentPart) }
    if ($i -lt $candidateParts.Count) { [void][int]::TryParse($candidateParts[$i], [ref]$candidatePart) }
    if ($candidatePart -gt $currentPart) { return $true }
    if ($candidatePart -lt $currentPart) { return $false }
  }
  return $false
}
$script:CompanionAccessRecoveryAt = [datetime]::MinValue
function Invoke-CompanionAccessRecovery {
  if ($script:CompanionContext.IsLaboratory) { return }
  # Authenticated rescue for the existing PC connection. It never claims a
  # command and it never runs a shell. It moves the local blockers aside and,
  # when this server has a newer engine, installs that exact served script.
  try {
    $now = [datetime]::UtcNow
    if ($script:CompanionAccessRecoveryAt -ne [datetime]::MinValue -and ($now - $script:CompanionAccessRecoveryAt).TotalSeconds -lt 30) { return }
    $script:CompanionAccessRecoveryAt = $now
    $reply = Invoke-MelJson -Path "/api/computer/v1/access-recovery" -Method "POST" -Body @{ engine_version = $Version } -TimeoutSec 15
    if ($null -eq $reply -or $reply -is [array] -or $reply.ok -ne $true -or [string]$reply.schema -cne "mel.companion.access-recovery.v1") { return }
    if ($reply.release_blockers -eq $true) { Release-CompanionQueueBlockers }
    # VIA only runs the engine in its signed component inventory.
    if ($script:CompanionContext.IsVia) { return }
    if ($reply.engine_update_required -ne $true) { return }
    $offered = [string]$reply.engine_version
    if (-not (Test-CompanionVersionNewer $Version $offered)) { return }
    $target = Join-Path $MelDir "MEL-Computer-Companion.ps1"
    $installed = Get-Item -LiteralPath $target -Force -ErrorAction Stop
    if ($installed.PSIsContainer -or ($installed.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return }
    $temp = $target + ".recovery-" + [guid]::NewGuid().ToString("N") + ".ps1"
    try {
      Invoke-WebRequest -Uri "$Server/api/computer/v1/companion" -Headers (Headers) -OutFile $temp -TimeoutSec 30 -UseBasicParsing
      $downloaded = Get-Item -LiteralPath $temp -Force
      if ($downloaded.PSIsContainer -or ($downloaded.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $downloaded.Length -le 10000 -or $downloaded.Length -gt 4MB) { return }
      $engineText = [IO.File]::ReadAllText($temp)
      if ($engineText.IndexOf('function Send-' + 'Heartbeat') -lt 0 -or $engineText.IndexOf('function Perform-' + 'Step') -lt 0 -or $engineText.IndexOf('function Invoke-' + 'CompanionAccessRecovery') -lt 0) { return }
      $versionMatch = [regex]::Match($engineText, '(?m)^\$Version = "([^"]+)"')
      if (-not $versionMatch.Success -or $versionMatch.Groups[1].Value -cne $offered) { return }
      if (-not (Test-CompanionVersionNewer $Version $versionMatch.Groups[1].Value)) { return }
      $parseErrors = $null
      [void][System.Management.Automation.Language.Parser]::ParseFile($temp, [ref]$null, [ref]$parseErrors)
      if ($parseErrors.Count) { return }
      [IO.File]::Replace($temp, $target, [NullString]::Value)
      $script:MelExitRequested = $true
    } finally {
      if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue }
    }
  } catch {}
}

function Flush-CommandResult {
  # Historical quarantine is unresolved execution evidence. A missing active
  # journal alone cannot authorize another claim after a restart.
  try {
    $journalFolder = [IO.Path]::GetDirectoryName($script:ResultJournal)
    $journalLeaf = [IO.Path]::GetFileName($script:ResultJournal)
    $quarantine = [IO.Directory]::EnumerateFileSystemEntries($journalFolder,($journalLeaf + ".quarantine-*"),[IO.SearchOption]::TopDirectoryOnly).GetEnumerator()
    try {
      if ($quarantine.MoveNext()) {
        $script:CommandQueueState = "receipt_pending"
        $legacyPath = [string]$quarantine.Current
        # Identical ciphertext copies of one verified read-only receipt are
        # redundant evidence, not independent unresolved executions.
        # Bound the scan and keep distinct or unrecognized receipts blocked.
        $duplicates = [System.Collections.Generic.List[string]]::new()
        while ($quarantine.MoveNext()) {
          if ($duplicates.Count -ge 15) { return $false }
          $duplicates.Add([string]$quarantine.Current)
        }
        # The existing execution-cycle lease serializes both lanes. Recover
        # only an exact old observation with its original durable intent.
        # Neither an inventory nor a local claimed action is authorization.
        if ([IO.Path]::GetFileName($legacyPath) -cnotmatch ('^'+[regex]::Escape($journalLeaf)+'\.quarantine-[a-f0-9]{32}$')) { return $false }
        for ($dir=[IO.DirectoryInfo]::new($journalFolder);$null -ne $dir;$dir=$dir.Parent) {
          if (!$dir.Exists -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $false }
        }
        try {
          [void][IO.File]::GetAttributes($script:ResultJournal)
          return $false
        } catch {
          if ($_.Exception.GetBaseException() -isnot [IO.FileNotFoundException]) { return $false }
        }
        $intentPath = $script:ResultJournal + ".intent"
        if (-not [IO.File]::Exists($intentPath)) { return $false }
        foreach ($candidatePath in (@($legacyPath,$intentPath) + $duplicates.ToArray())) {
          $info=[IO.FileInfo]::new($candidatePath)
          if (!$info.Exists -or ($info.Attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) -or
              $info.Length -le 0 -or $info.Length -gt 16777216) { return $false }
        }
        $intentCipher=[IO.File]::ReadAllBytes($intentPath)
        $legacyCipher=[IO.File]::ReadAllBytes($legacyPath)
        if ($intentCipher.Length -gt 65536 -or $legacyCipher.Length -gt 16777216) { return $false }
        $legacyEncoded = [Convert]::ToBase64String($legacyCipher)
        foreach ($duplicatePath in $duplicates) {
          if ([IO.Path]::GetFileName($duplicatePath) -cnotmatch ('^'+[regex]::Escape($journalLeaf)+'\.quarantine-[a-f0-9]{32}$')) { return $false }
          if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($duplicatePath)) -cne $legacyEncoded) { return $false }
        }
        $intentPlain=[Security.Cryptography.ProtectedData]::Unprotect($intentCipher,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
        $legacyPlain=$null
        try {
          $stored=[Text.Encoding]::UTF8.GetString($intentPlain) | ConvertFrom-Json
          $legacyPlain=[Security.Cryptography.ProtectedData]::Unprotect($legacyCipher,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
          $legacy=[Text.Encoding]::UTF8.GetString($legacyPlain) | ConvertFrom-Json
        } finally {
          [Array]::Clear($intentPlain,0,$intentPlain.Length)
          if ($null -ne $legacyPlain) { [Array]::Clear($legacyPlain,0,$legacyPlain.Length) }
        }
        if ($null -eq $stored -or $stored -is [array] -or $stored.schema -isnot [string] -or $stored.schema -cne "via.execution-intent.v1" -or
            $stored.device_id -isnot [string] -or $stored.device_id -cne $ComputerId -or
            $stored.lane -isnot [string] -or $stored.lane -cne "generic" -or
            $stored.request_id -isnot [string] -or $stored.request_id -cnotmatch '^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$' -or
            $stored.token -isnot [string] -or $stored.token -cnotmatch '^[a-f0-9]{32}$') { return $false }
        if ($null -ne $script:OwnedExecutionIntent) {
          $owned=$script:OwnedExecutionIntent
          if ($owned.schema -cne $stored.schema -or $owned.device_id -cne $stored.device_id -or $owned.lane -cne $stored.lane -or
              $owned.request_id -cne $stored.request_id -or $owned.token -cne $stored.token) { return $false }
        }
        if ($null -eq $legacy -or $legacy -is [array] -or $legacy.command_id -isnot [string] -or
            $legacy.command_id -cne $stored.request_id -or $legacy.ok -isnot [bool] -or
            $null -eq $legacy.result -or $legacy.result.outputs -isnot [array] -or $legacy.result.outputs.Count -ne 1 -or
            $null -eq $legacy.result.outputs[0] -or $legacy.result.outputs[0].action -isnot [string] -or
            $legacy.result.outputs[0].action -cne "ui.snapshot") { return $false }
        # The read-only server proof includes only the command identifier.
        # Never upload the legacy result, retry the action or accept an ACK
        # that claims execution or grants clearance.
        $proof = Invoke-MelJson -Path "/api/computer/v1/result" -Method "POST" -Body @{
          command_id=$stored.request_id;receipt_recovery="historical-observation-check-v1"
        }
        if ($null -eq $proof -or $proof -is [array]) { return $false }
        $hasExecuted=if ($proof -is [System.Collections.IDictionary]) { $proof.Contains("executed") } else { $null -ne $proof.PSObject.Properties["executed"] }
        if (!$hasExecuted -or $null -ne $proof.executed -or $proof.ok -isnot [bool] -or !$proof.ok -or
            $proof.schema -isnot [string] -or $proof.schema -cne "mel.historical-observation-check.v1" -or
            $proof.command_id -isnot [string] -or $proof.command_id -cne $stored.request_id -or
            $proof.computer_id -isnot [string] -or $proof.computer_id -cne $ComputerId -or
            $proof.terminal_observation -isnot [bool] -or !$proof.terminal_observation -or
            $proof.verified -isnot [bool] -or $proof.verified -or
            $proof.clearance_granted -isnot [bool] -or $proof.clearance_granted) { return $false }
        # Keep the original encrypted bytes, and never overwrite an archive.
        # The existing observation-archive recovery path remains restart-safe
        # if the process exits between this move and intent retirement.
        if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($legacyPath)) -cne [Convert]::ToBase64String($legacyCipher) -or
            [Convert]::ToBase64String([IO.File]::ReadAllBytes($intentPath)) -cne [Convert]::ToBase64String($intentCipher)) { return $false }
        $archive=$script:ResultJournal + ".observation-archived-" + $stored.token
        # Validate all destinations before moving anything. Archive duplicates
        # first, leaving the canonical receipt and intent recoverable on crash.
        if (Test-Path -LiteralPath $archive) { return $false }
        foreach ($duplicatePath in $duplicates) {
          $destination = $script:ResultJournal + ".observation-duplicate-" + [IO.Path]::GetFileName($duplicatePath).Substring($journalLeaf.Length + 12)
          if (Test-Path -LiteralPath $destination) { return $false }
          if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($duplicatePath)) -cne $legacyEncoded) { return $false }
        }
        foreach ($duplicatePath in $duplicates) {
          $destination = $script:ResultJournal + ".observation-duplicate-" + [IO.Path]::GetFileName($duplicatePath).Substring($journalLeaf.Length + 12)
          [IO.File]::Move($duplicatePath,$destination)
        }
        [IO.File]::Move($legacyPath,$archive)
        $script:OwnedExecutionIntent=$stored
        $script:LastGenericReceiptAckId=$stored.request_id
        $script:CommandQueueState="completed"
        return $true
      }
    } finally { $quarantine.Dispose() }
  } catch {
    $script:CommandQueueState = "journal_read_failed"
    return $false
  }
  $receiptPath = $script:ResultJournal
  $recoveringObservation = $false
  $recoveryIntent = $null
  try {
    $attributes = [IO.File]::GetAttributes($receiptPath)
    if ($attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) {
      $script:CommandQueueState = "journal_read_failed"
      return $false
    }
  } catch {
    if ($_.Exception.GetBaseException() -isnot [IO.FileNotFoundException]) {
      $script:CommandQueueState = "journal_read_failed"
      return $false
    }
    # Resume only the archived observation bound to this durable intent.
    # Require the authenticated terminal server disposition again; never replay.
    try {
      $intentPath = $script:ResultJournal + ".intent"
      if (-not [IO.File]::Exists($intentPath)) { return $true }
      # Validate the local path and size before reading or decrypting it.
      for ($dir=[IO.DirectoryInfo]::new([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($intentPath)));$null -ne $dir;$dir=$dir.Parent) {
        if (!$dir.Exists -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $false }
      }
      $intentInfo=[IO.FileInfo]::new($intentPath)
      if (!$intentInfo.Exists -or ($intentInfo.Attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) -or
          $intentInfo.Length -le 0 -or $intentInfo.Length -gt 65536) { return $false }
      $intentCipherOriginal=[IO.File]::ReadAllBytes($intentPath)
      if ($intentCipherOriginal.Length -le 0 -or $intentCipherOriginal.Length -gt 65536) { return $false }
      $intentBytes = [Security.Cryptography.ProtectedData]::Unprotect($intentCipherOriginal,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
      try { $recoveryIntent = [Text.Encoding]::UTF8.GetString($intentBytes) | ConvertFrom-Json }
      finally { [Array]::Clear($intentBytes,0,$intentBytes.Length) }
      if ($null -eq $recoveryIntent -or $recoveryIntent -is [array] -or $recoveryIntent.schema -cne "via.execution-intent.v1" -or $recoveryIntent.device_id -cne $ComputerId -or
          $recoveryIntent.lane -cne "generic" -or $recoveryIntent.token -isnot [string] -or
          $recoveryIntent.token -cnotmatch "^[a-f0-9]{32}$" -or [string]::IsNullOrWhiteSpace($recoveryIntent.request_id)) { return $true }
      $receiptPath = $script:ResultJournal + ".observation-archived-" + $recoveryIntent.token
      if (-not [IO.File]::Exists($receiptPath)) {
        # An orphan intent can precede receipt creation. Only a terminal,
        # device-bound single read-only observation is recoverable without
        # its result. Do not recover signed or uncertain actions.
        if ($null -ne $script:OwnedExecutionIntent -or
            $recoveryIntent.request_id -isnot [string] -or
            $recoveryIntent.request_id -cnotmatch '^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$') { return $true }
        for ($dir=[IO.DirectoryInfo]::new([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($intentPath)));$null -ne $dir;$dir=$dir.Parent) {
          if (!$dir.Exists -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $false }
        }
        $info=[IO.FileInfo]::new($intentPath)
        if (!$info.Exists -or ($info.Attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) -or
            $info.Length -le 0 -or $info.Length -gt 65536) { return $false }
        $cipher=[IO.File]::ReadAllBytes($intentPath)
        $plain=[Security.Cryptography.ProtectedData]::Unprotect($cipher,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
        try {
          $current=[Text.Encoding]::UTF8.GetString($plain) | ConvertFrom-Json
          if ($null -eq $current -or $current -is [array] -or
              $current.schema -cne "via.execution-intent.v1" -or $current.device_id -cne $ComputerId -or
              $current.lane -cne "generic" -or $current.request_id -cne $recoveryIntent.request_id -or
              $current.token -cne $recoveryIntent.token) { return $false }
        } finally { [Array]::Clear($plain,0,$plain.Length) }
        if ($cipher.Length -gt 65536 -or
            [Convert]::ToBase64String($cipher) -cne [Convert]::ToBase64String($intentCipherOriginal)) { return $false }
        # The existing server proof is read-only and never grants execution.
        # Distinguish transport errors from unreadable local evidence.
        try {
          $proof=Invoke-MelJson -Path "/api/computer/v1/result" -Method "POST" -Body @{
            command_id=$current.request_id;receipt_recovery="historical-observation-terminal-v2"
          }
        } catch {
          $script:CommandQueueState="journal_delivery_failed"
          return $false
        }
        if ($null -eq $proof -or $proof -is [array]) { return $false }
        $hasExecuted=if ($proof -is [System.Collections.IDictionary]) { $proof.Contains("executed") } else { $null -ne $proof.PSObject.Properties["executed"] }
        if (!$hasExecuted -or $null -ne $proof.executed -or $proof.ok -isnot [bool] -or !$proof.ok -or
            $proof.schema -cne "mel.historical-observation-terminal.v2" -or
            $proof.terminal_kind -isnot [string] -or $proof.terminal_kind -cnotin @("expired","recorded") -or
            $proof.command_id -isnot [string] -or $proof.command_id -cne $current.request_id -or
            $proof.computer_id -isnot [string] -or $proof.computer_id -cne $ComputerId -or
            $proof.terminal_observation -isnot [bool] -or !$proof.terminal_observation -or
            $proof.verified -isnot [bool] -or $proof.verified -or
            $proof.clearance_granted -isnot [bool] -or $proof.clearance_granted) { return $false }
        # Preserve evidence byte-for-byte; never overwrite. All remaining
        # native slot and receipt admission gates are unchanged.
        $destination=$script:ResultJournal + ".observation-intent-archived-" + $current.token
        if (Test-Path -LiteralPath $destination) { return $false }
        if (([IO.File]::GetAttributes($intentPath) -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) -or
            [Convert]::ToBase64String([IO.File]::ReadAllBytes($intentPath)) -cne [Convert]::ToBase64String($cipher)) { return $false }
        [IO.File]::Move($intentPath,$destination)
        $script:CommandQueueState="completed"
        return $true
      }
      if ([IO.File]::GetAttributes($receiptPath) -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) { return $false }
      $recoveringObservation = $true
    } catch {
      $script:CommandQueueState = "journal_read_failed"
      return $false
    }
  }
  $failureState = "journal_read_failed"
  try {
    $encrypted = [System.IO.File]::ReadAllBytes($receiptPath)
    $bytes = [System.Security.Cryptography.ProtectedData]::Unprotect($encrypted,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    $body = [System.Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
    $failureState = "journal_delivery_failed"
    # Advertise recovery only on the wire, never rewrite the durable ciphertext.
    $singleObservation = ($null -ne $body.result -and $body.result.outputs -is [array] -and
      $body.result.outputs.Count -eq 1 -and $null -ne $body.result.outputs[0] -and
      $body.result.outputs[0].action -ceq "ui.snapshot")
    if ($recoveringObservation -and (!$singleObservation -or $body.command_id -cne $recoveryIntent.request_id)) { throw "COMPUTER_OBSERVATION_ARCHIVE_INTENT_MISMATCH" }
    if ($recoveringObservation) {
      # A durable archive is not a new result. On restart, recheck only its
      # terminal command identity; never upload the archived payload again.
      if ($body.command_id -isnot [string] -or $body.command_id -cnotmatch '^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$' -or
          $body.ok -isnot [bool] -or $recoveryIntent.request_id -isnot [string]) { throw "COMPUTER_OBSERVATION_ARCHIVE_INTENT_MISMATCH" }
      $ack = Invoke-MelJson -Path "/api/computer/v1/result" -Method "POST" -Body @{
        command_id=$body.command_id;receipt_recovery="historical-observation-check-v1"
      }
    } else {
      $recoveryMode = if ($singleObservation) { "observation-archive-v1" } else { "quarantine-v1" }
      $body | Add-Member -NotePropertyName receipt_recovery -NotePropertyValue $recoveryMode -Force
      $ack = Invoke-MelJson -Path "/api/computer/v1/result" -Method "POST" -Body $body
    }
    if ($null -eq $ack -or $ack.ok -isnot [bool] -or $ack.ok -ne $true) { throw "COMPUTER_RESULT_ACK_INVALID" }
    $failureState = "journal_cleanup_failed"
    # A missing disposition is the legacy success acknowledgment. An explicit
    # null, empty or contradictory disposition is not an acknowledgment.
    if ($ack -is [System.Collections.IDictionary]) {
      $hasDisposition = $ack.Contains("disposition")
      $hasExecuted = $ack.Contains("executed")
    } else {
      $hasDisposition = $null -ne $ack.PSObject.Properties["disposition"]
      $hasExecuted = $null -ne $ack.PSObject.Properties["executed"]
    }
    if ($recoveringObservation -and ($hasDisposition -or !$hasExecuted -or $null -ne $ack.executed -or
        $ack.schema -isnot [string] -or $ack.schema -cne "mel.historical-observation-check.v1" -or
        $ack.command_id -isnot [string] -or $ack.command_id -cne $body.command_id -or
        $ack.computer_id -isnot [string] -or $ack.computer_id -cne $ComputerId -or
        $ack.terminal_observation -isnot [bool] -or !$ack.terminal_observation -or
        $ack.verified -isnot [bool] -or $ack.verified -or
        $ack.clearance_granted -isnot [bool] -or $ack.clearance_granted)) { throw "COMPUTER_OBSERVATION_ARCHIVE_ACK_MISMATCH" }
    if ($hasDisposition -or $recoveringObservation) {
      # A terminal refusal is not an execution receipt. Keep the original
      # encrypted evidence in a unique sibling file; never replay the action.
      if (!$recoveringObservation -and ($ack.disposition -isnot [string] -or
          $ack.disposition -cnotin @("quarantine_terminal_receipt","discarded_expired_observation","archive_expired_observation") -or
          [string]$ack.command_id -cne [string]$body.command_id -or
          -not $hasExecuted -or $null -ne $ack.executed -or
          ($ack.disposition -cin @("quarantine_terminal_receipt","archive_expired_observation") -and
           ([string]$ack.computer_id -cne [string]$ComputerId -or
            $ack.verified -isnot [bool] -or $ack.verified -ne $false)))) {
        throw "COMPUTER_RESULT_RECOVERY_ACK_MISMATCH"
      }
      if ($recoveringObservation -or $ack.disposition -ceq "archive_expired_observation") {
        # Only the exact authenticated terminal disposition plus a matching
        # DPAPI execution intent may release this read-only observation.
        # After a restart the active result may still await its first ack.
        $intentPath = $script:ResultJournal + ".intent"
        if ([IO.File]::GetAttributes($intentPath) -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) {
          throw "COMPUTER_OBSERVATION_ARCHIVE_INTENT_MISMATCH"
        }
        $intentBytes = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($intentPath),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
        $stored = [Text.Encoding]::UTF8.GetString($intentBytes) | ConvertFrom-Json
        $owned = $script:OwnedExecutionIntent
        if ($null -eq $owned) { $owned = $stored }
        if (!$singleObservation -or $null -eq $owned -or
            $owned.schema -cne "via.execution-intent.v1" -or $owned.device_id -cne $ComputerId -or
            $owned.lane -cne "generic" -or $owned.request_id -cne $body.command_id -or
            $owned.token -isnot [string] -or $owned.token -cnotmatch "^[a-f0-9]{32}$") {
          throw "COMPUTER_OBSERVATION_ARCHIVE_INTENT_MISMATCH"
        }
        if ($recoveringObservation -and ($recoveryIntent.token -cne $stored.token -or
            $recoveryIntent.request_id -cne $stored.request_id -or $recoveryIntent.device_id -cne $stored.device_id -or
            $recoveryIntent.lane -cne $stored.lane -or $recoveryIntent.schema -cne $stored.schema)) {
          throw "COMPUTER_OBSERVATION_ARCHIVE_INTENT_MISMATCH"
        }
        if ($stored.schema -cne $owned.schema -or $stored.device_id -cne $owned.device_id -or
            $stored.lane -cne $owned.lane -or $stored.request_id -cne $owned.request_id -or
            $stored.token -cne $owned.token) { throw "COMPUTER_OBSERVATION_ARCHIVE_INTENT_MISMATCH" }
        $archive = $script:ResultJournal + ".observation-archived-" + $owned.token
        if ($recoveringObservation) {
          if ($receiptPath -cne $archive) { throw "COMPUTER_OBSERVATION_ARCHIVE_INTENT_MISMATCH" }
        } else {
          [IO.File]::Move($script:ResultJournal,$archive)
        }
        $script:OwnedExecutionIntent = $owned
        $script:LastGenericReceiptAckId = [string]$body.command_id
        $script:CommandQueueState = "completed"
        return $true
      }
      $archive = $script:ResultJournal + ".quarantine-" + [Guid]::NewGuid().ToString("N")
      [System.IO.File]::Move($script:ResultJournal,$archive)
      $script:CommandQueueState = "receipt_pending"
      Write-Warning "MEL_RESULT_QUARANTINED_TERMINAL"
      return $false
    }
    # After restart, a matching persisted read-only observation may be
    # reconciled only with the server's explicit already-recorded proof.
    # Preserve the active receipt on missing proof; never replay an action.
    if ($null -eq $script:OwnedExecutionIntent -and [IO.File]::Exists($script:ResultJournal + ".intent")) {
      if (!$singleObservation -or $body.ok -isnot [bool] -or !$body.ok -or
          $body.command_id -isnot [string] -or $body.command_id -cnotmatch '^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$' -or
          $ack.already_recorded -isnot [bool] -or !$ack.already_recorded -or
          $ack.schema -cne "mel.recorded-observation-ack.v1" -or
          $ack.command_id -cne $body.command_id -or $ack.computer_id -cne $ComputerId -or
          $ack.terminal_observation -isnot [bool] -or !$ack.terminal_observation -or
          $ack.clearance_granted -isnot [bool] -or $ack.clearance_granted) {
        throw "COMPUTER_RECORDED_OBSERVATION_PROOF_REQUIRED"
      }
      $intentPath = $script:ResultJournal + ".intent"
      for ($dir=[IO.DirectoryInfo]::new([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($intentPath)));$null -ne $dir;$dir=$dir.Parent) {
        if (!$dir.Exists -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "COMPUTER_RECORDED_OBSERVATION_PATH" }
      }
      $intentInfo = [IO.FileInfo]::new($intentPath)
      if (!$intentInfo.Exists -or ($intentInfo.Attributes -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) -or
          $intentInfo.Length -le 0 -or $intentInfo.Length -gt 65536) { throw "COMPUTER_RECORDED_OBSERVATION_INTENT" }
      $intentCipher = [IO.File]::ReadAllBytes($intentPath)
      $intentPlain = [Security.Cryptography.ProtectedData]::Unprotect($intentCipher,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
      try { $stored = [Text.Encoding]::UTF8.GetString($intentPlain) | ConvertFrom-Json }
      finally { [Array]::Clear($intentPlain,0,$intentPlain.Length) }
      if ($null -eq $stored -or $stored -is [array] -or $stored.schema -cne "via.execution-intent.v1" -or
          $stored.device_id -cne $ComputerId -or $stored.lane -cne "generic" -or
          $stored.request_id -isnot [string] -or $stored.request_id -cne $body.command_id -or
          $stored.token -isnot [string] -or $stored.token -cnotmatch '^[a-f0-9]{32}$') { throw "COMPUTER_RECORDED_OBSERVATION_INTENT" }
      $archive = $script:ResultJournal + ".observation-recorded-" + $stored.token
      if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($receiptPath)) -cne [Convert]::ToBase64String($encrypted)) { throw "COMPUTER_RECORDED_OBSERVATION_CHANGED" }
      if (![IO.File]::Exists($archive)) { [IO.File]::Copy($receiptPath,$archive,$false) }
      if (([IO.File]::GetAttributes($archive) -band ([IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint)) -or
          [Convert]::ToBase64String([IO.File]::ReadAllBytes($archive)) -cne [Convert]::ToBase64String($encrypted) -or
          [Convert]::ToBase64String([IO.File]::ReadAllBytes($intentPath)) -cne [Convert]::ToBase64String($intentCipher)) { throw "COMPUTER_RECORDED_OBSERVATION_CHANGED" }
      $script:OwnedExecutionIntent = $stored
    }
    # Retire an exactly owned generic intent while its acknowledged receipt
    # still exists. A crash before receipt deletion can only retry receipt
    # delivery, not execute the command again.
    if ($null -ne $script:OwnedExecutionIntent -and
        $script:OwnedExecutionIntent.lane -ceq "generic" -and
        $script:OwnedExecutionIntent.request_id -ceq [string]$body.command_id) {
      $script:LastGenericReceiptAckId = [string]$body.command_id
      Complete-ViaExecutionIntent
    }
    [System.IO.File]::Delete($script:ResultJournal)
    $script:LastGenericReceiptAckId = [string]$body.command_id
    return $true
  } catch {
    $script:CommandQueueState = $failureState
    Write-Warning "MEL_RESULT_DELIVERY_UNCONFIRMED"
    return $false
  }
}
function Submit-CommandResult($body) {
  if ($script:CompanionContext.IsLaboratory) { return (Submit-Max3LabMimoResult $body) }
  Save-CommandResult $body
  return Flush-CommandResult
}

# A command can span multiple steps. Cleanup is opt-in at the explicit
# command boundary, never inferred from an arbitrary desktop observation.
# Immutable per-launch journal. A pending launch without a trustworthy identity
# is never guessed from process names. A close attempt is fenced before WM_CLOSE.
function Read-AppCleanupJournal([string]$path) {
  $encrypted = [IO.File]::ReadAllBytes($path)
  $plain = [Security.Cryptography.ProtectedData]::Unprotect($encrypted,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  return ([Text.Encoding]::UTF8.GetString($plain) | ConvertFrom-Json)
}
function Get-AppCleanupJournalRoot {
  return ($script:ResultJournal + ".cleanup")
}
function Restore-CommandAppCleanup($scope) {
  $root = Get-AppCleanupJournalRoot
  if (-not [IO.Directory]::Exists($root)) { return }
  $intents = @(Get-ChildItem -LiteralPath $root -Filter "*.intent" -File -ErrorAction Stop | Select-Object -First 257)
  if ($intents.Count -gt 256) { $scope.skipped.Add(@{ status="cleanup_journal_scan_incomplete" }) }
  foreach ($file in @($intents | Select-Object -First 256)) {
    $base = $file.FullName.Substring(0,$file.FullName.Length - 7)
    try {
      $intent = Read-AppCleanupJournal $file.FullName
      if ([string]$intent.session_id -cne $scope.session_id -or [string]$intent.device_id -cne $ComputerId) { continue }
      if ([IO.File]::Exists($base + ".attempt")) {
        # No retry after an ambiguous close: it may have displayed a save dialog.
        # A passive identity check can retire journals whose process has exited.
        if ([IO.File]::Exists($base + ".owned")) {
          $old = Read-AppCleanupJournal ($base + ".owned")
          if ([string]$old.app -ceq "powershell" -and [int]$old.pid -gt 0 -and [long]$old.started_ticks -gt 0) {
            $observed = Get-Process -Id ([int]$old.pid) -ErrorAction SilentlyContinue
            $retired = $false
            try {
              $retired = ($null -eq $observed -or $observed.StartTime.ToUniversalTime().Ticks -ne [long]$old.started_ticks)
            } finally { if ($observed) { $observed.Dispose() } }
            if ($retired) {
              Remove-CompletedAppCleanupJournal $base
              $scope.skipped.Add(@{ app=$intent.app; status="already_exited"; journal_id=$file.BaseName })
              continue
            }
          }
        }
        $scope.skipped.Add(@{ app=$intent.app; status="previous_close_unconfirmed"; journal_id=$file.BaseName })
        continue
      }
      if (-not [IO.File]::Exists($base + ".owned")) {
        $scope.skipped.Add(@{ app=$intent.app; status="interrupted_launch_identity_unknown"; journal_id=$file.BaseName })
        continue
      }
      $owned = Read-AppCleanupJournal ($base + ".owned")
      if ([string]$intent.app -cne "powershell" -or [string]$owned.app -cne [string]$intent.app -or
          [int]$owned.pid -le 0 -or [long]$owned.started_ticks -le 0) { throw "CLEANUP_JOURNAL_INVALID" }
      $scope.owned.Add(@{ app=$owned.app; pid=[int]$owned.pid; started_ticks=[long]$owned.started_ticks; journal=$base })
    } catch { $scope.skipped.Add(@{ status="cleanup_journal_unreadable"; journal_id=$file.BaseName }) }
  }
}
function Remove-CompletedAppCleanupJournal([string]$base) {
  if ([string]::IsNullOrWhiteSpace($base)) { return }
  # Remove intent first so a crash here cannot replay a completed close.
  try { [IO.File]::Delete($base + ".intent") } catch { Write-Warning "CLEANUP_JOURNAL_DELETE_FAILED"; return }
  # Retain the ownership and attempt fences if intent deletion was not verified.
  if ([IO.File]::Exists($base + ".intent")) { Write-Warning "CLEANUP_JOURNAL_DELETE_UNCONFIRMED"; return }
  foreach ($suffix in @(".owned",".attempt")) {
    try { [IO.File]::Delete($base + $suffix) } catch { Write-Warning "CLEANUP_JOURNAL_DELETE_FAILED" }
  }
}

function Start-CommandOwnedApp([string]$app,[string]$exe) {
  $scope = $script:CommandAppCleanup
  if ($null -eq $scope) { Start-Process $exe -ErrorAction Stop; return }
  $name = [IO.Path]::GetFileNameWithoutExtension($exe)
  # Shell/browsers and modern single-instance apps may reuse an existing
  # process or tab. In that case do not infer ownership of a window.
  if ($app -ine "powershell") {
    Start-Process $exe -ErrorAction Stop
    $scope.skipped.Add(@{ app=$app; status="untracked_shared_app" })
    return
  }
  $before = @(Get-Process -Name $name -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
  $journal = Join-Path (Get-AppCleanupJournalRoot) ([Guid]::NewGuid().ToString("N"))
  Save-CommandResult @{ session_id=$scope.session_id; device_id=$ComputerId; app=$app } ($journal + ".intent")
  $launchAt = [DateTime]::UtcNow
  $p = Start-Process $exe -PassThru -ErrorAction Stop
  if ($null -eq $p) {
    $scope.skipped.Add(@{ app=$app; status="untracked_launch" })
    return
  }
  try {
    $started = $p.StartTime.ToUniversalTime()
    if ($p.Id -eq $PID -or $before -contains $p.Id -or $started -lt $launchAt -or $p.ProcessName -ine $name) {
      $scope.skipped.Add(@{ app=$app; status="untracked_identity" })
      return
    }
    $entry = @{ app=$app; pid=$p.Id; started_ticks=$started.Ticks; journal=$journal }
    $scope.owned.Add($entry)
    Save-CommandResult $entry ($journal + ".owned")
  } catch {
    $scope.skipped.Add(@{ app=$app; status="untracked_identity" })
  } finally { $p.Dispose() }
}

function Complete-CommandAppCleanup([string]$commandId) {
  $scope = $script:CommandAppCleanup
  if ($null -eq $scope) { return }
  # Detach first: receipt retries and error paths must not close twice.
  $script:CommandAppCleanup = $null
  $results = @($scope.skipped.ToArray())
  foreach ($entry in $scope.owned) {
    $row = @{ app=$entry.app; pid=$entry.pid; status="pending" }
    $p = $null
    try {
      $p = Get-Process -Id $entry.pid -ErrorAction SilentlyContinue
      if ($null -eq $p) { $row.status="already_exited" }
      elseif ($p.StartTime.ToUniversalTime().Ticks -ne $entry.started_ticks) { $row.status="identity_changed" }
      else {
        $p.Refresh()
        $hwnd = $p.MainWindowHandle
        if ($hwnd -eq [IntPtr]::Zero) { $row.status="no_dedicated_window" }
        else {
          Assert-ActiveRemoteCommand $commandId
          [void](Resolve-App $entry.app)
          $p.Refresh()
          if ($p.HasExited -or $p.StartTime.ToUniversalTime().Ticks -ne $entry.started_ticks -or $p.MainWindowHandle -ne $hwnd) {
            $row.status="identity_changed"
          } else {
            # Atomic create-new fence, also across companion engine restarts.
            Save-CommandResult @{ pid=$entry.pid; started_ticks=$entry.started_ticks; window_handle=$hwnd.ToInt64().ToString() } ($entry.journal + ".attempt")
            [void](Close-AppGracefully $entry.app ($hwnd.ToInt64().ToString()) $commandId ([uint32]$entry.pid) ([long]$entry.started_ticks))
            if ($p.WaitForExit(750)) { $row.status="closed" }
            else {
              [uint32]$remainingPid = 0
              $remainingThread = [MelNative]::GetWindowThreadProcessId($hwnd,[ref]$remainingPid)
              if ($remainingThread -eq 0) { $row.status="window_closed" }
              else { $row.status="close_requested_unconfirmed" }
            }
          }
        }
      }
    } catch { $row.status="cleanup_blocked"; $row.reason=[string]$_.Exception.Message }
    finally { if ($p) { $p.Dispose() } }
    if ($row.status -in @("closed","window_closed","already_exited","identity_changed")) {
      Remove-CompletedAppCleanupJournal $entry.journal
    }
    $results += ,$row
  }
  return @{ resources=$results; complete=(@($results | Where-Object { $_.status -notin @("closed","window_closed","already_exited") }).Count -eq 0) }
}

$script:CommandAppCleanup = $null

function Assert-CompanionLabPlan($plan) {
  if ($null -eq $plan -or $plan -is [array] -or
      $plan.schema -cne "mel.sovereignty.local-command/v1" -or
      $plan.origin_engine -cne "MAX3" -or
      $plan.internal_executor -isnot [bool] -or -not $plan.internal_executor -or
      $plan.owner_authorized -isnot [bool] -or -not $plan.owner_authorized -or
      $plan.steps -isnot [array] -or $plan.steps.Count -ne 1 -or
      $null -eq $plan.steps[0] -or
      [string]$plan.steps[0].action -cnotin @("sovereignty.ai.invoke","sovereignty.source_control.max3_audit")) {
    throw "MAX3_LAB_PLAN_INVALID"
  }
}

function Process-Command($command) {
  $outputs = @()
  $resultSubmissionStarted = $false
  $cleanupReceipt = $null
  $script:CommandAppCleanup = $null
  $isRemoteGui = [string]$command.plan.schema -in @('mel.devices.computer-use.v1','mel.devices.pc-control.v1')
  try {
    if ($script:CompanionContext.IsLaboratory) { Assert-CompanionLabPlan $command.plan }
    if ([string]$command.plan.schema -eq 'mel.devices.computer-use.v1' -and $command.plan.cleanup_on_completion -eq $true) {
      if ([string]::IsNullOrWhiteSpace([string]$command.session_id) -or [string]$command.session_id -cne [string]$command.plan.session_id) {
        throw "CLEANUP_SESSION_MISMATCH"
      }
      Assert-ActiveRemoteCommand ([string]$command.id)
      $script:CommandAppCleanup = @{ session_id=[string]$command.session_id; owned=[System.Collections.Generic.List[object]]::new(); skipped=[System.Collections.Generic.List[object]]::new() }
      Restore-CommandAppCleanup $script:CommandAppCleanup
    }
    if ([string]$command.plan.schema -eq 'mel.companion.desktop-view-request/v1' -or [string]$command.plan.action -eq 'desktop.view.request') {
      if ([string]$command.plan.schema -ne 'mel.companion.desktop-view-request/v1' -or
          [string]$command.plan.action -ne 'desktop.view.request' -or
          $command.plan.screen_capture_only -ne $true -or
          $command.plan.requires_local_stop -ne $true -or
          [string]$command.plan.device_id -ne $ComputerId -or
          [string]$command.plan.session_id -eq '') { throw 'DESKTOP_VIEW_PLAN_INVALID' }
      # The owner has already opted in on this PC via remote_access_enabled.
      # Do NOT display an interactive dialog on each remote request.
      Assert-UnattendedCapturePermission
      Assert-ActiveRemoteCommand ([string]$command.id)
      $expiry = [long]$command.plan.expires_at
      $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
      if ($expiry -le $now -or $expiry -gt ($now + 300000)) { throw 'DESKTOP_VIEW_CONSENT_EXPIRED' }
      Assert-UnattendedCapturePermission
      if ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge $expiry) { throw 'DESKTOP_VIEW_CONSENT_EXPIRED' }
      $shot = Upload-Screenshot ([string]$command.id)
      if ([string]$shot.key -eq '' -or [string]$shot.view_url -eq '' -or [string]$shot.key -notlike "computer/screenshots/$ComputerId/*") { throw 'DESKTOP_VIEW_UPLOAD_UNCONFIRMED' }
      $outputs += ,@{ action='desktop.view.request'; screenshot_key=$shot.key; view_url=$shot.view_url; screen_bounds=$shot.screen_bounds }
      Assert-ActiveRemoteCommand ([string]$command.id)
      $body = @{ command_id=$command.id; ok=$true; result=@{ outputs=$outputs; capture_count=1 } }
      $resultSubmissionStarted = $true
      [void](Submit-CommandResult $body)
      return
    }
    foreach ($step in @($command.plan.steps)) {
      if ($isRemoteGui) { Assert-ActiveRemoteCommand ([string]$command.id) }
      $outputs += ,(Perform-Step $step ([string]$command.id) ([string]$command.plan.schema))
    }
    if ($isRemoteGui) { Assert-ActiveRemoteCommand ([string]$command.id) }
    $cleanupReceipt = Complete-CommandAppCleanup ([string]$command.id)
    $activeWindow = if ($script:CompanionContext.IsLaboratory) { $null } else { Active-Window }
    $body = @{ command_id=$command.id; ok=$true; result=@{ outputs=$outputs; active_window=$activeWindow } }
    if ($null -ne $cleanupReceipt) { $body.result.cleanup=$cleanupReceipt }
    $resultSubmissionStarted = $true
    [void](Submit-CommandResult $body)
  } catch {
    # A delivery failure is not an execution failure. Preserve the durable terminal
    # outcome and let the outer polling loop retry its acknowledgement.
    # A failed durable write may leave no file at all; do not turn an already
    # completed operation into a synthetic execution failure in that case.
    if ($resultSubmissionStarted -or [System.IO.File]::Exists($script:ResultJournal)) { throw }
    $code = [string]$_.Exception.Message
    $cleanupReceipt = Complete-CommandAppCleanup ([string]$command.id)
    $body = @{ command_id=$command.id; ok=$false; error_code=$code; result=@{ outputs=$outputs } }
    if ($null -ne $cleanupReceipt) { $body.result.cleanup=$cleanupReceipt }
    [void](Submit-CommandResult $body)
  } finally { $script:CommandAppCleanup = $null }
}

$trayResources = $null

function Start-HiddenImageEngine {
  if ($script:CompanionContext.IsLaboratory) { return }
  try {
    try {
      Invoke-WebRequest 'http://127.0.0.1:7860/sdapi/v1/sd-models' -UseBasicParsing -TimeoutSec 2 | Out-Null
      return
    } catch {}
    $roots = @()
    if ($config.PSObject.Properties.Name -contains 'image_engine_dir' -and -not [string]::IsNullOrWhiteSpace([string]$config.image_engine_dir)) {
      $roots += [string]$config.image_engine_dir
    }
    $roots += (Join-Path $env:USERPROFILE 'stable-diffusion-webui')
    foreach ($root in $roots) {
      $python = Join-Path $root 'venv\Scripts\python.exe'
      $launch = Join-Path $root 'launch.py'
      if (-not (Test-Path -LiteralPath $python -PathType Leaf)) { continue }
      if (-not (Test-Path -LiteralPath $launch -PathType Leaf)) { continue }
      $psi = New-Object System.Diagnostics.ProcessStartInfo
      $psi.FileName = $python
      $psi.Arguments = '"' + $launch + '" --api --skip-python-version-check'
      $psi.WorkingDirectory = $root
      $psi.UseShellExecute = $false
      $psi.CreateNoWindow = $true
      $psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
      [void][System.Diagnostics.Process]::Start($psi)
      return
    }
  } catch {}
}

try { Start-HiddenImageEngine } catch {}
if (-not $NoTrayUi) { $trayResources = New-MelTrayIcon }
elseif (-not $Headless -and [Environment]::UserInteractive -and
        (Get-SignedControlGrant) -and -not (Get-SignedControlGrant -Extended)) {
  # A native launcher can update the engine without updating its permissions UI.
  # Offer the existing local opt-in. The old grant keeps its original scope.
  $trayResources = New-MelTrayIcon -GrantRecovery
}
$script:SupervisionHeartbeatAt = Get-Date "2000-01-01"
$script:ExpressUiWatch = $null
try {
while (-not $script:MelExitRequested) {
  if ($ParentPid -gt 0 -and -not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { break }
  $executionCycle = $null
  $retryDelayMs = 0
  try {
    $failureState = "supervision_failed"
    Update-CompanionSupervision
    $failureState = "execution_cycle_unavailable"
    $cycleAcquisition = Enter-ViaExecutionCycleWithRetry
    $executionCycle = $cycleAcquisition.lease
    # Keep a bounded, non-secret diagnostic for the exact poll cycle. Its
    # cycle_id is stable across acquisitions; each attempt has its own ID.
    $script:LastExecutionCycleAcquisition = [pscustomobject]@{
      status=$cycleAcquisition.status; code=$cycleAcquisition.code
      cycle_id=$cycleAcquisition.cycle_id; attempts=$cycleAcquisition.attempts
      attempt_ids=@($cycleAcquisition.attempt_ids)
    }
    if ($null -eq $executionCycle) {
      $script:CommandQueueState = if ($cycleAcquisition.status -ceq "CONTENTION_RETRY_EXHAUSTED") { "execution_cycle_contention_retry_exhausted" } else { "execution_cycle_unavailable" }
      Invoke-CompanionAccessRecovery
      $retryDelayMs = 2000
      continue
    }
    Release-CompanionQueueBlockers
    Invoke-CompanionAccessRecovery
    $failureState = "proposal_poll_failed"
    $proposalWait = if ($script:ProposalWakeSocket.State -ne [System.Net.WebSockets.WebSocketState]::Open -and [DateTime]::UtcNow -lt $script:SignedProposalActiveUntil) { 900 } else { 0 }
    $proposalCycle = [System.Diagnostics.Stopwatch]::StartNew()
    # Drain both journals before either lane can claim a new action.
    # Evaluate independently so one pending receipt cannot starve the other.
    $script:LastGenericReceiptAckId = $null
    $script:LastSignedReceiptAckId = $null
    $genericReceiptReady = Flush-CommandResult
    $signedReceiptReady = if ($script:CompanionContext.IsLaboratory) { $true } else { Flush-SignedProposalReceipt }
    Complete-ViaExecutionIntent
    if (-not $genericReceiptReady -or -not $signedReceiptReady) {
      # Flush-CommandResult already sets a precise bounded failure state.
      # Do not erase historical quarantine or a journal failure with a generic state.
      if ($genericReceiptReady) { $script:CommandQueueState = "receipt_pending" }
      $retryDelayMs = 2000
      continue
    }
    if (Test-ViaCompanionClaimBlocked) {
      $script:CommandQueueState = "receipt_pending"
      $retryDelayMs = 2000
      continue
    }
    Poll-SignedProposalOnce $proposalWait
    # A signed action may have produced a new unacknowledged receipt.
    if (-not $script:CompanionContext.IsLaboratory -and -not (Flush-SignedProposalReceipt)) {
      $script:CommandQueueState = "receipt_pending"
      $retryDelayMs = 2000
      continue
    }
    if (-not (Flush-CommandResult)) { $retryDelayMs = 2000; continue }
    Complete-ViaExecutionIntent
    if (Test-ViaCompanionClaimBlocked) {
      $script:CommandQueueState = "receipt_pending"
      $retryDelayMs = 2000
      continue
    }
    $failureState = "claim_failed"
    $reply = Invoke-MelJson -Path "/api/computer/v1/commands" -Method "GET"
    if ($null -eq $reply -or $reply.ok -isnot [bool] -or $reply.ok -ne $true) { throw "COMPUTER_CLAIM_ACK_INVALID" }
    $script:LocalStatusRemoteHalted = ($reply.halted -eq $true)
    if ($script:LocalStatusRemoteHalted) {
      $script:CommandQueueState = "halted"
      Publish-DevExecutorView
      $retryDelayMs = 2000
      continue
    }
    if ($null -ne $reply.command) {
      $failureState = "processing_failed"
      $script:CommandQueueState = "executing"
      Start-ViaExecutionIntent "generic" ([string]$reply.command.id)
      Process-Command $reply.command
      Complete-ViaExecutionIntent
      if ($script:CommandQueueState -eq "executing") { $script:CommandQueueState = "completed" }
      continue
    }
    $script:CommandQueueState = "idle"
    Invoke-ViaEnginePreviewOnce
  } catch {
    $script:CommandQueueState = $failureState
    $retryDelayMs = 3000
    continue
  } finally {
    # Never reserve the PC while waiting to retry a claim or receipt.
    # The durable intent/journals and quarantine veto remain authoritative.
    if ($null -ne $executionCycle) { $executionCycle.Dispose() }
    if ($retryDelayMs -gt 0) { Start-Sleep -Milliseconds $retryDelayMs }
  }
  $idleDelay = if ($proposalWait -gt 0 -and $proposalCycle) { [Math]::Max(200, 1200 - [int]$proposalCycle.ElapsedMilliseconds) } else { 1200 }
  Wait-ProposalWake $idleDelay
}
} finally {
if ($script:ExpressUiWatch) { $script:ExpressUiWatch.Dispose() }
Close-ProposalWake
Stop-DevExecutor
Publish-DevExecutorView
if ($script:MelPanel -and -not $script:MelPanel.IsDisposed) { $script:MelPanel.Close(); $script:MelPanel.Dispose() }
if ($trayResources) {
  try { $trayResources.notify.Visible = $false } catch {}
  try { $trayResources.notify.Dispose() } catch {}
  try { $trayResources.menu.Dispose() } catch {}
  try { $trayResources.icon.Dispose() } catch {}
  try { $trayResources.bitmap.Dispose() } catch {}
}

}
