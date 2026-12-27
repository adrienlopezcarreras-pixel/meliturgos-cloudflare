import { readdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { availableParallelism, tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { mkdtempSync, openSync, closeSync, writeSync, createReadStream, readFileSync, rmSync } from "node:fs";
import { once } from "node:events";
import { testFileDeadlineMs } from "./test-file-deadline.mjs";

// Opt-in, hosted Linux only. Each reviewed fixture has process-private mock
// state and in-memory DBs. A source change drops that file back to serial.
// The rest of the suite never overlaps this small cohort.
const reviewedParallelPairs = [
  [["tests/computer-agent.test.mjs","598aafe0ba1ed3fe50cc7e95c13edbc062d6b9ba"],["tests/chat-global-deadline.test.mjs","8db7de38b1d5baea9f19aeb3ad400182628f4c22"]],
  [["tests/gen2/companion-sovereignty-timeout-cancel.test.mjs","ed3e299f7b26136131eb3f38a42f8b2a5daa91d3"],["tests/chat-stream.test.mjs","4536bb0168e0d6c3fead1504537f19b18337214d"]]
];
function verifiedParallelPairs(files) {
  if(process.env.MEL_CI_TEST_PARALLEL !== "2" || process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_OS !== "Linux" || process.platform !== "linux" || availableParallelism() < 2) return [];
  const existing = new Map(files.map(file=>[file.split(path.sep).join("/"),file]));
  function verify([name,expected]) {
    const file=existing.get(name);
    if(!file) return false;
    try {
      const bytes=readFileSync(file);
      return createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex") === expected;
    } catch { return false; }
  }
  return reviewedParallelPairs.filter(pair=>pair.length===2&&pair.every(verify)).map(pair=>pair.map(([name])=>existing.get(name)));
}

async function collectTests(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const found = [];
  for (const entry of entries) {
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...await collectTests(absolute));
    } else if (entry.isFile() && entry.name.endsWith(".test.mjs")) {
      found.push(absolute);
    }
  }
  return found;
}

const files = (await collectTests("tests"))
  .sort((a, b) => a.localeCompare(b));

let failures = 0;
let passed = 0;

async function runFile(file, writeLog = null) {
  // Node 22+'s test runner can finish after all tests complete even when
  // a fixture leaves an event-loop handle open. The parent still enforces a
  // hard per-file deadline and treats every nonzero exit as a failure.
  const env = {
    ...process.env,
    NODE_OPTIONS: "--no-warnings",
    // The test suite uses mocked Workers AI bindings. This flag is consumed
    // only by Node test execution; production Worker environments cannot use
    // it to bypass the fail-closed zero-cost provenance requirement.
    MEL_TEST_VERIFIED_ZERO_COST_PROVIDERS: "1",
  };
  // An independent child must emit TAP, not the enclosing node:test runner's
  // private binary IPC protocol when invoked by a nested regression fixture.
  delete env.NODE_TEST_CONTEXT;
  delete env.MEL_CI_TEST_PARALLEL; // Nested fixture runners retain their original serial semantics.
  const cp = spawn(process.execPath, ["--test-force-exit", "--test-reporter=tap", file], {
    stdio: ["inherit", "pipe", "pipe"],
    env
  });
  // [GPT6] TAP summaries fit in a bounded tail; never retain the whole test log.
  let out = "";
  const TAP_TAIL_LIMIT = 64 * 1024;
  let completeTapSummary = false;
  // [GPT6] A deadline kill is failure even if a passing TAP summary was printed.
  let deadlineExceeded = false;
  // [GPT6] Only our own TAP leak cleanup may turn a signal termination into success.
  let summaryCleanupTriggered = false;
  let summaryCleanupTimer = null;
  let fileDeadlineTimer = null;
  let forceKillTimer = null;

  const inspectTapSummary = () => {
    const number = (pattern) => {
      const match = out.match(pattern);
      return match ? Number(match[1]) : null;
    };
    const tests = number(/^# tests (\d+)\s*$/m);
    const passed = number(/^# pass (\d+)\s*$/m);
    const failed = number(/^# fail (\d+)\s*$/m);
    // The reporter can stall after its core TAP counters when a test process
    // leaves an unrelated handle open. Early success is safe only when every
    // declared test passed and none failed. Skipped, todo, or cancelled tests
    // make passed < tests, so they cannot trigger this cleanup.
    if ([tests, passed, failed].some(value => value === null)) return;
    completeTapSummary = failed === 0 && passed === tests;
    if (completeTapSummary && summaryCleanupTimer === null) {
      // Some tests can finish every assertion but leave a Node handle open.
      // Once the complete passing TAP summary is present, bounded cleanup lets
      // the serial suite continue without turning an assertion failure green.
      summaryCleanupTimer = setTimeout(() => {
        if (cp.exitCode === null && cp.signalCode === null) {
          summaryCleanupTriggered = true;
          console.warn(`⚠ ${file}: complete passing TAP summary but child remained alive; terminating leaked handle`);
          cp.kill("SIGTERM");
          forceKillTimer = setTimeout(() => {
            if (cp.exitCode === null && cp.signalCode === null) cp.kill("SIGKILL");
          }, 3000);
          forceKillTimer.unref?.();
        }
      }, 1500);
      summaryCleanupTimer.unref?.();
    }
  };

  const cleanup = () => {
    if (summaryCleanupTimer !== null) clearTimeout(summaryCleanupTimer);
    if (fileDeadlineTimer !== null) clearTimeout(fileDeadlineTimer);
    if (forceKillTimer !== null) clearTimeout(forceKillTimer);
  };

  cp.stdout.on("data", (b) => {
    const chunk = b.toString();
    out = (out + chunk).slice(-TAP_TAIL_LIMIT);
    if (writeLog) writeLog(b); else process.stdout.write(b);
    inspectTapSummary();
  });
  cp.stderr.on("data", (b) => {
    const chunk = b.toString();
    out = (out + chunk).slice(-TAP_TAIL_LIMIT);
    if (writeLog) writeLog(b); else process.stderr.write(b);
    inspectTapSummary();
  });

  // A file that never produces a complete TAP summary must fail, not hang the
  // production release indefinitely. Only the two exact measured MAX2 regressions
  // receive separately bounded budgets; every other file gets 3 minutes.
  const deadlineMs = testFileDeadlineMs(file);
  fileDeadlineTimer = setTimeout(() => {
    if (cp.exitCode === null && cp.signalCode === null) {
      deadlineExceeded = true;
      console.error(`::error title=Test file timed out::${file} exceeded ${deadlineMs / 1000} seconds`);
      cp.kill("SIGTERM");
      forceKillTimer = setTimeout(() => {
        if (cp.exitCode === null && cp.signalCode === null) cp.kill("SIGKILL");
      }, 3000);
      forceKillTimer.unref?.();
    }
  }, deadlineMs);
  fileDeadlineTimer.unref?.();

  const closed = await new Promise((resolve, reject) => {
    cp.once("error", reject);
    cp.once("close", (code, signal) => resolve({ code, signal }));
  });
  cleanup();

  // A child killed only after a complete passing TAP summary is considered
  // assertion-successful; keep a warning in the logs for the handle leak.
  const rc = (!deadlineExceeded && closed.code === 0) ||
    (!deadlineExceeded && summaryCleanupTriggered && completeTapSummary && closed.code === null && ["SIGTERM", "SIGKILL"].includes(closed.signal))
      ? 0
      : (deadlineExceeded ? 1 : (closed.code ?? 1));
  return { file, rc, out, timed_out: deadlineExceeded || (!completeTapSummary && closed.code === null) };
}

// Callers that keep only the tail of a long log (the Bridge keeps 32 KB of
// ~1 MB) must still see which file and which subtest failed.
const failureRecap = [];
// Preserve per-file results and timeout semantics; ordinary runs remain serial.
// Read-only profiling for all completed files, including the opt-in cohort.
// semantics. Keep a bounded slowest-file inventory for the final recap.
const timingStart = performance.now();
const slowestFiles = [];
let measuredFileMs = 0;
const TIMING_TOP_LIMIT = 20;
function recordResult(file,result,durationMs) {
  const display = file.split(path.sep).join("/");
  measuredFileMs += durationMs;
  const timing = { file: display, duration_ms: durationMs, status: result.rc === 0 ? "passed" : "failed", timed_out: result.timed_out };
  slowestFiles.push(timing);
  slowestFiles.sort((a, b) => b.duration_ms - a.duration_ms || a.file.localeCompare(b.file));
  if (slowestFiles.length > TIMING_TOP_LIMIT) slowestFiles.pop();
  // One bounded, machine-readable observation per completed file.
  console.log("CI_TEST_FILE_TIMING " + JSON.stringify(timing));
  if (result.rc === 0) {
    console.log(`✓ ${display}`);
    passed++;
  } else {
    console.log(`✗ ${display} (rc=${result.rc})`);
    failures++;
    // Keep each failure's TAP diagnostic (error, expected, actual, location):
    // the recap is the tail an automated repair receives. 30/10: MAX repaired
    // FOUNDER-02 twice from the bare "not ok 23 - <name>" line, blind.
    const lines = String(result.out || "").split(/\r?\n/);
    const recap = [];
    for (let i = 0; i < lines.length && recap.length < 5; i++) {
      if (!/^\s*not ok \d+/.test(lines[i])) continue;
      const indent = lines[i].match(/^\s*/)[0].length;
      const detail = [];
      for (let j = i + 1; j < lines.length && detail.length < 24; j++) {
        if (/^\s*(not ok|ok) \d+/.test(lines[j]) && lines[j].match(/^\s*/)[0].length <= indent) break;
        if (/^\s*(---|\.\.\.|duration_ms|type:|failureType|code: 'ERR_TEST_FAILURE')/.test(lines[j])) continue;
        if (lines[j].trim()) detail.push(`      ${lines[j].trim()}`.slice(0, 240));
      }
      recap.push(`    ${lines[i].trim()}`, ...detail);
    }
    failureRecap.push(`✗ ${display} (rc=${result.rc})`, ...recap);
  }
}


async function runMeasured(file, writeLog = null) {
  const started=performance.now();
  const result=await runFile(file,writeLog);
  return {result,durationMs:Math.max(0,Math.round(performance.now()-started))};
}

async function runReviewedPair(pair) {
  const dir=mkdtempSync(path.join(tmpdir(),"mel-ci-test-pair-"));
  const limit=16*1024*1024;
  try {
    const logs=pair.map((_,i)=>path.join(dir,String(i)+".tap"));
    // Two subprocesses, never two shared TAP streams. Spool per-file output
    // and replay it intact before the existing timing / failure receipt.
    const settled=await Promise.allSettled(pair.map(async (file,i)=>{
      const fd=openSync(logs[i],"wx",0o600);
      let bytes=0,overflow=false;
      try {
        const measured=await runMeasured(file,chunk=>{
          if(bytes+chunk.length>limit){overflow=true;return;}
          if(!overflow){writeSync(fd,chunk);bytes+=chunk.length;}
        });
        if(overflow){
          measured.result.rc=1;
          measured.result.out+="\nPARALLEL_TAP_LOG_LIMIT_EXCEEDED";
        }
        return {...measured,overflow};
      } finally { closeSync(fd); }
    }));
    for(let i=0;i<pair.length;i++){
      const outcome=settled[i];
      if(outcome.status!=="fulfilled")throw outcome.reason;
      for await(const chunk of createReadStream(logs[i])){
        if(!process.stdout.write(chunk))await once(process.stdout,"drain");
      }
      if(outcome.value.overflow)console.error("PARALLEL_TAP_LOG_LIMIT_EXCEEDED: "+pair[i]);
      recordResult(pair[i],outcome.value.result,outcome.value.durationMs);
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
const pairs=verifiedParallelPairs(files);
const parallelFiles=new Set(pairs.flat());
if(pairs.length)console.log("CI_TEST_PARALLEL_COHORT "+JSON.stringify({workers:2,files:[...parallelFiles]}));
for(const pair of pairs)await runReviewedPair(pair);
for(const file of files){
  if(parallelFiles.has(file))continue;
  const measured=await runMeasured(file);
  recordResult(file,measured.result,measured.durationMs);
}

console.log("CI_TEST_TIMING_SUMMARY " + JSON.stringify({
  schema: 1, files: passed + failures, passed, failed: failures,
  elapsed_ms: Math.max(0, Math.round(performance.now() - timingStart)),
  measured_file_ms: measuredFileMs, parallel_files: parallelFiles.size, slowest: slowestFiles
}));
if (failureRecap.length) console.log(`\nFailed test files:\n${failureRecap.join("\n")}`);
console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
