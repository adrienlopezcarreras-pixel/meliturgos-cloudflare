# MAX2 production retirement runbook

This procedure is for Adrien or an explicitly authorized operator after PR #4406
is approved. This PR does not merge, deploy, edit production D1, stop Companion,
or change production secrets. The user interface uses only the generic name MAX;
it has no MAX2 launch/mandate command or engine-specific settings. MAX3 stays
disabled until its separate qualification and approval.

## Before release

1. Record the approved PR head SHA and verify it is the exact SHA being promoted.
   The deployed Worker must contain the retirement guard and `MEL_MAX2_RETIRED`.
   Do not deploy an older SHA or restore legacy MAX2 flags.
2. Use only `.github/workflows/deploy-cloudflare-release.yml`. Require its normal
   exact-SHA checks and backup phase to complete before deployment. Do not use
   `wrangler deploy`, a manual Worker API mutation, or the rollback path to publish
   a pre-retirement SHA. The retirement policy defers automatic release dispatch;
   the release workflow requires an explicit owner `workflow_dispatch` with
   `DEPLOY_APPROVED` and `autonomous_release=false`.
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
2. On the authenticated MEL control page, confirm no MAX launch or mandate
   command is present, only the generic MAX name is shown, MEL cycle and owner
   pause/stop controls remain available, and Companion remains online. The
   interface must not display MAX2/MAX3 engine names or invent a progress state.
   The production runtime retirement fence remains a backend invariant; do not
   infer its state from generic UI wording.
   Re-run the read-only observation above only to reconcile existing mission/receipt
   state; do not use it as an activation check or replay an uncertain command. Keep
   Companion running; its shared MEL/VIA functions are not part of the MAX2
   retirement. Any mismatch is a stop condition; do not try a legacy launch.

## Exact ChatGPT-through-Companion Windows check (read-only)

After the Companion PowerShell tool has been enabled and authorized in the
separate Companion permissions work, ask ChatGPT to invoke
`mel_companion_powershell_exec` once with this exact script as the command. Do
not run it through a direct shell, do not add arguments, and do not retry an
uncertain request; inspect its receipt first. The current #4409 work may still
leave this tool unavailable, in which case report the physical qualification as
blocked.
This script reads process/task/startup inventory only. It never outputs process
command lines or task arguments and does not stop processes, disable tasks, or
change configuration.

Use the approved device ID and a fresh unique idempotency key in this request;
paste the complete script below as the `command` value. Do not send this request
until the Companion execution tool is actually available and its grant is
approved:

```json
{
  "computer_id": "<OWNER_APPROVED_PC_ID>",
  "idempotency_key": "<UNIQUE_READONLY_CHECK_KEY>",
  "command": "<complete PowerShell script below>",
  "require_success_exit": true
}
```

```powershell
$ErrorActionPreference = 'Stop'
$processes = @(Get-CimInstance Win32_Process)
$companion = @($processes | Where-Object { $_.Name -eq 'MEL-Companion.exe' })
$engine = @($processes | Where-Object {
  $_.ProcessId -ne $PID -and $_.Name -in @('powershell.exe', 'pwsh.exe') -and
  $_.CommandLine -match '(?i)MEL-Computer-Companion\.ps1'
})
$retiredTagged = @($processes | Where-Object {
  $_.ProcessId -ne $PID -and $_.CommandLine -match '(?i)(MAX2|mel-autonomy)'
})
$engineParents = @($engine | ForEach-Object {
  $parentId = $_.ParentProcessId
  $parent = $processes | Where-Object { $_.ProcessId -eq $parentId } | Select-Object -First 1
  [pscustomobject]@{ EngineId = $_.ProcessId; ParentId = $parentId; ParentName = $parent.Name }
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
  CompanionPowerShellParents = $engineParents
  RetiredTaggedProcessCount = $retiredTagged.Count
  RetiredTaggedProcessIds = @($retiredTagged | ForEach-Object { $_.ProcessId })
  RetiredRelatedScheduledTasks = $tasks
  RetiredRelatedStartupEntries = $startupMatches
  SharedLocalModelServerCount = $localModel.Count
  SharedLocalModelServerIds = @($localModel | ForEach-Object { $_.ProcessId })
} | ConvertTo-Json -Depth 4
```

Expected: the Companion PowerShell engine is present and its parent is identified
as an approved host. A standalone `MEL-Companion.exe` is not required when the
engine runs under an approved VIA host. The probe excludes its own process from
the engine and retired-tagged counts; no other retired-tagged process, scheduled task, or
startup entry should remain. A shared Ollama/Qwen process is
reported for visibility only; do not stop it or infer MAX2 ownership from its
presence. A nonzero tagged-process/task/startup count requires review of that
exact item before any action. Save the exact Companion request ID, receipt, and
returned JSON with the candidate SHA. These are local software observations, not
proof that production D1 is empty or that physical Windows qualification passed.

## Recovery and rollback

If release verification fails, keep the MAX2 retirement flag and owner stop in
force. Do not roll back to a SHA or configuration that predates the guard. Use the
official release workflow only with a reviewed SHA that still enforces retirement;
otherwise stop and obtain Adrien's explicit recovery decision. No D1 restoration is
needed for this PR because it makes no production D1 writes. Do not delete historical
missions, command receipts, logs, or evidence during recovery.

Automatic Worker rollback is blocked while the retirement policy is present: the
previous Cloudflare version may not contain the guard. A blocked rollback is not a
successful recovery. Inspect the deployed identity and owner pause, then obtain
explicit approval for a separately qualified recovery release that retains the
retirement guard and shared protections.

## Contrôle d'intégration Council / retrait MAX2 (26 décembre)

Sur les SHA de branches `f21079cb8f03db8ac4d9a17ad94d1d4df5a05bc3`
(#4410) et `36f60e60d13cd8e41487ee851517cef47357e51f` (#4406), les
14 fichiers modifiés en commun ont été fusionnés à trois voies localement
depuis leur base commune `d97e2ba0`. Chaque blob lu a été vérifié avec son
identité Git. Un seul conflit textuel, sur les imports de
`src/dev/runtime-api.js`, a été résolu sans changer le comportement :
l'import du garde de retrait est rapproché de l'import MAX2 existant,
la modification indépendante du contrôle propriétaire reste intacte.
Les 14 fichiers se fusionnent alors sans marqueur de conflit. Dans le
routeur assemblé, le refus MAX2, le statut Council retiré 410 et
la lecture exacte du contrôle propriétaire coexistent.

Arbre local partiel assemblé des fichiers concernés et dépendances
récupérées : 14/14 tests ciblés Teacher, compatibilité Council retiré,
retrait MAX2 et 24/24 contrats de récupération de release réussis.
La suite de récupération vérifie notamment la conservation de la pause
et le refus du redémarrage générique ; ce sont des tests locaux, pas une
récupération Cloudflare réelle. Aucun commit de fusion, branche release,
D1, activation ou déploiement n'a été exécuté. Répéter la fusion et la
validation CI complète avec les SHA finaux réellement sélectionnés.

### Inventaire ciblé de la mission historique (lecture seule)

Pour la mission `mel-autonomy-mel-ui-audit-03-e1798038051925-50`, le script
`node scripts/read-max2-historical-mission.mjs` accepte exclusivement la
configuration DB du checkout et le jeton dédié
`MAX2_CLOUDFLARE_READONLY_TOKEN` déjà provisionné (avec
`CLOUDFLARE_ACCOUNT_ID`). Aucun jeton de déploiement de secours, aucun
identifiant de mission arbitraire, aucune SQL fournie par l'opérateur.
L'unique SELECT paramétré relève la mission, la forme et l'identité des
commandes référencées dans les deux journaux bornés, leur chronologie
terminale, les trois slots partagés et leurs liens éventuels. Il ne restitue
aucun plan, prompt, code, identifiant de session/appareil/commande ni résultat
brut. La réponse D1 doit confirmer zéro ligne écrite.

Le mode `HISTORICAL_MISSION` du workflow de diagnostic read-only existant
est réservé au propriétaire sur main, après intégration normale du code.
Le contrat PR est hors ligne, sans secret. Ne pas contourner les gardes
pour effectuer une lecture avant fusion ; si le jeton dédié est disponible
sur un poste autorisé, la CLI fixe peut être utilisée sans déployer.

Ce relevé est un inventaire d'un snapshot, pas une vérification des octets
signés, de toutes les demandes historiques, de la stabilité de la production
ou de l'autorité de reprise. Les flags `replay_safe`, `archive_authorized`,
`complete_reconciliation` et `release_authorized` restent faux, même si
les liaisons et statuts paraissent cohérents. Conserver les anciens reçus,
rapprocher les empreintes exactes, le contrôle propriétaire et la preuve de
production indépendamment avant toute décision d'archivage. Aucun actionneur
de mutation n'est ajouté.
