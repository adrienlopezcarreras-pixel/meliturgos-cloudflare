#!/usr/bin/env node
// Deletes remote branches whose content is already in main: either an ancestor
// of main or exactly the head of a merged PR (squash merges). Dry run unless
// APPLY=true. Protected prefixes and branches of open PRs are never touched.
const PROTECTED = ['main', 'master'];
const PROTECTED_PREFIXES = ['candidate/', 'release/', 'archive/', 'backup', 'baseline/', 'teacher-bridge/', 'hotfix/', 'production/', 'prod/', 'stable/', 'restore/', 'recovery/', 'snapshot/'];

export function deletableBranches({ branches, openHeads, mergedHeads, ancestorOfMain }) {
  const out = [];
  for (const { name, sha, protected: protectedBranch } of branches) {
    if (protectedBranch || PROTECTED.includes(name) || PROTECTED_PREFIXES.some(p => name.startsWith(p)) || openHeads.has(name)) continue;
    if (mergedHeads.get(name) === sha) out.push({ name, sha, why: 'merged-pr-head' });
    else if (ancestorOfMain(name, sha)) out.push({ name, sha, why: 'ancestor-of-main' });
  }
  return out;
}

// An integration-only merge is not a proof of inclusion in main.
export function protectedOpenRefs(prs, repo) {
  const refs = new Set();
  for (const p of prs) {
    for (const side of [p.head,p.base]) {
      if (side?.repo?.full_name === repo && typeof side.ref === 'string') refs.add(side.ref);
    }
  }
  return refs;
}
export function mainMergedHeads(prs, repo, ancestorOfMain) {
  const heads = new Map();
  for (const p of prs) {
    if (p.merged_at && p.base?.ref === 'main' && p.base?.repo?.full_name === repo &&
        p.head?.repo?.full_name === repo && /^[a-f0-9]{40}$/.test(p.merge_commit_sha || '') &&
        ancestorOfMain('merge-commit',p.merge_commit_sha)) {
      if (!heads.has(p.head.ref)) heads.set(p.head.ref,p.head.sha);
    }
  }
  return heads;
}

async function gh(path, { method = 'GET' } = {}) {
  const res = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/${path}`, {
    method,
    headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json' },
  });
  if (!res.ok && res.status !== 204) throw new Error(`${method} ${path.split('?')[0]} -> HTTP ${res.status}`);
  return res.status === 204 ? null : res.json();
}

// Never return a partial protection inventory when the API or page budget
// cannot establish completeness. The caller must abort planning/deletion.
export async function pages(path, { request = gh, maxPages = 100 } = {}) {
  const all = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const rows = await request(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    if (!Array.isArray(rows) || rows.length > 100) throw Error('Invalid branch cleanup pagination response');
    all.push(...rows);
    if (rows.length < 100) return all;
  }
  throw Error('Incomplete branch cleanup inventory: pagination limit reached');
}

// Check the planned SHA again at the actual deletion boundary. Git's explicit
// lease protects a branch which moves after the REST check, without rewriting it.
export async function applyTarget(target, { readBranch, readOpenHeads, deleteWithLease }) {
  const branch = await readBranch(target.name);
  if (!branch || branch.protected || branch.commit?.sha !== target.sha) return 'skipped';
  if ((await readOpenHeads(target.name)).has(target.name)) return 'skipped';
  await deleteWithLease(target.name, target.sha);
  return 'deleted';
}

async function main() {
  const { execFileSync } = await import('node:child_process');
  const apply = process.env.APPLY === 'true';
  const { readFileSync, writeFileSync } = await import('node:fs');
  const backupPath = 'branch-cleanup-backup.json';
  if (apply) {
    // Apply only an inventory that has already been uploaded by the workflow.
    const targets = JSON.parse(readFileSync(backupPath, 'utf8'));
    if (!Array.isArray(targets)) throw Error('missing cleanup inventory');
    let deleted = 0, failed = 0, skipped = 0;
    for (const t of targets) {
      try {
        if (!/^[a-f0-9]{40}$/.test(t.sha) || typeof t.name !== 'string' ||
            PROTECTED.includes(t.name) || PROTECTED_PREFIXES.some(p => t.name.startsWith(p))) throw Error('invalid or protected target');
        execFileSync('git', ['check-ref-format', 'refs/heads/'+t.name], {stdio:'ignore'});
        const result = await applyTarget(t, {
          readBranch: async name => {
            try { return await gh('branches/'+encodeURIComponent(name)); }
            catch(e) { if (e.message.endsWith('HTTP 404')) return null; throw e; }
          },
          readOpenHeads: async name => protectedOpenRefs([...(await pages('pulls?state=open&head='+encodeURIComponent(process.env.GITHUB_REPOSITORY.split('/')[0]+':'+name))),...(await pages('pulls?state=open&base='+encodeURIComponent(name)))],process.env.GITHUB_REPOSITORY),
          deleteWithLease: async (name, sha) => {
            const ref = 'refs/heads/'+name;
            execFileSync('git', ['push', '--force-with-lease='+ref+':'+sha, 'origin', ':'+ref], {stdio:'pipe'});
          }
        });
        if (result === 'deleted') deleted++; else skipped++;
      } catch (error) { failed++; console.log('FAILED '+t.name+': '+error.message); }
    }
    console.log(JSON.stringify({deleted,failed,skipped,planned:targets.length}));
    if (failed) process.exitCode = 1;
    return;
  }
  const branches = (await pages('branches')).map(b => ({ name: b.name, sha: b.commit.sha, protected: b.protected }));
  const openHeads = protectedOpenRefs(await pages('pulls?state=open'),process.env.GITHUB_REPOSITORY);
  const ancestorOfMain = (name, sha) => {
    try { execFileSync('git', ['merge-base', '--is-ancestor', sha, 'origin/main'], { stdio: 'ignore' }); return true; } catch { return false; }
  };
  const mergedHeads = mainMergedHeads(await pages('pulls?state=closed'),process.env.GITHUB_REPOSITORY,ancestorOfMain);
  const targets = deletableBranches({ branches, openHeads, mergedHeads, ancestorOfMain });
  console.log(JSON.stringify({ branches: branches.length, deletable: targets.length, apply }));
  // Persist the immutable name/SHA inventory before any deletion is allowed.
  writeFileSync(backupPath, JSON.stringify(targets, null, 2));
  console.log(JSON.stringify({deleted:0, failed:0, planned:targets.length}));
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.error(e.message); process.exitCode = 1; });
