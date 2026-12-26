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
