# Owner release review (read-only)

This first increment prepares a factual release review for the repository owner.
It is not an approval service, an execution service, a release gate, or a new MCP tool.

## Usage

From a trusted local checkout with Node.js and Git available:

```sh
node scripts/review-owner-release.mjs
node --test tests/owner-release-review.test.mjs
```

The review reads the remote main and dedicated release branch in one git ls-remote
invocation. Existing Git authentication is used if necessary; no new token is
created, displayed, or persisted by this script. The result includes the exact
observed refs, observation time, and a link to the original GitHub workflow.
A mismatch or failed read returns a nonzero exit code. A match is only an
observation, not a guarantee of a deployable or authorized release.

## Trust boundary

- AI assistants may inspect and summarize release facts.
- The human owner independently initiates and confirms any production mutation
  through the existing GitHub interface and its approval controls.
- This script cannot submit, approve, sign, queue, schedule, retry, or trigger a
  release. Its output is not an authorization token.
- The owner must recheck the exact candidate and workflow parameters before
  initiating a deployment. Refs can change after observation.
- Existing workflow approval, production gates, concurrency controls, OAuth
  identities, local consent, and MAX owner controls are unchanged.
- Do not connect this report to an automatic dispatch or use it to route around
  a refused tool action.

## Future owner review UI

A later UI can display the same read-only facts, uncertainty, and links to the
original service. Any approval and execution must remain a separate, intentional
human action through the original authorized service; no assistant-facing route
may turn a review into an approval. Keep the audit trail explicit about
observation versus execution. Do not treat a broad local desktop grant as a
production deployment authorization.
