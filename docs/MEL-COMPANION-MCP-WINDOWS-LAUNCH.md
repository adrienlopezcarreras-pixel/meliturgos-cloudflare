# MEL Companion MCP — Windows local launch

This is a local **owner-authenticated** MCP stdio server. Its input tool submits bounded click, navigation-key, or Unicode text-entry proposals. Every action requires explicit native Windows approval and one-use server authorization; the adapter does not directly control the PC. It is not a hosted MCP connector, a Windows installer, or proof of a live ChatGPT connection.

1. Install Node.js 22+ locally and obtain an authorized MEL owner token through the existing MEL owner process.
2. In a trusted local MCP client's secret/environment configuration set `MEL_MCP_SERVER_URL` to the MEL HTTPS origin (for example, `https://your-mel-server.example/`) and `MEL_MCP_OWNER_TOKEN` to the secret owner token. Never commit or paste the token into a repository, command line, or chat.
3. From the **extracted Windows release ZIP**, configure the MCP client to launch PowerShell using `-NoProfile -NonInteractive -File <extracted-folder>\\Start-MEL-Companion-MCP.ps1`. If working from the source repository instead, use `<repository>\\windows-companion\\Start-MEL-Companion-MCP.ps1`. The script needs no token argument.
4. Confirm `tools/list` exposes `mel_companion_status` and `mel_companion_propose`, and an authenticated status request returns the expected device. Do not describe the connection as live before this verification.

If Node, the adapter, or environment variables are missing, the launcher fails closed. The MCP adapter cannot execute shell commands or install apps. `mel_companion_propose` can submit a bounded click, allowlisted navigation-key request, or Unicode text-entry request (1–4,000 characters) to the existing signed-proposal API. For text, the native Companion displays the exact text in a read-only confirmation window, verifies that the foreground application has an editable control focused, and only then inserts it. The native Companion must independently obtain local approval before attempting any input. A pending response is not proof of execution. The owner's client must support local stdio MCP; remote ChatGPT plugins are not automatically connected.

## Safe validation sequence

1. Check that the device is online, not halted, and that remote access is enabled using `mel_companion_status`.
2. Submit one `windows.input.click` with integer `x` and `y` screen coordinates (0–16384), one `windows.input.key` with an allowed navigation key, or one `windows.input.type` with a text payload of 1–4,000 characters to `mel_companion_propose` and the selected `computer_id`.
3. Confirm the response says `pending_native_confirmation`. It does **not** mean the input was performed.
4. For text entry, inspect the exact proposed text in the native Windows confirmation dialog before approving. The owner must explicitly approve the Windows dialog. Check status afterward; a signed receipt describes what Companion reported, not independent visual verification.
5. STOP, missing authorization, expired proposals, offline device, or owner refusal must prevent input. Never claim the chat is connected until the actual MCP client has been configured and verified.
