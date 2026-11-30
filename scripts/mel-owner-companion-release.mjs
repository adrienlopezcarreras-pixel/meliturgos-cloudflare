import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { createOwnerReleaseService, createLocalReleaseJournal, expectedOwnerRunName } from '../src/evolution/companion-owner-release-plan.mjs';
import { createGhOwnerReleaseAdapters } from '../src/evolution/companion-owner-release-gh.mjs';

const journalDirectory = join(homedir(), '.mel', 'owner-release-journal');

function runGh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
}

function createService() {
  const adapters = createGhOwnerReleaseAdapters({ runGh });
  const store = createLocalReleaseJournal(journalDirectory);
  return { service: createOwnerReleaseService({ store, ...adapters }), adapters };
}

function readPlan(path) {
  const plan = JSON.parse(readFileSync(path, 'utf8'));
  if (!plan || typeof plan.id !== 'string' || typeof plan.fingerprint !== 'string') {
    throw new Error('RELEASE_PLAN_FILE_INVALID');
  }
  return plan;
}

async function askForOwnerConfirmation(plan, decision) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('La validation propriétaire exige un terminal interactif.');
  }
  const fingerprint = plan.fingerprint.slice(0, 12);
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await terminal.question(
      `${decision === 'revoke' ? 'Pour révoquer ce plan' : decision === 'preflight' ? 'Pour vérifier ce plan sans déclencher de workflow' : 'Pour autoriser la soumission de ce déploiement Production'}, saisissez ${fingerprint} : `
    );
    if (answer !== fingerprint) throw new Error('RELEASE_OWNER_CONFIRMATION_MISMATCH');
    return answer;
  } finally {
    terminal.close();
  }
}

async function main([command, path, branch, sha, ...extra]) {
  if (!['prepare', 'approve', 'revoke', 'status', 'reconcile', 'preflight'].includes(command) || !path || extra.length) {
    throw new Error('Usage : prepare <fichier-plan> <branche release/*> <SHA> | preflight <fichier-plan> | approve <fichier-plan> | revoke <fichier-plan> | status <fichier-plan> | reconcile <fichier-plan>');
  }

  const { service, adapters } = createService();
  if (command === 'prepare') {
    if (!branch || !sha || existsSync(path)) throw new Error('RELEASE_PLAN_PATH_OR_CANDIDATE_INVALID');
    const row = await service.prepare(branch, sha);
    writeFileSync(path, JSON.stringify(row.plan, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify({ state: row.state, plan: row.plan }, null, 2));
    console.log('Plan préparé et journalisé localement. Aucun workflow n’a été déclenché.');
    return;
  }

  if (branch || sha) throw new Error('RELEASE_PLAN_ARGUMENTS_UNEXPECTED');
  const plan = readPlan(path);
  const current = await service.status(plan.id);
  if (current.plan.fingerprint !== plan.fingerprint) throw new Error('RELEASE_PLAN_FILE_DOES_NOT_MATCH_JOURNAL');

  if (command === 'status') {
    console.log(JSON.stringify(current, null, 2));
    return;
  }
  if (command === 'preflight') {
    if (current.state !== 'prepared') throw new Error('RELEASE_PLAN_PREFLIGHT_REQUIRES_PREPARED');
    const assertion = await askForOwnerConfirmation(plan, 'preflight');
    const ownerVerified = await adapters.authenticateOwner({ decision: 'preflight', assertion, plan });
    const pointerVerified = await adapters.verifyPointer(plan.branch, plan.sha);
    if (!ownerVerified || !pointerVerified) throw new Error('RELEASE_PLAN_PREFLIGHT_FAILED');
    console.log(JSON.stringify({
      state: current.state,
      owner_identity_verified: true,
      candidate_pointer_verified: true,
      branch: plan.branch,
      sha: plan.sha,
      plan_id: plan.id,
      expected_run_title: expectedOwnerRunName(plan),
      production_dispatch: 'NOT_SENT'
    }, null, 2));
    console.log('Préflight terminé. Aucun état modifié et aucun workflow déclenché.');
    return;
  }
  if (command === 'reconcile') {
    const row = await service.reconcile(plan.id);
    console.log(JSON.stringify(row, null, 2));
    if (row.state === 'submission_uncertain') {
      console.log('Aucune correspondance exacte confirmée. Ne relancez pas la soumission ; réconciliez à nouveau après propagation GitHub Actions.');
    }
    return;
  }

  if (command === 'approve' && !['prepared', 'approved'].includes(current.state)) {
    throw new Error('RELEASE_PLAN_NOT_APPROVABLE:' + current.state);
  }
  if (command === 'revoke' && !['prepared', 'approved'].includes(current.state)) {
    throw new Error('RELEASE_PLAN_NOT_REVOCABLE:' + current.state);
  }

  const assertion = await askForOwnerConfirmation(plan, command);
  if (command === 'revoke') {
    const row = await service.revoke(plan.id, plan.fingerprint, assertion);
    console.log(JSON.stringify(row, null, 2));
    console.log('Plan révoqué dans le journal durable local. Aucun workflow n’a été déclenché.');
    return;
  }

  let row = current;
  if (row.state === 'prepared') {
    row = await service.approve(plan.id, plan.fingerprint, assertion);
  } else if (row.state !== 'approved') {
    throw new Error('RELEASE_PLAN_NOT_APPROVABLE:' + row.state);
  }
  row = await service.submit(plan.id, plan.fingerprint, assertion);
  console.log(JSON.stringify(row, null, 2));
  if (row.state === 'submitted') {
    console.log('Workflow retrouvé et lié au plan par ses métadonnées exactes. La réussite de la release reste à vérifier dans GitHub Actions.');
  } else {
    console.log('Soumission incertaine ou en attente de propagation. Ne relancez pas approve ; utilisez reconcile <fichier-plan>.');
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.code || error.message);
  process.exitCode = 1;
});
