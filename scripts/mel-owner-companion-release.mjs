import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { assertOwnerLogin } from '../src/evolution/owner-release-cli-auth.mjs';

const repository = 'adrienlopezcarreras-pixel/meliturgos-cloudflare';
const workflow = 'deploy-cloudflare-release.yml';
const validityMs = 15 * 60_000;
const journalDirectory = join(homedir(), '.mel', 'owner-release-journal');

function gh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
}

function verifyOwnerIdentity() {
  // A TTY and a typed fingerprint prove an interactive confirmation, not who
  // is confirming it. Bind the decision to the repository owner's GitHub CLI
  // identity; never infer ownership from local machine access alone.
  const login = gh(['api', 'user', '--jq', '.login']);
  assertOwnerLogin(login);
}

function verifyPointer(branch, sha) {
  if (!/^release\/[a-zA-Z0-9][a-zA-Z0-9._/-]{0,119}$/.test(branch) || !/^[a-f0-9]{40}$/.test(sha)) {
    throw new Error('Une branche release/* et le SHA Git complet sont requis.');
  }
  const actual = gh(['api', `repos/${repository}/git/ref/heads/${branch}`, '--jq', '.object.sha']);
  if (actual !== sha) throw new Error('La branche de release ne pointe plus sur le SHA demandé.');
  const status = gh(['api', `repos/${repository}/compare/${sha}...main`, '--jq', '.status']);
  if (!['identical', 'ahead'].includes(status)) throw new Error('Le SHA de release doit appartenir à main.');
}

function digest(plan) {
  return createHash('sha256').update(JSON.stringify([plan.repository, plan.workflow, plan.branch, plan.sha, plan.mode, plan.expiresAt])).digest('hex');
}

function claimDecision(plan, command) {
  mkdirSync(journalDirectory, { recursive: true, mode: 0o700 });
  const file = join(journalDirectory, digest(plan) + '.jsonl');
  try {
    writeFileSync(file, JSON.stringify({
      at: new Date().toISOString(), state: command === 'approve' ? 'approved' : 'revoked', plan
    }) + '\n', { flag: 'wx', mode: 0o600, flush: true });
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('Ce plan a déjà fait l’objet d’une décision locale.');
    throw error;
  }
  return file;
}

async function main([command, path, branch, sha, ...extra]) {
  if (!path || extra.length || !['prepare', 'approve', 'revoke'].includes(command)) {
    throw new Error('Usage : prepare <fichier> <branche release/*> <SHA> | approve <fichier> | revoke <fichier>');
  }
  if (command === 'prepare') {
    verifyPointer(branch ?? '', sha ?? '');
    const plan = { repository, workflow, branch, sha, mode: 'companion_desktop', expiresAt: Date.now() + validityMs };
    writeFileSync(path, JSON.stringify(plan, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log('Plan enregistré pour validation locale par le propriétaire.');
    return;
  }
  verifyOwnerIdentity();
  if (branch || sha || !process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('La validation propriétaire exige un terminal interactif.');
  }
  const plan = JSON.parse(readFileSync(path, 'utf8'));
  if (plan.repository !== repository || plan.workflow !== workflow || plan.mode !== 'companion_desktop' ||
      !Number.isSafeInteger(plan.expiresAt) || plan.expiresAt <= Date.now() || plan.expiresAt > Date.now() + validityMs) {
    throw new Error('Plan invalide ou expiré.');
  }
  if (command === 'approve') verifyPointer(plan.branch, plan.sha);
  const fingerprint = digest(plan).slice(0, 12);
  console.log(JSON.stringify(plan, null, 2));
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  let answer;
  try {
    answer = await terminal.question(`${command === 'approve' ? 'Pour autoriser ce déploiement Production' : 'Pour révoquer ce plan'}, saisissez ${fingerprint} : `);
  } finally {
    terminal.close();
  }
  if (answer !== fingerprint || Date.now() >= plan.expiresAt) throw new Error('Validation absente ou expirée.');
  if (command === 'approve') verifyPointer(plan.branch, plan.sha);
  verifyOwnerIdentity(); // Re-check immediately before the decision is journaled.
  if (Date.now() >= plan.expiresAt) throw new Error('Validation expirée.');
  const journal = claimDecision(plan, command);
  if (command === 'revoke') {
    console.log('Plan révoqué avant soumission.');
    return;
  }
  try {
    gh(['workflow', 'run', workflow, '--repo', repository, '--ref', 'main',
      '-f', `release_branch=${plan.branch}`, '-f', `expected_sha=${plan.sha}`,
      '-f', 'approval=DEPLOY_APPROVED', '-f', 'companion_desktop_release=true']);
  } catch {
    appendFileSync(journal, JSON.stringify({ at: new Date().toISOString(), state: 'dispatch_unconfirmed' }) + '\n');
    throw new Error('Soumission incertaine. Vérifiez GitHub Actions avant de préparer un nouveau plan.');
  }
  appendFileSync(journal, JSON.stringify({ at: new Date().toISOString(), state: 'submitted' }) + '\n');
  console.log('Demande transmise à GitHub Actions. La publication reste à confirmer dans le workflow.');
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
