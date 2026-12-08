# MEL Companion MCP — Windows local launch (0.4.0)

This is the local **owner-authenticated** stdio adapter `mel-companion-consented`, version 0.4.0. It is not the hosted OAuth MCP connector `mel-companion-control` (0.3.0). Installing the Windows package does not update the hosted connector, change OAuth scopes, grant PowerShell access, or prove that ChatGPT can call the local adapter.

## Configure an authorized local MCP client

1. Install Node.js 22+ locally and obtain the authorized owner token through the existing MEL owner process.
2. In the trusted client's secret/environment configuration set `MEL_MCP_SERVER_URL` to the MEL HTTPS origin (for example, `https://your-mel-server.example/`) and `MEL_MCP_OWNER_TOKEN` to the owner token. Never put credentials in the repository, command line, logs, or chat. Do not substitute the device pairing token.
3. Configure the local stdio client to launch PowerShell with `-NoProfile -NonInteractive -File <extracted-folder>\\Start-MEL-Companion-MCP.ps1`. From source, use `<repository>\\windows-companion\\Start-MEL-Companion-MCP.ps1`. After a successful native update, the launcher and adapter are also copied to the installed MEL directory. No token argument is needed.
4. Verify `initialize` reports `mel-companion-consented` 0.4.0 and `tools/list` returns the four tools below. Then verify the authenticated status of the exact paired computer. The launcher fails closed if Node, the adapter, or configuration is missing or invalid.

## Tool contract

| Tool | Purpose |
| --- | --- |
| `mel_companion_status` | Read owner-authenticated connection and recent command status. |
| `mel_companion_propose` | Submit bounded mouse, navigation-key or Unicode text proposals for native approval. |
| `mel_companion_powershell_exec` | Queue an explicitly owner-requested PowerShell command through the dedicated idempotent server route. |
| `mel_companion_powershell_wait` | Read the exact result for the specified computer and command ID. |

The proposal route retains native confirmation and signed-request checks. Text entry requires an editable foreground control; a pending proposal does not prove execution.

The PowerShell adapter sends a unique idempotency key to `POST /api/computer/v1/pc-control/idempotent`. Deploy the server route before the updated adapter. The client must fail closed if the route is unavailable, rather than fall back to the legacy unkeyed route. The server persists request identities; repeats of the same key cannot create another command. The current client does not persist keys across restarts or automatically replay an uncertain submission. Reconcile through owner status before any new submission.

The PowerShell route is separate: it requires owner authentication, an online non-halted Windows device with fresh engine heartbeat, active local remote access, explicit local PowerShell opt-in and an active Permission Broker grant `companion:powershell` bound to that exact device. The server and engine enforce authorization independently. Do not use GUI input, alternative credentials, or another device to evade a denial.

## Safe validation

1. Check status and the exact device identity. Verify the installed executable and engine versions independently.
2. With the applicable local and central permissions already granted, submit one owner-requested, non-destructive diagnostic using the PowerShell tool.
3. Record the returned command ID. A `PENDING` response proves queue acceptance only.
4. Call the wait tool with the same computer ID and command ID. A wait timeout does not cancel the underlying command; query the same ID rather than resubmitting. A terminal receipt is a device assertion, not independent proof.
5. Verify the reported output and authorization denial tests on the physical candidate. STOP, missing or revoked authorization, offline engine, and expired grants must not allow new execution.

The local adapter has four tools; it does not replace the hosted connector's observation, Windows control, receipt and emergency STOP tools. Keep the existing hosted connector until its independently authorized PowerShell integration is qualified. Do not claim a live ChatGPT connection solely from a package build or local stdio handshake.


## LOCAL_ONLY supervision boundary

This stdio adapter runs locally but all four tools use the remote HTTPS service. It is not a local Windows execution transport and must not be used by LOCAL_ONLY supervision. A dedicated launcher must set `MEL_MCP_LOCAL_ONLY=1` in the child process environment. If the variable is present, only the explicit values `0` and `false` preserve the remote profile; all other values disable it. In LOCAL_ONLY, tools/list returns no remote tools and direct calls return `MEL_MCP_REMOTE_TRANSPORT_DISABLED_LOCAL_ONLY` before dispatch. Existing launches with the variable unset retain their normal behavior. This is a defensive adapter guard, not a local transport implementation or proof that the supervision launcher has wired the variable. Use the existing authorized local Companion interface when available; otherwise report unavailable and retain the request. Do not retry via a remote provider.

The Windows launcher accepts the disabled LOCAL_ONLY profile without HTTPS credentials and strips any inherited remote URL/token from the child environment. The ordinary remote profile still requires both credentials. The caller must pass the flag from the existing trusted mode selector (PC green), or unconditionally for SUPERVISION LITE. A disabled MCP instance is not a local execution engine.
