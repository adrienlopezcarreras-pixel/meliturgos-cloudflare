import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/review-owner-release.mjs", import.meta.url));
const sha = "a".repeat(40);
const other = "b".repeat(40);
const expectedArgs = ["ls-remote", "--exit-code",
  "https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare.git",
  "refs/heads/main", "refs/heads/release/mel-hardware-v0.1.0"];

// POSIX test double: no real GitHub contact or credentials are needed.
function runFixture(mode) {
  const dir = mkdtempSync(join(tmpdir(), "mel-release-review-"));
  try {
    const log = join(dir, "calls.jsonl");
    writeFileSync(join(dir, "git"), `#!/usr/bin/env node\n` + `
const fs = require("node:fs");
fs.appendFileSync(process.env.FIXTURE_LOG, JSON.stringify(process.argv.slice(2)) + "\\n");
if (process.env.GIT_TERMINAL_PROMPT !== "0") process.exit(9);
if (process.env.FIXTURE_MODE === "error") process.exit(2);
console.log("${sha}\\trefs/heads/main");
if (process.env.FIXTURE_MODE !== "missing") console.log((process.env.FIXTURE_MODE === "mismatch" ? "${other}" : "${sha}") + "\\trefs/heads/release/mel-hardware-v0.1.0");
`, { mode: 0o700 });
    const result = spawnSync(process.execPath, [script], { encoding: "utf8", timeout: 10000,
      env: { PATH: dir + ":" + process.env.PATH, FIXTURE_LOG: log, FIXTURE_MODE: mode } });
    assert.ifError(result.error);
    const calls = readFileSync(log, "utf8").trim().split("\n").map(JSON.parse);
    assert.deepEqual(calls, [expectedArgs]);
    return result;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const posix = { skip: process.platform === "win32" };
test("CLI matches refs without performing or requesting approval", posix, () => {
  const r = runFixture("match");
  assert.equal(r.status, 0);
  const report = JSON.parse(r.stdout);
  assert.equal(report.main_sha, sha);
  assert.equal(report.status, "MATCHED_AT_OBSERVATION");
  assert.equal(report.approval, "NOT_REQUESTED");
  assert.equal(report.execution, "NOT_PERFORMED");
});
test("CLI returns nonzero for divergence", posix, () => {
  const r = runFixture("mismatch");
  assert.equal(r.status, 1);
  const report = JSON.parse(r.stdout);
  assert.equal(report.status, "MISMATCH");
  assert.equal(report.release_sha, other);
  assert.equal(report.execution, "NOT_PERFORMED");
});
test("CLI fails closed on incomplete refs and Git errors", posix, () => {
  for (const mode of ["missing", "error"]) {
    const r = runFixture(mode);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /RELEASE_REVIEW_UNAVAILABLE/);
  }
});
