import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const SHA = /^[a-f0-9]{40}$/;
const MAX_BLOB = 16 * 1024 * 1024;
const MAX_TOTAL = 128 * 1024 * 1024;
const decoder = new TextDecoder('utf-8', { fatal: true });
const fail = code => Object.assign(new Error(code), { code });

function gitBytes(repo, args, input, limit) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd: repo, shell: false, windowsHide: true,
      env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' }, stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks = []; let size = 0, overflow = false;
    const timer = setTimeout(() => { overflow = true; child.kill(); }, 30000);
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > limit) { overflow = true; child.kill(); }
      else chunks.push(chunk);
    });
    child.stderr.resume();
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.stdin.on('error', () => {});
    child.on('close', code => {
      clearTimeout(timer);
      if (overflow || code !== 0) reject(fail('CANDIDATE_GIT_READ_FAILED'));
      else resolve(Buffer.concat(chunks, size));
    });
    child.stdin.end(input);
  });
}

function validatePath(rel, seen) {
  const parts = rel.split('/');
  if (parts.some(p => !p || p === '.' || p === '..' || /[<>:"\\|?*\x00-\x1f]|[. ]$/u.test(p) ||
    /^(?:\.git|git~[0-9]+|con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(p)))
    throw fail('CANDIDATE_TREE_PATH_INVALID');
  for (let i = 1; i <= parts.length; i++) {
    const exact = parts.slice(0, i).join('/');
    const key = exact.normalize('NFC').toLowerCase();
    const prior = seen.get(key);
    if (prior !== undefined && prior !== exact) throw fail('CANDIDATE_TREE_PATH_COLLISION');
    seen.set(key, exact);
  }
}

// Destination must be a new private staging directory owned by the caller.
// Read committed blobs, never index/worktree bytes or checkout filters.
export async function materializeExactCandidate({ repo, sha, destination, exclude = () => false }) {
  if (!SHA.test(sha)) throw fail('CANDIDATE_TREE_SHA_INVALID');
  if ((await fs.readdir(destination)).length) throw fail('CANDIDATE_STAGE_NOT_EMPTY');
  const tree = await gitBytes(repo, ['ls-tree', '-r', '-l', '-z', '--full-tree', sha], '', 8 * 1024 * 1024);
  const rows = decoder.decode(tree).split('\0');
  if (rows.pop() !== '' || rows.length > 10000) throw fail('CANDIDATE_TREE_INVALID');
  const seen = new Map(), files = []; let total = 0;
  for (const row of rows) {
    const split = row.indexOf('\t');
    const match = /^(100644|100755) blob ([a-f0-9]{40}) +([0-9]+)$/.exec(row.slice(0, split));
    if (split < 0 || !match) throw fail('CANDIDATE_TREE_ENTRY_UNSUPPORTED');
    const rel = row.slice(split + 1);
    validatePath(rel, seen);
    if (exclude(rel)) continue;
    const size = Number(match[3]); total += size;
    if (!Number.isSafeInteger(size) || size > MAX_BLOB || total > MAX_TOTAL) throw fail('CANDIDATE_TREE_SIZE_LIMIT');
    files.push({ rel, oid: match[2], mode: match[1], size });
  }
  for (let i = 0; i < files.length;) {
    const batch = []; let bytes = 0;
    do { const f = files[i++]; batch.push(f); bytes += f.size; }
    while (i < files.length && batch.length < 128 && bytes + files[i].size <= 4 * 1024 * 1024);
    const data = await gitBytes(repo, ['cat-file', '--batch'], batch.map(f => f.oid).join('\n') + '\n', bytes + batch.length * 128);
    let offset = 0;
    for (const f of batch) {
      const end = data.indexOf(10, offset);
      if (end < 0 || data.subarray(offset, end).toString('ascii') !== (f.oid + ' blob ' + f.size)) throw fail('CANDIDATE_BLOB_HEADER_INVALID');
      const body = data.subarray(end + 1, end + 1 + f.size);
      offset = end + 1 + f.size;
      if (body.length !== f.size || data[offset++] !== 10 || createHash('sha1').update(('blob ' + f.size + '\0')).update(body).digest('hex') !== f.oid)
        throw fail('CANDIDATE_BLOB_DIGEST_INVALID');
      const target = path.join(destination, ...f.rel.split('/'));
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, body, { flag: 'wx', mode: f.mode === '100755' ? 0o755 : 0o644 });
    }
    if (offset !== data.length) throw fail('CANDIDATE_BLOB_TRAILING_DATA');
  }
  return { files: files.length, bytes: total, manifest: files };
}


// The staging directory already contains SHA-verified committed bytes. Do not
// re-run ignore rules, attributes, clean filters or executable-mode discovery.
export async function stageExactCandidateIndex(destination, manifest) {
  if (!Array.isArray(manifest) || !manifest.length || manifest.length > 10000)
    throw fail('CANDIDATE_BASELINE_MANIFEST_INVALID');
  const seen = new Map(), expected = new Map();
  for (const f of manifest) {
    if (!f || typeof f.rel !== 'string' || !SHA.test(f.oid) || !['100644','100755'].includes(f.mode) || expected.has(f.rel))
      throw fail('CANDIDATE_BASELINE_MANIFEST_INVALID');
    validatePath(f.rel, seen);
    expected.set(f.rel, f.mode + ' ' + f.oid);
  }
  const output = await gitBytes(destination, ['hash-object','-w','--no-filters','--stdin-paths'], manifest.map(f => f.rel).join('\n') + '\n', manifest.length * 64);
  const hashes = output.toString('ascii').trim().split('\n').map(s=>s.trim());
  if (hashes.length !== manifest.length || hashes.some((oid,i)=>oid !== manifest[i].oid))
    throw fail('CANDIDATE_BASELINE_BLOB_MISMATCH');
  await gitBytes(destination, ['update-index','-z','--index-info'], manifest.map(f=>f.mode+' '+f.oid+'\t'+f.rel+'\0').join(''), 1024);
  const index = await gitBytes(destination, ['ls-files','--stage','-z'], '', 8 * 1024 * 1024);
  const rows = decoder.decode(index).split('\0');
  if (rows.pop() !== '' || rows.length !== expected.size) throw fail('CANDIDATE_BASELINE_INDEX_MISMATCH');
  for (const row of rows) {
    const split = row.indexOf('\t');
    const rel = row.slice(split + 1), value = expected.get(rel);
    if (split < 0 || !value || row.slice(0, split) !== value + ' 0')
      throw fail('CANDIDATE_BASELINE_INDEX_MISMATCH');
    expected.delete(rel);
  }
  if (expected.size) throw fail('CANDIDATE_BASELINE_INDEX_MISMATCH');
}
