# MEL Companion MCP — Windows local launch

This is a local **proposal-only** MCP stdio server. It can read Companion status and submit one narrowly allowlisted click/key proposal to the MEL Worker. It cannot itself execute Windows input, run commands, launch programs or bypass the native owner confirmation. It is not a hosted ChatGPT connector or proof of a live ChatGPT connection.

1. Install Node.js 22+ locally and obtain an authorized MEL owner token through the existing MEL owner process.
2. In a trusted local MCP client's secret/environment configuration set `MEL_MCP_SERVER_URL` to the MEL HTTPS origin (for example, `https://your-mel-server.example/`) and `MEL_MCP_OWNER_TOKEN` to the secret owner token. Never commit or paste the token into a repository, command line, or chat.
3. From the **extracted Windows release ZIP**, configure the MCP client to launch PowerShell using `-NoProfile -NonInteractive -File <extracted-folder>\\Start-MEL-Companion-MCP.ps1`. If working from the source repository instead, use `<repository>\\windows-companion\\Start-MEL-Companion-MCP.ps1`. The script needs no token argument.
4. Confirm `tools/list` exposes `mel_companion_status` and `mel_companion_request_input`. Run a read-only status check before proposing any input.
5. The request tool accepts only:
   - `windows.input.click` with integer client coordinates from 0 to 30000, relative to the target window already selected locally in VIA.
   - `windows.input.key` with one of `escape`, `tab`, `up`, `down`, `left`, `right`, `f5`.
6. A successful tool call means only that MEL accepted a short-lived proposal. VIA must independently authenticate the signed envelope, revalidate current remote-access/STOP state and show a native Windows Yes/No prompt for that exact action. A proposal is not an execution receipt. Declining, expiry, STOP or loss of the interactive Windows session must prevent input.
7. Confirm the owner-facing client can see both tools and that a test proposal produces the expected local Windows confirmation. Do not call the integration live before this end-to-end check passes.

If Node, the adapter, owner token, Worker route, or Worker signing secret is missing, calls fail closed. The owner's client must support local stdio MCP; a local stdio server is not automatically connected to a remote ChatGPT conversation. Keep owner and device tokens only in the local client's protected environment configuration, never in Git, command-line arguments, screenshots or chat.
