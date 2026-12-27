# Functions only. Load the independently pinned max3-lab-command-auth.ps1
# first, under the qualified laboratory identity. No credentials are loaded
# here and this file never installs, activates or starts the engine.
function Invoke-Max3LabAuthenticatedHttp($Binding,[byte[]]$Key,[string]$Method,[string]$Path,[byte[]]$Body,[int]$TimeoutSec=20) {
  $ErrorActionPreference='Stop'
  if ($TimeoutSec -lt 1 -or $TimeoutSec -gt 20 -or $null -eq $Body) { throw 'MAX3_LAB_COMMAND_HTTP_INVALID' }
  $random=New-Object byte[] 32
  $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($random); $nonce=Get-Max3LabCommandHex $random }
  finally { $rng.Dispose(); [Array]::Clear($random,0,$random.Length) }
  $issued=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  # Copy and sign exactly what will be transmitted. No bearer sent.
  $payload=[byte[]]$Body.Clone()
  $proof=New-Max3LabCommandRequestProof $Binding $Key $nonce $Method $Path $payload $issued
  Add-Type -AssemblyName System.Net.Http
  $handler=$null;$client=$null;$request=$null;$response=$null
  try {
    $handler=New-Object System.Net.Http.HttpClientHandler
    $handler.UseProxy=$false;$handler.Proxy=$null;$handler.AllowAutoRedirect=$false
    $handler.UseCookies=$false;$handler.UseDefaultCredentials=$false
    $handler.Credentials=$null;$handler.PreAuthenticate=$false
    $handler.AutomaticDecompression=[Net.DecompressionMethods]::None
    $client=[Net.Http.HttpClient]::new($handler)
    $client.Timeout=[TimeSpan]::FromSeconds($TimeoutSec)
    $client.MaxResponseContentBufferSize=2097152
    $verb=if ($Method -ceq 'POST') {[Net.Http.HttpMethod]::Post} else {[Net.Http.HttpMethod]::Get}
    $uri=[uri]('http://127.0.0.1:17693'+$Path)
    if ($uri.PathAndQuery -cne $Path) {throw 'MAX3_LAB_COMMAND_HTTP_INVALID'}
    $request=[Net.Http.HttpRequestMessage]::new($verb,$uri)
    $request.Headers.ExpectContinue=$false
    $request.Headers.Add('X-MAX3-Lab-Nonce',$proof.nonce)
    $request.Headers.Add('X-MAX3-Lab-Issued-At',([long]$proof.issued_at).ToString([Globalization.CultureInfo]::InvariantCulture))
    $request.Headers.Add('X-MAX3-Lab-Body-Sha256',$proof.body_sha256)
    $request.Headers.Add('X-MAX3-Lab-Proof',$proof.proof)
    if ($Method -ceq 'POST') {
      $request.Content=[Net.Http.ByteArrayContent]::new($payload)
      $request.Content.Headers.ContentType=[Net.Http.Headers.MediaTypeHeaderValue]::new('application/json')
      $request.Content.Headers.ContentType.CharSet='utf-8'
      $request.Content.Headers.ContentLength=$payload.Length
    }
    $response=$client.SendAsync($request,[Net.Http.HttpCompletionOption]::ResponseContentRead).GetAwaiter().GetResult()
    if (-not $response.Headers.Contains('X-MAX3-Lab-Body-Sha256') -or -not $response.Headers.Contains('X-MAX3-Lab-Proof') -or
        $response.Content.Headers.ContentEncoding.Count -ne 0) {throw 'MAX3_LAB_COMMAND_RESPONSE_UNPROVED'}
    $hashes=@($response.Headers.GetValues('X-MAX3-Lab-Body-Sha256'))
    $macs=@($response.Headers.GetValues('X-MAX3-Lab-Proof'))
    if ($hashes.Count -ne 1 -or $macs.Count -ne 1) {throw 'MAX3_LAB_COMMAND_RESPONSE_UNPROVED'}
    $bytes=$response.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
    $status=[int]$response.StatusCode
    $signed=@{status=$status;body_sha256=$hashes[0];proof=$macs[0]}
    Assert-Max3LabCommandResponseProof $Binding $Key $proof $payload $signed $bytes ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) $status
    # Return bytes, not automatically decoded commands; caller must validate
    # authorized command schema, stop/receipt and exact mission context.
    return @{Status=$status;Body=$bytes}
  }finally {
    if ($null -ne $response) {$response.Dispose()}
    if ($null -ne $request) {$request.Dispose()}
    if ($null -ne $client) {$client.Dispose()} elseif ($null -ne $handler) {$handler.Dispose()}
    if ($null -ne $payload) {[Array]::Clear($payload,0,$payload.Length)}
  }
}

# One poll only. Trust comes from the independently initialized lab context,
# never from the returned command. Keep the engine's normal consent, CPU,
# cancellation, result journal and final submission checks in Process-Command.
function Invoke-Max3LabMimoCycle([string]$ExpectedCommandId="",[long]$ApprovalDeadlineMs=0) {
  $ErrorActionPreference='Stop'
  $ctx=$script:CompanionContext
  if ($ctx.IsLaboratory -isnot [bool] -or !$ctx.IsLaboratory -or
      $script:MelExitRequested -isnot [bool] -or $script:MelExitRequested -or
      $ctx.MimoDigest -isnot [string] -or $ctx.MimoDigest -cnotmatch '\A(?!0{64}\z)[0-9a-f]{64}\z' -or
      $ctx.CommandBinding.source_sha -isnot [string] -or $ctx.CommandBinding.source_sha -cnotmatch '\A[0-9a-f]{40}\z' -or
      [string]::IsNullOrWhiteSpace($script:ResultJournal) -or
      (Test-Path -LiteralPath $script:ResultJournal -ErrorAction Stop)) {
    throw 'MAX3_LAB_CYCLE_NOT_READY'
  }
  if ($ExpectedCommandId -cnotmatch '\A[A-Za-z0-9._~-]{1,128}\z' -or
      $ApprovalDeadlineMs -le [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) { throw 'MAX3_LAB_READY_EXPIRED' }
  Assert-LocalRemoteAccess
  $profile=Get-LocalComputeProfile
  if ($profile -cnotin @('light','balanced','performance')) { throw 'MAX3_LAB_COMPUTE_DISABLED' }
  Assert-OllamaCloudDisabled
  if ($ExpectedCommandId -cnotmatch '\A[A-Za-z0-9._~-]{1,128}\z' -or
      $ApprovalDeadlineMs -le [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) { throw 'MAX3_LAB_READY_EXPIRED' }
  $reply=Send-CompanionLabHttp '/api/computer/v1/commands' 'GET' $null 5
  if ($reply -isnot [pscustomobject] -or $reply.ok -isnot [bool] -or !$reply.ok -or
      $reply.halted -isnot [bool] -or $reply.halted -or $null -eq $reply.PSObject.Properties['command']) {
    throw 'MAX3_LAB_COMMAND_ENVELOPE_INVALID'
  }
  $command=$reply.command
  if ($null -eq $command) { throw 'MAX3_LAB_READY_COMMAND_MISMATCH' }
  if ($command.id -cne $ExpectedCommandId -or
      $ApprovalDeadlineMs -le [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) { throw 'MAX3_LAB_READY_COMMAND_MISMATCH' }
  if ($command -isnot [pscustomobject] -or $command.id -isnot [string] -or
      $command.id -cnotmatch '\A[A-Za-z0-9._~-]{1,128}\z') { throw 'MAX3_LAB_COMMAND_ID_INVALID' }
  Assert-CompanionLabPlan $command.plan
  $step=$command.plan.steps[0]
  $p=$step.payload
  if ($step.action -isnot [string] -or $step.action -cne 'sovereignty.ai.invoke' -or
      $p.model -isnot [string] -or $p.model -cne 'mimo-v2.6:9b-q4_K_M' -or
      $p.model_digest -isnot [string] -or $p.model_digest -cne $ctx.MimoDigest -or
      $p.local_only -isnot [bool] -or !$p.local_only -or
      $p.required_compute_profile -isnot [string] -or $p.required_compute_profile -cne $profile -or
      $p.max3_worker_sha -isnot [string] -or $p.max3_worker_sha -cne $ctx.CommandBinding.source_sha -or
      $p.max3_base_sha -isnot [string] -or $p.max3_base_sha -cnotmatch '\A[0-9a-f]{40}\z' -or
      $p.max3_job_id -isnot [string] -or [string]::IsNullOrWhiteSpace($p.max3_job_id) -or
      $p.max3_roadmap_id -isnot [string] -or [string]::IsNullOrWhiteSpace($p.max3_roadmap_id) -or
      $p.owner_inference_deadline_ms -isnot [long] -or $p.owner_inference_deadline_ms -le [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() -or
      $p.messages -isnot [array] -or $p.messages.Count -ne 1 -or
      $p.messages[0].role -isnot [string] -or $p.messages[0].role -cne 'user' -or
      $p.messages[0].content -isnot [string] -or [string]::IsNullOrWhiteSpace($p.messages[0].content) -or
      $p.messages[0].content.Length -gt 12000) {
    throw 'MAX3_LAB_MIMO_PLAN_REFUSED'
  }
  Assert-ActiveRemoteCommand $command.id
  Process-Command $command
}


# Waiting must never be implemented as repeated command claims. Connect only
# to the fixed loopback port, retrying ONLY a TCP connection refusal before
# the first request. Any ambiguity after a connection is permanent failure.
function Wait-Max3LabAuthenticatedReady {
  $ErrorActionPreference='Stop'
  $ctx=$script:CompanionContext
  if ($ctx.IsLaboratory -isnot [bool] -or !$ctx.IsLaboratory -or
      $ctx.RequiredServer -cne 'http://127.0.0.1:17693' -or $script:MelExitRequested -ne $false) {
    throw 'MAX3_LAB_READY_CONTEXT_REFUSED'
  }
  $clock=[Diagnostics.Stopwatch]::StartNew()
  $connected=$false
  while ($clock.ElapsedMilliseconds -lt 10000) {
    Assert-LocalRemoteAccess
    $null=Get-LocalComputeProfile
    $socket=[Net.Sockets.TcpClient]::new([Net.Sockets.AddressFamily]::InterNetwork)
    try {
      $pending=$socket.ConnectAsync([Net.IPAddress]::Loopback,17693)
      try {
        if (!$pending.Wait(250)) { throw 'MAX3_LAB_READY_CONNECT_UNCONFIRMED' }
        $pending.GetAwaiter().GetResult()
        $connected=$true
      } catch {
        $base=$_.Exception.GetBaseException()
        if ($base -isnot [Net.Sockets.SocketException] -or $base.SocketErrorCode -ne [Net.Sockets.SocketError]::ConnectionRefused) { throw }
      }
    } finally { $socket.Dispose() }
    if ($connected) { break }
    Start-Sleep -Milliseconds 100
  }
  if (!$connected -or $clock.ElapsedMilliseconds -ge 10000) { throw 'MAX3_LAB_READY_TIMEOUT' }
  Assert-LocalRemoteAccess
  # Only one authenticated readiness request. A signed refusal, timeout,
  # invalid response, closure or key mismatch is NOT retried.
  $ready=Send-CompanionLabHttp '/api/computer/v1/lab-ready' 'GET' $null 5
  $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $fields=@('ok','ready','command_id','plan_sha256','source_sha','model_digest','expires_at')
  if ($ready -isnot [pscustomobject] -or @($ready.PSObject.Properties).Count -ne $fields.Count) {
    throw 'MAX3_LAB_READY_PROOF_REFUSED'
  }
  foreach($name in $fields) { if (@($ready.PSObject.Properties.Name) -cnotcontains $name) { throw 'MAX3_LAB_READY_PROOF_REFUSED' } }
  if ($ready.ok -isnot [bool] -or !$ready.ok -or $ready.ready -isnot [bool] -or !$ready.ready -or
      $ready.command_id -isnot [string] -or $ready.command_id -cnotmatch '\A[A-Za-z0-9._~-]{1,128}\z' -or
      $ready.plan_sha256 -isnot [string] -or $ready.plan_sha256 -cnotmatch '\A(?!0{64}\z)[a-f0-9]{64}\z' -or
      $ready.source_sha -isnot [string] -or $ready.source_sha -cne $ctx.CommandBinding.source_sha -or
      $ready.model_digest -isnot [string] -or $ready.model_digest -cne $ctx.MimoDigest -or
      $ready.expires_at -isnot [long] -or $ready.expires_at -le $now -or $ready.expires_at -gt $now+180000) {
    throw 'MAX3_LAB_READY_PROOF_REFUSED'
  }
  return $ready
}
function Invoke-Max3LabAdmittedMimoCycle {
  $ErrorActionPreference='Stop'
  $ready=Wait-Max3LabAuthenticatedReady
  Invoke-Max3LabMimoCycle -ExpectedCommandId $ready.command_id -ApprovalDeadlineMs $ready.expires_at
}
