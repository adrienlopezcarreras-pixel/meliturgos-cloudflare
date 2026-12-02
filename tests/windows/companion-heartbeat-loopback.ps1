param(
  [Parameter(Mandatory=$true)]
  [string]$CompanionExe
)
$ErrorActionPreference = 'Stop'
if (!(Test-Path -LiteralPath $CompanionExe -PathType Leaf)) { throw "COMPANION_EXE_MISSING:$CompanionExe" }
$CompanionExe = (Resolve-Path -LiteralPath $CompanionExe).Path

Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;

public sealed class MelHeartbeatLoopbackServer : IDisposable {
    private readonly TcpListener listener;
    private readonly Thread worker;
    private volatile bool stopping;
    private readonly int firstStatusCode;
    private int requestCount;
    private string lastPath = "";
    private string workerError = "";
    public readonly int Port;
    public int RequestCount { get { return Interlocked.CompareExchange(ref requestCount, 0, 0); } }
    public string LastPath { get { return lastPath; } }
    public string WorkerError { get { return workerError; } }

    public MelHeartbeatLoopbackServer(int firstStatus) {
        firstStatusCode = firstStatus;
        listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        Port = ((IPEndPoint)listener.LocalEndpoint).Port;
        worker = new Thread(Serve);
        worker.IsBackground = true;
        worker.Start();
    }

    private void Serve() {
        while (!stopping) {
            TcpClient client = null;
            try {
                client = listener.AcceptTcpClient();
                client.ReceiveTimeout = 5000;
                client.SendTimeout = 5000;
                using (client)
                using (var stream = client.GetStream()) {
                    var header = new MemoryStream();
                    int state = 0;
                    while (header.Length < 16384 && state < 4) {
                        int b = stream.ReadByte();
                        if (b < 0) throw new IOException("REQUEST_HEADER_EOF");
                        header.WriteByte((byte)b);
                        if ((state == 0 || state == 2) && b == 13) state++;
                        else if ((state == 1 || state == 3) && b == 10) state++;
                        else state = b == 13 ? 1 : 0;
                    }
                    if (state < 4) throw new IOException("REQUEST_HEADER_TOO_LARGE");
                    var headerText = Encoding.ASCII.GetString(header.ToArray());
                    var firstLine = headerText.Split(new string[] { "\r\n" }, StringSplitOptions.None)[0];
                    lastPath = firstLine;
                    int contentLength = 0;
                    bool expectContinue = false;
                    foreach (var line in headerText.Split(new string[] { "\r\n" }, StringSplitOptions.None)) {
                        if (line.StartsWith("Content-Length:", StringComparison.OrdinalIgnoreCase))
                            int.TryParse(line.Substring("Content-Length:".Length).Trim(), out contentLength);
                        if (line.StartsWith("Expect:", StringComparison.OrdinalIgnoreCase) &&
                            line.IndexOf("100-continue", StringComparison.OrdinalIgnoreCase) >= 0)
                            expectContinue = true;
                    }
                    if (expectContinue) {
                        byte[] interim = Encoding.ASCII.GetBytes("HTTP/1.1 100 Continue\r\n\r\n");
                        stream.Write(interim, 0, interim.Length);
                        stream.Flush();
                    }
                    var body = new byte[4096];
                    while (contentLength > 0) {
                        int n = stream.Read(body, 0, Math.Min(body.Length, contentLength));
                        if (n <= 0) throw new IOException("REQUEST_BODY_EOF");
                        contentLength -= n;
                    }
                    int number = Interlocked.Increment(ref requestCount);
                    int status = number == 1 ? firstStatusCode : 200;
                    string payload = status == 200 ? "{\"ok\":true,\"engine_online\":true}" : "{\"ok\":false}";
                    byte[] bytes = Encoding.UTF8.GetBytes(payload);
                    string phrase = status == 503 ? "Service Unavailable" : (status == 200 ? "OK" : "Synthetic Failure");
                    byte[] response = Encoding.ASCII.GetBytes(
                        "HTTP/1.1 " + status + " " + phrase + "\r\n" +
                        "Content-Type: application/json; charset=utf-8\r\n" +
                        "Content-Length: " + bytes.Length + "\r\n" +
                        "Connection: close\r\n\r\n");
                    stream.Write(response, 0, response.Length);
                    stream.Write(bytes, 0, bytes.Length);
                    stream.Flush();
                }
            } catch (SocketException) {
                if (!stopping) workerError = "SOCKET_EXCEPTION";
            } catch (ObjectDisposedException) {
                if (!stopping) workerError = "LISTENER_DISPOSED";
            } catch (Exception ex) {
                if (!stopping) workerError = ex.GetType().Name + ":" + ex.Message;
            } finally {
                if (client != null) client.Close();
            }
        }
    }

    public void Dispose() {
        stopping = true;
        try { listener.Stop(); } catch {}
        try { if (worker.IsAlive) worker.Join(1500); } catch {}
    }
}
'@ -ErrorAction Stop

$assembly = [Reflection.Assembly]::LoadFrom($CompanionExe)
$melType = $assembly.GetType('MelApp', $true)
$flags = [Reflection.BindingFlags]::Public -bor [Reflection.BindingFlags]::Static
function Set-MelStaticField([string]$name, $value) {
  $field = $melType.GetField($name, $flags)
  if ($null -eq $field) { throw "MEL_STATIC_FIELD_MISSING:$name" }
  $field.SetValue($null, $value)
}
function Get-MelStaticField([string]$name) {
  $field = $melType.GetField($name, $flags)
  if ($null -eq $field) { throw "MEL_STATIC_FIELD_MISSING:$name" }
  return $field.GetValue($null)
}
function Invoke-MelHeartbeat {
  return [bool]$heartbeatMethod.Invoke($null, @())
}

$heartbeatMethod = $melType.GetMethod('Heartbeat', $flags)
if ($null -eq $heartbeatMethod) { throw 'MEL_HEARTBEAT_METHOD_MISSING' }

$server = [MelHeartbeatLoopbackServer]::new(503)
try {
  Set-MelStaticField 'Server' ("http://127.0.0.1:" + $server.Port)
  Set-MelStaticField 'ComputerId' 'synthetic-loopback-device'
  Set-MelStaticField 'Token' 'synthetic-not-a-real-token-0123456789'
  Set-MelStaticField 'Config' ([Collections.Generic.Dictionary[string,object]]::new())
  Set-MelStaticField 'LastHeartbeatFailures' 0
  Set-MelStaticField 'LastHeartbeatError' $null
  Set-MelStaticField 'LastHeartbeatServerOk' $false
  Set-MelStaticField 'NextHeartbeatAttemptUtc' ([DateTime]::MinValue)

  $first = Invoke-MelHeartbeat
  if ($first) { throw 'HEARTBEAT_503_UNEXPECTEDLY_ONLINE' }
  if ((Get-MelStaticField 'LastHeartbeatFailures') -ne 1) { throw 'HEARTBEAT_503_FAILURE_COUNT_INVALID' }
  if ((Get-MelStaticField 'LastHeartbeatServerOk') -ne $false) { throw 'HEARTBEAT_503_SERVER_STATE_INVALID' }
  $deadline = [DateTime](Get-MelStaticField 'NextHeartbeatAttemptUtc')
  if ($deadline -le [DateTime]::UtcNow) { throw 'HEARTBEAT_503_RETRY_DEADLINE_MISSING' }
  if ($server.RequestCount -ne 1) { throw "HEARTBEAT_503_REQUEST_COUNT_INVALID:$($server.RequestCount)" }
  if ($server.LastPath -notmatch '^POST /api/computer/v1/heartbeat ') { throw "HEARTBEAT_WRONG_PATH:$($server.LastPath)" }

  $suppressed = Invoke-MelHeartbeat
  if ($suppressed) { throw 'HEARTBEAT_RETRY_SUPPRESSION_RETURNED_ONLINE' }
  if ($server.RequestCount -ne 1) { throw 'HEARTBEAT_REQUEST_SENT_BEFORE_RETRY_DEADLINE' }

  $remaining = [Math]::Max(0, ($deadline - [DateTime]::UtcNow).TotalMilliseconds)
  if ($remaining -gt 7000) { throw "HEARTBEAT_RETRY_DELAY_UNEXPECTED:$remaining" }
  if ($remaining -gt 0) { Start-Sleep -Milliseconds ([int][Math]::Ceiling($remaining + 150)) }

  $second = Invoke-MelHeartbeat
  if (!$second) { throw "HEARTBEAT_200_DID_NOT_RECOVER:$((Get-MelStaticField 'LastHeartbeatError'))" }
  if ((Get-MelStaticField 'LastHeartbeatFailures') -ne 0) { throw 'HEARTBEAT_RECOVERY_FAILURE_COUNT_NOT_RESET' }
  if ((Get-MelStaticField 'LastHeartbeatServerOk') -ne $true) { throw 'HEARTBEAT_RECOVERY_SERVER_STATE_INVALID' }
  if ((Get-MelStaticField 'LastHeartbeatError') -ne $null) { throw 'HEARTBEAT_RECOVERY_ERROR_NOT_CLEARED' }
  if ((Get-MelStaticField 'NextHeartbeatAttemptUtc') -ne [DateTime]::MinValue) { throw 'HEARTBEAT_RECOVERY_RETRY_DEADLINE_NOT_CLEARED' }
  if ($server.RequestCount -ne 2) { throw "HEARTBEAT_RECOVERY_REQUEST_COUNT_INVALID:$($server.RequestCount)" }
  if ($server.WorkerError) { throw "HEARTBEAT_LOOPBACK_SERVER_ERROR:$($server.WorkerError)" }

  # Endurance: exercise 250 consecutive real Heartbeat() requests against the
  # same local 200 responder. No production endpoint, token or persisted config.
  $cycles = 250
  for ($cycle = 1; $cycle -le $cycles; $cycle++) {
    if (!(Invoke-MelHeartbeat)) { throw "HEARTBEAT_ENDURANCE_CYCLE_FAILED:$cycle" }
    if ((Get-MelStaticField 'LastHeartbeatFailures') -ne 0) { throw "HEARTBEAT_ENDURANCE_FAILURE_COUNTER_CHANGED:$cycle" }
    if ((Get-MelStaticField 'LastHeartbeatServerOk') -ne $true) { throw "HEARTBEAT_ENDURANCE_SERVER_STATE_CHANGED:$cycle" }
  }
  $expectedRequests = 2 + $cycles
  if ($server.RequestCount -ne $expectedRequests) { throw "HEARTBEAT_ENDURANCE_REQUEST_COUNT_INVALID:$($server.RequestCount)" }
  if ($server.WorkerError) { throw "HEARTBEAT_ENDURANCE_SERVER_ERROR:$($server.WorkerError)" }

  Write-Output 'REAL_HEARTBEAT_503_BACKOFF_SUPPRESSES_EARLY_RETRY_PASS'
  Write-Output 'REAL_HEARTBEAT_200_RECOVERY_RESETS_FAILURE_STATE_PASS'
  Write-Output 'REAL_HEARTBEAT_250_SUCCESSFUL_HEARTBEATS_ENDURANCE_PASS'

  # Simulate a true transport outage (connection refused), then bring up a
  # fresh loopback listener and prove the same real Heartbeat method recovers.
  $server.Dispose()
  $transportFailure = Invoke-MelHeartbeat
  if ($transportFailure) { throw 'HEARTBEAT_CONNECTION_REFUSED_UNEXPECTEDLY_ONLINE' }
  if ((Get-MelStaticField 'LastHeartbeatFailures') -ne 1) { throw 'HEARTBEAT_CONNECTION_REFUSED_FAILURE_COUNT_INVALID' }
  if ((Get-MelStaticField 'LastHeartbeatServerOk') -ne $false) { throw 'HEARTBEAT_CONNECTION_REFUSED_SERVER_STATE_INVALID' }
  $transportDeadline = [DateTime](Get-MelStaticField 'NextHeartbeatAttemptUtc')
  if ($transportDeadline -le [DateTime]::UtcNow) { throw 'HEARTBEAT_CONNECTION_REFUSED_RETRY_DEADLINE_MISSING' }

  $server = [MelHeartbeatLoopbackServer]::new(200)
  Set-MelStaticField 'Server' ("http://127.0.0.1:" + $server.Port)
  $transportRemaining = [Math]::Max(0, ($transportDeadline - [DateTime]::UtcNow).TotalMilliseconds)
  if ($transportRemaining -gt 7000) { throw "HEARTBEAT_CONNECTION_RETRY_DELAY_UNEXPECTED:$transportRemaining" }
  if ($transportRemaining -gt 0) { Start-Sleep -Milliseconds ([int][Math]::Ceiling($transportRemaining + 150)) }
  if (!(Invoke-MelHeartbeat)) { throw "HEARTBEAT_CONNECTION_RECOVERY_FAILED:$((Get-MelStaticField 'LastHeartbeatError'))" }
  if ((Get-MelStaticField 'LastHeartbeatFailures') -ne 0) { throw 'HEARTBEAT_CONNECTION_RECOVERY_COUNTER_NOT_RESET' }
  if ((Get-MelStaticField 'LastHeartbeatServerOk') -ne $true) { throw 'HEARTBEAT_CONNECTION_RECOVERY_SERVER_STATE_INVALID' }
  if ((Get-MelStaticField 'LastHeartbeatError') -ne $null) { throw 'HEARTBEAT_CONNECTION_RECOVERY_ERROR_NOT_CLEARED' }
  if ((Get-MelStaticField 'NextHeartbeatAttemptUtc') -ne [DateTime]::MinValue) { throw 'HEARTBEAT_CONNECTION_RECOVERY_DEADLINE_NOT_CLEARED' }
  if ($server.RequestCount -ne 1) { throw "HEARTBEAT_CONNECTION_RECOVERY_REQUEST_COUNT_INVALID:$($server.RequestCount)" }
  if ($server.WorkerError) { throw "HEARTBEAT_CONNECTION_RECOVERY_SERVER_ERROR:$($server.WorkerError)" }

  Write-Output 'REAL_HEARTBEAT_CONNECTION_REFUSED_BACKOFF_PASS'
  Write-Output 'REAL_HEARTBEAT_CONNECTION_RECOVERY_AFTER_SERVER_RESTART_PASS'
  Write-Output 'REAL_HEARTBEAT_LOOPBACK_ONLY_NO_PRODUCTION_TRAFFIC_PASS'
} finally {
  $server.Dispose()
}
