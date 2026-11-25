# MEL Companion ↔ ChatGPT — bridge control MCP

Date: 23 November 2026  
Branch: `feat/companion-chatgpt-control-tools-20261123`

## Architecture decision

COMPANION remains its existing independent Windows application, installed alongside VIA. VIA is another application COMPANION can operate. This change does not embed COMPANION in VIA, create a second agent, create a second Worker, or introduce another Windows input protocol.

The protected MCP endpoint is mounted on the existing MEL Worker. Its tools enqueue work through the existing D1 computer command queue, the signed proposal queue, and the existing R2 screenshot store. The Windows Companion continues to poll those existing endpoints in its interactive user session.

## Tools added

- `mel_observe`: submits `ui.snapshot` and `screen.capture` through the existing Companion command engine. Returns a redacted UI Automation snapshot and the PNG as a native MCP image content item.
- `mel_act`: submits one locally allowed app launch, bounded `windows.input.click`, allowlisted keyboard shortcut, or Unicode text-entry action (up to 4,000 characters) as a signed proposal. For text entry, the Companion displays the complete text in a read-only native confirmation window, verifies that an editable control in the foreground app has focus, inserts via a temporary clipboard paste, then restores the previous clipboard contents. A response means only `pending_native_confirmation`, never executed.
- `mel_await`: polls the signed proposal receipt state. It explicitly reports `visually_verified=false`; a fresh `mel_observe` is required to confirm the visible effect.
- `mel_halt`: sets the existing server-side STOP, revokes pending signed proposals, and cancels pending/running command-queue entries. Rearm is local-PC-only.

The four tools are exposed only to a verified owner OAuth token with the separate `companion:control` scope. A status-only token cannot see or call them.

## New session gate

The Companion engine now reports `windows_session_id` and `windows_interactive` in its heartbeat. The Worker stores these values in the existing device metadata. The MCP observer refuses Session 0, a headless process, stale presence, a disabled local remote-access switch, or a zero-sized screen.

The served engine version is bumped to 1.5.6 so a prior 1.5.4 engine is asked to refresh before it can satisfy the new session gate. The Companion remains a separate process/application.

## Idempotency and image proof

`mel_act` requires a caller-supplied idempotency key. A D1 uniqueness constraint on owner + device + key prevents a retried MCP request from adding a second signed proposal. A proposal receipt is reported as a device assertion only.

For `mel_observe`, the Worker verifies that the screenshot belongs to the exact device and successful command, checks the R2 metadata binding and size limit, and sends the PNG bytes as MCP image content rather than a URL string.

## Deliberate scope limit in this first implementation

By default, each action requires local Windows confirmation. The tray menu can grant control for existing locally allowed app aliases and interaction in those applications until revoked. The grant survives restart and is bound to the configured server and device. Revoking it from the tray prevents pending actions that relied on it from executing, and the server still authorizes each signed request once. An app selected by its Start catalog name outside the aliases still requires individual confirmation. App launch resolves an exact, unique display name against the Windows Start catalog and confirms that selection locally. Existing app aliases continue to use the local app allowlist. Use Ctrl+E in Explorer to focus file search, then enter the search text and inspect the results with mel_observe. For apps that support these conventions, use F10 for menus, Tab or Shift+Tab for form navigation, and Ctrl+A, Ctrl+C, Ctrl+V, Ctrl+F or Ctrl+S for selection, copy, paste, search or save. Use the foreground snapshot to inspect the visible result. It does not expose arbitrary shell, free-form PowerShell, unrestricted process launch, arbitrary file mutation, or unconfirmed account actions.

This is the first safe end-to-end bridge layer, not the finished general-purpose desktop operator. Expanding to application launches, browser form workflows, file operations and media tooling requires explicit action contracts, risk classification, local approval semantics, and new attended Windows acceptance tests. VIA/Blender/Godot/Firefox remain independent applications; control should use native APIs/CLIs where reliable and GUI observation/actions where necessary.

## Deployment and acceptance status

**Not deployed. Not yet connected to a ChatGPT web session. No live Windows end-to-end result is claimed by this branch.**

Before enabling `COMPANION_MCP_HTTP_ENABLED`:

1. Finish and pass the GitHub Actions test suite for this branch.
2. Provision and validate the trusted `mel-companion-auth` OAuth issuer, GitHub owner binding, scopes, service binding and production secrets outside source control.
3. Keep `COMPANION_MCP_HTTP_ENABLED=false` until OAuth discovery and resource-server validation pass.
4. Update and verify the installed Companion engine reaches 1.5.6 and reports a non-zero Windows session ID with `windows_interactive=true`.
5. In an attended Session 1 desktop test: observe a known harmless window; queue one harmless click; accept it locally; await the signed receipt; observe again and visually confirm the effect; replay the exact idempotency key and prove no second click; issue STOP and prove a further action is refused; verify Session 0 is refused.
6. Connect the protected MCP endpoint to an eligible ChatGPT client and repeat the real test from the actual conversation. Unit tests and a local MCP client do not prove ChatGPT is connected.

The current Wrangler configuration intentionally leaves `COMPANION_MCP_HTTP_ENABLED=false`. Do not enable it merely because the branch tests pass.

## Isolated desktop acceptance

Dispatch `deploy-candidate-preview` on `candidate/mel-clean-autonomy` with
`companion_desktop_validation=true`. This explicitly enables the OAuth control
scope and signed proposal queue on the preview Worker after its D1 and R2
bindings are verified as distinct from production. The existing OAuth-only
validation input continues to expose status alone.

Use a Windows Companion registered to that preview and renew ChatGPT consent
for the preview resource with `companion:control`. Check status, observe a test
window, submit and verify one click and one typed action, then exercise STOP.
The production registry and a production-paired Companion are outside this test.
