# Connectivity matrix

The local Worker test `tests/mel-connector-transport-workerd.test.mjs` replaces outbound responses while keeping the native request implementation. It exercises connector probes, Web and WordPress reads, Google and Microsoft read adapters, and two model adapters. It checks that redirects cannot forward a request and that LOCAL_ONLY prevents both model calls. This test provides no evidence of live credentials, mail delivery, remote inference or a production write. The existing permission and approval requirements still apply.

`npm run test:connections` is MOCK and deterministic. `node scripts/test-connections.mjs --real` performs fixed read-only probes only when credentials exist. Values are never printed.

| Connector | IMPLEMENTATION | CONTRACT | MOCK_TEST | REAL_TEST | AUTH_REQUIRED | OPENHANDS_TASK |
|---|---|---|---|---|---|---|
| Gmail | `src/connectors/gmail.js` + `src/capabilities/google-workspace-capabilities.js` | CapabilityBus / Google OAuth D1 vault | `tests/gen2/google-workspace-agentic.test.mjs` | live Google OAuth probe | OAuth2 consent; tokens encrypted in D1 | OH-037 |
| Google Calendar | `src/connectors/google-calendar.js` + `src/capabilities/google-workspace-capabilities.js` | CapabilityBus / Google OAuth D1 vault | `tests/gen2/google-workspace-agentic.test.mjs` | live Google OAuth probe | OAuth2 consent; `calendar.events.readonly` or broader grant | OH-038 |
| Google Contacts | `src/connectors/google-contacts.js` + `src/capabilities/google-contacts-capabilities.js` | Native People API / Google OAuth D1 vault | `tests/gen2/google-contacts-capabilities.test.mjs` | live People API probe after separate consent | OAuth2 consent; `contacts.readonly` only | OH-039 |
| Google Drive | `src/connectors/google-drive.js` + `src/capabilities/google-drive-capabilities.js` | Native Drive API / Google OAuth D1 vault | `tests/gen2/google-drive-capabilities.test.mjs` | live Drive API probe | OAuth2 consent; restricted `drive.file` scope | OH-040 |
| Google Tasks | `src/connectors/google-tasks.js` + `src/capabilities/google-workspace-capabilities.js` | CapabilityBus / Google OAuth D1 vault | `tests/gen2/google-workspace-agentic.test.mjs` | live Google OAuth probe | OAuth2 consent; `tasks.readonly` or broader grant | OH-043 |
| Outlook | `src/connectors/outlook.js` + `src/capabilities/microsoft-workspace-capabilities.js` | Native Microsoft Graph / encrypted OAuth D1 vault | `tests/gen2/microsoft-workspace-capabilities.test.mjs` | live Graph probe after consent | Microsoft OAuth2 consent | OH-041 |
| OneDrive | `src/connectors/onedrive.js` + `src/capabilities/microsoft-workspace-capabilities.js` | Native Microsoft Graph / encrypted OAuth D1 vault | `tests/gen2/microsoft-workspace-capabilities.test.mjs` | live Graph probe after consent | Microsoft OAuth2 consent | OH-042 |
| GitHub | `src/connectors/github.js` | SDK | test:connections | `--real` | BLOCKED_EXTERNAL token | OH-044 |
| Cloudflare | `src/connectors/cloudflare.js` | SDK | test:connections | `--real` | BLOCKED_EXTERNAL token | OH-045 |

SharePoint and Vercel are excluded from the zero-cost connector registry by owner policy. Remaining rows use their individual mock/real status; no paid-provider probes are required for MEL production.
