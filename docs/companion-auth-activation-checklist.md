# MEL Companion OAuth — production activation checklist

The GitHub upstream sign-in code is **not** evidence of an operational MCP connection or Windows control. Do not enable control or merge/deploy solely on static tests.

## Prerequisites

1. Create a dedicated GitHub OAuth App with callback URL exactly:
   `https://mel-companion-auth.adrien-lopezcarreras.workers.dev/github/callback`.
   Do not grant repository permissions; the app uses `GET /user` to verify identity.
2. Obtain the account owner's **numeric GitHub user ID** from an authenticated GitHub account; usernames are not an acceptable substitute. Never commit the ID as a secret if privacy matters.
3. Create a real Cloudflare KV namespace and replace the placeholder `OAUTH_KV` namespace ID in `wrangler.companion-auth.jsonc`.
4. Install and lock the maintained `@cloudflare/workers-oauth-provider` 1.x dependency. Run the OAuth unit tests and Wrangler dry-run build.
5. Configure `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OWNER_USER_ID`, and `GITHUB_OAUTH_REDIRECT_URI` as public Wrangler Worker variables, matching the registered OAuth App and callback exactly. Store only `GITHUB_OAUTH_CLIENT_SECRET` as a Cloudflare Worker secret. Set `GITHUB_OAUTH_ENABLED=true` **only after** all values are configured and reviewed. Never put the client secret in GitHub commits, logs, or browser JavaScript.
6. Configure the MEL resource Worker's private `AUTH_SERVER` Service Binding to target the dedicated `mel-companion-auth` authorization Worker. Keep the binding on the MEL resource Worker (not on the auth Worker). Configure `MCP_OAUTH_VALIDATION_MODE=service-binding`, `MCP_OAUTH_ISSUER`, `MCP_OAUTH_OWNER_SUB=github%3A<numeric ID>`, and `MCP_RESOURCE_URL` consistently.
7. Verify in a real browser: client consent and denial, browser-bound state, wrong-account rejection, callback replay rejection, access-token audience, expiry and scope enforcement. Validate `companion:status` cannot authorize `companion:control`.
8. Only after successful end-to-end review, enable `COMPANION_MCP_HTTP_ENABLED=true` in the intended environment. Preserve the existing production `COMPANION_SIGNED_PROPOSALS_ENABLED` release policy for the native Companion protocol, including its local safeguards; keep that flag explicitly `false` in preview. Obtain explicit local Windows owner consent and verify a **real** mouse click on the active Windows session, not just a signed acknowledgement.

## Rollback

Disable `GITHUB_OAUTH_ENABLED`, `COMPANION_MCP_HTTP_ENABLED` and `COMPANION_SIGNED_PROPOSALS_ENABLED` independently. Revoke issued OAuth grants and GitHub OAuth App credentials if compromised. Leave the existing Windows VIA installation unchanged until a compatible, tested build is required.

## Current limitations

- The repository's auth Worker KV namespace is a placeholder.
- The OAuth provider dependency is pinned to `@cloudflare/workers-oauth-provider` 1.2.4 in `package.json` and `package-lock.json`; CI and Wrangler dry-run still need to complete.
- GitHub OAuth credentials and owner identity are not configured.
- No successful live OAuth exchange, production Worker deployment, or actual Windows click has been verified.

## Service Binding preparation

The MEL `wrangler.jsonc` now declares `AUTH_SERVER` as a private Service Binding to the dedicated `mel-companion-auth` Worker. A contract test asserts the binding exists while `COMPANION_MCP_HTTP_ENABLED` remains unset. This is configuration in the PR branch only; it is not live until a reviewed deploy. The separate auth Worker's KV namespace ID is still a placeholder, and the GitHub OAuth app credentials are not yet configured.

## Scope behavior

The authorization server catalog grants `companion:status`, `companion:control`, and optional `offline_access`. The consent page exposes control and refresh-token continuity as separate unchecked choices; status is mandatory. The MCP resource metadata advertises only the actual resource permissions (`companion:status`, `companion:control`), never `offline_access`, because refresh tokens are not a permission required to call the resource.

## GitHub upstream PKCE

The upstream GitHub authorization flow must use PKCE S256 as well as the Cloudflare browser-bound OAuth state. Each attempt generates a fresh 32-byte random verifier; only its SHA-256 base64url challenge is sent to GitHub. The verifier is stored in the encrypted `beginUpstream()` state and recovered from `finishUpstream()`; it is supplied to GitHub's token endpoint as `code_verifier`. Reject a callback exchange when the verifier is missing or malformed. GitHub recommends PKCE for OAuth Apps and accepts only S256; no repository scopes are requested for the `GET /user` identity check.

## GitHub owner-only sign-in

The GitHub authorization URL sends `allow_signup=false` so this owner-verification flow does not invite creation of a new GitHub account. This is defense-in-depth only: the callback must still compare the returned immutable numeric user ID with `GITHUB_OWNER_USER_ID`; a login prompt is not proof of ownership.

## Bounded GitHub upstream responses

The GitHub code-exchange and `GET /user` handlers accept only `application/json` objects and parse at most 16 KiB. Missing/wrong content type, oversized declared or actual bodies, malformed JSON, arrays, network errors and non-2xx statuses fail closed. This limit is separate from OAuth token validity and does not replace the immutable owner-ID comparison.

## Cloudflare secret requirement and bounded upstream responses

`wrangler.companion-auth.jsonc` declares `GITHUB_OAUTH_CLIENT_SECRET` under `secrets.required`; the value must be uploaded with Wrangler/Cloudflare secret storage and must never be committed as a plain variable. The owner-verification and authorization-code exchange helpers accept only small JSON objects from GitHub (maximum 16 KiB) with an application/json content type. Invalid MIME types, oversized bodies, malformed JSON, or non-2xx responses fail closed.

## GitHub OAuth public client ID

The auth Worker declares `GITHUB_OAUTH_CLIENT_ID` as a non-secret Wrangler variable placeholder. Replace it with the Client ID shown by the GitHub OAuth App settings before enabling the feature. The deployment preflight rejects the placeholder or a malformed value. The matching Client Secret remains a required Cloudflare secret and must not be committed.

## Streaming response size enforcement

The shared GitHub JSON parser enforces the 16 KiB maximum while reading the response stream. It cancels the stream immediately on overflow instead of buffering an unbounded body and checking afterward. It also rejects invalid UTF-8 before JSON parsing.


## Production versus MCP activation flags

The synchronized `main` configuration already sets `COMPANION_SIGNED_PROPOSALS_ENABLED=true` for the existing native signed-proposal protocol in production; the release workflow also supplies that value explicitly. This is separate from the new OAuth-protected MCP HTTP route. The PR must preserve the existing native release policy, while keeping `COMPANION_MCP_HTTP_ENABLED` disabled until OAuth staging acceptance. Preview must keep both `COMPANION_MCP_HTTP_ENABLED=false` and `COMPANION_SIGNED_PROPOSALS_ENABLED=false`. The deployment preflight checks those boundaries rather than rejecting the existing production native capability.
