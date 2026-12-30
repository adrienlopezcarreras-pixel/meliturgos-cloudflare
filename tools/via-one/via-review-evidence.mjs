// Fixed, read-only evidence snapshot. No executable, trusted identity or Windows policy is imported.
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync } from 'node:fs';
import { join, parse, resolve, sep } from 'node:path';
import { inflateRawSync } from 'node:zlib';

const INDEX = '4b9a0c8f2e685b846e449bf71cafedbd5965dbb99e13555c9ac89e86ab37b144';
const MANIFEST = '3a94c3ca00499bece9e945bcdcd40a1f1dcaafe7cdb1df861b9473963c7c06a7';
const HOST = 'aacc894aab48f321bc071c8f7681b908aac268a39466d50dad6b45ebea981c79';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const json = bytes => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));

function check(ok) {
  if (!ok) throw new Error('VIA_EVIDENCE_INVALID');
}

// Walk only the pinned names. Reject unexpected siblings, symlinks, non-regular
// files and multiply-linked files. Use an isolated, non-writable extraction.
function protectedReader(directory) {
  check(typeof directory === 'string' && directory.length > 0 && !/^[/\\]{2}/.test(directory));
  check(!directory.split(/[/\\]/).includes('..') && !/[\x00-\x1f]/.test(directory));
  const root = resolve(directory);
  const volume = parse(root).root;
  check(root !== volume && !/^[/\\]{2}/.test(root));
  if (process.platform === 'win32') {
    check(/^[A-Za-z]:[\\/]/.test(root) && !root.slice(2).includes(':'));
    check(!directory.split(/[/\\]/).some(s => s !== '.' && /[. ]$/.test(s)));
  }
  function checkPath(dir) {
    let path = volume;
    for (const part of dir.slice(volume.length).split(sep)) {
      path = join(path, part);
      check(lstatSync(path).isDirectory());
    }
  }
  function read(name, hash, limit = 70000) {
    const path = join(root, name);
    checkPath(parse(path).dir);
    const before = lstatSync(path, { bigint: true });
    check(before.isFile() && before.nlink === 1n && before.size > 0n && before.size <= BigInt(limit));
    function unchanged(stat) {
      check(stat.isFile() && stat.nlink === 1n && stat.dev === before.dev && stat.ino === before.ino &&
        stat.size === before.size && stat.ctimeNs === before.ctimeNs && stat.mtimeNs === before.mtimeNs);
    }
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      unchanged(fstatSync(fd, { bigint: true }));
      const bytes = Buffer.alloc(Number(before.size));
      check(readSync(fd, bytes, 0, bytes.length, 0) === bytes.length && digest(bytes) === hash);
      unchanged(fstatSync(fd, { bigint: true }));
      checkPath(parse(path).dir);
      unchanged(lstatSync(path, { bigint: true }));
      return bytes;
    } finally { closeSync(fd); }
  }
  return { root, read, checkPath };
}

function snapshot(directory) {
  const { root, read, checkPath } = protectedReader(directory);
  const lines = read('SHA256SUMS', INDEX).toString('utf8').trimEnd().split('\n');
  const files = new Map();
  const directories = new Map([['', new Set(['SHA256SUMS'])]]);
  for (const line of lines) {
    const [hash, name] = line.split('  ');
    check(/^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)*$/i.test(name) && !files.has(name));
    let dir = '';
    for (const part of name.split('/')) {
      if (!directories.has(dir)) directories.set(dir, new Set());
      directories.get(dir).add(part);
      dir = dir ? dir + '/' + part : part;
    }
    files.set(name, read(name, hash));
  }
  check(files.size === 52);
  for (const [dir, expected] of directories) {
    const path = join(root, dir);
    checkPath(path);
    const names = readdirSync(path);
    check(names.length === expected.size && names.every(name => expected.has(name)));
  }
  return files;
}

// Only called on exact, hash-verified ZIPs of this dossier. No paths from a
// ZIP are opened on disk. Deflated members are read in memory with a hard cap.
function member(zip, name) {
  const end = zip.length - 22;
  check(zip.readUInt32LE(end) === 0x06054b50 && zip.readUInt16LE(end + 20) === 0);
  let cursor = zip.readUInt32LE(end + 16);
  let found;
  for (let n = zip.readUInt16LE(end + 10); n > 0; --n) {
    check(zip.readUInt32LE(cursor) === 0x02014b50);
    const len = zip.readUInt16LE(cursor + 28);
    if (zip.toString('utf8', cursor + 46, cursor + 46 + len) === name) {
      const offset = zip.readUInt32LE(cursor + 42);
      check(!found && zip.readUInt16LE(cursor + 10) === 8 && zip.readUInt32LE(offset) === 0x04034b50);
      check(zip.readUInt16LE(offset + 26) === len && zip.toString('utf8', offset + 30, offset + 30 + len) === name);
      const start = offset + 30 + len + zip.readUInt16LE(offset + 28);
      found = inflateRawSync(zip.subarray(start, start + zip.readUInt32LE(cursor + 20)), { maxOutputLength: 1200000 });
      check(found.length === zip.readUInt32LE(cursor + 24));
    }
    cursor += 46 + len + zip.readUInt16LE(cursor + 30) + zip.readUInt16LE(cursor + 32);
  }
  check(found && cursor === end);
  return found;
}

function checkEvents(zip, summary, names) {
  // The XML is a pinned one-event-per-line export. This checks event pairs
  // against the summary, not Windows provenance or a native EVTX decode.
  check(digest(member(zip, 'Defender-Operational.evtx')) === (summary.evtx_sha256 ?? summary.evtx));
  const lines = member(zip, 'Defender-Operational.xml').toString('utf8').split(/\r?\n/);
  const events = lines.filter(line => line.includes('<Event xmlns='));
  check(events.length === summary.records && summary.scans.length === names.length);
  for (const [i, scan] of summary.scans.entries()) {
    const [start, end] = scan.records;
    check(end === start + 1);
    for (const id of scan.records) {
      const matches = events.filter(line => line.includes('<EventRecordID>' + id + '</EventRecordID>'));
      const line = matches[0];
      check(matches.length === 1 && line.includes(id === start ? '<EventID>1000</EventID>' : '<EventID>1001</EventID>'));
      check(line.includes("<Data Name='Scan ID'>{" + scan.guid.toUpperCase() + '}</Data>'));
      if (id === start) {
        const path = line.match(/<Data Name='Scan Resources'>([^<]+)<\/Data>/)?.[1];
        check(path?.endsWith('\\' + names[i]));
      }
    }
  }
}

function inspectDefender(files, m) {
  const a = json(files.get('02-defender/events.json'));
  const b = json(files.get('02-defender/secondary.json'));
  const first = files.get('02-defender/52820016418.zip');
  const second = files.get('02-defender/52821073715.zip');
  check(a.artifact_sha256 === digest(first) && b.digest === digest(second));
  check(a.run === String(m.run_id) && a.commit === m.source_sha && b.source === m.run_id);
  check(a.exe_sha256 === HOST && a.archive_sha256 === m.archive_sha256 && a.signatures === b.definitions);
  check(digest(member(first, 'input-proof.json')) === m.input_proof_sha256);
  const receipt = json(member(first, 'review-receipt.json'));
  check(receipt.candidate_sha256 === HOST && receipt.engine_sha256 === m.signed_engine_sha256);
  const report = json(member(second, 'report.json'));
  check(json(member(first, 'defender.json')).result === 'CLEAN' && report.status === 'SCAN_OK');
  check(report.run === '52821073715' && report.run === b.run && report.scans.length === 2);
  for (const item of [a, b, receipt, report]) check(item.security_approved === false && item.release_approved === false);
  for (const [i, hash] of [m.archive_sha256, HOST].entries()) {
    check(report.scans[i].sha256 === hash && b.scans[i].sha256 === hash && report.scans[i].guid === b.scans[i].guid);
  }
  for (const phase of ['before', 'after']) {
    const state = json(member(first, phase + '.json'));
    check(state.exe_sha256 === HOST && state.archive_sha256 === m.archive_sha256 && state.threats === 0);
    check(json(member(second, 'threats-' + phase + '.json')).length === 0);
  }
  const names = ['unsigned-review.zip', m.files[0].name];
  checkEvents(first, a, ['stage', ...names]);
  checkEvents(second, b, names);
  for (const phase of ['before', 'state-1', 'state-2', 'after']) {
    const state = json(member(second, phase + '.json'));
    const p = state.preferences;
    check(state.realtime === true && state.antivirus === true && state.signatures === b.definitions);
    check(p.DisableArchiveScanning === false && p.DisableScriptScanning === true &&
      p.DisableBehaviorMonitoring === true && p.DisableIOAVProtection === true);
  }
  return {
    defender_runs: [a.run, b.run], defender_scans: a.scans.length + b.scans.length,
    definitions: b.definitions, detections_reported: 0, vm2_script_scanning_disabled: true,
    vm2_behavior_monitoring_disabled: true, vm2_ioav_disabled: true,
  };
}

function inspectServer(files) {
  const commits = ['12abc79c1ad4d9ed1b7d778e454608965d7c8fc0', 'ec2306111599f28a14b69779385154e8c58b116c'];
  let logs = 0;
  for (const number of [1, 2, 3]) {
    const prefix = '04-serveur/run' + number + '/';
    const { runs, common, commits: actual } = json(files.get(prefix + 'summary.json'));
    check(actual.length === 2 && commits.every((c, i) => actual[i] === c) && common.length === 76);
    for (const [suite, stats] of Object.entries(runs)) {
      const tap = files.get(prefix + suite + '.tap');
      check(digest(tap) === stats.log_sha256);
      const result = tap.toString('utf8').match(/^# pass (\d+)\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0$/m);
      check(result && Number(result[1]) === stats.passed);
      logs++;
    }
    const sum = group => ['core', 'hb', 'rate'].reduce((n, k) => n + runs[group + k].passed, 0);
    check(sum('a-') === 76 && sum('b-identical-') === 76 && sum('b-native-') + runs['b-new'].passed === 133);
  }
  check(logs === 33);
  return { server_commits: commits, server_runs: 3, tap_logs: logs, common_tests_per_commit: 76, candidate_server_tests: 133 };
}

// Optional direct byte comparison against the exact stage manifest. No PE
// loader, assembly reflection or execution. This is not a new CLR parser.
function inspectHost(path, host, resources) {
  check(typeof path === 'string' && !/[\\/]$/.test(path) && parse(path).base === host.name);
  const { read } = protectedReader(parse(path).dir || '.');
  const bytes = read(host.name, host.sha256, host.bytes);
  check(bytes.length === host.bytes);
  let last = 0;
  for (const resource of resources) {
    const { offset, bytes: length, sha256 } = resource;
    check(Number.isSafeInteger(offset) && Number.isSafeInteger(length) && length > 0);
    check(offset - 4 >= last && offset + length <= bytes.length);
    check(bytes.readUInt32LE(offset - 4) === length);
    check(digest(bytes.subarray(offset, offset + length)) === sha256);
    last = offset + length;
  }
}

export function inspectEvidence(directory, hostPath) {
  try {
    const files = snapshot(directory);
    const raw = files.get('01-identite/manifeste-4431.json');
    check(digest(raw) === MANIFEST);
    const m = json(raw);
    const host = m.files[0];
    check(m.operation === 'VIA_HOST_ONLY' && m.files.length === 1 && host.sha256 === HOST && host.bytes === 17150464);
    check(m.resources.length === 33 && new Set(m.resources.map(r => r.resource)).size === 33);
    check(m.resources.find(r => r.resource === 'via.MEL-Computer-Companion.ps1')?.sha256 === m.signed_engine_sha256);
    if (hostPath !== undefined) inspectHost(hostPath, host, m.resources);
    const offline = json(files.get('01-identite/certificat-moteur-verification-hors-ligne.json'));
    check(offline.host_sha256 === HOST && offline.engine.signed_script_sha256 === m.signed_engine_sha256);
    check(offline.windows_trust_verified === false && offline.engine.certificate_der_sha256 === m.certificate_der_sha256);
    const publisher = json(member(files.get('03-windows/18270619513.zip'), 'publisher.json'));
    check(publisher.sha256 === HOST && publisher.engine_sha256 === m.signed_engine_sha256 && publisher.resources === 33);
    check(publisher.publisher_check === 'HOLD' && publisher.host.status === 'NotSigned' && publisher.engine.status === 'UnknownError');
    const mode = member(files.get('03-windows/tests-mode-4431.zip'), 'preuve-privee-18271824452.zip');
    const refusal = json(member(mode, 'refusal.json'));
    check(refusal.before === HOST && refusal.after === HOST && refusal.manifest === MANIFEST);
    check(refusal.expected_refusal === 'WINDOWS_SIGN_VIA_HOST_POLICY_REQUIRED' &&
      refusal.signature_created === false && refusal.approval_created === false);
    return {
      index_sha256: INDEX, files: files.size, manifest_sha256: MANIFEST, host_sha256: HOST,
      host_bytes_checked: hostPath !== undefined, resources_checked: hostPath === undefined ? 0 : m.resources.length,
      host_bytes: host.bytes, source_sha: m.source_sha, build_run: String(m.run_id),
      artifact_id: String(m.artifact_id), engine_sha256: m.signed_engine_sha256, resources: m.resources.length,
      ...inspectDefender(files, m), host_status: publisher.host.status, engine_status: publisher.engine.status,
      windows_trust_verified: offline.windows_trust_verified, policy_absence_refused: true, ...inspectServer(files),
    };
  } catch {
    // Prevent exception strings, absolute paths and raw evidence reaching the reviewer.
    throw new Error('VIA_EVIDENCE_INVALID');
  }
}
