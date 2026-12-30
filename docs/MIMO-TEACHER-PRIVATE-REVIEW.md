# Private Teacher review for MiMo feedback

The owner retrieves one authenticated page from
`GET /api/learning/lora/mimo/feedback?limit=100` and keeps the response in
`queue.json` in a private, access-controlled directory outside the repository.
For older incidents use the same endpoint with `&after=` and the previous
page's URL-encoded `next_cursor`. Continue until that field is null, even
if one page is empty after validation. Keep pages separate and point the
tool at the page containing the chosen incident. Start a fresh scan for
new arrivals. A malformed cursor returns HTTP 400 on both the feedback
and reviewed endpoints.

For `MAX3_CORRECTION_CANDIDATE`, `lesson.source_sha` must match the exact
40-character Git commit in `source_ref.commit_sha`. Keep the incident
digest in `evidence_sha256`. For `CHAT`, `GPT_ADVICE` and failed `MAX3`
attempts use the incident digest as the source. Import and export enforce
the same rules. If a previous review fails, check the source and request a
new independent review before using the lesson. Never edit signed bytes.

The reviewer must already have permission to inspect the relevant evidence.
Use a trusted copy of the tool on the independent reviewer's system. The
existing Teacher plan verdict, an answer from GPT and an observed CI success
do not by themselves establish that a synthetic correction is valid.

Set `MELITURGOS_USER` to the Worker account. For verification and signing,
load the already trusted `MEL_MIMO_FEEDBACK_REVIEW_PUBLIC_KEY_B64` and
`MEL_MIMO_FEEDBACK_REVIEW_PUBLIC_KEY_SHA256` independently of the proposer.
They contain the P-256 DER SPKI encoded in standard base64 and the SHA-256
of those DER bytes prefixed with `sha256:`. An unprovisioned reviewer cannot
sign or verify through this tool. Never add keys, source data or these
temporary files to Git, chat messages or CI logs.

## Prepare a request

With Node 22 or later, give the tool the exact private proof file and a
`draft.json` object containing only the following fields.

- `feedback_id` and `evidence_sha256` copied from one queue record.
- `review_id` and `domain` as unique review ID and domain label.
- `messages` as three synthetic objects containing only `role` and
  `content`, ordered system, user, assistant. Omit original conversations,
  raw errors, identifying information and credentials.

```sh
tool=/trusted/mel/scripts/review-mimo-lora-feedback.mjs
node "$tool" prepare --queue queue.json --draft draft.json --proof proof.bin --out request.json
```

The unsigned canonical request binds owner, incident evidence, proof bytes,
synthetic text and, for a successful MAX3 correction, the observed commit.
The reviewer checks the private original and proof, verifies that the
correction works, and reviews the exact request, privacy, license and
scope before approving it. Refuse an incorrect request. The tool verifies
byte bindings and signatures. It cannot establish the truth of a claim or
the independence of the reviewer.

## Sign and verify

Prefer the independent signer's existing service. Sign the exact bytes of
`request.json` with ECDSA P-256 and SHA-256. Return the 64-byte IEEE P1363
signature (raw r || s) in `signature.bin`. The attach command needs no
private key.

```sh
node "$tool" attach --queue queue.json --proof proof.bin --request request.json \
  --signature signature.bin --out envelope.json
```

If the independent reviewer uses a software key instead, their approved
secret manager can pipe the existing PEM private key to the command below
on their own system. Replace `$approved_digest` with the exact request digest
the reviewer independently approved. Do not copy the private key into
command arguments, environment variables, a transcript or a shared file.

```sh
node "$tool" sign --queue queue.json --proof proof.bin --request request.json \
  --approve-private-draft "$approved_digest" --out envelope.json
```

Check the finished envelope against the current owner queue and proof.

```sh
node "$tool" verify --queue queue.json --proof proof.bin --envelope envelope.json
```

Only `envelope.json` goes to the authenticated owner endpoint
`POST /api/learning/lora/mimo/review`. Verify HTTP 201 and
`MIMO_REVIEW_STAGED_PRIVATE_CORPUS`, then confirm the exact synthetic lesson
through the authenticated reviewed export. A signed lesson never authorizes
training, an upload, a payment or activation. Daily preparation, corpus
approval and the separate private Kaggle gates remain in force.
