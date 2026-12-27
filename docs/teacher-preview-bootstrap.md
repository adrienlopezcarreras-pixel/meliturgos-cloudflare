# Teacher Preview: provisioned resources and deliberately disabled OAuth bootstrap

Qualification only; no production deployment or release authority. This bootstrap is not a live Teacher.

Owner's isolated Cloudflare resources created and re-read on 2026-12-27:
- KV `mel-teacher-preview-oauth`, `dae29daf8fb3491a91d4a82f052c7bba`
- D1 relay `mel-teacher-preview-relay`, `b807b06a-02fe-4d99-9d4d-78dc2400a6bb` (2 tables)
- D1 independent review `mel-teacher-preview-review`, `0ef59b0e-4099-431c-a858-d43dd6b282d0` (2 tables)
- D1 client `mel-teacher-preview-client`, `28f9e071-a929-4b5a-b81e-07257b17d859` (1 table)

GitHub OAuth app: [MEL Teacher Preview](https://github.com/settings/applications/4152864), separate app, public client ID in the bootstrap manifest, fixed callback on the intended auth Worker. Zero users at creation, no client secret generated. No production OAuth KV, app, secret, route or binding may be reused.

## Activation prerequisites

- Actual dedicated auth Worker: `mel-teacher-preview-auth` (source `src/companion-auth/index.js`); intended resource: `https://mel-teacher-preview-relay.adrien-lopezcarreras.workers.dev/mcp/teacher`.
- Use the exact reviewed candidate checkout, lockfile and independent service bindings. Validate configuration and bundle before any deployment.
- The checked-in bootstrap manifest intentionally leaves the exact ChatGPT client ID blank, sets GitHub OAuth false, and requires a separately provisioned GitHub secret. It must not be interpreted as a working OAuth issuer. Do not use a synthetic or arbitrary client ID to enable it. Obtain the actual client metadata URL from the ChatGPT connection's management page and verify the corresponding redirect mode/issuer capabilities; ChatGPT's stable CIMD is conditional. Public documentation: https://developers.openai.com/plugins/build/auth.
- Before a qualification-only deployment, use an explicitly reviewed derived configuration with the verified exact ChatGPT client ID and independently supplied GitHub secret; the secret is entered locally into the isolated Worker's secret store only. Never print it in chat, logs, source control or shared configuration. Do not mutate this fail-closed bootstrap fixture.
- Relay requires a private named entrypoint, D1, private auth binding, real persistent STOP/revocation authority, distinct relay and independent P-256 signer identities, and Git read-only scope. The independent endpoint and client must run with their own stores and authority. Do not invent a constant epoch, constant allow or temporary signer to claim real qualification.
- Live consent, refresh, request dispatch, pinned read, actual ChatGPT review, completion, double signature, STOP, revocation and replay are mandatory. Never mark activation, development or publication permitted as a side effect.

The test `node --test tests/teacher-preview-bootstrap-contract.test.mjs` verifies the disabled config and the exact scope/audience identity guard with a fixture client. It is not a live OAuth or Workers deployment test.
