from pathlib import Path
root = Path(".")
engine = (root / "assets/MEL-Computer-Companion.ps1").read_text(encoding="utf-8")
engine = engine.replace('$Version = "1.5.47"', '$Version = "1.5.48"', 1)
drop = {
"    if (Test-ViaLocalSlotQuarantined) { throw 'SIGNED_PROPOSAL_LOCAL_SLOT_QUARANTINED' }",
'  if (Test-ViaLocalSlotQuarantined) { throw "COMPUTER_LOCAL_SLOT_QUARANTINED" }',
"    if (Test-ViaLocalSlotQuarantined) { throw 'COMPUTER_LOCAL_SLOT_QUARANTINED' }",
"      if (Test-ViaLocalSlotQuarantined) { throw 'COMPUTER_LOCAL_SLOT_QUARANTINED' }",
}
kept=[]
removed=0
for line in engine.splitlines(keepends=True):
    if line.rstrip("\r\n") in drop:
        removed += 1
        continue
    kept.append(line)
engine="".join(kept)
old = "      $script:LocalStatusRemoteHalted -ne $false -or (Test-ViaLocalSlotQuarantined) -or\n      (Test-ViaExecutionIntentPending)) { return $false }"
new = "      $script:LocalStatusRemoteHalted -ne $false) { return $false }"
assert old in engine
engine = engine.replace(old, new, 1)
release = '''function Release-CompanionQueueBlockers {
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

'''
anchor = "function Flush-CommandResult {"
assert engine.count(anchor)==1
engine = engine.replace(anchor, release + anchor, 1)
old_cycle = '''    if ($null -eq $executionCycle) {
      $script:CommandQueueState = "execution_cycle_unavailable"
      $retryDelayMs = 2000
      continue
    }
'''
assert engine.count(old_cycle)==1
engine = engine.replace(old_cycle, old_cycle + "    Release-CompanionQueueBlockers\n", 1)
b1 = '''    if (Test-ViaExecutionIntentPending) {
      $script:CommandQueueState = "execution_intent_pending"
      $retryDelayMs = 2000
      continue
    }
    Poll-SignedProposalOnce $proposalWait
'''
assert b1 in engine
engine = engine.replace(b1, "    Poll-SignedProposalOnce $proposalWait\n", 1)
b2 = '''    Complete-ViaExecutionIntent
    if (Test-ViaExecutionIntentPending) {
      $script:CommandQueueState = "execution_intent_pending"
      $retryDelayMs = 2000
      continue
    }
    if (Test-ViaLocalSlotQuarantined) {
      $script:CommandQueueState = "local_slot_quarantined"
      $retryDelayMs = 2000
      continue
    }
    $failureState = "claim_failed"
'''
assert b2 in engine
engine = engine.replace(b2, "    Complete-ViaExecutionIntent\n    $failureState = \"claim_failed\"\n", 1)
assert removed==6
assert "VIA_LOCAL_BINDING_QUARANTINED" in engine
(root/"assets/MEL-Computer-Companion.ps1").write_text(engine, encoding="utf-8", newline="\n")
(root/"dist/MEL-Computer-Companion.ps1").write_text(engine, encoding="utf-8", newline="\n")
api = root/"src/devices/computer-companion-api.js"
t = api.read_text(encoding="utf-8").replace('CURRENT_COMPANION_ENGINE_VERSION="1.5.47"', 'CURRENT_COMPANION_ENGINE_VERSION="1.5.48"', 1)
api.write_text(t, encoding="utf-8")
ver = root/"tests/companion-engine-version.test.mjs"
ver.write_text(ver.read_text(encoding="utf-8").replace("1.5.47", "1.5.48"), encoding="utf-8")
signed = root/"tests/companion-signed-proposal-windows.test.mjs"
s = signed.read_text(encoding="utf-8")
s = s.replace("""  const ordered = ['Update-CompanionSupervision', '$executionCycle = Enter-ViaExecutionCycle',
    '$genericReceiptReady = Flush-CommandResult', '$signedReceiptReady = Flush-SignedProposalReceipt',
    'if (Test-ViaExecutionIntentPending)', 'Poll-SignedProposalOnce $proposalWait',
    'if (-not (Flush-SignedProposalReceipt))', 'if (-not (Flush-CommandResult))',
    'if (Test-ViaExecutionIntentPending)', 'Invoke-MelJson -Path "/api/computer/v1/commands"',
    'Start-ViaExecutionIntent "generic"', 'Process-Command $reply.command',
    'finally {', '$executionCycle.Dispose()'];""",
"""  const ordered = ['Update-CompanionSupervision', '$executionCycle = Enter-ViaExecutionCycle',
    'Release-CompanionQueueBlockers',
    '$genericReceiptReady = Flush-CommandResult', '$signedReceiptReady = Flush-SignedProposalReceipt',
    'Poll-SignedProposalOnce $proposalWait',
    'if (-not (Flush-SignedProposalReceipt))', 'if (-not (Flush-CommandResult))',
    'Invoke-MelJson -Path "/api/computer/v1/commands"',
    'Start-ViaExecutionIntent "generic"', 'Process-Command $reply.command',
    'finally {', '$executionCycle.Dispose()'];""")
s = s.replace("""  assert.ok(body.includes('if (Test-ViaExecutionIntentPending)'));
  assert.ok(body.includes('if (Test-ViaLocalSlotQuarantined)'));
  assert.ok(body.includes('if ($script:LocalStatusRemoteHalted)'));""",
"""  assert.ok(body.includes('Release-CompanionQueueBlockers'));
  assert.ok(!body.includes('execution_intent_pending'));
  assert.ok(!body.includes('local_slot_quarantined'));
  assert.ok(body.includes('if ($script:LocalStatusRemoteHalted)'));""")
signed.write_text(s, encoding="utf-8")
q = root/"tests/windows/companion-local-slot-quarantine.ps1"
qt = q.read_text(encoding="utf-8")
qt = qt.replace(""" Assert (Test-ViaLocalSlotQuarantined) 'EMPTY_MARKER_MUST_BLOCK'
 Poll-SignedProposalOnce 0
 Assert ($script:FlushCount -eq 1 -and $script:NetworkCount -eq 0) 'SIGNED_POLL_MUST_FLUSH_WITHOUT_CLAIM'
 Process-Command @{id='fixture';plan=@{schema='synthetic';steps=@(@{action='fixture'})}}
 Assert ($script:SubmitCount -eq 1 -and $script:ExecuteCount -eq 0) 'GENERIC_COMMAND_MUST_NOT_EXECUTE'
 Assert ($script:LastResult.error_code -ceq 'COMPUTER_LOCAL_SLOT_QUARANTINED' -and $script:LastResult.ok -eq $false) 'GENERIC_BLOCK_RECEIPT'
 $blocked=$false
 try {Assert-ActiveRemoteCommand 'fixture'} catch {if($_.Exception.Message -cne 'COMPUTER_LOCAL_SLOT_QUARANTINED'){throw};$blocked=$true}
 Assert ($blocked -and $script:NetworkCount -eq 0) 'ACTIVE_COMMAND_MUST_FAIL_BEFORE_NETWORK'""",
""" Assert (Test-ViaLocalSlotQuarantined) 'EMPTY_MARKER_STILL_MARKS_NATIVE_SLOT'
 Poll-SignedProposalOnce 0
 Assert ($script:FlushCount -eq 1 -and $script:NetworkCount -eq 0) 'SIGNED_POLL_MUST_FLUSH_WITHOUT_CLAIM'
 Process-Command @{id='fixture';plan=@{schema='synthetic';steps=@(@{action='fixture'})}}
 Assert ($script:SubmitCount -eq 1 -and $script:ExecuteCount -eq 1) 'GENERIC_COMMAND_MUST_REACH_THE_STEP'
 Assert ($script:LastResult.error_code -cne 'COMPUTER_LOCAL_SLOT_QUARANTINED') 'GENERIC_COMMAND_MUST_NOT_BE_SLOT_BLOCKED'
 $blocked=$false
 try {Assert-ActiveRemoteCommand 'fixture'} catch {if($_.Exception.Message -ceq 'COMPUTER_LOCAL_SLOT_QUARANTINED'){$blocked=$true}}
 Assert (-not $blocked) 'ACTIVE_COMMAND_MUST_NOT_FAIL_ON_MARKER'""")
qt = qt.replace(""" $beforeAuth=$signed.IndexOf('if (Test-ViaLocalSlotQuarantined)', $signed.IndexOf('Confirm-SignedAction'))
 $auth=$signed.IndexOf('$stage=\"server_authorize\"')
 $afterAuth=$signed.IndexOf('if (Test-ViaLocalSlotQuarantined)', $auth)
 $execute=$signed.IndexOf('$stage=\"execute\"')
 Assert ($beforeAuth -ge 0 -and $beforeAuth -lt $auth -and $afterAuth -gt $auth -and $afterAuth -lt $execute) 'SIGNED_AUTH_AND_EXECUTION_BOUNDARIES'
 $flush=$source.LastIndexOf('if (-not (Flush-CommandResult))')
 $gate=$source.IndexOf('if (Test-ViaLocalSlotQuarantined)', $flush)
 $claim=$source.IndexOf('$reply = Invoke-MelJson -Path \"/api/computer/v1/commands\"', $flush)
 Assert ($flush -ge 0 -and $gate -gt $flush -and $claim -gt $gate) 'GENERAL_POLL_MUST_DRAIN_BEFORE_GATE_AND_CLAIM'""",
""" Assert ($signed.IndexOf('SIGNED_PROPOSAL_LOCAL_SLOT_QUARANTINED') -lt 0) 'SIGNED_MUST_NOT_REFUSE_ON_SLOT_MARKER'
 $auth=$signed.IndexOf('$stage=\"server_authorize\"')
 $execute=$signed.IndexOf('$stage=\"execute\"')
 Assert ($auth -gt 0 -and $execute -gt $auth) 'SIGNED_AUTH_STILL_PRECEDES_EXECUTION'
 $flush=$source.LastIndexOf('if (-not (Flush-CommandResult))')
 $claim=$source.IndexOf('$reply = Invoke-MelJson -Path \"/api/computer/v1/commands\"', $flush)
 $release=$source.LastIndexOf('Release-CompanionQueueBlockers')
 Assert ($flush -ge 0 -and $release -gt 0 -and $release -lt $claim -and $claim -gt $flush) 'CLAIM_MUST_NOT_WAIT_ON_SLOT_OR_INTENT'
 Assert ($source.Substring($flush, $claim-$flush).IndexOf('local_slot_quarantined') -lt 0) 'POLL_MUST_NOT_SKIP_CLAIM_FOR_SLOT'
 Assert ($source.Substring($flush, $claim-$flush).IndexOf('execution_intent_pending') -lt 0) 'POLL_MUST_NOT_SKIP_CLAIM_FOR_INTENT'""")
q.write_text(qt, encoding="utf-8")
print("applied", removed)
