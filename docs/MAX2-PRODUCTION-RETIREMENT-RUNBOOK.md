# MAX2 production retirement runbook

This procedure is for Adrien or an explicitly authorized operator after PR #4406
is approved. This PR does not merge, deploy, edit production D1, stop Companion,
or change production secrets. MAX3 stays disabled until its separate qualification
and approval.

## Before release

1. Record the approved PR head SHA and verify it is the exact SHA being promoted.
   The deployed Worker must contain the retirement guard and `MEL_MAX2_RETIRED`.
   Do not deploy an older SHA or restore legacy MAX2 flags.
2. Use only `.github/workflows/deploy-cloudflare-release.yml`. Require its normal
   exact-SHA checks and backup phase to complete before deployment. Do not use
   `wrangler deploy`, a manual Worker API mutation, or the rollback path to publish
   a pre-retirement SHA.
3. Before changing the Worker, run the existing read-only observation from the
   repository root. `MAX2_CLOUDFLARE_READONLY_TOKEN` must be a read-only token and
   `CLOUDFLARE_ACCOUNT_ID` must already be set in the protected shell environment:

   ```powershell
   node scripts/read-max2-cutover-evidence.mjs --local-only
   if ($LASTEXITCODE -ne 0) { throw 'MAX2 read-only observation is incomplete; stop release' }
   ```

   The observation is not permission to start or stop a mission. If the mission,
   command receipt, lease, or maintenance state is active, uncertain, or unreadable,
   stop and reconcile the existing receipt with the owner before continuing. Never
   replay an uncertain command.
4. Do not issue broad SQL updates or delete rows. The deployed claim fence rejects
   new MAX2 inference claims and retains their command plans and evidence. Allow the
   owner-controlled mission cancellation/archive path to mark an unstarted mission
   abandoned only after its command receipts are terminal. Preserve `RUNNING`,
   `CLAIMED`, and unknown receipts for explicit reconciliation. Do not clear the
   shared autonomy lease: MEL CORE and MAX3 use shared runtime coordination.

## After release

1. Verify the release run reports the exact approved SHA and successful backup,
   deploy, and post-deploy identity checks. An `action_required`, skipped, pending,
   or cancelled check is not success.
2. On the authenticated MEL control page, confirm the Worker reports
   `MAX2_RETIRED`, the launch and Teacher mandate controls are absent, the engine
   status says `MAX2 définitivement retiré`, the MEL cycle and owner pause controls
   remain available, and Companion remains online. A `WAIT` from the MAX2 admission
   preflight is expected after retirement; it is not evidence that MAX2 is enabled.
   Re-run the read-only observation above only to reconcile existing mission/receipt
   state; do not use it as an activation check or replay an uncertain command. Keep
   Companion running; its shared MEL/VIA functions are not part of the MAX2
   retirement. Any mismatch is a stop condition; do not try a legacy launch.

## Windows Companion verification (read-only)

Run in PowerShell on Adrien's Windows PC after the release. The report intentionally
omits process command lines and task arguments because they can contain secrets.
It does not stop processes, disable tasks, or change configuration.

```powershell
$ErrorActionPreference = 'Stop'
$processes = @(Get-CimInstance Win32_Process)
$companion = @($processes | Where-Object { $_.Name -eq 'MEL-Companion.exe' })
$engine = @($processes | Where-Object {
  $_.Name -in @('powershell.exe', 'pwsh.exe') -and
  $_.CommandLine -match '(?i)MEL-Computer-Companion\.ps1'
})
$max2Tagged = @($processes | Where-Object {
  $_.CommandLine -match '(?i)(MAX2|mel-autonomy)'
})
$localModel = @($processes | Where-Object {
  $_.Name -match '^(?i:ollama|ollama_llama_server|qwen.*)\.exe$'
})
$tasks = @(Get-ScheduledTask | Where-Object {
  $_.TaskName -match '(?i)MAX2|mel-autonomy' -or
  (($_.Actions | ForEach-Object { "$($_.Execute) $($_.Arguments)" }) -join ' ') -match '(?i)MAX2|mel-autonomy'
} | Select-Object TaskPath, TaskName, State)
$startup = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'
$startupMatches = @()
if (Test-Path -LiteralPath $startup) {
  $startupMatches = @(Get-ChildItem -LiteralPath $startup -Force | Where-Object {
    $_.Name -match '(?i)MAX2|mel-autonomy'
  } | Select-Object Name, FullName)
}
[pscustomobject]@{
  CompanionExeCount = $companion.Count
  CompanionExeIds = @($companion | ForEach-Object { $_.ProcessId })
  CompanionPowerShellEngineCount = $engine.Count
  CompanionPowerShellIds = @($engine | ForEach-Object { $_.ProcessId })
  Max2TaggedProcessCount = $max2Tagged.Count
  Max2TaggedProcessIds = @($max2Tagged | ForEach-Object { $_.ProcessId })
  Max2RelatedScheduledTasks = $tasks
  Max2RelatedStartupEntries = $startupMatches
  SharedLocalModelServerCount = $localModel.Count
  SharedLocalModelServerIds = @($localModel | ForEach-Object { $_.ProcessId })
} | ConvertTo-Json -Depth 4
```

Expected: Companion is present and responsive; no MAX2-tagged process, scheduled
task, or startup entry remains. A shared Ollama/Qwen process is reported for
visibility only; do not stop it or infer MAX2 ownership from its presence. A
nonzero tagged-process/task/startup count requires review of that exact item before
any action. The checks are local software observations, not Windows qualification
or proof of a production D1 queue state.

## Recovery and rollback

If release verification fails, keep the MAX2 retirement flag and owner stop in
force. Do not roll back to a SHA or configuration that predates the guard. Use the
official release workflow only with a reviewed SHA that still enforces retirement;
otherwise stop and obtain Adrien's explicit recovery decision. No D1 restoration is
needed for this PR because it makes no production D1 writes. Do not delete historical
missions, command receipts, logs, or evidence during recovery.
