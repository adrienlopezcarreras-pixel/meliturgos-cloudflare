// Read-only owner release review. No dispatch, approval or mutation.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

export const REPOSITORY = "https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare";
export const RELEASE_BRANCH = "release/mel-hardware-v0.1.0";
const MAIN = "refs/heads/main";
const RELEASE = "refs/heads/" + RELEASE_BRANCH;

export function reviewReleaseRefs(stdout, observedAt = new Date().toISOString()) {
  const refs = new Map();
  for (const line of stdout.trim().split(/\r?\n/)) {
    const match = /^([a-f0-9]{40})\t(refs\/heads\/[^\s]+)$/.exec(line);
    if (!match || ![MAIN, RELEASE].includes(match[2]) || refs.has(match[2])) {
      throw new Error("RELEASE_REFS_INVALID");
    }
    refs.set(match[2], match[1]);
  }
  const main = refs.get(MAIN);
  const release = refs.get(RELEASE);
  if (!main || !release || /^0+$/.test(main) || /^0+$/.test(release)) {
    throw new Error("RELEASE_REFS_MISSING");
  }
  return Object.freeze({
    repository: REPOSITORY,
    branch: RELEASE_BRANCH,
    main_sha: main,
    release_sha: release,
    observed_at: observedAt,
    status: main === release ? "MATCHED_AT_OBSERVATION" : "MISMATCH",
    approval: "NOT_REQUESTED",
    execution: "NOT_PERFORMED",
    owner_review_url: REPOSITORY + "/actions/workflows/deploy-cloudflare-release.yml"
  });
}

export function readReleaseReview() {
  const stdout = execFileSync("git", [
    "ls-remote", "--exit-code", REPOSITORY + ".git", MAIN, RELEASE
  ], { encoding: "utf8", timeout: 15000, maxBuffer: 16384,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  return reviewReleaseRefs(stdout);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const review = readReleaseReview();
    console.log(JSON.stringify(review, null, 2));
    if (review.status !== "MATCHED_AT_OBSERVATION") process.exitCode = 1;
  } catch {
    console.error("RELEASE_REVIEW_UNAVAILABLE: no approval or execution performed.");
    process.exitCode = 1;
  }
}
