param(
  [switch]$Run
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Security
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Net.Http

$MelDir = Join-Path $env:LOCALAPPDATA "MEL"
$ConfigPath = Join-Path $MelDir "computer.json"

if (-not (Test-Path $ConfigPath)) {
  Write-Error "Configuration MEL absente. Lancez d'abord MEL-Computer-Setup.ps1."
  exit 2
}

$config = Get-Content -Raw -Encoding UTF8 $ConfigPath | ConvertFrom-Json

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
$Version = "1.5.4"
$Headless = $env:MEL_COMPANION_HEADLESS -eq "1"
$ParentPid = 0
[void][int]::TryParse([string]$env:MEL_COMPANION_PARENT_PID,[ref]$ParentPid)
$script:MelExitRequested = $false
$script:MelTrayIcon = $null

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

function New-MelTrayIcon {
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
  [void]$menu.Items.Add("-")
  $quit = $menu.Items.Add("Quitter")

  $notify = New-Object System.Windows.Forms.NotifyIcon
  $notify.Icon = $icon
  $notify.Text = "MEL Companion"
  $notify.ContextMenuStrip = $menu
  $notify.Visible = $true

  $open.add_Click({ Open-MelUi })
  $panel.add_Click({ Show-MelTrayPanel })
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
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, int data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hwnd, ref POINT point);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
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

function Invoke-MelJson {
  param(
    [Parameter(Mandatory=$true)][string]$Path,
    [ValidateSet("GET","POST")][string]$Method = "GET",
    $Body = $null,
    [ValidateRange(1,20)][int]$TimeoutSec = 20
  )
  $uri = "$Server$Path"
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


# Signed proposal lifecycle (owner confirmation required; fail closed).
$script:SignedProposalKey = $null
$script:SignedProposalCapabilitiesAt = [DateTime]::MinValue

function ConvertFrom-HexBytes([string]$Hex) {
  if ($Hex -notmatch '^(?:[0-9a-f]{2})+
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
    engine_heartbeat_at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    remote_access_enabled = $remoteEnabled
    local_compute_enabled = $localComputeEnabled
    local_compute_gpu_enabled = ($localComputeEnabled -and $localGpuEnabled)
    hostname = $env:COMPUTERNAME
    user = $env:USERNAME
    screen = @{ x=$bounds.X; y=$bounds.Y; width=$bounds.Width; height=$bounds.Height }
    active_window = (Active-Window)
    dev_executor = @{ status = $executorStatus; heartbeat_at = $script:DevExecutorLastHeartbeat }
  }
  if ($null -eq $script:HeartbeatFailures) { $script:HeartbeatFailures = 0 }
  $diag = @{ last_error_code = [string]$script:HeartbeatLastError; http_ms = 0; engine_process_running = $true; consecutive_failures = [int]$script:HeartbeatFailures }
  $body.heartbeat_diag = $diag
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

function Capture-PngBytes([System.Drawing.Rectangle]$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen) {
  if ($bounds.Width -le 0 -or $bounds.Height -le 0) { throw "SCREENSHOT_DIMENSIONS_INVALID" }
  $bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bmp.Size)
  } finally { $g.Dispose() }

  try {
    # Server rejects captures above 5 MiB. Keep the whole virtual desktop;
    # progressively shrink large PNGs instead of sending an oversized payload.
    $maxBytes = 5 * 1024 * 1024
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
        } finally { $ms.Dispose() }
      } finally {
        if ($null -ne $scaled) { $scaled.Dispose() }
      }
      $scale *= 0.72
    }
    throw "SCREENSHOT_SIZE_LIMIT_EXCEEDED"
  } finally { $bmp.Dispose() }
}

function Upload-Screenshot([string]$commandId) {
  # Preserve the original virtual-screen geometry even when PNG size limits force downscaling.
  Assert-LocalRemoteAccess
  $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
  [byte[]]$bytes = Capture-PngBytes $bounds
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
  [byte[]]$bytes = Capture-PngBytes $bounds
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

function Type-Text([string]$text) {
  $old = $null
  $hadOld = $false
  try {
    $old = Get-Clipboard -Raw -ErrorAction Stop
    $hadOld = $true
  } catch {}
  try {
    Set-Clipboard -Value $text
    [System.Windows.Forms.SendKeys]::SendWait("^v")
  } finally {
    if ($hadOld) {
      try { Set-Clipboard -Value $old } catch {}
    }
  }
}

function Resolve-App([string]$app) {
  $a = $app.Trim().ToLowerInvariant()
  $allowed = @($config.allowed_apps | ForEach-Object { ([string]$_).ToLowerInvariant() })
  if ($allowed -notcontains $a) { throw "APP_OUTSIDE_LOCAL_ALLOWLIST" }
  switch ($a) {
    "notepad" { return "notepad.exe" }
    "calculator" { return "calc.exe" }
    "explorer" { return "explorer.exe" }
    "msedge" { return "msedge.exe" }
    "chrome" { return "chrome.exe" }
    "firefox" { return "firefox.exe" }
    default { throw "APP_NOT_MAPPED" }
  }
}

function Resolve-AllowedPath([string]$path) {
  if ([string]::IsNullOrWhiteSpace($path)) { throw "FILE_PATH_REQUIRED" }
  $full = [IO.Path]::GetFullPath($path)
  if ($full.StartsWith("\\")) { throw "NETWORK_PATH_NOT_ALLOWED" }
  $roots = @($config.allowed_paths | ForEach-Object {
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

function Close-AppGracefully([string]$app) {
  $exe = Resolve-App $app
  $name = [IO.Path]::GetFileNameWithoutExtension($exe)
  $closed = 0
  foreach ($p in @(Get-Process -Name $name -ErrorAction SilentlyContinue)) {
    try {
      if ($p.MainWindowHandle -ne 0 -and $p.CloseMainWindow()) { $closed++ }
    } catch {}
  }
  return $closed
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
  $base = if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) { Join-Path $env:USERPROFILE "AppData\Local" } else { $env:LOCALAPPDATA }
  $root = Join-Path $base "MEL\Sovereignty"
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

function Perform-SovereigntySourceControl([string]$operation,$payload) {
  $repository = [string]$payload.repository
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


function Get-SovereigntyLocalAiState {
  param([switch]$NoBootstrap,[string]$Profile="light")
  $base = "http://127.0.0.1:11434"
  $requested = ([string]$env:MEL_LOCAL_AI_MODEL).Trim()
  $bootstrapModel = if ([string]::IsNullOrWhiteSpace($requested)) { "qwen2.5:1.5b" } else { $requested }

  $tags = Test-SovereigntyLocalAiEndpoint 4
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
    if (-not [string]::IsNullOrWhiteSpace($requested)) {
      $eligible = @($eligible | Where-Object { [string]$_.name -eq $requested })
    }
    if ($eligible.Count -lt 1) { throw "SOVEREIGNTY_AI_LOCAL_MODEL_OVER_BUDGET_OR_NOT_INSTALLED" }
    $model = [string]$eligible[0].name

    # Do not start a large model when the PC has no safe RAM reserve.
    try {
      $os = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop
      $freeMb = [double]$os.FreePhysicalMemory / 1024.0
      $needMb = ([double]$eligible[0].size / (1024.0*1024.0)) + 1024.0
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

  return @{ endpoint=$base; model=[string]$model; installed_models=$models }
}


function Get-LocalComputeProfile {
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
  try {
    $saved = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
    return ($saved.local_compute_enabled -eq $true -and $saved.local_compute_gpu_enabled -eq $true)
  } catch { return $false }
}

function Invoke-OllamaWithCooperativeCancel([string]$uri,[string]$json,[int]$timeoutSec,[string]$profile,[bool]$gpuConsent,[long]$deadlineMs) {
  # Native PowerShell Invoke-RestMethod is blocking. Use cancellable local
  # HttpClient I/O and re-check the owner's config while Ollama generates.
  # Cancellation is requested at the HTTP transport, not falsely asserted
  # as proof that the model has stopped processing.
  $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $maxMs = [long]([Math]::Max(1,[Math]::Min(80,$timeoutSec)) * 1000)
  $endMs = if ($deadlineMs -gt 0) { [Math]::Min($deadlineMs,$nowMs+$maxMs) } else { $nowMs+$maxMs }
  if ($endMs -le $nowMs) { throw "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED" }
  $client = New-Object System.Net.Http.HttpClient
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
      Start-Sleep -Milliseconds 300
    }
    $httpResponse = $pending.GetAwaiter().GetResult()
    try {
      if (-not $httpResponse.IsSuccessStatusCode) { throw "SOVEREIGNTY_AI_LOCAL_HTTP_FAILED" }
      $responseText = $httpResponse.Content.ReadAsStringAsync().GetAwaiter().GetResult()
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
      return ConvertFrom-Json -InputObject $responseText
    } finally { $httpResponse.Dispose() }
  } finally {
    $cts.Dispose()
    $content.Dispose()
    $client.Dispose()
  }
}

function Assert-SovereigntyAiPreflight([string]$operation,$payload,[string]$profile) {
  # An expired queued request must not bootstrap or download a local model.
  # Older direct owner commands without deadlines retain their existing
  # behavior, while server-originated jobs always carry a bounded deadline.
  if ($operation -ne "invoke") { return }
  $deadline = 0L
  try { $deadline = [long]$payload.owner_inference_deadline_ms } catch {}
  if ($deadline -gt 0 -and [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge $deadline) {
    throw "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED"
  }
  if ((Get-LocalComputeProfile) -ne $profile) { throw "LOCAL_COMPUTE_PROFILE_CHANGED" }
}

function Perform-SovereigntyAi([string]$operation,$payload) {
  # Check owner consent and any deadline before Ollama bootstrap/install.
  $profile = Get-LocalComputeProfile
  Assert-SovereigntyAiPreflight -operation $operation -payload $payload -profile $profile
  $state = Get-SovereigntyLocalAiState -NoBootstrap:($operation -eq "invoke") -Profile $profile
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
      $body = @{
        model=[string]$state.model
        messages=$messages
        stream=$false
        keep_alive=$idleRetention
        options=@{ temperature=$temperature; num_predict=$maxTokens; num_thread=$threads; num_ctx=$contextTokens; num_gpu=$gpuLayers }
      } | ConvertTo-Json -Depth 10 -Compress
      # The owner may have revoked consent while we prepared the request.
      if ((Get-LocalComputeProfile) -ne $profile) { throw "LOCAL_COMPUTE_PROFILE_CHANGED" }
      if ((Get-LocalGpuConsent) -ne $gpuConsent) { throw "LOCAL_GPU_CONSENT_CHANGED" }
      $deadlineMs = 0L
      try { $deadlineMs = [long]$payload.owner_inference_deadline_ms } catch {}
      try {
        $response = Invoke-OllamaWithCooperativeCancel -uri ($state.endpoint + "/api/chat") -json $body -timeoutSec $timeout -profile $profile -gpuConsent $gpuConsent -deadlineMs $deadlineMs
      } catch {
        $code = [string]$_.Exception.Message
        if ($code -eq "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED" -or $code -eq "SOVEREIGNTY_AI_LOCAL_CONSENT_REVOKED") { throw $code }
        throw "SOVEREIGNTY_AI_LOCAL_INVOKE_FAILED"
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
        $resident = Invoke-RestMethod -Uri ($state.endpoint + "/api/ps") -Method "GET" -TimeoutSec 3 -ErrorAction Stop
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
      return @{
        action="sovereignty.ai.invoke"
        backend="ollama-localhost"
        model=[string]$state.model
        text=$text
        network_scope="localhost-only"
        inference_metrics=@{
          output_tokens=$generatedTokens
          eval_duration_ns=$evalDurationNs
          tokens_per_second=$tokensPerSecond
          gpu_vram_bytes=$gpuVramBytes
          gpu_evidence=$gpuEvidence
        }
      }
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

function PcControl-SystemExec($payload) {
  $command = [string]$payload.command
  if ([string]::IsNullOrWhiteSpace($command)) { throw "SYSTEM_COMMAND_REQUIRED" }
  if ($command.Length -gt 8192) { throw "SYSTEM_COMMAND_TOO_LONG" }
  $timeoutMs = 20000
  if ($payload.timeout_ms) { $timeoutMs = [Math]::Max(500,[Math]::Min(600000,[int]$payload.timeout_ms)) }
  $psi = New-Object Diagnostics.ProcessStartInfo
  $psi.FileName = "powershell.exe"
  $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
  $psi.Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand " + $encoded
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $p = [Diagnostics.Process]::Start($psi)
  if ($null -eq $p) { throw "SYSTEM_EXEC_START_FAILED" }
  # Drain both pipes while the command runs: reading only after exit blocks a
  # command whose output exceeds the pipe buffer (~4 KB) until the timeout.
  $outTask = $p.StandardOutput.ReadToEndAsync()
  $errTask = $p.StandardError.ReadToEndAsync()
  $executionClock = [Diagnostics.Stopwatch]::StartNew()
  try {
    while (-not $p.HasExited) {
      $remainingMs = $timeoutMs - $executionClock.ElapsedMilliseconds
      if ($remainingMs -le 0) { throw "SYSTEM_EXEC_TIMEOUT" }
      if ($p.WaitForExit([int][Math]::Min(250,$remainingMs))) { break }
      Update-CompanionSupervision -DuringCommand -SkipNetworkHeartbeat:($remainingMs -lt 6000)
    }
  } catch {
    try { if (-not $p.HasExited) { $p.Kill(); [void]$p.WaitForExit(3000) } } catch {}
    throw
  } finally { $executionClock.Stop() }
  $p.WaitForExit()
  $out = $outTask.Result
  $err = $errTask.Result
  if ($payload.require_success_exit -eq $true -and $p.ExitCode -ne 0) { throw "SYSTEM_EXEC_NONZERO_EXIT_CODE_$($p.ExitCode)" }
  return @{ action="system.exec"; exit_code=$p.ExitCode; stdout=(PcControl-LimitText $out 65536); stderr=(PcControl-LimitText $err 32768) }
}

function Perform-PcControl([string]$action,$payload) {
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
    "system.exec" { return PcControl-SystemExec $payload }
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
    $uri = "$Server/api/computer/v1/control-state?command_id=$([uri]::EscapeDataString($commandId))"
    $state = Invoke-RestMethod -Uri $uri -Method GET -Headers (Headers) -TimeoutSec 5
  } catch {
    throw "COMPUTER_CONTROL_CHECK_UNAVAILABLE"
  }
  if ($state.ok -ne $true -or $state.permitted -ne $true) {
    throw "COMPUTER_REMOTE_COMMAND_REVOKED"
  }
}

function Assert-LocalRemoteAccess {
  # Never rely on a process-start snapshot: the owner may revoke access at any time.
  try {
    if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) { throw "REMOTE_ACCESS_DISABLED_LOCALLY" }
    $current = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
    if ($current.remote_access_enabled -ne $true) { throw "REMOTE_ACCESS_DISABLED_LOCALLY" }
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
function Get-UiSnapshot([IntPtr]$hwnd = [IntPtr]::Zero, [int]$maxElements = 150, [int]$budgetMs = 4000) {
  Add-Type -AssemblyName UIAutomationClient -ErrorAction Stop
  Add-Type -AssemblyName UIAutomationTypes -ErrorAction Stop
  if ($hwnd -eq [IntPtr]::Zero) { $hwnd = [MelNative]::GetForegroundWindow() }
  if ($hwnd -eq [IntPtr]::Zero) { throw "UI_SNAPSHOT_NO_FOREGROUND_WINDOW" }
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  if ($null -eq $root) { throw "UI_SNAPSHOT_WINDOW_UNREADABLE" }
  $clock = [System.Diagnostics.Stopwatch]::StartNew()
  $useful = @('Button','Edit','MenuItem','Hyperlink','ListItem','TabItem','CheckBox','RadioButton','ComboBox','TreeItem','Document','SplitButton','Slider','Spinner','DataItem','Text','HeaderItem','Menu','MenuBar','ToolBar')
  $items = New-Object System.Collections.Generic.List[object]
  $snapshotErrors = New-Object System.Collections.Generic.List[string]
  $observed = New-Object System.Collections.Generic.List[string]
  $condition = [System.Windows.Automation.Condition]::TrueCondition
  $descendants = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
  # The focused editor may be exposed by UIA independently of the window's
  # descendant tree (e.g. modern, cross-process Windows app hosts).
  $candidates = New-Object System.Collections.Generic.List[object]
  foreach ($candidate in $descendants) { $candidates.Add($candidate) }
  try {
    $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -ne $focused) {
      $focusedControl = $focused.Current
      $focusedType = [string]$focusedControl.ControlType.ProgrammaticName
      if ($focusedControl.ProcessId -eq $root.Current.ProcessId -and
          $focusedType -in @('ControlType.Edit','ControlType.Document')) {
        $candidates.Add($focused)
      }
    }
  } catch {}
  foreach ($el in $candidates) {
    if ($items.Count -ge $maxElements -or $clock.ElapsedMilliseconds -ge $budgetMs) { break }
    try {
      $cur = $el.Current
      $type = ([string]$cur.ControlType.ProgrammaticName) -replace '^ControlType\.', ''
      if ($observed.Count -lt 12) { $observed.Add(([string]$cur.ControlType.ProgrammaticName) + ':' + ([string]$cur.Name)) }
      $rect = $cur.BoundingRectangle
      $name = [string]$cur.Name
      if ($name.Length -gt 120) { $name = $name.Substring(0, 120) }
      $visible = (-not $rect.IsEmpty) -and $rect.Width -gt 1 -and $rect.Height -gt 1
      $relevant = ($useful -contains $type) -and ($name.Length -gt 0 -or $type -in @('Edit','Document','ComboBox'))
      if ($visible -and $relevant -and -not ($type -eq 'Text' -and $name.Length -lt 2)) {
        $value = ''
        if ($type -in @('Edit','Document','ComboBox')) {
          try {
            $pattern = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
            $value = [string]$pattern.Current.Value
          } catch {}
          if ($type -in @('Document','Edit') -and -not $value) {
            try {
              $textPattern = $el.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)
              $value = [string]$textPattern.DocumentRange.GetText(201)
            } catch {}
          }
          if ($value.Length -gt 200) { $value = $value.Substring(0, 200) }
        }
        $items.Add([ordered]@{
          i = $items.Count + 1
          type = $type
          name = $name
          id = [string]$cur.AutomationId
          x = [int]($rect.X + $rect.Width / 2)
          y = [int]($rect.Y + $rect.Height / 2)
          w = [int]$rect.Width
          h = [int]$rect.Height
          enabled = [bool]$cur.IsEnabled
          focused = [bool]$cur.HasKeyboardFocus
          value = $value
        })
      }
    } catch {
      if ($snapshotErrors.Count -lt 5) { $snapshotErrors.Add([string]$_.Exception.Message) }
    }
  }
  if ($items.Count -eq 0) {
    throw ('UI_SNAPSHOT_NO_CONTROLS: descendants=' + $descendants.Count + '; controls=' + ($observed -join ' | ') + '; errors=' + ($snapshotErrors -join ' | ') + '; interactive=' + [Environment]::UserInteractive)
  }
  $truncated = ($descendants.Count -gt $items.Count -or $clock.ElapsedMilliseconds -ge $budgetMs)
  $title = ''
  $process = ''
  try {
    $title = [string]$root.Current.Name
    $process = [string](Get-Process -Id $root.Current.ProcessId -ErrorAction Stop).ProcessName
  } catch {}
  $windows = @()
  try {
    Get-Process | Where-Object { $_.MainWindowTitle } | Select-Object -First 15 | ForEach-Object {
      $windows += [ordered]@{ process = [string]$_.ProcessName; title = [string]$_.MainWindowTitle }
    }
  } catch {}
  return [ordered]@{
    window_title = $title
    process = $process
    elements = $items.ToArray()
    truncated = $truncated
    elapsed_ms = [int]$clock.ElapsedMilliseconds
    open_windows = @($windows)
  }
}

function Perform-Step($step, [string]$commandId, [string]$planSchema="") {
  $action = [string]$step.action
  if ($planSchema -eq "mel.devices.pc-control.v1") {
    Assert-LocalRemoteAccess
    if (-not ($step.PSObject.Properties.Name -contains "payload")) { throw "PC_CONTROL_PAYLOAD_REQUIRED" }
    return Perform-PcControl $action $step.payload
  }
  if ($action.StartsWith("sovereignty.")) {
    if ($planSchema -ne "mel.sovereignty.local-command/v1") { throw "SOVEREIGNTY_COMMAND_SCHEMA_REQUIRED" }
    if ($action.StartsWith("sovereignty.ai.")) {
      $op = $action.Substring("sovereignty.ai.".Length)
      return Perform-SovereigntyAi $op $step.payload
    }
    if ($action.StartsWith("sovereignty.runtime.")) {
      $op = $action.Substring("sovereignty.runtime.".Length)
      return Perform-SovereigntyRuntime $op $step.payload
    }
    if ($action.StartsWith("sovereignty.source_control.")) {
      $op = $action.Substring("sovereignty.source_control.".Length)
      return Perform-SovereigntySourceControl $op $step.payload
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
      $snapshot = Get-UiSnapshot ([IntPtr]::Zero) 150 4000
      return @{ action=$action; window_title=$snapshot.window_title; process=$snapshot.process; elements=$snapshot.elements; truncated=$snapshot.truncated; elapsed_ms=$snapshot.elapsed_ms; open_windows=$snapshot.open_windows }
    }
    "screen.capture" {
      Assert-UnattendedCapturePermission
      $shot = Upload-Screenshot $commandId
      if ([string]$shot.key -eq '' -or [string]$shot.view_url -eq '' -or
          [string]$shot.key -notlike "computer/screenshots/$ComputerId/*" -or
          $null -eq $shot.screen_bounds -or [int]$shot.screen_bounds.width -le 0 -or
          [int]$shot.screen_bounds.height -le 0) { throw "SCREENSHOT_UPLOAD_UNCONFIRMED" }
      return @{ action=$action; screenshot_key=$shot.key; view_url=$shot.view_url; screen_bounds=$shot.screen_bounds }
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
      Start-Process $exe
      return @{ action=$action; app=[string]$step.app }
    }
    "app.close" {
      $count = Close-AppGracefully ([string]$step.app)
      return @{ action=$action; app=[string]$step.app; windows_requested_close=$count }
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
$script:ResultJournal = Join-Path (Join-Path $env:LOCALAPPDATA "MEL") ("result-" + ($ComputerId -replace '[^a-zA-Z0-9_.-]','_') + ".bin")
function Save-CommandResult($body) {
  if ([System.IO.File]::Exists($script:ResultJournal)) { throw "COMPUTER_RESULT_PENDING_ALREADY" }
  $folder = Split-Path -Parent $script:ResultJournal
  [void][System.IO.Directory]::CreateDirectory($folder)
  $json = $body | ConvertTo-Json -Depth 12 -Compress
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
  $encrypted = [System.Security.Cryptography.ProtectedData]::Protect($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)
  $temp = $script:ResultJournal + ".tmp"
  [System.IO.File]::WriteAllBytes($temp,$encrypted)
  try {
    if ([System.IO.File]::Exists($script:ResultJournal)) { throw "COMPUTER_RESULT_PENDING_ALREADY" }
    [System.IO.File]::Move($temp,$script:ResultJournal)
  } finally {
    if ([System.IO.File]::Exists($temp)) { [System.IO.File]::Delete($temp) }
  }
}
function Flush-CommandResult {
  if (-not [System.IO.File]::Exists($script:ResultJournal)) { return $true }
  try {
    $encrypted = [System.IO.File]::ReadAllBytes($script:ResultJournal)
    $bytes = [System.Security.Cryptography.ProtectedData]::Unprotect($encrypted,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    $body = [System.Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
    $ack = Invoke-MelJson -Path "/api/computer/v1/result" -Method "POST" -Body $body
    if ($null -eq $ack -or $ack.ok -ne $true) { throw "COMPUTER_RESULT_ACK_INVALID" }
    [System.IO.File]::Delete($script:ResultJournal)
    return $true
  } catch {
    Write-Warning "MEL_RESULT_DELIVERY_UNCONFIRMED"
    return $false
  }
}
function Submit-CommandResult($body) {
  Save-CommandResult $body
  return Flush-CommandResult
}

function Process-Command($command) {
  $outputs = @()
  $isRemoteGui = [string]$command.plan.schema -in @('mel.devices.computer-use.v1','mel.devices.pc-control.v1')
  try {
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
      [void](Submit-CommandResult $body)
      return
    }
    foreach ($step in @($command.plan.steps)) {
      if ($isRemoteGui) { Assert-ActiveRemoteCommand ([string]$command.id) }
      $outputs += ,(Perform-Step $step ([string]$command.id) ([string]$command.plan.schema))
    }
    if ($isRemoteGui) { Assert-ActiveRemoteCommand ([string]$command.id) }
    $body = @{ command_id=$command.id; ok=$true; result=@{ outputs=$outputs; active_window=(Active-Window) } }
    [void](Submit-CommandResult $body)
  } catch {
    # A delivery failure is not an execution failure. Preserve the durable terminal
    # outcome and let the outer polling loop retry its acknowledgement.
    if ([System.IO.File]::Exists($script:ResultJournal)) { throw }
    $code = [string]$_.Exception.Message
    $body = @{ command_id=$command.id; ok=$false; error_code=$code; result=@{ outputs=$outputs } }
    [void](Submit-CommandResult $body)
  }
}

$trayResources = $null

function Start-HiddenImageEngine {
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
if (-not $Headless) { $trayResources = New-MelTrayIcon }
$script:SupervisionHeartbeatAt = Get-Date "2000-01-01"
try {
while (-not $script:MelExitRequested) {
  if ($Headless -and $ParentPid -gt 0 -and -not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { break }
  try {
    Update-CompanionSupervision
    Poll-SignedProposalOnce
    # Do not claim another action while a completed action has no receipt.
    if (-not (Flush-CommandResult)) { Start-Sleep -Seconds 2; continue }
    $reply = Invoke-MelJson -Path "/api/computer/v1/commands" -Method "GET"
    if ($reply.halted -eq $true) {
      Start-Sleep -Seconds 2
      continue
    }
    if ($null -ne $reply.command) {
      Process-Command $reply.command
      continue
    }
  } catch {
    Start-Sleep -Seconds 3
  }
  Start-Sleep -Milliseconds 1200
}
} finally {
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
) { throw "SIGNED_PROPOSAL_HEX_INVALID" }
  $bytes = New-Object byte[] ($Hex.Length / 2)
  for ($i=0; $i -lt $bytes.Length; $i++) { $bytes[$i] = [Convert]::ToByte($Hex.Substring($i*2,2),16) }
  return ,$bytes
}

function ConvertTo-SignedCanonicalValue($Value) {
  if ($null -eq $Value) { return $null }
  if ($Value -is [System.Collections.IDictionary]) {
    $ordered = [ordered]@{}
    foreach ($key in @($Value.Keys | Sort-Object -CaseSensitive)) { $ordered[[string]$key] = ConvertTo-SignedCanonicalValue $Value[$key] }
    return $ordered
  }
  if ($Value -is [System.Management.Automation.PSCustomObject]) {
    $ordered = [ordered]@{}
    foreach ($property in @($Value.PSObject.Properties | Sort-Object Name -CaseSensitive)) { $ordered[$property.Name] = ConvertTo-SignedCanonicalValue $property.Value }
    return $ordered
  }
  if ($Value -is [System.Array]) {
    $items = @()
    foreach ($item in $Value) { $items += ,(ConvertTo-SignedCanonicalValue $item) }
    return ,$items
  }
  return $Value
}

function ConvertTo-SignedCanonicalJson($Value) {
  return ConvertTo-Json -InputObject (ConvertTo-SignedCanonicalValue $Value) -Depth 20 -Compress
}

function Get-SignedProposalKey {
  if ($script:SignedProposalKey) { return ,$script:SignedProposalKey }
  $reply = Invoke-MelJson -Path "/api/computer/v1/proposals/key" -Method "GET" -TimeoutSec 8
  if ($reply.ok -ne $true -or $reply.schema -ne "vi.companion.device-key.v1" -or
      $reply.computer_id -cne $ComputerId -or [string]$reply.key -notmatch '^[0-9a-f]{64}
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
    engine_heartbeat_at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    remote_access_enabled = $remoteEnabled
    local_compute_enabled = $localComputeEnabled
    local_compute_gpu_enabled = ($localComputeEnabled -and $localGpuEnabled)
    hostname = $env:COMPUTERNAME
    user = $env:USERNAME
    screen = @{ x=$bounds.X; y=$bounds.Y; width=$bounds.Width; height=$bounds.Height }
    active_window = (Active-Window)
    dev_executor = @{ status = $executorStatus; heartbeat_at = $script:DevExecutorLastHeartbeat }
  }
  if ($null -eq $script:HeartbeatFailures) { $script:HeartbeatFailures = 0 }
  $diag = @{ last_error_code = [string]$script:HeartbeatLastError; http_ms = 0; engine_process_running = $true; consecutive_failures = [int]$script:HeartbeatFailures }
  $body.heartbeat_diag = $diag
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

function Capture-PngBytes([System.Drawing.Rectangle]$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen) {
  if ($bounds.Width -le 0 -or $bounds.Height -le 0) { throw "SCREENSHOT_DIMENSIONS_INVALID" }
  $bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bmp.Size)
  } finally { $g.Dispose() }

  try {
    # Server rejects captures above 5 MiB. Keep the whole virtual desktop;
    # progressively shrink large PNGs instead of sending an oversized payload.
    $maxBytes = 5 * 1024 * 1024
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
        } finally { $ms.Dispose() }
      } finally {
        if ($null -ne $scaled) { $scaled.Dispose() }
      }
      $scale *= 0.72
    }
    throw "SCREENSHOT_SIZE_LIMIT_EXCEEDED"
  } finally { $bmp.Dispose() }
}

function Upload-Screenshot([string]$commandId) {
  # Preserve the original virtual-screen geometry even when PNG size limits force downscaling.
  Assert-LocalRemoteAccess
  $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
  [byte[]]$bytes = Capture-PngBytes $bounds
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
  [byte[]]$bytes = Capture-PngBytes $bounds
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

function Type-Text([string]$text) {
  $old = $null
  $hadOld = $false
  try {
    $old = Get-Clipboard -Raw -ErrorAction Stop
    $hadOld = $true
  } catch {}
  try {
    Set-Clipboard -Value $text
    [System.Windows.Forms.SendKeys]::SendWait("^v")
  } finally {
    if ($hadOld) {
      try { Set-Clipboard -Value $old } catch {}
    }
  }
}

function Resolve-App([string]$app) {
  $a = $app.Trim().ToLowerInvariant()
  $allowed = @($config.allowed_apps | ForEach-Object { ([string]$_).ToLowerInvariant() })
  if ($allowed -notcontains $a) { throw "APP_OUTSIDE_LOCAL_ALLOWLIST" }
  switch ($a) {
    "notepad" { return "notepad.exe" }
    "calculator" { return "calc.exe" }
    "explorer" { return "explorer.exe" }
    "msedge" { return "msedge.exe" }
    "chrome" { return "chrome.exe" }
    "firefox" { return "firefox.exe" }
    default { throw "APP_NOT_MAPPED" }
  }
}

function Resolve-AllowedPath([string]$path) {
  if ([string]::IsNullOrWhiteSpace($path)) { throw "FILE_PATH_REQUIRED" }
  $full = [IO.Path]::GetFullPath($path)
  if ($full.StartsWith("\\")) { throw "NETWORK_PATH_NOT_ALLOWED" }
  $roots = @($config.allowed_paths | ForEach-Object {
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

function Close-AppGracefully([string]$app) {
  $exe = Resolve-App $app
  $name = [IO.Path]::GetFileNameWithoutExtension($exe)
  $closed = 0
  foreach ($p in @(Get-Process -Name $name -ErrorAction SilentlyContinue)) {
    try {
      if ($p.MainWindowHandle -ne 0 -and $p.CloseMainWindow()) { $closed++ }
    } catch {}
  }
  return $closed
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
  $base = if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) { Join-Path $env:USERPROFILE "AppData\Local" } else { $env:LOCALAPPDATA }
  $root = Join-Path $base "MEL\Sovereignty"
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

function Perform-SovereigntySourceControl([string]$operation,$payload) {
  $repository = [string]$payload.repository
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


function Get-SovereigntyLocalAiState {
  param([switch]$NoBootstrap,[string]$Profile="light")
  $base = "http://127.0.0.1:11434"
  $requested = ([string]$env:MEL_LOCAL_AI_MODEL).Trim()
  $bootstrapModel = if ([string]::IsNullOrWhiteSpace($requested)) { "qwen2.5:1.5b" } else { $requested }

  $tags = Test-SovereigntyLocalAiEndpoint 4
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
    if (-not [string]::IsNullOrWhiteSpace($requested)) {
      $eligible = @($eligible | Where-Object { [string]$_.name -eq $requested })
    }
    if ($eligible.Count -lt 1) { throw "SOVEREIGNTY_AI_LOCAL_MODEL_OVER_BUDGET_OR_NOT_INSTALLED" }
    $model = [string]$eligible[0].name

    # Do not start a large model when the PC has no safe RAM reserve.
    try {
      $os = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop
      $freeMb = [double]$os.FreePhysicalMemory / 1024.0
      $needMb = ([double]$eligible[0].size / (1024.0*1024.0)) + 1024.0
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

  return @{ endpoint=$base; model=[string]$model; installed_models=$models }
}


function Get-LocalComputeProfile {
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
  try {
    $saved = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
    return ($saved.local_compute_enabled -eq $true -and $saved.local_compute_gpu_enabled -eq $true)
  } catch { return $false }
}

function Invoke-OllamaWithCooperativeCancel([string]$uri,[string]$json,[int]$timeoutSec,[string]$profile,[bool]$gpuConsent,[long]$deadlineMs) {
  # Native PowerShell Invoke-RestMethod is blocking. Use cancellable local
  # HttpClient I/O and re-check the owner's config while Ollama generates.
  # Cancellation is requested at the HTTP transport, not falsely asserted
  # as proof that the model has stopped processing.
  $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $maxMs = [long]([Math]::Max(1,[Math]::Min(80,$timeoutSec)) * 1000)
  $endMs = if ($deadlineMs -gt 0) { [Math]::Min($deadlineMs,$nowMs+$maxMs) } else { $nowMs+$maxMs }
  if ($endMs -le $nowMs) { throw "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED" }
  $client = New-Object System.Net.Http.HttpClient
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
      Start-Sleep -Milliseconds 300
    }
    $httpResponse = $pending.GetAwaiter().GetResult()
    try {
      if (-not $httpResponse.IsSuccessStatusCode) { throw "SOVEREIGNTY_AI_LOCAL_HTTP_FAILED" }
      $responseText = $httpResponse.Content.ReadAsStringAsync().GetAwaiter().GetResult()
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
      return ConvertFrom-Json -InputObject $responseText
    } finally { $httpResponse.Dispose() }
  } finally {
    $cts.Dispose()
    $content.Dispose()
    $client.Dispose()
  }
}

function Assert-SovereigntyAiPreflight([string]$operation,$payload,[string]$profile) {
  # An expired queued request must not bootstrap or download a local model.
  # Older direct owner commands without deadlines retain their existing
  # behavior, while server-originated jobs always carry a bounded deadline.
  if ($operation -ne "invoke") { return }
  $deadline = 0L
  try { $deadline = [long]$payload.owner_inference_deadline_ms } catch {}
  if ($deadline -gt 0 -and [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge $deadline) {
    throw "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED"
  }
  if ((Get-LocalComputeProfile) -ne $profile) { throw "LOCAL_COMPUTE_PROFILE_CHANGED" }
}

function Perform-SovereigntyAi([string]$operation,$payload) {
  # Check owner consent and any deadline before Ollama bootstrap/install.
  $profile = Get-LocalComputeProfile
  Assert-SovereigntyAiPreflight -operation $operation -payload $payload -profile $profile
  $state = Get-SovereigntyLocalAiState -NoBootstrap:($operation -eq "invoke") -Profile $profile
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
      $body = @{
        model=[string]$state.model
        messages=$messages
        stream=$false
        keep_alive=$idleRetention
        options=@{ temperature=$temperature; num_predict=$maxTokens; num_thread=$threads; num_ctx=$contextTokens; num_gpu=$gpuLayers }
      } | ConvertTo-Json -Depth 10 -Compress
      # The owner may have revoked consent while we prepared the request.
      if ((Get-LocalComputeProfile) -ne $profile) { throw "LOCAL_COMPUTE_PROFILE_CHANGED" }
      if ((Get-LocalGpuConsent) -ne $gpuConsent) { throw "LOCAL_GPU_CONSENT_CHANGED" }
      $deadlineMs = 0L
      try { $deadlineMs = [long]$payload.owner_inference_deadline_ms } catch {}
      try {
        $response = Invoke-OllamaWithCooperativeCancel -uri ($state.endpoint + "/api/chat") -json $body -timeoutSec $timeout -profile $profile -gpuConsent $gpuConsent -deadlineMs $deadlineMs
      } catch {
        $code = [string]$_.Exception.Message
        if ($code -eq "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED" -or $code -eq "SOVEREIGNTY_AI_LOCAL_CONSENT_REVOKED") { throw $code }
        throw "SOVEREIGNTY_AI_LOCAL_INVOKE_FAILED"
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
        $resident = Invoke-RestMethod -Uri ($state.endpoint + "/api/ps") -Method "GET" -TimeoutSec 3 -ErrorAction Stop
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
      return @{
        action="sovereignty.ai.invoke"
        backend="ollama-localhost"
        model=[string]$state.model
        text=$text
        network_scope="localhost-only"
        inference_metrics=@{
          output_tokens=$generatedTokens
          eval_duration_ns=$evalDurationNs
          tokens_per_second=$tokensPerSecond
          gpu_vram_bytes=$gpuVramBytes
          gpu_evidence=$gpuEvidence
        }
      }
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

function PcControl-SystemExec($payload) {
  $command = [string]$payload.command
  if ([string]::IsNullOrWhiteSpace($command)) { throw "SYSTEM_COMMAND_REQUIRED" }
  if ($command.Length -gt 8192) { throw "SYSTEM_COMMAND_TOO_LONG" }
  $timeoutMs = 20000
  if ($payload.timeout_ms) { $timeoutMs = [Math]::Max(500,[Math]::Min(600000,[int]$payload.timeout_ms)) }
  $psi = New-Object Diagnostics.ProcessStartInfo
  $psi.FileName = "powershell.exe"
  $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
  $psi.Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand " + $encoded
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $p = [Diagnostics.Process]::Start($psi)
  if ($null -eq $p) { throw "SYSTEM_EXEC_START_FAILED" }
  # Drain both pipes while the command runs: reading only after exit blocks a
  # command whose output exceeds the pipe buffer (~4 KB) until the timeout.
  $outTask = $p.StandardOutput.ReadToEndAsync()
  $errTask = $p.StandardError.ReadToEndAsync()
  $executionClock = [Diagnostics.Stopwatch]::StartNew()
  try {
    while (-not $p.HasExited) {
      $remainingMs = $timeoutMs - $executionClock.ElapsedMilliseconds
      if ($remainingMs -le 0) { throw "SYSTEM_EXEC_TIMEOUT" }
      if ($p.WaitForExit([int][Math]::Min(250,$remainingMs))) { break }
      Update-CompanionSupervision -DuringCommand -SkipNetworkHeartbeat:($remainingMs -lt 6000)
    }
  } catch {
    try { if (-not $p.HasExited) { $p.Kill(); [void]$p.WaitForExit(3000) } } catch {}
    throw
  } finally { $executionClock.Stop() }
  $p.WaitForExit()
  $out = $outTask.Result
  $err = $errTask.Result
  if ($payload.require_success_exit -eq $true -and $p.ExitCode -ne 0) { throw "SYSTEM_EXEC_NONZERO_EXIT_CODE_$($p.ExitCode)" }
  return @{ action="system.exec"; exit_code=$p.ExitCode; stdout=(PcControl-LimitText $out 65536); stderr=(PcControl-LimitText $err 32768) }
}

function Perform-PcControl([string]$action,$payload) {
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
    "system.exec" { return PcControl-SystemExec $payload }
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
    $uri = "$Server/api/computer/v1/control-state?command_id=$([uri]::EscapeDataString($commandId))"
    $state = Invoke-RestMethod -Uri $uri -Method GET -Headers (Headers) -TimeoutSec 5
  } catch {
    throw "COMPUTER_CONTROL_CHECK_UNAVAILABLE"
  }
  if ($state.ok -ne $true -or $state.permitted -ne $true) {
    throw "COMPUTER_REMOTE_COMMAND_REVOKED"
  }
}

function Assert-LocalRemoteAccess {
  # Never rely on a process-start snapshot: the owner may revoke access at any time.
  try {
    if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) { throw "REMOTE_ACCESS_DISABLED_LOCALLY" }
    $current = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
    if ($current.remote_access_enabled -ne $true) { throw "REMOTE_ACCESS_DISABLED_LOCALLY" }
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
function Get-UiSnapshot([IntPtr]$hwnd = [IntPtr]::Zero, [int]$maxElements = 150, [int]$budgetMs = 4000) {
  Add-Type -AssemblyName UIAutomationClient -ErrorAction Stop
  Add-Type -AssemblyName UIAutomationTypes -ErrorAction Stop
  if ($hwnd -eq [IntPtr]::Zero) { $hwnd = [MelNative]::GetForegroundWindow() }
  if ($hwnd -eq [IntPtr]::Zero) { throw "UI_SNAPSHOT_NO_FOREGROUND_WINDOW" }
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  if ($null -eq $root) { throw "UI_SNAPSHOT_WINDOW_UNREADABLE" }
  $clock = [System.Diagnostics.Stopwatch]::StartNew()
  $useful = @('Button','Edit','MenuItem','Hyperlink','ListItem','TabItem','CheckBox','RadioButton','ComboBox','TreeItem','Document','SplitButton','Slider','Spinner','DataItem','Text','HeaderItem','Menu','MenuBar','ToolBar')
  $items = New-Object System.Collections.Generic.List[object]
  $snapshotErrors = New-Object System.Collections.Generic.List[string]
  $observed = New-Object System.Collections.Generic.List[string]
  $condition = [System.Windows.Automation.Condition]::TrueCondition
  $descendants = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
  # The focused editor may be exposed by UIA independently of the window's
  # descendant tree (e.g. modern, cross-process Windows app hosts).
  $candidates = New-Object System.Collections.Generic.List[object]
  foreach ($candidate in $descendants) { $candidates.Add($candidate) }
  try {
    $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -ne $focused) {
      $focusedControl = $focused.Current
      $focusedType = [string]$focusedControl.ControlType.ProgrammaticName
      if ($focusedControl.ProcessId -eq $root.Current.ProcessId -and
          $focusedType -in @('ControlType.Edit','ControlType.Document')) {
        $candidates.Add($focused)
      }
    }
  } catch {}
  foreach ($el in $candidates) {
    if ($items.Count -ge $maxElements -or $clock.ElapsedMilliseconds -ge $budgetMs) { break }
    try {
      $cur = $el.Current
      $type = ([string]$cur.ControlType.ProgrammaticName) -replace '^ControlType\.', ''
      if ($observed.Count -lt 12) { $observed.Add(([string]$cur.ControlType.ProgrammaticName) + ':' + ([string]$cur.Name)) }
      $rect = $cur.BoundingRectangle
      $name = [string]$cur.Name
      if ($name.Length -gt 120) { $name = $name.Substring(0, 120) }
      $visible = (-not $rect.IsEmpty) -and $rect.Width -gt 1 -and $rect.Height -gt 1
      $relevant = ($useful -contains $type) -and ($name.Length -gt 0 -or $type -in @('Edit','Document','ComboBox'))
      if ($visible -and $relevant -and -not ($type -eq 'Text' -and $name.Length -lt 2)) {
        $value = ''
        if ($type -in @('Edit','Document','ComboBox')) {
          try {
            $pattern = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
            $value = [string]$pattern.Current.Value
          } catch {}
          if ($type -in @('Document','Edit') -and -not $value) {
            try {
              $textPattern = $el.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)
              $value = [string]$textPattern.DocumentRange.GetText(201)
            } catch {}
          }
          if ($value.Length -gt 200) { $value = $value.Substring(0, 200) }
        }
        $items.Add([ordered]@{
          i = $items.Count + 1
          type = $type
          name = $name
          id = [string]$cur.AutomationId
          x = [int]($rect.X + $rect.Width / 2)
          y = [int]($rect.Y + $rect.Height / 2)
          w = [int]$rect.Width
          h = [int]$rect.Height
          enabled = [bool]$cur.IsEnabled
          focused = [bool]$cur.HasKeyboardFocus
          value = $value
        })
      }
    } catch {
      if ($snapshotErrors.Count -lt 5) { $snapshotErrors.Add([string]$_.Exception.Message) }
    }
  }
  if ($items.Count -eq 0) {
    throw ('UI_SNAPSHOT_NO_CONTROLS: descendants=' + $descendants.Count + '; controls=' + ($observed -join ' | ') + '; errors=' + ($snapshotErrors -join ' | ') + '; interactive=' + [Environment]::UserInteractive)
  }
  $truncated = ($descendants.Count -gt $items.Count -or $clock.ElapsedMilliseconds -ge $budgetMs)
  $title = ''
  $process = ''
  try {
    $title = [string]$root.Current.Name
    $process = [string](Get-Process -Id $root.Current.ProcessId -ErrorAction Stop).ProcessName
  } catch {}
  $windows = @()
  try {
    Get-Process | Where-Object { $_.MainWindowTitle } | Select-Object -First 15 | ForEach-Object {
      $windows += [ordered]@{ process = [string]$_.ProcessName; title = [string]$_.MainWindowTitle }
    }
  } catch {}
  return [ordered]@{
    window_title = $title
    process = $process
    elements = $items.ToArray()
    truncated = $truncated
    elapsed_ms = [int]$clock.ElapsedMilliseconds
    open_windows = @($windows)
  }
}

function Perform-Step($step, [string]$commandId, [string]$planSchema="") {
  $action = [string]$step.action
  if ($planSchema -eq "mel.devices.pc-control.v1") {
    Assert-LocalRemoteAccess
    if (-not ($step.PSObject.Properties.Name -contains "payload")) { throw "PC_CONTROL_PAYLOAD_REQUIRED" }
    return Perform-PcControl $action $step.payload
  }
  if ($action.StartsWith("sovereignty.")) {
    if ($planSchema -ne "mel.sovereignty.local-command/v1") { throw "SOVEREIGNTY_COMMAND_SCHEMA_REQUIRED" }
    if ($action.StartsWith("sovereignty.ai.")) {
      $op = $action.Substring("sovereignty.ai.".Length)
      return Perform-SovereigntyAi $op $step.payload
    }
    if ($action.StartsWith("sovereignty.runtime.")) {
      $op = $action.Substring("sovereignty.runtime.".Length)
      return Perform-SovereigntyRuntime $op $step.payload
    }
    if ($action.StartsWith("sovereignty.source_control.")) {
      $op = $action.Substring("sovereignty.source_control.".Length)
      return Perform-SovereigntySourceControl $op $step.payload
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
      $snapshot = Get-UiSnapshot ([IntPtr]::Zero) 150 4000
      return @{ action=$action; window_title=$snapshot.window_title; process=$snapshot.process; elements=$snapshot.elements; truncated=$snapshot.truncated; elapsed_ms=$snapshot.elapsed_ms; open_windows=$snapshot.open_windows }
    }
    "screen.capture" {
      Assert-UnattendedCapturePermission
      $shot = Upload-Screenshot $commandId
      if ([string]$shot.key -eq '' -or [string]$shot.view_url -eq '' -or
          [string]$shot.key -notlike "computer/screenshots/$ComputerId/*" -or
          $null -eq $shot.screen_bounds -or [int]$shot.screen_bounds.width -le 0 -or
          [int]$shot.screen_bounds.height -le 0) { throw "SCREENSHOT_UPLOAD_UNCONFIRMED" }
      return @{ action=$action; screenshot_key=$shot.key; view_url=$shot.view_url; screen_bounds=$shot.screen_bounds }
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
      Start-Process $exe
      return @{ action=$action; app=[string]$step.app }
    }
    "app.close" {
      $count = Close-AppGracefully ([string]$step.app)
      return @{ action=$action; app=[string]$step.app; windows_requested_close=$count }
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
$script:ResultJournal = Join-Path (Join-Path $env:LOCALAPPDATA "MEL") ("result-" + ($ComputerId -replace '[^a-zA-Z0-9_.-]','_') + ".bin")
function Save-CommandResult($body) {
  if ([System.IO.File]::Exists($script:ResultJournal)) { throw "COMPUTER_RESULT_PENDING_ALREADY" }
  $folder = Split-Path -Parent $script:ResultJournal
  [void][System.IO.Directory]::CreateDirectory($folder)
  $json = $body | ConvertTo-Json -Depth 12 -Compress
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
  $encrypted = [System.Security.Cryptography.ProtectedData]::Protect($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)
  $temp = $script:ResultJournal + ".tmp"
  [System.IO.File]::WriteAllBytes($temp,$encrypted)
  try {
    if ([System.IO.File]::Exists($script:ResultJournal)) { throw "COMPUTER_RESULT_PENDING_ALREADY" }
    [System.IO.File]::Move($temp,$script:ResultJournal)
  } finally {
    if ([System.IO.File]::Exists($temp)) { [System.IO.File]::Delete($temp) }
  }
}
function Flush-CommandResult {
  if (-not [System.IO.File]::Exists($script:ResultJournal)) { return $true }
  try {
    $encrypted = [System.IO.File]::ReadAllBytes($script:ResultJournal)
    $bytes = [System.Security.Cryptography.ProtectedData]::Unprotect($encrypted,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    $body = [System.Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
    $ack = Invoke-MelJson -Path "/api/computer/v1/result" -Method "POST" -Body $body
    if ($null -eq $ack -or $ack.ok -ne $true) { throw "COMPUTER_RESULT_ACK_INVALID" }
    [System.IO.File]::Delete($script:ResultJournal)
    return $true
  } catch {
    Write-Warning "MEL_RESULT_DELIVERY_UNCONFIRMED"
    return $false
  }
}
function Submit-CommandResult($body) {
  Save-CommandResult $body
  return Flush-CommandResult
}

function Process-Command($command) {
  $outputs = @()
  $isRemoteGui = [string]$command.plan.schema -in @('mel.devices.computer-use.v1','mel.devices.pc-control.v1')
  try {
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
      [void](Submit-CommandResult $body)
      return
    }
    foreach ($step in @($command.plan.steps)) {
      if ($isRemoteGui) { Assert-ActiveRemoteCommand ([string]$command.id) }
      $outputs += ,(Perform-Step $step ([string]$command.id) ([string]$command.plan.schema))
    }
    if ($isRemoteGui) { Assert-ActiveRemoteCommand ([string]$command.id) }
    $body = @{ command_id=$command.id; ok=$true; result=@{ outputs=$outputs; active_window=(Active-Window) } }
    [void](Submit-CommandResult $body)
  } catch {
    # A delivery failure is not an execution failure. Preserve the durable terminal
    # outcome and let the outer polling loop retry its acknowledgement.
    if ([System.IO.File]::Exists($script:ResultJournal)) { throw }
    $code = [string]$_.Exception.Message
    $body = @{ command_id=$command.id; ok=$false; error_code=$code; result=@{ outputs=$outputs } }
    [void](Submit-CommandResult $body)
  }
}

$trayResources = $null

function Start-HiddenImageEngine {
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
if (-not $Headless) { $trayResources = New-MelTrayIcon }
$script:SupervisionHeartbeatAt = Get-Date "2000-01-01"
try {
while (-not $script:MelExitRequested) {
  if ($Headless -and $ParentPid -gt 0 -and -not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { break }
  try {
    Update-CompanionSupervision
    # Do not claim another action while a completed action has no receipt.
    if (-not (Flush-CommandResult)) { Start-Sleep -Seconds 2; continue }
    $reply = Invoke-MelJson -Path "/api/computer/v1/commands" -Method "GET"
    if ($reply.halted -eq $true) {
      Start-Sleep -Seconds 2
      continue
    }
    if ($null -ne $reply.command) {
      Process-Command $reply.command
      continue
    }
  } catch {
    Start-Sleep -Seconds 3
  }
  Start-Sleep -Milliseconds 1200
}
} finally {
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
) { throw "SIGNED_PROPOSAL_DEVICE_KEY_INVALID" }
  $script:SignedProposalKey = ConvertFrom-HexBytes ([string]$reply.key)
  return ,$script:SignedProposalKey
}

function Get-SignedProposalCapabilities {
  $reply = Invoke-MelJson -Path "/api/computer/v1/proposals/capabilities" -Method "GET" -TimeoutSec 8
  if ($reply.ok -ne $true -or $reply.schema -ne "vi.companion.proposal-capabilities.v1" -or $reply.computer_id -cne $ComputerId) {
    throw "SIGNED_PROPOSAL_CAPABILITIES_INVALID"
  }
  return $reply
}

function Test-SignedProposal($Proposal, [byte[]]$Key) {
  if ($null -eq $Proposal -or $Proposal.schema -cne "vi.companion.signed-request.v1" -or
      $Proposal.computer_id -cne $ComputerId -or [string]$Proposal.nonce -notmatch '^[0-9a-f]{32}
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
    engine_heartbeat_at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    remote_access_enabled = $remoteEnabled
    local_compute_enabled = $localComputeEnabled
    local_compute_gpu_enabled = ($localComputeEnabled -and $localGpuEnabled)
    hostname = $env:COMPUTERNAME
    user = $env:USERNAME
    screen = @{ x=$bounds.X; y=$bounds.Y; width=$bounds.Width; height=$bounds.Height }
    active_window = (Active-Window)
    dev_executor = @{ status = $executorStatus; heartbeat_at = $script:DevExecutorLastHeartbeat }
  }
  if ($null -eq $script:HeartbeatFailures) { $script:HeartbeatFailures = 0 }
  $diag = @{ last_error_code = [string]$script:HeartbeatLastError; http_ms = 0; engine_process_running = $true; consecutive_failures = [int]$script:HeartbeatFailures }
  $body.heartbeat_diag = $diag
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

function Capture-PngBytes([System.Drawing.Rectangle]$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen) {
  if ($bounds.Width -le 0 -or $bounds.Height -le 0) { throw "SCREENSHOT_DIMENSIONS_INVALID" }
  $bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bmp.Size)
  } finally { $g.Dispose() }

  try {
    # Server rejects captures above 5 MiB. Keep the whole virtual desktop;
    # progressively shrink large PNGs instead of sending an oversized payload.
    $maxBytes = 5 * 1024 * 1024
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
        } finally { $ms.Dispose() }
      } finally {
        if ($null -ne $scaled) { $scaled.Dispose() }
      }
      $scale *= 0.72
    }
    throw "SCREENSHOT_SIZE_LIMIT_EXCEEDED"
  } finally { $bmp.Dispose() }
}

function Upload-Screenshot([string]$commandId) {
  # Preserve the original virtual-screen geometry even when PNG size limits force downscaling.
  Assert-LocalRemoteAccess
  $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
  [byte[]]$bytes = Capture-PngBytes $bounds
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
  [byte[]]$bytes = Capture-PngBytes $bounds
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

function Type-Text([string]$text) {
  $old = $null
  $hadOld = $false
  try {
    $old = Get-Clipboard -Raw -ErrorAction Stop
    $hadOld = $true
  } catch {}
  try {
    Set-Clipboard -Value $text
    [System.Windows.Forms.SendKeys]::SendWait("^v")
  } finally {
    if ($hadOld) {
      try { Set-Clipboard -Value $old } catch {}
    }
  }
}

function Resolve-App([string]$app) {
  $a = $app.Trim().ToLowerInvariant()
  $allowed = @($config.allowed_apps | ForEach-Object { ([string]$_).ToLowerInvariant() })
  if ($allowed -notcontains $a) { throw "APP_OUTSIDE_LOCAL_ALLOWLIST" }
  switch ($a) {
    "notepad" { return "notepad.exe" }
    "calculator" { return "calc.exe" }
    "explorer" { return "explorer.exe" }
    "msedge" { return "msedge.exe" }
    "chrome" { return "chrome.exe" }
    "firefox" { return "firefox.exe" }
    default { throw "APP_NOT_MAPPED" }
  }
}

function Resolve-AllowedPath([string]$path) {
  if ([string]::IsNullOrWhiteSpace($path)) { throw "FILE_PATH_REQUIRED" }
  $full = [IO.Path]::GetFullPath($path)
  if ($full.StartsWith("\\")) { throw "NETWORK_PATH_NOT_ALLOWED" }
  $roots = @($config.allowed_paths | ForEach-Object {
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

function Close-AppGracefully([string]$app) {
  $exe = Resolve-App $app
  $name = [IO.Path]::GetFileNameWithoutExtension($exe)
  $closed = 0
  foreach ($p in @(Get-Process -Name $name -ErrorAction SilentlyContinue)) {
    try {
      if ($p.MainWindowHandle -ne 0 -and $p.CloseMainWindow()) { $closed++ }
    } catch {}
  }
  return $closed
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
  $base = if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) { Join-Path $env:USERPROFILE "AppData\Local" } else { $env:LOCALAPPDATA }
  $root = Join-Path $base "MEL\Sovereignty"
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

function Perform-SovereigntySourceControl([string]$operation,$payload) {
  $repository = [string]$payload.repository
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


function Get-SovereigntyLocalAiState {
  param([switch]$NoBootstrap,[string]$Profile="light")
  $base = "http://127.0.0.1:11434"
  $requested = ([string]$env:MEL_LOCAL_AI_MODEL).Trim()
  $bootstrapModel = if ([string]::IsNullOrWhiteSpace($requested)) { "qwen2.5:1.5b" } else { $requested }

  $tags = Test-SovereigntyLocalAiEndpoint 4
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
    if (-not [string]::IsNullOrWhiteSpace($requested)) {
      $eligible = @($eligible | Where-Object { [string]$_.name -eq $requested })
    }
    if ($eligible.Count -lt 1) { throw "SOVEREIGNTY_AI_LOCAL_MODEL_OVER_BUDGET_OR_NOT_INSTALLED" }
    $model = [string]$eligible[0].name

    # Do not start a large model when the PC has no safe RAM reserve.
    try {
      $os = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop
      $freeMb = [double]$os.FreePhysicalMemory / 1024.0
      $needMb = ([double]$eligible[0].size / (1024.0*1024.0)) + 1024.0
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

  return @{ endpoint=$base; model=[string]$model; installed_models=$models }
}


function Get-LocalComputeProfile {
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
  try {
    $saved = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
    return ($saved.local_compute_enabled -eq $true -and $saved.local_compute_gpu_enabled -eq $true)
  } catch { return $false }
}

function Invoke-OllamaWithCooperativeCancel([string]$uri,[string]$json,[int]$timeoutSec,[string]$profile,[bool]$gpuConsent,[long]$deadlineMs) {
  # Native PowerShell Invoke-RestMethod is blocking. Use cancellable local
  # HttpClient I/O and re-check the owner's config while Ollama generates.
  # Cancellation is requested at the HTTP transport, not falsely asserted
  # as proof that the model has stopped processing.
  $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $maxMs = [long]([Math]::Max(1,[Math]::Min(80,$timeoutSec)) * 1000)
  $endMs = if ($deadlineMs -gt 0) { [Math]::Min($deadlineMs,$nowMs+$maxMs) } else { $nowMs+$maxMs }
  if ($endMs -le $nowMs) { throw "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED" }
  $client = New-Object System.Net.Http.HttpClient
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
      Start-Sleep -Milliseconds 300
    }
    $httpResponse = $pending.GetAwaiter().GetResult()
    try {
      if (-not $httpResponse.IsSuccessStatusCode) { throw "SOVEREIGNTY_AI_LOCAL_HTTP_FAILED" }
      $responseText = $httpResponse.Content.ReadAsStringAsync().GetAwaiter().GetResult()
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
      return ConvertFrom-Json -InputObject $responseText
    } finally { $httpResponse.Dispose() }
  } finally {
    $cts.Dispose()
    $content.Dispose()
    $client.Dispose()
  }
}

function Assert-SovereigntyAiPreflight([string]$operation,$payload,[string]$profile) {
  # An expired queued request must not bootstrap or download a local model.
  # Older direct owner commands without deadlines retain their existing
  # behavior, while server-originated jobs always carry a bounded deadline.
  if ($operation -ne "invoke") { return }
  $deadline = 0L
  try { $deadline = [long]$payload.owner_inference_deadline_ms } catch {}
  if ($deadline -gt 0 -and [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge $deadline) {
    throw "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED"
  }
  if ((Get-LocalComputeProfile) -ne $profile) { throw "LOCAL_COMPUTE_PROFILE_CHANGED" }
}

function Perform-SovereigntyAi([string]$operation,$payload) {
  # Check owner consent and any deadline before Ollama bootstrap/install.
  $profile = Get-LocalComputeProfile
  Assert-SovereigntyAiPreflight -operation $operation -payload $payload -profile $profile
  $state = Get-SovereigntyLocalAiState -NoBootstrap:($operation -eq "invoke") -Profile $profile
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
      $body = @{
        model=[string]$state.model
        messages=$messages
        stream=$false
        keep_alive=$idleRetention
        options=@{ temperature=$temperature; num_predict=$maxTokens; num_thread=$threads; num_ctx=$contextTokens; num_gpu=$gpuLayers }
      } | ConvertTo-Json -Depth 10 -Compress
      # The owner may have revoked consent while we prepared the request.
      if ((Get-LocalComputeProfile) -ne $profile) { throw "LOCAL_COMPUTE_PROFILE_CHANGED" }
      if ((Get-LocalGpuConsent) -ne $gpuConsent) { throw "LOCAL_GPU_CONSENT_CHANGED" }
      $deadlineMs = 0L
      try { $deadlineMs = [long]$payload.owner_inference_deadline_ms } catch {}
      try {
        $response = Invoke-OllamaWithCooperativeCancel -uri ($state.endpoint + "/api/chat") -json $body -timeoutSec $timeout -profile $profile -gpuConsent $gpuConsent -deadlineMs $deadlineMs
      } catch {
        $code = [string]$_.Exception.Message
        if ($code -eq "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED" -or $code -eq "SOVEREIGNTY_AI_LOCAL_CONSENT_REVOKED") { throw $code }
        throw "SOVEREIGNTY_AI_LOCAL_INVOKE_FAILED"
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
        $resident = Invoke-RestMethod -Uri ($state.endpoint + "/api/ps") -Method "GET" -TimeoutSec 3 -ErrorAction Stop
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
      return @{
        action="sovereignty.ai.invoke"
        backend="ollama-localhost"
        model=[string]$state.model
        text=$text
        network_scope="localhost-only"
        inference_metrics=@{
          output_tokens=$generatedTokens
          eval_duration_ns=$evalDurationNs
          tokens_per_second=$tokensPerSecond
          gpu_vram_bytes=$gpuVramBytes
          gpu_evidence=$gpuEvidence
        }
      }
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

function PcControl-SystemExec($payload) {
  $command = [string]$payload.command
  if ([string]::IsNullOrWhiteSpace($command)) { throw "SYSTEM_COMMAND_REQUIRED" }
  if ($command.Length -gt 8192) { throw "SYSTEM_COMMAND_TOO_LONG" }
  $timeoutMs = 20000
  if ($payload.timeout_ms) { $timeoutMs = [Math]::Max(500,[Math]::Min(600000,[int]$payload.timeout_ms)) }
  $psi = New-Object Diagnostics.ProcessStartInfo
  $psi.FileName = "powershell.exe"
  $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
  $psi.Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand " + $encoded
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $p = [Diagnostics.Process]::Start($psi)
  if ($null -eq $p) { throw "SYSTEM_EXEC_START_FAILED" }
  # Drain both pipes while the command runs: reading only after exit blocks a
  # command whose output exceeds the pipe buffer (~4 KB) until the timeout.
  $outTask = $p.StandardOutput.ReadToEndAsync()
  $errTask = $p.StandardError.ReadToEndAsync()
  $executionClock = [Diagnostics.Stopwatch]::StartNew()
  try {
    while (-not $p.HasExited) {
      $remainingMs = $timeoutMs - $executionClock.ElapsedMilliseconds
      if ($remainingMs -le 0) { throw "SYSTEM_EXEC_TIMEOUT" }
      if ($p.WaitForExit([int][Math]::Min(250,$remainingMs))) { break }
      Update-CompanionSupervision -DuringCommand -SkipNetworkHeartbeat:($remainingMs -lt 6000)
    }
  } catch {
    try { if (-not $p.HasExited) { $p.Kill(); [void]$p.WaitForExit(3000) } } catch {}
    throw
  } finally { $executionClock.Stop() }
  $p.WaitForExit()
  $out = $outTask.Result
  $err = $errTask.Result
  if ($payload.require_success_exit -eq $true -and $p.ExitCode -ne 0) { throw "SYSTEM_EXEC_NONZERO_EXIT_CODE_$($p.ExitCode)" }
  return @{ action="system.exec"; exit_code=$p.ExitCode; stdout=(PcControl-LimitText $out 65536); stderr=(PcControl-LimitText $err 32768) }
}

function Perform-PcControl([string]$action,$payload) {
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
    "system.exec" { return PcControl-SystemExec $payload }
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
    $uri = "$Server/api/computer/v1/control-state?command_id=$([uri]::EscapeDataString($commandId))"
    $state = Invoke-RestMethod -Uri $uri -Method GET -Headers (Headers) -TimeoutSec 5
  } catch {
    throw "COMPUTER_CONTROL_CHECK_UNAVAILABLE"
  }
  if ($state.ok -ne $true -or $state.permitted -ne $true) {
    throw "COMPUTER_REMOTE_COMMAND_REVOKED"
  }
}

function Assert-LocalRemoteAccess {
  # Never rely on a process-start snapshot: the owner may revoke access at any time.
  try {
    if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) { throw "REMOTE_ACCESS_DISABLED_LOCALLY" }
    $current = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
    if ($current.remote_access_enabled -ne $true) { throw "REMOTE_ACCESS_DISABLED_LOCALLY" }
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
function Get-UiSnapshot([IntPtr]$hwnd = [IntPtr]::Zero, [int]$maxElements = 150, [int]$budgetMs = 4000) {
  Add-Type -AssemblyName UIAutomationClient -ErrorAction Stop
  Add-Type -AssemblyName UIAutomationTypes -ErrorAction Stop
  if ($hwnd -eq [IntPtr]::Zero) { $hwnd = [MelNative]::GetForegroundWindow() }
  if ($hwnd -eq [IntPtr]::Zero) { throw "UI_SNAPSHOT_NO_FOREGROUND_WINDOW" }
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  if ($null -eq $root) { throw "UI_SNAPSHOT_WINDOW_UNREADABLE" }
  $clock = [System.Diagnostics.Stopwatch]::StartNew()
  $useful = @('Button','Edit','MenuItem','Hyperlink','ListItem','TabItem','CheckBox','RadioButton','ComboBox','TreeItem','Document','SplitButton','Slider','Spinner','DataItem','Text','HeaderItem','Menu','MenuBar','ToolBar')
  $items = New-Object System.Collections.Generic.List[object]
  $snapshotErrors = New-Object System.Collections.Generic.List[string]
  $observed = New-Object System.Collections.Generic.List[string]
  $condition = [System.Windows.Automation.Condition]::TrueCondition
  $descendants = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
  # The focused editor may be exposed by UIA independently of the window's
  # descendant tree (e.g. modern, cross-process Windows app hosts).
  $candidates = New-Object System.Collections.Generic.List[object]
  foreach ($candidate in $descendants) { $candidates.Add($candidate) }
  try {
    $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -ne $focused) {
      $focusedControl = $focused.Current
      $focusedType = [string]$focusedControl.ControlType.ProgrammaticName
      if ($focusedControl.ProcessId -eq $root.Current.ProcessId -and
          $focusedType -in @('ControlType.Edit','ControlType.Document')) {
        $candidates.Add($focused)
      }
    }
  } catch {}
  foreach ($el in $candidates) {
    if ($items.Count -ge $maxElements -or $clock.ElapsedMilliseconds -ge $budgetMs) { break }
    try {
      $cur = $el.Current
      $type = ([string]$cur.ControlType.ProgrammaticName) -replace '^ControlType\.', ''
      if ($observed.Count -lt 12) { $observed.Add(([string]$cur.ControlType.ProgrammaticName) + ':' + ([string]$cur.Name)) }
      $rect = $cur.BoundingRectangle
      $name = [string]$cur.Name
      if ($name.Length -gt 120) { $name = $name.Substring(0, 120) }
      $visible = (-not $rect.IsEmpty) -and $rect.Width -gt 1 -and $rect.Height -gt 1
      $relevant = ($useful -contains $type) -and ($name.Length -gt 0 -or $type -in @('Edit','Document','ComboBox'))
      if ($visible -and $relevant -and -not ($type -eq 'Text' -and $name.Length -lt 2)) {
        $value = ''
        if ($type -in @('Edit','Document','ComboBox')) {
          try {
            $pattern = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
            $value = [string]$pattern.Current.Value
          } catch {}
          if ($type -in @('Document','Edit') -and -not $value) {
            try {
              $textPattern = $el.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)
              $value = [string]$textPattern.DocumentRange.GetText(201)
            } catch {}
          }
          if ($value.Length -gt 200) { $value = $value.Substring(0, 200) }
        }
        $items.Add([ordered]@{
          i = $items.Count + 1
          type = $type
          name = $name
          id = [string]$cur.AutomationId
          x = [int]($rect.X + $rect.Width / 2)
          y = [int]($rect.Y + $rect.Height / 2)
          w = [int]$rect.Width
          h = [int]$rect.Height
          enabled = [bool]$cur.IsEnabled
          focused = [bool]$cur.HasKeyboardFocus
          value = $value
        })
      }
    } catch {
      if ($snapshotErrors.Count -lt 5) { $snapshotErrors.Add([string]$_.Exception.Message) }
    }
  }
  if ($items.Count -eq 0) {
    throw ('UI_SNAPSHOT_NO_CONTROLS: descendants=' + $descendants.Count + '; controls=' + ($observed -join ' | ') + '; errors=' + ($snapshotErrors -join ' | ') + '; interactive=' + [Environment]::UserInteractive)
  }
  $truncated = ($descendants.Count -gt $items.Count -or $clock.ElapsedMilliseconds -ge $budgetMs)
  $title = ''
  $process = ''
  try {
    $title = [string]$root.Current.Name
    $process = [string](Get-Process -Id $root.Current.ProcessId -ErrorAction Stop).ProcessName
  } catch {}
  $windows = @()
  try {
    Get-Process | Where-Object { $_.MainWindowTitle } | Select-Object -First 15 | ForEach-Object {
      $windows += [ordered]@{ process = [string]$_.ProcessName; title = [string]$_.MainWindowTitle }
    }
  } catch {}
  return [ordered]@{
    window_title = $title
    process = $process
    elements = $items.ToArray()
    truncated = $truncated
    elapsed_ms = [int]$clock.ElapsedMilliseconds
    open_windows = @($windows)
  }
}

function Perform-Step($step, [string]$commandId, [string]$planSchema="") {
  $action = [string]$step.action
  if ($planSchema -eq "mel.devices.pc-control.v1") {
    Assert-LocalRemoteAccess
    if (-not ($step.PSObject.Properties.Name -contains "payload")) { throw "PC_CONTROL_PAYLOAD_REQUIRED" }
    return Perform-PcControl $action $step.payload
  }
  if ($action.StartsWith("sovereignty.")) {
    if ($planSchema -ne "mel.sovereignty.local-command/v1") { throw "SOVEREIGNTY_COMMAND_SCHEMA_REQUIRED" }
    if ($action.StartsWith("sovereignty.ai.")) {
      $op = $action.Substring("sovereignty.ai.".Length)
      return Perform-SovereigntyAi $op $step.payload
    }
    if ($action.StartsWith("sovereignty.runtime.")) {
      $op = $action.Substring("sovereignty.runtime.".Length)
      return Perform-SovereigntyRuntime $op $step.payload
    }
    if ($action.StartsWith("sovereignty.source_control.")) {
      $op = $action.Substring("sovereignty.source_control.".Length)
      return Perform-SovereigntySourceControl $op $step.payload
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
      $snapshot = Get-UiSnapshot ([IntPtr]::Zero) 150 4000
      return @{ action=$action; window_title=$snapshot.window_title; process=$snapshot.process; elements=$snapshot.elements; truncated=$snapshot.truncated; elapsed_ms=$snapshot.elapsed_ms; open_windows=$snapshot.open_windows }
    }
    "screen.capture" {
      Assert-UnattendedCapturePermission
      $shot = Upload-Screenshot $commandId
      if ([string]$shot.key -eq '' -or [string]$shot.view_url -eq '' -or
          [string]$shot.key -notlike "computer/screenshots/$ComputerId/*" -or
          $null -eq $shot.screen_bounds -or [int]$shot.screen_bounds.width -le 0 -or
          [int]$shot.screen_bounds.height -le 0) { throw "SCREENSHOT_UPLOAD_UNCONFIRMED" }
      return @{ action=$action; screenshot_key=$shot.key; view_url=$shot.view_url; screen_bounds=$shot.screen_bounds }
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
      Start-Process $exe
      return @{ action=$action; app=[string]$step.app }
    }
    "app.close" {
      $count = Close-AppGracefully ([string]$step.app)
      return @{ action=$action; app=[string]$step.app; windows_requested_close=$count }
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
$script:ResultJournal = Join-Path (Join-Path $env:LOCALAPPDATA "MEL") ("result-" + ($ComputerId -replace '[^a-zA-Z0-9_.-]','_') + ".bin")
function Save-CommandResult($body) {
  if ([System.IO.File]::Exists($script:ResultJournal)) { throw "COMPUTER_RESULT_PENDING_ALREADY" }
  $folder = Split-Path -Parent $script:ResultJournal
  [void][System.IO.Directory]::CreateDirectory($folder)
  $json = $body | ConvertTo-Json -Depth 12 -Compress
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
  $encrypted = [System.Security.Cryptography.ProtectedData]::Protect($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)
  $temp = $script:ResultJournal + ".tmp"
  [System.IO.File]::WriteAllBytes($temp,$encrypted)
  try {
    if ([System.IO.File]::Exists($script:ResultJournal)) { throw "COMPUTER_RESULT_PENDING_ALREADY" }
    [System.IO.File]::Move($temp,$script:ResultJournal)
  } finally {
    if ([System.IO.File]::Exists($temp)) { [System.IO.File]::Delete($temp) }
  }
}
function Flush-CommandResult {
  if (-not [System.IO.File]::Exists($script:ResultJournal)) { return $true }
  try {
    $encrypted = [System.IO.File]::ReadAllBytes($script:ResultJournal)
    $bytes = [System.Security.Cryptography.ProtectedData]::Unprotect($encrypted,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    $body = [System.Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
    $ack = Invoke-MelJson -Path "/api/computer/v1/result" -Method "POST" -Body $body
    if ($null -eq $ack -or $ack.ok -ne $true) { throw "COMPUTER_RESULT_ACK_INVALID" }
    [System.IO.File]::Delete($script:ResultJournal)
    return $true
  } catch {
    Write-Warning "MEL_RESULT_DELIVERY_UNCONFIRMED"
    return $false
  }
}
function Submit-CommandResult($body) {
  Save-CommandResult $body
  return Flush-CommandResult
}

function Process-Command($command) {
  $outputs = @()
  $isRemoteGui = [string]$command.plan.schema -in @('mel.devices.computer-use.v1','mel.devices.pc-control.v1')
  try {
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
      [void](Submit-CommandResult $body)
      return
    }
    foreach ($step in @($command.plan.steps)) {
      if ($isRemoteGui) { Assert-ActiveRemoteCommand ([string]$command.id) }
      $outputs += ,(Perform-Step $step ([string]$command.id) ([string]$command.plan.schema))
    }
    if ($isRemoteGui) { Assert-ActiveRemoteCommand ([string]$command.id) }
    $body = @{ command_id=$command.id; ok=$true; result=@{ outputs=$outputs; active_window=(Active-Window) } }
    [void](Submit-CommandResult $body)
  } catch {
    # A delivery failure is not an execution failure. Preserve the durable terminal
    # outcome and let the outer polling loop retry its acknowledgement.
    if ([System.IO.File]::Exists($script:ResultJournal)) { throw }
    $code = [string]$_.Exception.Message
    $body = @{ command_id=$command.id; ok=$false; error_code=$code; result=@{ outputs=$outputs } }
    [void](Submit-CommandResult $body)
  }
}

$trayResources = $null

function Start-HiddenImageEngine {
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
if (-not $Headless) { $trayResources = New-MelTrayIcon }
$script:SupervisionHeartbeatAt = Get-Date "2000-01-01"
try {
while (-not $script:MelExitRequested) {
  if ($Headless -and $ParentPid -gt 0 -and -not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { break }
  try {
    Update-CompanionSupervision
    # Do not claim another action while a completed action has no receipt.
    if (-not (Flush-CommandResult)) { Start-Sleep -Seconds 2; continue }
    $reply = Invoke-MelJson -Path "/api/computer/v1/commands" -Method "GET"
    if ($reply.halted -eq $true) {
      Start-Sleep -Seconds 2
      continue
    }
    if ($null -ne $reply.command) {
      Process-Command $reply.command
      continue
    }
  } catch {
    Start-Sleep -Seconds 3
  }
  Start-Sleep -Milliseconds 1200
}
} finally {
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
 -or
      [string]$Proposal.signature -notmatch '^[0-9a-f]{64}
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
    engine_heartbeat_at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    remote_access_enabled = $remoteEnabled
    local_compute_enabled = $localComputeEnabled
    local_compute_gpu_enabled = ($localComputeEnabled -and $localGpuEnabled)
    hostname = $env:COMPUTERNAME
    user = $env:USERNAME
    screen = @{ x=$bounds.X; y=$bounds.Y; width=$bounds.Width; height=$bounds.Height }
    active_window = (Active-Window)
    dev_executor = @{ status = $executorStatus; heartbeat_at = $script:DevExecutorLastHeartbeat }
  }
  if ($null -eq $script:HeartbeatFailures) { $script:HeartbeatFailures = 0 }
  $diag = @{ last_error_code = [string]$script:HeartbeatLastError; http_ms = 0; engine_process_running = $true; consecutive_failures = [int]$script:HeartbeatFailures }
  $body.heartbeat_diag = $diag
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

function Capture-PngBytes([System.Drawing.Rectangle]$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen) {
  if ($bounds.Width -le 0 -or $bounds.Height -le 0) { throw "SCREENSHOT_DIMENSIONS_INVALID" }
  $bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bmp.Size)
  } finally { $g.Dispose() }

  try {
    # Server rejects captures above 5 MiB. Keep the whole virtual desktop;
    # progressively shrink large PNGs instead of sending an oversized payload.
    $maxBytes = 5 * 1024 * 1024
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
        } finally { $ms.Dispose() }
      } finally {
        if ($null -ne $scaled) { $scaled.Dispose() }
      }
      $scale *= 0.72
    }
    throw "SCREENSHOT_SIZE_LIMIT_EXCEEDED"
  } finally { $bmp.Dispose() }
}

function Upload-Screenshot([string]$commandId) {
  # Preserve the original virtual-screen geometry even when PNG size limits force downscaling.
  Assert-LocalRemoteAccess
  $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
  [byte[]]$bytes = Capture-PngBytes $bounds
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
  [byte[]]$bytes = Capture-PngBytes $bounds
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

function Type-Text([string]$text) {
  $old = $null
  $hadOld = $false
  try {
    $old = Get-Clipboard -Raw -ErrorAction Stop
    $hadOld = $true
  } catch {}
  try {
    Set-Clipboard -Value $text
    [System.Windows.Forms.SendKeys]::SendWait("^v")
  } finally {
    if ($hadOld) {
      try { Set-Clipboard -Value $old } catch {}
    }
  }
}

function Resolve-App([string]$app) {
  $a = $app.Trim().ToLowerInvariant()
  $allowed = @($config.allowed_apps | ForEach-Object { ([string]$_).ToLowerInvariant() })
  if ($allowed -notcontains $a) { throw "APP_OUTSIDE_LOCAL_ALLOWLIST" }
  switch ($a) {
    "notepad" { return "notepad.exe" }
    "calculator" { return "calc.exe" }
    "explorer" { return "explorer.exe" }
    "msedge" { return "msedge.exe" }
    "chrome" { return "chrome.exe" }
    "firefox" { return "firefox.exe" }
    default { throw "APP_NOT_MAPPED" }
  }
}

function Resolve-AllowedPath([string]$path) {
  if ([string]::IsNullOrWhiteSpace($path)) { throw "FILE_PATH_REQUIRED" }
  $full = [IO.Path]::GetFullPath($path)
  if ($full.StartsWith("\\")) { throw "NETWORK_PATH_NOT_ALLOWED" }
  $roots = @($config.allowed_paths | ForEach-Object {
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

function Close-AppGracefully([string]$app) {
  $exe = Resolve-App $app
  $name = [IO.Path]::GetFileNameWithoutExtension($exe)
  $closed = 0
  foreach ($p in @(Get-Process -Name $name -ErrorAction SilentlyContinue)) {
    try {
      if ($p.MainWindowHandle -ne 0 -and $p.CloseMainWindow()) { $closed++ }
    } catch {}
  }
  return $closed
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
  $base = if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) { Join-Path $env:USERPROFILE "AppData\Local" } else { $env:LOCALAPPDATA }
  $root = Join-Path $base "MEL\Sovereignty"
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

function Perform-SovereigntySourceControl([string]$operation,$payload) {
  $repository = [string]$payload.repository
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


function Get-SovereigntyLocalAiState {
  param([switch]$NoBootstrap,[string]$Profile="light")
  $base = "http://127.0.0.1:11434"
  $requested = ([string]$env:MEL_LOCAL_AI_MODEL).Trim()
  $bootstrapModel = if ([string]::IsNullOrWhiteSpace($requested)) { "qwen2.5:1.5b" } else { $requested }

  $tags = Test-SovereigntyLocalAiEndpoint 4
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
    if (-not [string]::IsNullOrWhiteSpace($requested)) {
      $eligible = @($eligible | Where-Object { [string]$_.name -eq $requested })
    }
    if ($eligible.Count -lt 1) { throw "SOVEREIGNTY_AI_LOCAL_MODEL_OVER_BUDGET_OR_NOT_INSTALLED" }
    $model = [string]$eligible[0].name

    # Do not start a large model when the PC has no safe RAM reserve.
    try {
      $os = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop
      $freeMb = [double]$os.FreePhysicalMemory / 1024.0
      $needMb = ([double]$eligible[0].size / (1024.0*1024.0)) + 1024.0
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

  return @{ endpoint=$base; model=[string]$model; installed_models=$models }
}


function Get-LocalComputeProfile {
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
  try {
    $saved = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
    return ($saved.local_compute_enabled -eq $true -and $saved.local_compute_gpu_enabled -eq $true)
  } catch { return $false }
}

function Invoke-OllamaWithCooperativeCancel([string]$uri,[string]$json,[int]$timeoutSec,[string]$profile,[bool]$gpuConsent,[long]$deadlineMs) {
  # Native PowerShell Invoke-RestMethod is blocking. Use cancellable local
  # HttpClient I/O and re-check the owner's config while Ollama generates.
  # Cancellation is requested at the HTTP transport, not falsely asserted
  # as proof that the model has stopped processing.
  $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $maxMs = [long]([Math]::Max(1,[Math]::Min(80,$timeoutSec)) * 1000)
  $endMs = if ($deadlineMs -gt 0) { [Math]::Min($deadlineMs,$nowMs+$maxMs) } else { $nowMs+$maxMs }
  if ($endMs -le $nowMs) { throw "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED" }
  $client = New-Object System.Net.Http.HttpClient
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
      Start-Sleep -Milliseconds 300
    }
    $httpResponse = $pending.GetAwaiter().GetResult()
    try {
      if (-not $httpResponse.IsSuccessStatusCode) { throw "SOVEREIGNTY_AI_LOCAL_HTTP_FAILED" }
      $responseText = $httpResponse.Content.ReadAsStringAsync().GetAwaiter().GetResult()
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
      return ConvertFrom-Json -InputObject $responseText
    } finally { $httpResponse.Dispose() }
  } finally {
    $cts.Dispose()
    $content.Dispose()
    $client.Dispose()
  }
}

function Assert-SovereigntyAiPreflight([string]$operation,$payload,[string]$profile) {
  # An expired queued request must not bootstrap or download a local model.
  # Older direct owner commands without deadlines retain their existing
  # behavior, while server-originated jobs always carry a bounded deadline.
  if ($operation -ne "invoke") { return }
  $deadline = 0L
  try { $deadline = [long]$payload.owner_inference_deadline_ms } catch {}
  if ($deadline -gt 0 -and [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge $deadline) {
    throw "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED"
  }
  if ((Get-LocalComputeProfile) -ne $profile) { throw "LOCAL_COMPUTE_PROFILE_CHANGED" }
}

function Perform-SovereigntyAi([string]$operation,$payload) {
  # Check owner consent and any deadline before Ollama bootstrap/install.
  $profile = Get-LocalComputeProfile
  Assert-SovereigntyAiPreflight -operation $operation -payload $payload -profile $profile
  $state = Get-SovereigntyLocalAiState -NoBootstrap:($operation -eq "invoke") -Profile $profile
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
      $body = @{
        model=[string]$state.model
        messages=$messages
        stream=$false
        keep_alive=$idleRetention
        options=@{ temperature=$temperature; num_predict=$maxTokens; num_thread=$threads; num_ctx=$contextTokens; num_gpu=$gpuLayers }
      } | ConvertTo-Json -Depth 10 -Compress
      # The owner may have revoked consent while we prepared the request.
      if ((Get-LocalComputeProfile) -ne $profile) { throw "LOCAL_COMPUTE_PROFILE_CHANGED" }
      if ((Get-LocalGpuConsent) -ne $gpuConsent) { throw "LOCAL_GPU_CONSENT_CHANGED" }
      $deadlineMs = 0L
      try { $deadlineMs = [long]$payload.owner_inference_deadline_ms } catch {}
      try {
        $response = Invoke-OllamaWithCooperativeCancel -uri ($state.endpoint + "/api/chat") -json $body -timeoutSec $timeout -profile $profile -gpuConsent $gpuConsent -deadlineMs $deadlineMs
      } catch {
        $code = [string]$_.Exception.Message
        if ($code -eq "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED" -or $code -eq "SOVEREIGNTY_AI_LOCAL_CONSENT_REVOKED") { throw $code }
        throw "SOVEREIGNTY_AI_LOCAL_INVOKE_FAILED"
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
        $resident = Invoke-RestMethod -Uri ($state.endpoint + "/api/ps") -Method "GET" -TimeoutSec 3 -ErrorAction Stop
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
      return @{
        action="sovereignty.ai.invoke"
        backend="ollama-localhost"
        model=[string]$state.model
        text=$text
        network_scope="localhost-only"
        inference_metrics=@{
          output_tokens=$generatedTokens
          eval_duration_ns=$evalDurationNs
          tokens_per_second=$tokensPerSecond
          gpu_vram_bytes=$gpuVramBytes
          gpu_evidence=$gpuEvidence
        }
      }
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

function PcControl-SystemExec($payload) {
  $command = [string]$payload.command
  if ([string]::IsNullOrWhiteSpace($command)) { throw "SYSTEM_COMMAND_REQUIRED" }
  if ($command.Length -gt 8192) { throw "SYSTEM_COMMAND_TOO_LONG" }
  $timeoutMs = 20000
  if ($payload.timeout_ms) { $timeoutMs = [Math]::Max(500,[Math]::Min(600000,[int]$payload.timeout_ms)) }
  $psi = New-Object Diagnostics.ProcessStartInfo
  $psi.FileName = "powershell.exe"
  $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
  $psi.Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand " + $encoded
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $p = [Diagnostics.Process]::Start($psi)
  if ($null -eq $p) { throw "SYSTEM_EXEC_START_FAILED" }
  # Drain both pipes while the command runs: reading only after exit blocks a
  # command whose output exceeds the pipe buffer (~4 KB) until the timeout.
  $outTask = $p.StandardOutput.ReadToEndAsync()
  $errTask = $p.StandardError.ReadToEndAsync()
  $executionClock = [Diagnostics.Stopwatch]::StartNew()
  try {
    while (-not $p.HasExited) {
      $remainingMs = $timeoutMs - $executionClock.ElapsedMilliseconds
      if ($remainingMs -le 0) { throw "SYSTEM_EXEC_TIMEOUT" }
      if ($p.WaitForExit([int][Math]::Min(250,$remainingMs))) { break }
      Update-CompanionSupervision -DuringCommand -SkipNetworkHeartbeat:($remainingMs -lt 6000)
    }
  } catch {
    try { if (-not $p.HasExited) { $p.Kill(); [void]$p.WaitForExit(3000) } } catch {}
    throw
  } finally { $executionClock.Stop() }
  $p.WaitForExit()
  $out = $outTask.Result
  $err = $errTask.Result
  if ($payload.require_success_exit -eq $true -and $p.ExitCode -ne 0) { throw "SYSTEM_EXEC_NONZERO_EXIT_CODE_$($p.ExitCode)" }
  return @{ action="system.exec"; exit_code=$p.ExitCode; stdout=(PcControl-LimitText $out 65536); stderr=(PcControl-LimitText $err 32768) }
}

function Perform-PcControl([string]$action,$payload) {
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
    "system.exec" { return PcControl-SystemExec $payload }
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
    $uri = "$Server/api/computer/v1/control-state?command_id=$([uri]::EscapeDataString($commandId))"
    $state = Invoke-RestMethod -Uri $uri -Method GET -Headers (Headers) -TimeoutSec 5
  } catch {
    throw "COMPUTER_CONTROL_CHECK_UNAVAILABLE"
  }
  if ($state.ok -ne $true -or $state.permitted -ne $true) {
    throw "COMPUTER_REMOTE_COMMAND_REVOKED"
  }
}

function Assert-LocalRemoteAccess {
  # Never rely on a process-start snapshot: the owner may revoke access at any time.
  try {
    if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) { throw "REMOTE_ACCESS_DISABLED_LOCALLY" }
    $current = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
    if ($current.remote_access_enabled -ne $true) { throw "REMOTE_ACCESS_DISABLED_LOCALLY" }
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
function Get-UiSnapshot([IntPtr]$hwnd = [IntPtr]::Zero, [int]$maxElements = 150, [int]$budgetMs = 4000) {
  Add-Type -AssemblyName UIAutomationClient -ErrorAction Stop
  Add-Type -AssemblyName UIAutomationTypes -ErrorAction Stop
  if ($hwnd -eq [IntPtr]::Zero) { $hwnd = [MelNative]::GetForegroundWindow() }
  if ($hwnd -eq [IntPtr]::Zero) { throw "UI_SNAPSHOT_NO_FOREGROUND_WINDOW" }
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  if ($null -eq $root) { throw "UI_SNAPSHOT_WINDOW_UNREADABLE" }
  $clock = [System.Diagnostics.Stopwatch]::StartNew()
  $useful = @('Button','Edit','MenuItem','Hyperlink','ListItem','TabItem','CheckBox','RadioButton','ComboBox','TreeItem','Document','SplitButton','Slider','Spinner','DataItem','Text','HeaderItem','Menu','MenuBar','ToolBar')
  $items = New-Object System.Collections.Generic.List[object]
  $snapshotErrors = New-Object System.Collections.Generic.List[string]
  $observed = New-Object System.Collections.Generic.List[string]
  $condition = [System.Windows.Automation.Condition]::TrueCondition
  $descendants = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
  # The focused editor may be exposed by UIA independently of the window's
  # descendant tree (e.g. modern, cross-process Windows app hosts).
  $candidates = New-Object System.Collections.Generic.List[object]
  foreach ($candidate in $descendants) { $candidates.Add($candidate) }
  try {
    $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -ne $focused) {
      $focusedControl = $focused.Current
      $focusedType = [string]$focusedControl.ControlType.ProgrammaticName
      if ($focusedControl.ProcessId -eq $root.Current.ProcessId -and
          $focusedType -in @('ControlType.Edit','ControlType.Document')) {
        $candidates.Add($focused)
      }
    }
  } catch {}
  foreach ($el in $candidates) {
    if ($items.Count -ge $maxElements -or $clock.ElapsedMilliseconds -ge $budgetMs) { break }
    try {
      $cur = $el.Current
      $type = ([string]$cur.ControlType.ProgrammaticName) -replace '^ControlType\.', ''
      if ($observed.Count -lt 12) { $observed.Add(([string]$cur.ControlType.ProgrammaticName) + ':' + ([string]$cur.Name)) }
      $rect = $cur.BoundingRectangle
      $name = [string]$cur.Name
      if ($name.Length -gt 120) { $name = $name.Substring(0, 120) }
      $visible = (-not $rect.IsEmpty) -and $rect.Width -gt 1 -and $rect.Height -gt 1
      $relevant = ($useful -contains $type) -and ($name.Length -gt 0 -or $type -in @('Edit','Document','ComboBox'))
      if ($visible -and $relevant -and -not ($type -eq 'Text' -and $name.Length -lt 2)) {
        $value = ''
        if ($type -in @('Edit','Document','ComboBox')) {
          try {
            $pattern = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
            $value = [string]$pattern.Current.Value
          } catch {}
          if ($type -in @('Document','Edit') -and -not $value) {
            try {
              $textPattern = $el.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)
              $value = [string]$textPattern.DocumentRange.GetText(201)
            } catch {}
          }
          if ($value.Length -gt 200) { $value = $value.Substring(0, 200) }
        }
        $items.Add([ordered]@{
          i = $items.Count + 1
          type = $type
          name = $name
          id = [string]$cur.AutomationId
          x = [int]($rect.X + $rect.Width / 2)
          y = [int]($rect.Y + $rect.Height / 2)
          w = [int]$rect.Width
          h = [int]$rect.Height
          enabled = [bool]$cur.IsEnabled
          focused = [bool]$cur.HasKeyboardFocus
          value = $value
        })
      }
    } catch {
      if ($snapshotErrors.Count -lt 5) { $snapshotErrors.Add([string]$_.Exception.Message) }
    }
  }
  if ($items.Count -eq 0) {
    throw ('UI_SNAPSHOT_NO_CONTROLS: descendants=' + $descendants.Count + '; controls=' + ($observed -join ' | ') + '; errors=' + ($snapshotErrors -join ' | ') + '; interactive=' + [Environment]::UserInteractive)
  }
  $truncated = ($descendants.Count -gt $items.Count -or $clock.ElapsedMilliseconds -ge $budgetMs)
  $title = ''
  $process = ''
  try {
    $title = [string]$root.Current.Name
    $process = [string](Get-Process -Id $root.Current.ProcessId -ErrorAction Stop).ProcessName
  } catch {}
  $windows = @()
  try {
    Get-Process | Where-Object { $_.MainWindowTitle } | Select-Object -First 15 | ForEach-Object {
      $windows += [ordered]@{ process = [string]$_.ProcessName; title = [string]$_.MainWindowTitle }
    }
  } catch {}
  return [ordered]@{
    window_title = $title
    process = $process
    elements = $items.ToArray()
    truncated = $truncated
    elapsed_ms = [int]$clock.ElapsedMilliseconds
    open_windows = @($windows)
  }
}

function Perform-Step($step, [string]$commandId, [string]$planSchema="") {
  $action = [string]$step.action
  if ($planSchema -eq "mel.devices.pc-control.v1") {
    Assert-LocalRemoteAccess
    if (-not ($step.PSObject.Properties.Name -contains "payload")) { throw "PC_CONTROL_PAYLOAD_REQUIRED" }
    return Perform-PcControl $action $step.payload
  }
  if ($action.StartsWith("sovereignty.")) {
    if ($planSchema -ne "mel.sovereignty.local-command/v1") { throw "SOVEREIGNTY_COMMAND_SCHEMA_REQUIRED" }
    if ($action.StartsWith("sovereignty.ai.")) {
      $op = $action.Substring("sovereignty.ai.".Length)
      return Perform-SovereigntyAi $op $step.payload
    }
    if ($action.StartsWith("sovereignty.runtime.")) {
      $op = $action.Substring("sovereignty.runtime.".Length)
      return Perform-SovereigntyRuntime $op $step.payload
    }
    if ($action.StartsWith("sovereignty.source_control.")) {
      $op = $action.Substring("sovereignty.source_control.".Length)
      return Perform-SovereigntySourceControl $op $step.payload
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
      $snapshot = Get-UiSnapshot ([IntPtr]::Zero) 150 4000
      return @{ action=$action; window_title=$snapshot.window_title; process=$snapshot.process; elements=$snapshot.elements; truncated=$snapshot.truncated; elapsed_ms=$snapshot.elapsed_ms; open_windows=$snapshot.open_windows }
    }
    "screen.capture" {
      Assert-UnattendedCapturePermission
      $shot = Upload-Screenshot $commandId
      if ([string]$shot.key -eq '' -or [string]$shot.view_url -eq '' -or
          [string]$shot.key -notlike "computer/screenshots/$ComputerId/*" -or
          $null -eq $shot.screen_bounds -or [int]$shot.screen_bounds.width -le 0 -or
          [int]$shot.screen_bounds.height -le 0) { throw "SCREENSHOT_UPLOAD_UNCONFIRMED" }
      return @{ action=$action; screenshot_key=$shot.key; view_url=$shot.view_url; screen_bounds=$shot.screen_bounds }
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
      Start-Process $exe
      return @{ action=$action; app=[string]$step.app }
    }
    "app.close" {
      $count = Close-AppGracefully ([string]$step.app)
      return @{ action=$action; app=[string]$step.app; windows_requested_close=$count }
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
$script:ResultJournal = Join-Path (Join-Path $env:LOCALAPPDATA "MEL") ("result-" + ($ComputerId -replace '[^a-zA-Z0-9_.-]','_') + ".bin")
function Save-CommandResult($body) {
  if ([System.IO.File]::Exists($script:ResultJournal)) { throw "COMPUTER_RESULT_PENDING_ALREADY" }
  $folder = Split-Path -Parent $script:ResultJournal
  [void][System.IO.Directory]::CreateDirectory($folder)
  $json = $body | ConvertTo-Json -Depth 12 -Compress
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
  $encrypted = [System.Security.Cryptography.ProtectedData]::Protect($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)
  $temp = $script:ResultJournal + ".tmp"
  [System.IO.File]::WriteAllBytes($temp,$encrypted)
  try {
    if ([System.IO.File]::Exists($script:ResultJournal)) { throw "COMPUTER_RESULT_PENDING_ALREADY" }
    [System.IO.File]::Move($temp,$script:ResultJournal)
  } finally {
    if ([System.IO.File]::Exists($temp)) { [System.IO.File]::Delete($temp) }
  }
}
function Flush-CommandResult {
  if (-not [System.IO.File]::Exists($script:ResultJournal)) { return $true }
  try {
    $encrypted = [System.IO.File]::ReadAllBytes($script:ResultJournal)
    $bytes = [System.Security.Cryptography.ProtectedData]::Unprotect($encrypted,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    $body = [System.Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
    $ack = Invoke-MelJson -Path "/api/computer/v1/result" -Method "POST" -Body $body
    if ($null -eq $ack -or $ack.ok -ne $true) { throw "COMPUTER_RESULT_ACK_INVALID" }
    [System.IO.File]::Delete($script:ResultJournal)
    return $true
  } catch {
    Write-Warning "MEL_RESULT_DELIVERY_UNCONFIRMED"
    return $false
  }
}
function Submit-CommandResult($body) {
  Save-CommandResult $body
  return Flush-CommandResult
}

function Process-Command($command) {
  $outputs = @()
  $isRemoteGui = [string]$command.plan.schema -in @('mel.devices.computer-use.v1','mel.devices.pc-control.v1')
  try {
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
      [void](Submit-CommandResult $body)
      return
    }
    foreach ($step in @($command.plan.steps)) {
      if ($isRemoteGui) { Assert-ActiveRemoteCommand ([string]$command.id) }
      $outputs += ,(Perform-Step $step ([string]$command.id) ([string]$command.plan.schema))
    }
    if ($isRemoteGui) { Assert-ActiveRemoteCommand ([string]$command.id) }
    $body = @{ command_id=$command.id; ok=$true; result=@{ outputs=$outputs; active_window=(Active-Window) } }
    [void](Submit-CommandResult $body)
  } catch {
    # A delivery failure is not an execution failure. Preserve the durable terminal
    # outcome and let the outer polling loop retry its acknowledgement.
    if ([System.IO.File]::Exists($script:ResultJournal)) { throw }
    $code = [string]$_.Exception.Message
    $body = @{ command_id=$command.id; ok=$false; error_code=$code; result=@{ outputs=$outputs } }
    [void](Submit-CommandResult $body)
  }
}

$trayResources = $null

function Start-HiddenImageEngine {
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
if (-not $Headless) { $trayResources = New-MelTrayIcon }
$script:SupervisionHeartbeatAt = Get-Date "2000-01-01"
try {
while (-not $script:MelExitRequested) {
  if ($Headless -and $ParentPid -gt 0 -and -not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { break }
  try {
    Update-CompanionSupervision
    # Do not claim another action while a completed action has no receipt.
    if (-not (Flush-CommandResult)) { Start-Sleep -Seconds 2; continue }
    $reply = Invoke-MelJson -Path "/api/computer/v1/commands" -Method "GET"
    if ($reply.halted -eq $true) {
      Start-Sleep -Seconds 2
      continue
    }
    if ($null -ne $reply.command) {
      Process-Command $reply.command
      continue
    }
  } catch {
    Start-Sleep -Seconds 3
  }
  Start-Sleep -Milliseconds 1200
}
} finally {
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
 -or
      ($Proposal.issued_at -isnot [long] -and $Proposal.issued_at -isnot [int])) { return $false }
  $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
  if ([long]$Proposal.issued_at -gt $now -or ($now - [long]$Proposal.issued_at) -ge 45) { return $false }
  $body = [ordered]@{
    action = [string]$Proposal.action
    computer_id = [string]$Proposal.computer_id
    issued_at = [long]$Proposal.issued_at
    nonce = [string]$Proposal.nonce
    payload = $Proposal.payload
    schema = [string]$Proposal.schema
  }
  $canonical = ConvertTo-SignedCanonicalJson $body
  $hmac = New-Object System.Security.Cryptography.HMACSHA256 (,$Key)
  try {
    $expected = $hmac.ComputeHash([Text.Encoding]::UTF8.GetBytes($canonical))
    $actual = ConvertFrom-HexBytes ([string]$Proposal.signature)
    if ($expected.Length -ne $actual.Length) { return $false }
    $diff = 0
    for ($i=0; $i -lt $expected.Length; $i++) { $diff = $diff -bor ($expected[$i] -bxor $actual[$i]) }
    return ($diff -eq 0)
  } finally { $hmac.Dispose() }
}

function Send-SignedProposalReceipt([string]$RequestId, [string]$Status, [byte[]]$Key) {
  if ($RequestId -notmatch '^[0-9a-f]{32}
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
    engine_heartbeat_at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    remote_access_enabled = $remoteEnabled
    local_compute_enabled = $localComputeEnabled
    local_compute_gpu_enabled = ($localComputeEnabled -and $localGpuEnabled)
    hostname = $env:COMPUTERNAME
    user = $env:USERNAME
    screen = @{ x=$bounds.X; y=$bounds.Y; width=$bounds.Width; height=$bounds.Height }
    active_window = (Active-Window)
    dev_executor = @{ status = $executorStatus; heartbeat_at = $script:DevExecutorLastHeartbeat }
  }
  if ($null -eq $script:HeartbeatFailures) { $script:HeartbeatFailures = 0 }
  $diag = @{ last_error_code = [string]$script:HeartbeatLastError; http_ms = 0; engine_process_running = $true; consecutive_failures = [int]$script:HeartbeatFailures }
  $body.heartbeat_diag = $diag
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

function Capture-PngBytes([System.Drawing.Rectangle]$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen) {
  if ($bounds.Width -le 0 -or $bounds.Height -le 0) { throw "SCREENSHOT_DIMENSIONS_INVALID" }
  $bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bmp.Size)
  } finally { $g.Dispose() }

  try {
    # Server rejects captures above 5 MiB. Keep the whole virtual desktop;
    # progressively shrink large PNGs instead of sending an oversized payload.
    $maxBytes = 5 * 1024 * 1024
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
        } finally { $ms.Dispose() }
      } finally {
        if ($null -ne $scaled) { $scaled.Dispose() }
      }
      $scale *= 0.72
    }
    throw "SCREENSHOT_SIZE_LIMIT_EXCEEDED"
  } finally { $bmp.Dispose() }
}

function Upload-Screenshot([string]$commandId) {
  # Preserve the original virtual-screen geometry even when PNG size limits force downscaling.
  Assert-LocalRemoteAccess
  $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
  [byte[]]$bytes = Capture-PngBytes $bounds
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
  [byte[]]$bytes = Capture-PngBytes $bounds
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

function Type-Text([string]$text) {
  $old = $null
  $hadOld = $false
  try {
    $old = Get-Clipboard -Raw -ErrorAction Stop
    $hadOld = $true
  } catch {}
  try {
    Set-Clipboard -Value $text
    [System.Windows.Forms.SendKeys]::SendWait("^v")
  } finally {
    if ($hadOld) {
      try { Set-Clipboard -Value $old } catch {}
    }
  }
}

function Resolve-App([string]$app) {
  $a = $app.Trim().ToLowerInvariant()
  $allowed = @($config.allowed_apps | ForEach-Object { ([string]$_).ToLowerInvariant() })
  if ($allowed -notcontains $a) { throw "APP_OUTSIDE_LOCAL_ALLOWLIST" }
  switch ($a) {
    "notepad" { return "notepad.exe" }
    "calculator" { return "calc.exe" }
    "explorer" { return "explorer.exe" }
    "msedge" { return "msedge.exe" }
    "chrome" { return "chrome.exe" }
    "firefox" { return "firefox.exe" }
    default { throw "APP_NOT_MAPPED" }
  }
}

function Resolve-AllowedPath([string]$path) {
  if ([string]::IsNullOrWhiteSpace($path)) { throw "FILE_PATH_REQUIRED" }
  $full = [IO.Path]::GetFullPath($path)
  if ($full.StartsWith("\\")) { throw "NETWORK_PATH_NOT_ALLOWED" }
  $roots = @($config.allowed_paths | ForEach-Object {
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

function Close-AppGracefully([string]$app) {
  $exe = Resolve-App $app
  $name = [IO.Path]::GetFileNameWithoutExtension($exe)
  $closed = 0
  foreach ($p in @(Get-Process -Name $name -ErrorAction SilentlyContinue)) {
    try {
      if ($p.MainWindowHandle -ne 0 -and $p.CloseMainWindow()) { $closed++ }
    } catch {}
  }
  return $closed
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
  $base = if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) { Join-Path $env:USERPROFILE "AppData\Local" } else { $env:LOCALAPPDATA }
  $root = Join-Path $base "MEL\Sovereignty"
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

function Perform-SovereigntySourceControl([string]$operation,$payload) {
  $repository = [string]$payload.repository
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


function Get-SovereigntyLocalAiState {
  param([switch]$NoBootstrap,[string]$Profile="light")
  $base = "http://127.0.0.1:11434"
  $requested = ([string]$env:MEL_LOCAL_AI_MODEL).Trim()
  $bootstrapModel = if ([string]::IsNullOrWhiteSpace($requested)) { "qwen2.5:1.5b" } else { $requested }

  $tags = Test-SovereigntyLocalAiEndpoint 4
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
    if (-not [string]::IsNullOrWhiteSpace($requested)) {
      $eligible = @($eligible | Where-Object { [string]$_.name -eq $requested })
    }
    if ($eligible.Count -lt 1) { throw "SOVEREIGNTY_AI_LOCAL_MODEL_OVER_BUDGET_OR_NOT_INSTALLED" }
    $model = [string]$eligible[0].name

    # Do not start a large model when the PC has no safe RAM reserve.
    try {
      $os = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop
      $freeMb = [double]$os.FreePhysicalMemory / 1024.0
      $needMb = ([double]$eligible[0].size / (1024.0*1024.0)) + 1024.0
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

  return @{ endpoint=$base; model=[string]$model; installed_models=$models }
}


function Get-LocalComputeProfile {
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
  try {
    $saved = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
    return ($saved.local_compute_enabled -eq $true -and $saved.local_compute_gpu_enabled -eq $true)
  } catch { return $false }
}

function Invoke-OllamaWithCooperativeCancel([string]$uri,[string]$json,[int]$timeoutSec,[string]$profile,[bool]$gpuConsent,[long]$deadlineMs) {
  # Native PowerShell Invoke-RestMethod is blocking. Use cancellable local
  # HttpClient I/O and re-check the owner's config while Ollama generates.
  # Cancellation is requested at the HTTP transport, not falsely asserted
  # as proof that the model has stopped processing.
  $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $maxMs = [long]([Math]::Max(1,[Math]::Min(80,$timeoutSec)) * 1000)
  $endMs = if ($deadlineMs -gt 0) { [Math]::Min($deadlineMs,$nowMs+$maxMs) } else { $nowMs+$maxMs }
  if ($endMs -le $nowMs) { throw "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED" }
  $client = New-Object System.Net.Http.HttpClient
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
      Start-Sleep -Milliseconds 300
    }
    $httpResponse = $pending.GetAwaiter().GetResult()
    try {
      if (-not $httpResponse.IsSuccessStatusCode) { throw "SOVEREIGNTY_AI_LOCAL_HTTP_FAILED" }
      $responseText = $httpResponse.Content.ReadAsStringAsync().GetAwaiter().GetResult()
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
      return ConvertFrom-Json -InputObject $responseText
    } finally { $httpResponse.Dispose() }
  } finally {
    $cts.Dispose()
    $content.Dispose()
    $client.Dispose()
  }
}

function Assert-SovereigntyAiPreflight([string]$operation,$payload,[string]$profile) {
  # An expired queued request must not bootstrap or download a local model.
  # Older direct owner commands without deadlines retain their existing
  # behavior, while server-originated jobs always carry a bounded deadline.
  if ($operation -ne "invoke") { return }
  $deadline = 0L
  try { $deadline = [long]$payload.owner_inference_deadline_ms } catch {}
  if ($deadline -gt 0 -and [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge $deadline) {
    throw "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED"
  }
  if ((Get-LocalComputeProfile) -ne $profile) { throw "LOCAL_COMPUTE_PROFILE_CHANGED" }
}

function Perform-SovereigntyAi([string]$operation,$payload) {
  # Check owner consent and any deadline before Ollama bootstrap/install.
  $profile = Get-LocalComputeProfile
  Assert-SovereigntyAiPreflight -operation $operation -payload $payload -profile $profile
  $state = Get-SovereigntyLocalAiState -NoBootstrap:($operation -eq "invoke") -Profile $profile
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
      $body = @{
        model=[string]$state.model
        messages=$messages
        stream=$false
        keep_alive=$idleRetention
        options=@{ temperature=$temperature; num_predict=$maxTokens; num_thread=$threads; num_ctx=$contextTokens; num_gpu=$gpuLayers }
      } | ConvertTo-Json -Depth 10 -Compress
      # The owner may have revoked consent while we prepared the request.
      if ((Get-LocalComputeProfile) -ne $profile) { throw "LOCAL_COMPUTE_PROFILE_CHANGED" }
      if ((Get-LocalGpuConsent) -ne $gpuConsent) { throw "LOCAL_GPU_CONSENT_CHANGED" }
      $deadlineMs = 0L
      try { $deadlineMs = [long]$payload.owner_inference_deadline_ms } catch {}
      try {
        $response = Invoke-OllamaWithCooperativeCancel -uri ($state.endpoint + "/api/chat") -json $body -timeoutSec $timeout -profile $profile -gpuConsent $gpuConsent -deadlineMs $deadlineMs
      } catch {
        $code = [string]$_.Exception.Message
        if ($code -eq "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED" -or $code -eq "SOVEREIGNTY_AI_LOCAL_CONSENT_REVOKED") { throw $code }
        throw "SOVEREIGNTY_AI_LOCAL_INVOKE_FAILED"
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
        $resident = Invoke-RestMethod -Uri ($state.endpoint + "/api/ps") -Method "GET" -TimeoutSec 3 -ErrorAction Stop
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
      return @{
        action="sovereignty.ai.invoke"
        backend="ollama-localhost"
        model=[string]$state.model
        text=$text
        network_scope="localhost-only"
        inference_metrics=@{
          output_tokens=$generatedTokens
          eval_duration_ns=$evalDurationNs
          tokens_per_second=$tokensPerSecond
          gpu_vram_bytes=$gpuVramBytes
          gpu_evidence=$gpuEvidence
        }
      }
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

function PcControl-SystemExec($payload) {
  $command = [string]$payload.command
  if ([string]::IsNullOrWhiteSpace($command)) { throw "SYSTEM_COMMAND_REQUIRED" }
  if ($command.Length -gt 8192) { throw "SYSTEM_COMMAND_TOO_LONG" }
  $timeoutMs = 20000
  if ($payload.timeout_ms) { $timeoutMs = [Math]::Max(500,[Math]::Min(600000,[int]$payload.timeout_ms)) }
  $psi = New-Object Diagnostics.ProcessStartInfo
  $psi.FileName = "powershell.exe"
  $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
  $psi.Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand " + $encoded
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $p = [Diagnostics.Process]::Start($psi)
  if ($null -eq $p) { throw "SYSTEM_EXEC_START_FAILED" }
  # Drain both pipes while the command runs: reading only after exit blocks a
  # command whose output exceeds the pipe buffer (~4 KB) until the timeout.
  $outTask = $p.StandardOutput.ReadToEndAsync()
  $errTask = $p.StandardError.ReadToEndAsync()
  $executionClock = [Diagnostics.Stopwatch]::StartNew()
  try {
    while (-not $p.HasExited) {
      $remainingMs = $timeoutMs - $executionClock.ElapsedMilliseconds
      if ($remainingMs -le 0) { throw "SYSTEM_EXEC_TIMEOUT" }
      if ($p.WaitForExit([int][Math]::Min(250,$remainingMs))) { break }
      Update-CompanionSupervision -DuringCommand -SkipNetworkHeartbeat:($remainingMs -lt 6000)
    }
  } catch {
    try { if (-not $p.HasExited) { $p.Kill(); [void]$p.WaitForExit(3000) } } catch {}
    throw
  } finally { $executionClock.Stop() }
  $p.WaitForExit()
  $out = $outTask.Result
  $err = $errTask.Result
  if ($payload.require_success_exit -eq $true -and $p.ExitCode -ne 0) { throw "SYSTEM_EXEC_NONZERO_EXIT_CODE_$($p.ExitCode)" }
  return @{ action="system.exec"; exit_code=$p.ExitCode; stdout=(PcControl-LimitText $out 65536); stderr=(PcControl-LimitText $err 32768) }
}

function Perform-PcControl([string]$action,$payload) {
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
    "system.exec" { return PcControl-SystemExec $payload }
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
    $uri = "$Server/api/computer/v1/control-state?command_id=$([uri]::EscapeDataString($commandId))"
    $state = Invoke-RestMethod -Uri $uri -Method GET -Headers (Headers) -TimeoutSec 5
  } catch {
    throw "COMPUTER_CONTROL_CHECK_UNAVAILABLE"
  }
  if ($state.ok -ne $true -or $state.permitted -ne $true) {
    throw "COMPUTER_REMOTE_COMMAND_REVOKED"
  }
}

function Assert-LocalRemoteAccess {
  # Never rely on a process-start snapshot: the owner may revoke access at any time.
  try {
    if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) { throw "REMOTE_ACCESS_DISABLED_LOCALLY" }
    $current = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
    if ($current.remote_access_enabled -ne $true) { throw "REMOTE_ACCESS_DISABLED_LOCALLY" }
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
function Get-UiSnapshot([IntPtr]$hwnd = [IntPtr]::Zero, [int]$maxElements = 150, [int]$budgetMs = 4000) {
  Add-Type -AssemblyName UIAutomationClient -ErrorAction Stop
  Add-Type -AssemblyName UIAutomationTypes -ErrorAction Stop
  if ($hwnd -eq [IntPtr]::Zero) { $hwnd = [MelNative]::GetForegroundWindow() }
  if ($hwnd -eq [IntPtr]::Zero) { throw "UI_SNAPSHOT_NO_FOREGROUND_WINDOW" }
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  if ($null -eq $root) { throw "UI_SNAPSHOT_WINDOW_UNREADABLE" }
  $clock = [System.Diagnostics.Stopwatch]::StartNew()
  $useful = @('Button','Edit','MenuItem','Hyperlink','ListItem','TabItem','CheckBox','RadioButton','ComboBox','TreeItem','Document','SplitButton','Slider','Spinner','DataItem','Text','HeaderItem','Menu','MenuBar','ToolBar')
  $items = New-Object System.Collections.Generic.List[object]
  $snapshotErrors = New-Object System.Collections.Generic.List[string]
  $observed = New-Object System.Collections.Generic.List[string]
  $condition = [System.Windows.Automation.Condition]::TrueCondition
  $descendants = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
  # The focused editor may be exposed by UIA independently of the window's
  # descendant tree (e.g. modern, cross-process Windows app hosts).
  $candidates = New-Object System.Collections.Generic.List[object]
  foreach ($candidate in $descendants) { $candidates.Add($candidate) }
  try {
    $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -ne $focused) {
      $focusedControl = $focused.Current
      $focusedType = [string]$focusedControl.ControlType.ProgrammaticName
      if ($focusedControl.ProcessId -eq $root.Current.ProcessId -and
          $focusedType -in @('ControlType.Edit','ControlType.Document')) {
        $candidates.Add($focused)
      }
    }
  } catch {}
  foreach ($el in $candidates) {
    if ($items.Count -ge $maxElements -or $clock.ElapsedMilliseconds -ge $budgetMs) { break }
    try {
      $cur = $el.Current
      $type = ([string]$cur.ControlType.ProgrammaticName) -replace '^ControlType\.', ''
      if ($observed.Count -lt 12) { $observed.Add(([string]$cur.ControlType.ProgrammaticName) + ':' + ([string]$cur.Name)) }
      $rect = $cur.BoundingRectangle
      $name = [string]$cur.Name
      if ($name.Length -gt 120) { $name = $name.Substring(0, 120) }
      $visible = (-not $rect.IsEmpty) -and $rect.Width -gt 1 -and $rect.Height -gt 1
      $relevant = ($useful -contains $type) -and ($name.Length -gt 0 -or $type -in @('Edit','Document','ComboBox'))
      if ($visible -and $relevant -and -not ($type -eq 'Text' -and $name.Length -lt 2)) {
        $value = ''
        if ($type -in @('Edit','Document','ComboBox')) {
          try {
            $pattern = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
            $value = [string]$pattern.Current.Value
          } catch {}
          if ($type -in @('Document','Edit') -and -not $value) {
            try {
              $textPattern = $el.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)
              $value = [string]$textPattern.DocumentRange.GetText(201)
            } catch {}
          }
          if ($value.Length -gt 200) { $value = $value.Substring(0, 200) }
        }
        $items.Add([ordered]@{
          i = $items.Count + 1
          type = $type
          name = $name
          id = [string]$cur.AutomationId
          x = [int]($rect.X + $rect.Width / 2)
          y = [int]($rect.Y + $rect.Height / 2)
          w = [int]$rect.Width
          h = [int]$rect.Height
          enabled = [bool]$cur.IsEnabled
          focused = [bool]$cur.HasKeyboardFocus
          value = $value
        })
      }
    } catch {
      if ($snapshotErrors.Count -lt 5) { $snapshotErrors.Add([string]$_.Exception.Message) }
    }
  }
  if ($items.Count -eq 0) {
    throw ('UI_SNAPSHOT_NO_CONTROLS: descendants=' + $descendants.Count + '; controls=' + ($observed -join ' | ') + '; errors=' + ($snapshotErrors -join ' | ') + '; interactive=' + [Environment]::UserInteractive)
  }
  $truncated = ($descendants.Count -gt $items.Count -or $clock.ElapsedMilliseconds -ge $budgetMs)
  $title = ''
  $process = ''
  try {
    $title = [string]$root.Current.Name
    $process = [string](Get-Process -Id $root.Current.ProcessId -ErrorAction Stop).ProcessName
  } catch {}
  $windows = @()
  try {
    Get-Process | Where-Object { $_.MainWindowTitle } | Select-Object -First 15 | ForEach-Object {
      $windows += [ordered]@{ process = [string]$_.ProcessName; title = [string]$_.MainWindowTitle }
    }
  } catch {}
  return [ordered]@{
    window_title = $title
    process = $process
    elements = $items.ToArray()
    truncated = $truncated
    elapsed_ms = [int]$clock.ElapsedMilliseconds
    open_windows = @($windows)
  }
}

function Perform-Step($step, [string]$commandId, [string]$planSchema="") {
  $action = [string]$step.action
  if ($planSchema -eq "mel.devices.pc-control.v1") {
    Assert-LocalRemoteAccess
    if (-not ($step.PSObject.Properties.Name -contains "payload")) { throw "PC_CONTROL_PAYLOAD_REQUIRED" }
    return Perform-PcControl $action $step.payload
  }
  if ($action.StartsWith("sovereignty.")) {
    if ($planSchema -ne "mel.sovereignty.local-command/v1") { throw "SOVEREIGNTY_COMMAND_SCHEMA_REQUIRED" }
    if ($action.StartsWith("sovereignty.ai.")) {
      $op = $action.Substring("sovereignty.ai.".Length)
      return Perform-SovereigntyAi $op $step.payload
    }
    if ($action.StartsWith("sovereignty.runtime.")) {
      $op = $action.Substring("sovereignty.runtime.".Length)
      return Perform-SovereigntyRuntime $op $step.payload
    }
    if ($action.StartsWith("sovereignty.source_control.")) {
      $op = $action.Substring("sovereignty.source_control.".Length)
      return Perform-SovereigntySourceControl $op $step.payload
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
      $snapshot = Get-UiSnapshot ([IntPtr]::Zero) 150 4000
      return @{ action=$action; window_title=$snapshot.window_title; process=$snapshot.process; elements=$snapshot.elements; truncated=$snapshot.truncated; elapsed_ms=$snapshot.elapsed_ms; open_windows=$snapshot.open_windows }
    }
    "screen.capture" {
      Assert-UnattendedCapturePermission
      $shot = Upload-Screenshot $commandId
      if ([string]$shot.key -eq '' -or [string]$shot.view_url -eq '' -or
          [string]$shot.key -notlike "computer/screenshots/$ComputerId/*" -or
          $null -eq $shot.screen_bounds -or [int]$shot.screen_bounds.width -le 0 -or
          [int]$shot.screen_bounds.height -le 0) { throw "SCREENSHOT_UPLOAD_UNCONFIRMED" }
      return @{ action=$action; screenshot_key=$shot.key; view_url=$shot.view_url; screen_bounds=$shot.screen_bounds }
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
      Start-Process $exe
      return @{ action=$action; app=[string]$step.app }
    }
    "app.close" {
      $count = Close-AppGracefully ([string]$step.app)
      return @{ action=$action; app=[string]$step.app; windows_requested_close=$count }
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
$script:ResultJournal = Join-Path (Join-Path $env:LOCALAPPDATA "MEL") ("result-" + ($ComputerId -replace '[^a-zA-Z0-9_.-]','_') + ".bin")
function Save-CommandResult($body) {
  if ([System.IO.File]::Exists($script:ResultJournal)) { throw "COMPUTER_RESULT_PENDING_ALREADY" }
  $folder = Split-Path -Parent $script:ResultJournal
  [void][System.IO.Directory]::CreateDirectory($folder)
  $json = $body | ConvertTo-Json -Depth 12 -Compress
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
  $encrypted = [System.Security.Cryptography.ProtectedData]::Protect($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)
  $temp = $script:ResultJournal + ".tmp"
  [System.IO.File]::WriteAllBytes($temp,$encrypted)
  try {
    if ([System.IO.File]::Exists($script:ResultJournal)) { throw "COMPUTER_RESULT_PENDING_ALREADY" }
    [System.IO.File]::Move($temp,$script:ResultJournal)
  } finally {
    if ([System.IO.File]::Exists($temp)) { [System.IO.File]::Delete($temp) }
  }
}
function Flush-CommandResult {
  if (-not [System.IO.File]::Exists($script:ResultJournal)) { return $true }
  try {
    $encrypted = [System.IO.File]::ReadAllBytes($script:ResultJournal)
    $bytes = [System.Security.Cryptography.ProtectedData]::Unprotect($encrypted,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    $body = [System.Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
    $ack = Invoke-MelJson -Path "/api/computer/v1/result" -Method "POST" -Body $body
    if ($null -eq $ack -or $ack.ok -ne $true) { throw "COMPUTER_RESULT_ACK_INVALID" }
    [System.IO.File]::Delete($script:ResultJournal)
    return $true
  } catch {
    Write-Warning "MEL_RESULT_DELIVERY_UNCONFIRMED"
    return $false
  }
}
function Submit-CommandResult($body) {
  Save-CommandResult $body
  return Flush-CommandResult
}

function Process-Command($command) {
  $outputs = @()
  $isRemoteGui = [string]$command.plan.schema -in @('mel.devices.computer-use.v1','mel.devices.pc-control.v1')
  try {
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
      [void](Submit-CommandResult $body)
      return
    }
    foreach ($step in @($command.plan.steps)) {
      if ($isRemoteGui) { Assert-ActiveRemoteCommand ([string]$command.id) }
      $outputs += ,(Perform-Step $step ([string]$command.id) ([string]$command.plan.schema))
    }
    if ($isRemoteGui) { Assert-ActiveRemoteCommand ([string]$command.id) }
    $body = @{ command_id=$command.id; ok=$true; result=@{ outputs=$outputs; active_window=(Active-Window) } }
    [void](Submit-CommandResult $body)
  } catch {
    # A delivery failure is not an execution failure. Preserve the durable terminal
    # outcome and let the outer polling loop retry its acknowledgement.
    if ([System.IO.File]::Exists($script:ResultJournal)) { throw }
    $code = [string]$_.Exception.Message
    $body = @{ command_id=$command.id; ok=$false; error_code=$code; result=@{ outputs=$outputs } }
    [void](Submit-CommandResult $body)
  }
}

$trayResources = $null

function Start-HiddenImageEngine {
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
if (-not $Headless) { $trayResources = New-MelTrayIcon }
$script:SupervisionHeartbeatAt = Get-Date "2000-01-01"
try {
while (-not $script:MelExitRequested) {
  if ($Headless -and $ParentPid -gt 0 -and -not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { break }
  try {
    Update-CompanionSupervision
    # Do not claim another action while a completed action has no receipt.
    if (-not (Flush-CommandResult)) { Start-Sleep -Seconds 2; continue }
    $reply = Invoke-MelJson -Path "/api/computer/v1/commands" -Method "GET"
    if ($reply.halted -eq $true) {
      Start-Sleep -Seconds 2
      continue
    }
    if ($null -ne $reply.command) {
      Process-Command $reply.command
      continue
    }
  } catch {
    Start-Sleep -Seconds 3
  }
  Start-Sleep -Milliseconds 1200
}
} finally {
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
) { return $false }
  $issued = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
  $executed = $Status -eq "completed"
  $canonical = [ordered]@{
    computer_id = $ComputerId
    executed = [bool]$executed
    execution_verified = [bool]$executed
    issued_at = [long]$issued
    request_id = $RequestId
    schema = "vi.companion.receipt.v1"
    status = $Status
  }
  $json = ConvertTo-Json -InputObject $canonical -Depth 8 -Compress
  $hmac = New-Object System.Security.Cryptography.HMACSHA256 (,$Key)
  try { $signature = [BitConverter]::ToString($hmac.ComputeHash([Text.Encoding]::UTF8.GetBytes($json))).Replace("-","").ToLowerInvariant() }
  finally { $hmac.Dispose() }
  $body = [ordered]@{
    computer_id = $ComputerId
    executed = [bool]$executed
    execution_verified = [bool]$executed
    issued_at = [long]$issued
    request_id = $RequestId
    schema = "vi.companion.receipt.v1"
    signature = $signature
    status = $Status
  }
  try { $null = Invoke-MelJson -Path "/api/computer/v1/proposals/receipt" -Method "POST" -Body $body -TimeoutSec 8; return $true }
  catch { return $false }
}

function Invoke-SignedProposal($Proposal, [byte[]]$Key) {
  $requestId = [string]$Proposal.nonce
  $status = "blocked"
  try {
    if (-not (Test-SignedProposal $Proposal $Key)) { throw "SIGNED_PROPOSAL_SIGNATURE_OR_EXPIRY_INVALID" }
    if ($script:MelExitRequested -or $Headless -or -not [Environment]::UserInteractive) { throw "SIGNED_PROPOSAL_INTERACTIVE_SESSION_REQUIRED" }
    Assert-LocalRemoteAccess
    $action = [string]$Proposal.action
    $payload = $Proposal.payload
    if ($action -eq "windows.input.click") {
      $virtual = [System.Windows.Forms.SystemInformation]::VirtualScreen
      if (($payload.x -isnot [int] -and $payload.x -isnot [long]) -or ($payload.y -isnot [int] -and $payload.y -isnot [long]) -or
          [long]$payload.x -lt $virtual.Left -or [long]$payload.y -lt $virtual.Top -or
          [long]$payload.x -ge ($virtual.Left + $virtual.Width) -or [long]$payload.y -ge ($virtual.Top + $virtual.Height)) {
        throw "SIGNED_PROPOSAL_CLICK_BOUNDS_INVALID"
      }
      $description = "Clic à la position écran X=$($payload.x), Y=$($payload.y)"
    } elseif ($action -eq "windows.input.key") {
      $key = [string]$payload.key
      $allowedKeys = @("ENTER","TAB","ESC","SPACE","BACKSPACE","DELETE","LEFT","RIGHT","UP","DOWN","HOME","END","PAGEUP","PAGEDOWN")
      if ($allowedKeys -notcontains $key.ToUpperInvariant()) { throw "SIGNED_PROPOSAL_KEY_NOT_ALLOWED" }
      $description = "Touche clavier : $($key.ToUpperInvariant())"
    } else { throw "SIGNED_PROPOSAL_ACTION_NOT_ALLOWED" }

    $foregroundBefore = [MelNative]::GetForegroundWindow()
    if ($foregroundBefore -eq [IntPtr]::Zero) { throw "SIGNED_PROPOSAL_FOREGROUND_REQUIRED" }
    $message = "MEL Companion demande votre autorisation explicite :" + [Environment]::NewLine + [Environment]::NewLine +
      $description + [Environment]::NewLine + [Environment]::NewLine +
      "Cette action sera exécutée une seule fois. Refusez si vous ne l'avez pas demandée."
    $choice = [System.Windows.Forms.MessageBox]::Show($message,"Autoriser cette action MEL ?",
      [System.Windows.Forms.MessageBoxButtons]::YesNo,[System.Windows.Forms.MessageBoxIcon]::Question,
      [System.Windows.Forms.MessageBoxDefaultButton]::Button2)
    if ($choice -ne [System.Windows.Forms.DialogResult]::Yes) { $status = "owner_declined"; return }
    Assert-LocalRemoteAccess
    if ($script:MelExitRequested -or [MelNative]::GetForegroundWindow() -ne $foregroundBefore) { throw "SIGNED_PROPOSAL_FOREGROUND_CHANGED" }
    $uri = "$Server/api/computer/v1/proposals/control-state?request_id=$([uri]::EscapeDataString($requestId))"
    $authorization = Invoke-RestMethod -Uri $uri -Method GET -Headers (Headers) -TimeoutSec 5
    if ($authorization.ok -ne $true -or $authorization.permitted -ne $true -or $authorization.code -ne "AUTHORIZED") { throw "SIGNED_PROPOSAL_NOT_AUTHORIZED_ONCE" }
    Assert-LocalRemoteAccess
    if ($script:MelExitRequested -or [MelNative]::GetForegroundWindow() -ne $foregroundBefore) { throw "SIGNED_PROPOSAL_STOP_OR_FOCUS_CHANGED" }
    if ($action -eq "windows.input.click") {
      if (-not [MelNative]::SetCursorPos([int]$payload.x,[int]$payload.y)) { throw "SIGNED_PROPOSAL_CURSOR_MOVE_FAILED" }
      [MelNative]::mouse_event($MOUSE_LEFTDOWN,0,0,0,[UIntPtr]::Zero)
      Start-Sleep -Milliseconds 35
      [MelNative]::mouse_event($MOUSE_LEFTUP,0,0,0,[UIntPtr]::Zero)
    } else {
      $sendKey = switch ($key.ToUpperInvariant()) {
        "ENTER" {"{ENTER}"} "TAB" {"{TAB}"} "ESC" {"{ESC}"} "SPACE" {" "} "BACKSPACE" {"{BACKSPACE}"}
        "DELETE" {"{DELETE}"} "LEFT" {"{LEFT}"} "RIGHT" {"{RIGHT}"} "UP" {"{UP}"} "DOWN" {"{DOWN}"}
        "HOME" {"{HOME}"} "END" {"{END}"} "PAGEUP" {"{PGUP}"} "PAGEDOWN" {"{PGDN}"}
      }
      [System.Windows.Forms.SendKeys]::SendWait($sendKey)
    }
    $status = "completed"
  } catch { if ($status -ne "owner_declined") { $status = "failed" } }
  finally { [void](Send-SignedProposalReceipt $requestId $status $Key) }
}

function Poll-SignedProposalOnce {
  try {
    if (((Get-Date) - $script:SignedProposalCapabilitiesAt).TotalSeconds -ge 30) {
      $caps = Get-SignedProposalCapabilities
      $script:SignedProposalCapabilitiesAt = Get-Date
      if ($caps.proposals_enabled -ne $true) { $script:SignedProposalKey = $null; return }
    }
    if (-not $script:SignedProposalKey) { $null = Get-SignedProposalKey }
    $proposal = Invoke-MelJson -Path "/api/computer/v1/proposals/next" -Method "GET" -TimeoutSec 8
    if ($null -ne $proposal) { Invoke-SignedProposal $proposal $script:SignedProposalKey }
  } catch { return }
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
    engine_heartbeat_at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    remote_access_enabled = $remoteEnabled
    local_compute_enabled = $localComputeEnabled
    local_compute_gpu_enabled = ($localComputeEnabled -and $localGpuEnabled)
    hostname = $env:COMPUTERNAME
    user = $env:USERNAME
    screen = @{ x=$bounds.X; y=$bounds.Y; width=$bounds.Width; height=$bounds.Height }
    active_window = (Active-Window)
    dev_executor = @{ status = $executorStatus; heartbeat_at = $script:DevExecutorLastHeartbeat }
  }
  if ($null -eq $script:HeartbeatFailures) { $script:HeartbeatFailures = 0 }
  $diag = @{ last_error_code = [string]$script:HeartbeatLastError; http_ms = 0; engine_process_running = $true; consecutive_failures = [int]$script:HeartbeatFailures }
  $body.heartbeat_diag = $diag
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

function Capture-PngBytes([System.Drawing.Rectangle]$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen) {
  if ($bounds.Width -le 0 -or $bounds.Height -le 0) { throw "SCREENSHOT_DIMENSIONS_INVALID" }
  $bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bmp.Size)
  } finally { $g.Dispose() }

  try {
    # Server rejects captures above 5 MiB. Keep the whole virtual desktop;
    # progressively shrink large PNGs instead of sending an oversized payload.
    $maxBytes = 5 * 1024 * 1024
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
        } finally { $ms.Dispose() }
      } finally {
        if ($null -ne $scaled) { $scaled.Dispose() }
      }
      $scale *= 0.72
    }
    throw "SCREENSHOT_SIZE_LIMIT_EXCEEDED"
  } finally { $bmp.Dispose() }
}

function Upload-Screenshot([string]$commandId) {
  # Preserve the original virtual-screen geometry even when PNG size limits force downscaling.
  Assert-LocalRemoteAccess
  $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
  [byte[]]$bytes = Capture-PngBytes $bounds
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
  [byte[]]$bytes = Capture-PngBytes $bounds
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

function Type-Text([string]$text) {
  $old = $null
  $hadOld = $false
  try {
    $old = Get-Clipboard -Raw -ErrorAction Stop
    $hadOld = $true
  } catch {}
  try {
    Set-Clipboard -Value $text
    [System.Windows.Forms.SendKeys]::SendWait("^v")
  } finally {
    if ($hadOld) {
      try { Set-Clipboard -Value $old } catch {}
    }
  }
}

function Resolve-App([string]$app) {
  $a = $app.Trim().ToLowerInvariant()
  $allowed = @($config.allowed_apps | ForEach-Object { ([string]$_).ToLowerInvariant() })
  if ($allowed -notcontains $a) { throw "APP_OUTSIDE_LOCAL_ALLOWLIST" }
  switch ($a) {
    "notepad" { return "notepad.exe" }
    "calculator" { return "calc.exe" }
    "explorer" { return "explorer.exe" }
    "msedge" { return "msedge.exe" }
    "chrome" { return "chrome.exe" }
    "firefox" { return "firefox.exe" }
    default { throw "APP_NOT_MAPPED" }
  }
}

function Resolve-AllowedPath([string]$path) {
  if ([string]::IsNullOrWhiteSpace($path)) { throw "FILE_PATH_REQUIRED" }
  $full = [IO.Path]::GetFullPath($path)
  if ($full.StartsWith("\\")) { throw "NETWORK_PATH_NOT_ALLOWED" }
  $roots = @($config.allowed_paths | ForEach-Object {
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

function Close-AppGracefully([string]$app) {
  $exe = Resolve-App $app
  $name = [IO.Path]::GetFileNameWithoutExtension($exe)
  $closed = 0
  foreach ($p in @(Get-Process -Name $name -ErrorAction SilentlyContinue)) {
    try {
      if ($p.MainWindowHandle -ne 0 -and $p.CloseMainWindow()) { $closed++ }
    } catch {}
  }
  return $closed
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
  $base = if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) { Join-Path $env:USERPROFILE "AppData\Local" } else { $env:LOCALAPPDATA }
  $root = Join-Path $base "MEL\Sovereignty"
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

function Perform-SovereigntySourceControl([string]$operation,$payload) {
  $repository = [string]$payload.repository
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


function Get-SovereigntyLocalAiState {
  param([switch]$NoBootstrap,[string]$Profile="light")
  $base = "http://127.0.0.1:11434"
  $requested = ([string]$env:MEL_LOCAL_AI_MODEL).Trim()
  $bootstrapModel = if ([string]::IsNullOrWhiteSpace($requested)) { "qwen2.5:1.5b" } else { $requested }

  $tags = Test-SovereigntyLocalAiEndpoint 4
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
    if (-not [string]::IsNullOrWhiteSpace($requested)) {
      $eligible = @($eligible | Where-Object { [string]$_.name -eq $requested })
    }
    if ($eligible.Count -lt 1) { throw "SOVEREIGNTY_AI_LOCAL_MODEL_OVER_BUDGET_OR_NOT_INSTALLED" }
    $model = [string]$eligible[0].name

    # Do not start a large model when the PC has no safe RAM reserve.
    try {
      $os = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop
      $freeMb = [double]$os.FreePhysicalMemory / 1024.0
      $needMb = ([double]$eligible[0].size / (1024.0*1024.0)) + 1024.0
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

  return @{ endpoint=$base; model=[string]$model; installed_models=$models }
}


function Get-LocalComputeProfile {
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
  try {
    $saved = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
    return ($saved.local_compute_enabled -eq $true -and $saved.local_compute_gpu_enabled -eq $true)
  } catch { return $false }
}

function Invoke-OllamaWithCooperativeCancel([string]$uri,[string]$json,[int]$timeoutSec,[string]$profile,[bool]$gpuConsent,[long]$deadlineMs) {
  # Native PowerShell Invoke-RestMethod is blocking. Use cancellable local
  # HttpClient I/O and re-check the owner's config while Ollama generates.
  # Cancellation is requested at the HTTP transport, not falsely asserted
  # as proof that the model has stopped processing.
  $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $maxMs = [long]([Math]::Max(1,[Math]::Min(80,$timeoutSec)) * 1000)
  $endMs = if ($deadlineMs -gt 0) { [Math]::Min($deadlineMs,$nowMs+$maxMs) } else { $nowMs+$maxMs }
  if ($endMs -le $nowMs) { throw "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED" }
  $client = New-Object System.Net.Http.HttpClient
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
      Start-Sleep -Milliseconds 300
    }
    $httpResponse = $pending.GetAwaiter().GetResult()
    try {
      if (-not $httpResponse.IsSuccessStatusCode) { throw "SOVEREIGNTY_AI_LOCAL_HTTP_FAILED" }
      $responseText = $httpResponse.Content.ReadAsStringAsync().GetAwaiter().GetResult()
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
      return ConvertFrom-Json -InputObject $responseText
    } finally { $httpResponse.Dispose() }
  } finally {
    $cts.Dispose()
    $content.Dispose()
    $client.Dispose()
  }
}

function Assert-SovereigntyAiPreflight([string]$operation,$payload,[string]$profile) {
  # An expired queued request must not bootstrap or download a local model.
  # Older direct owner commands without deadlines retain their existing
  # behavior, while server-originated jobs always carry a bounded deadline.
  if ($operation -ne "invoke") { return }
  $deadline = 0L
  try { $deadline = [long]$payload.owner_inference_deadline_ms } catch {}
  if ($deadline -gt 0 -and [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -ge $deadline) {
    throw "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED"
  }
  if ((Get-LocalComputeProfile) -ne $profile) { throw "LOCAL_COMPUTE_PROFILE_CHANGED" }
}

function Perform-SovereigntyAi([string]$operation,$payload) {
  # Check owner consent and any deadline before Ollama bootstrap/install.
  $profile = Get-LocalComputeProfile
  Assert-SovereigntyAiPreflight -operation $operation -payload $payload -profile $profile
  $state = Get-SovereigntyLocalAiState -NoBootstrap:($operation -eq "invoke") -Profile $profile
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
      $body = @{
        model=[string]$state.model
        messages=$messages
        stream=$false
        keep_alive=$idleRetention
        options=@{ temperature=$temperature; num_predict=$maxTokens; num_thread=$threads; num_ctx=$contextTokens; num_gpu=$gpuLayers }
      } | ConvertTo-Json -Depth 10 -Compress
      # The owner may have revoked consent while we prepared the request.
      if ((Get-LocalComputeProfile) -ne $profile) { throw "LOCAL_COMPUTE_PROFILE_CHANGED" }
      if ((Get-LocalGpuConsent) -ne $gpuConsent) { throw "LOCAL_GPU_CONSENT_CHANGED" }
      $deadlineMs = 0L
      try { $deadlineMs = [long]$payload.owner_inference_deadline_ms } catch {}
      try {
        $response = Invoke-OllamaWithCooperativeCancel -uri ($state.endpoint + "/api/chat") -json $body -timeoutSec $timeout -profile $profile -gpuConsent $gpuConsent -deadlineMs $deadlineMs
      } catch {
        $code = [string]$_.Exception.Message
        if ($code -eq "SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED" -or $code -eq "SOVEREIGNTY_AI_LOCAL_CONSENT_REVOKED") { throw $code }
        throw "SOVEREIGNTY_AI_LOCAL_INVOKE_FAILED"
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
        $resident = Invoke-RestMethod -Uri ($state.endpoint + "/api/ps") -Method "GET" -TimeoutSec 3 -ErrorAction Stop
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
      return @{
        action="sovereignty.ai.invoke"
        backend="ollama-localhost"
        model=[string]$state.model
        text=$text
        network_scope="localhost-only"
        inference_metrics=@{
          output_tokens=$generatedTokens
          eval_duration_ns=$evalDurationNs
          tokens_per_second=$tokensPerSecond
          gpu_vram_bytes=$gpuVramBytes
          gpu_evidence=$gpuEvidence
        }
      }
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

function PcControl-SystemExec($payload) {
  $command = [string]$payload.command
  if ([string]::IsNullOrWhiteSpace($command)) { throw "SYSTEM_COMMAND_REQUIRED" }
  if ($command.Length -gt 8192) { throw "SYSTEM_COMMAND_TOO_LONG" }
  $timeoutMs = 20000
  if ($payload.timeout_ms) { $timeoutMs = [Math]::Max(500,[Math]::Min(600000,[int]$payload.timeout_ms)) }
  $psi = New-Object Diagnostics.ProcessStartInfo
  $psi.FileName = "powershell.exe"
  $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
  $psi.Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand " + $encoded
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $p = [Diagnostics.Process]::Start($psi)
  if ($null -eq $p) { throw "SYSTEM_EXEC_START_FAILED" }
  # Drain both pipes while the command runs: reading only after exit blocks a
  # command whose output exceeds the pipe buffer (~4 KB) until the timeout.
  $outTask = $p.StandardOutput.ReadToEndAsync()
  $errTask = $p.StandardError.ReadToEndAsync()
  $executionClock = [Diagnostics.Stopwatch]::StartNew()
  try {
    while (-not $p.HasExited) {
      $remainingMs = $timeoutMs - $executionClock.ElapsedMilliseconds
      if ($remainingMs -le 0) { throw "SYSTEM_EXEC_TIMEOUT" }
      if ($p.WaitForExit([int][Math]::Min(250,$remainingMs))) { break }
      Update-CompanionSupervision -DuringCommand -SkipNetworkHeartbeat:($remainingMs -lt 6000)
    }
  } catch {
    try { if (-not $p.HasExited) { $p.Kill(); [void]$p.WaitForExit(3000) } } catch {}
    throw
  } finally { $executionClock.Stop() }
  $p.WaitForExit()
  $out = $outTask.Result
  $err = $errTask.Result
  if ($payload.require_success_exit -eq $true -and $p.ExitCode -ne 0) { throw "SYSTEM_EXEC_NONZERO_EXIT_CODE_$($p.ExitCode)" }
  return @{ action="system.exec"; exit_code=$p.ExitCode; stdout=(PcControl-LimitText $out 65536); stderr=(PcControl-LimitText $err 32768) }
}

function Perform-PcControl([string]$action,$payload) {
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
    "system.exec" { return PcControl-SystemExec $payload }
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
    $uri = "$Server/api/computer/v1/control-state?command_id=$([uri]::EscapeDataString($commandId))"
    $state = Invoke-RestMethod -Uri $uri -Method GET -Headers (Headers) -TimeoutSec 5
  } catch {
    throw "COMPUTER_CONTROL_CHECK_UNAVAILABLE"
  }
  if ($state.ok -ne $true -or $state.permitted -ne $true) {
    throw "COMPUTER_REMOTE_COMMAND_REVOKED"
  }
}

function Assert-LocalRemoteAccess {
  # Never rely on a process-start snapshot: the owner may revoke access at any time.
  try {
    if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) { throw "REMOTE_ACCESS_DISABLED_LOCALLY" }
    $current = Get-Content -Raw -Encoding UTF8 -LiteralPath $ConfigPath | ConvertFrom-Json
    if ($current.remote_access_enabled -ne $true) { throw "REMOTE_ACCESS_DISABLED_LOCALLY" }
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
function Get-UiSnapshot([IntPtr]$hwnd = [IntPtr]::Zero, [int]$maxElements = 150, [int]$budgetMs = 4000) {
  Add-Type -AssemblyName UIAutomationClient -ErrorAction Stop
  Add-Type -AssemblyName UIAutomationTypes -ErrorAction Stop
  if ($hwnd -eq [IntPtr]::Zero) { $hwnd = [MelNative]::GetForegroundWindow() }
  if ($hwnd -eq [IntPtr]::Zero) { throw "UI_SNAPSHOT_NO_FOREGROUND_WINDOW" }
  $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
  if ($null -eq $root) { throw "UI_SNAPSHOT_WINDOW_UNREADABLE" }
  $clock = [System.Diagnostics.Stopwatch]::StartNew()
  $useful = @('Button','Edit','MenuItem','Hyperlink','ListItem','TabItem','CheckBox','RadioButton','ComboBox','TreeItem','Document','SplitButton','Slider','Spinner','DataItem','Text','HeaderItem','Menu','MenuBar','ToolBar')
  $items = New-Object System.Collections.Generic.List[object]
  $snapshotErrors = New-Object System.Collections.Generic.List[string]
  $observed = New-Object System.Collections.Generic.List[string]
  $condition = [System.Windows.Automation.Condition]::TrueCondition
  $descendants = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)
  # The focused editor may be exposed by UIA independently of the window's
  # descendant tree (e.g. modern, cross-process Windows app hosts).
  $candidates = New-Object System.Collections.Generic.List[object]
  foreach ($candidate in $descendants) { $candidates.Add($candidate) }
  try {
    $focused = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -ne $focused) {
      $focusedControl = $focused.Current
      $focusedType = [string]$focusedControl.ControlType.ProgrammaticName
      if ($focusedControl.ProcessId -eq $root.Current.ProcessId -and
          $focusedType -in @('ControlType.Edit','ControlType.Document')) {
        $candidates.Add($focused)
      }
    }
  } catch {}
  foreach ($el in $candidates) {
    if ($items.Count -ge $maxElements -or $clock.ElapsedMilliseconds -ge $budgetMs) { break }
    try {
      $cur = $el.Current
      $type = ([string]$cur.ControlType.ProgrammaticName) -replace '^ControlType\.', ''
      if ($observed.Count -lt 12) { $observed.Add(([string]$cur.ControlType.ProgrammaticName) + ':' + ([string]$cur.Name)) }
      $rect = $cur.BoundingRectangle
      $name = [string]$cur.Name
      if ($name.Length -gt 120) { $name = $name.Substring(0, 120) }
      $visible = (-not $rect.IsEmpty) -and $rect.Width -gt 1 -and $rect.Height -gt 1
      $relevant = ($useful -contains $type) -and ($name.Length -gt 0 -or $type -in @('Edit','Document','ComboBox'))
      if ($visible -and $relevant -and -not ($type -eq 'Text' -and $name.Length -lt 2)) {
        $value = ''
        if ($type -in @('Edit','Document','ComboBox')) {
          try {
            $pattern = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
            $value = [string]$pattern.Current.Value
          } catch {}
          if ($type -in @('Document','Edit') -and -not $value) {
            try {
              $textPattern = $el.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)
              $value = [string]$textPattern.DocumentRange.GetText(201)
            } catch {}
          }
          if ($value.Length -gt 200) { $value = $value.Substring(0, 200) }
        }
        $items.Add([ordered]@{
          i = $items.Count + 1
          type = $type
          name = $name
          id = [string]$cur.AutomationId
          x = [int]($rect.X + $rect.Width / 2)
          y = [int]($rect.Y + $rect.Height / 2)
          w = [int]$rect.Width
          h = [int]$rect.Height
          enabled = [bool]$cur.IsEnabled
          focused = [bool]$cur.HasKeyboardFocus
          value = $value
        })
      }
    } catch {
      if ($snapshotErrors.Count -lt 5) { $snapshotErrors.Add([string]$_.Exception.Message) }
    }
  }
  if ($items.Count -eq 0) {
    throw ('UI_SNAPSHOT_NO_CONTROLS: descendants=' + $descendants.Count + '; controls=' + ($observed -join ' | ') + '; errors=' + ($snapshotErrors -join ' | ') + '; interactive=' + [Environment]::UserInteractive)
  }
  $truncated = ($descendants.Count -gt $items.Count -or $clock.ElapsedMilliseconds -ge $budgetMs)
  $title = ''
  $process = ''
  try {
    $title = [string]$root.Current.Name
    $process = [string](Get-Process -Id $root.Current.ProcessId -ErrorAction Stop).ProcessName
  } catch {}
  $windows = @()
  try {
    Get-Process | Where-Object { $_.MainWindowTitle } | Select-Object -First 15 | ForEach-Object {
      $windows += [ordered]@{ process = [string]$_.ProcessName; title = [string]$_.MainWindowTitle }
    }
  } catch {}
  return [ordered]@{
    window_title = $title
    process = $process
    elements = $items.ToArray()
    truncated = $truncated
    elapsed_ms = [int]$clock.ElapsedMilliseconds
    open_windows = @($windows)
  }
}

function Perform-Step($step, [string]$commandId, [string]$planSchema="") {
  $action = [string]$step.action
  if ($planSchema -eq "mel.devices.pc-control.v1") {
    Assert-LocalRemoteAccess
    if (-not ($step.PSObject.Properties.Name -contains "payload")) { throw "PC_CONTROL_PAYLOAD_REQUIRED" }
    return Perform-PcControl $action $step.payload
  }
  if ($action.StartsWith("sovereignty.")) {
    if ($planSchema -ne "mel.sovereignty.local-command/v1") { throw "SOVEREIGNTY_COMMAND_SCHEMA_REQUIRED" }
    if ($action.StartsWith("sovereignty.ai.")) {
      $op = $action.Substring("sovereignty.ai.".Length)
      return Perform-SovereigntyAi $op $step.payload
    }
    if ($action.StartsWith("sovereignty.runtime.")) {
      $op = $action.Substring("sovereignty.runtime.".Length)
      return Perform-SovereigntyRuntime $op $step.payload
    }
    if ($action.StartsWith("sovereignty.source_control.")) {
      $op = $action.Substring("sovereignty.source_control.".Length)
      return Perform-SovereigntySourceControl $op $step.payload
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
      $snapshot = Get-UiSnapshot ([IntPtr]::Zero) 150 4000
      return @{ action=$action; window_title=$snapshot.window_title; process=$snapshot.process; elements=$snapshot.elements; truncated=$snapshot.truncated; elapsed_ms=$snapshot.elapsed_ms; open_windows=$snapshot.open_windows }
    }
    "screen.capture" {
      Assert-UnattendedCapturePermission
      $shot = Upload-Screenshot $commandId
      if ([string]$shot.key -eq '' -or [string]$shot.view_url -eq '' -or
          [string]$shot.key -notlike "computer/screenshots/$ComputerId/*" -or
          $null -eq $shot.screen_bounds -or [int]$shot.screen_bounds.width -le 0 -or
          [int]$shot.screen_bounds.height -le 0) { throw "SCREENSHOT_UPLOAD_UNCONFIRMED" }
      return @{ action=$action; screenshot_key=$shot.key; view_url=$shot.view_url; screen_bounds=$shot.screen_bounds }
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
      Start-Process $exe
      return @{ action=$action; app=[string]$step.app }
    }
    "app.close" {
      $count = Close-AppGracefully ([string]$step.app)
      return @{ action=$action; app=[string]$step.app; windows_requested_close=$count }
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
$script:ResultJournal = Join-Path (Join-Path $env:LOCALAPPDATA "MEL") ("result-" + ($ComputerId -replace '[^a-zA-Z0-9_.-]','_') + ".bin")
function Save-CommandResult($body) {
  if ([System.IO.File]::Exists($script:ResultJournal)) { throw "COMPUTER_RESULT_PENDING_ALREADY" }
  $folder = Split-Path -Parent $script:ResultJournal
  [void][System.IO.Directory]::CreateDirectory($folder)
  $json = $body | ConvertTo-Json -Depth 12 -Compress
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
  $encrypted = [System.Security.Cryptography.ProtectedData]::Protect($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)
  $temp = $script:ResultJournal + ".tmp"
  [System.IO.File]::WriteAllBytes($temp,$encrypted)
  try {
    if ([System.IO.File]::Exists($script:ResultJournal)) { throw "COMPUTER_RESULT_PENDING_ALREADY" }
    [System.IO.File]::Move($temp,$script:ResultJournal)
  } finally {
    if ([System.IO.File]::Exists($temp)) { [System.IO.File]::Delete($temp) }
  }
}
function Flush-CommandResult {
  if (-not [System.IO.File]::Exists($script:ResultJournal)) { return $true }
  try {
    $encrypted = [System.IO.File]::ReadAllBytes($script:ResultJournal)
    $bytes = [System.Security.Cryptography.ProtectedData]::Unprotect($encrypted,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    $body = [System.Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
    $ack = Invoke-MelJson -Path "/api/computer/v1/result" -Method "POST" -Body $body
    if ($null -eq $ack -or $ack.ok -ne $true) { throw "COMPUTER_RESULT_ACK_INVALID" }
    [System.IO.File]::Delete($script:ResultJournal)
    return $true
  } catch {
    Write-Warning "MEL_RESULT_DELIVERY_UNCONFIRMED"
    return $false
  }
}
function Submit-CommandResult($body) {
  Save-CommandResult $body
  return Flush-CommandResult
}

function Process-Command($command) {
  $outputs = @()
  $isRemoteGui = [string]$command.plan.schema -in @('mel.devices.computer-use.v1','mel.devices.pc-control.v1')
  try {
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
      [void](Submit-CommandResult $body)
      return
    }
    foreach ($step in @($command.plan.steps)) {
      if ($isRemoteGui) { Assert-ActiveRemoteCommand ([string]$command.id) }
      $outputs += ,(Perform-Step $step ([string]$command.id) ([string]$command.plan.schema))
    }
    if ($isRemoteGui) { Assert-ActiveRemoteCommand ([string]$command.id) }
    $body = @{ command_id=$command.id; ok=$true; result=@{ outputs=$outputs; active_window=(Active-Window) } }
    [void](Submit-CommandResult $body)
  } catch {
    # A delivery failure is not an execution failure. Preserve the durable terminal
    # outcome and let the outer polling loop retry its acknowledgement.
    if ([System.IO.File]::Exists($script:ResultJournal)) { throw }
    $code = [string]$_.Exception.Message
    $body = @{ command_id=$command.id; ok=$false; error_code=$code; result=@{ outputs=$outputs } }
    [void](Submit-CommandResult $body)
  }
}

$trayResources = $null

function Start-HiddenImageEngine {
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
if (-not $Headless) { $trayResources = New-MelTrayIcon }
$script:SupervisionHeartbeatAt = Get-Date "2000-01-01"
try {
while (-not $script:MelExitRequested) {
  if ($Headless -and $ParentPid -gt 0 -and -not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { break }
  try {
    Update-CompanionSupervision
    # Do not claim another action while a completed action has no receipt.
    if (-not (Flush-CommandResult)) { Start-Sleep -Seconds 2; continue }
    $reply = Invoke-MelJson -Path "/api/computer/v1/commands" -Method "GET"
    if ($reply.halted -eq $true) {
      Start-Sleep -Seconds 2
      continue
    }
    if ($null -ne $reply.command) {
      Process-Command $reply.command
      continue
    }
  } catch {
    Start-Sleep -Seconds 3
  }
  Start-Sleep -Milliseconds 1200
}
} finally {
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
