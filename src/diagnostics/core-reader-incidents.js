// Fixed first inspections. Neither exception strings nor user-provided paths
// may enter the repair scope. A transport failure can direct an investigation
// without making it a priority incident.
const source = ['src/capabilities/github-code-capabilities.js','tests/code-access-recovery.test.mjs'];
const platform = ['src/capabilities/platform-read-capabilities.js','tests/gen2/platform-read-capabilities.test.mjs'];
const work = ['src/work/work-dag.js','src/work/d1-work-dag-store.js','tests/work-capabilities-truth.test.mjs'];
const sourceCheck = 'Comparer les octets à la révision exacte. Tester une réponse incomplète et une lecture ciblée.';
const repoCheck = 'Contrôler le dépôt et la révision reçus. Reproduire une réponse GitHub invalide en isolation.';
const workCheck = 'Isoler le point de reprise. Vérifier la sérialisation sur une copie et exiger une sauvegarde intacte. Ne pas réécrire le reçu ni rejouer le travail.';

const readers = new Map([
  ['code.read', ['CODE_READ','Code · lecture',source,sourceCheck]],
  ['code.search', ['CODE_SEARCH','Code · recherche',source,'Contrôler les fichiers parcourus, les lectures en échec et la portée de la recherche.']],
  ['github.repository.read', ['GITHUB_REPOSITORY','GitHub · dépôt',platform,repoCheck]],
  ['github.actions.runs.read', ['GITHUB_ACTIONS','GitHub · exécutions',platform,repoCheck]],
]);
const defects = new Map([
  ['WORK_DAG_INTEGRITY_MISMATCH', [['work.status','work.artifacts'], 'WORK_INTEGRITY','Work · intégrité du point de reprise',work,workCheck]],
  ['CODE_CONTENT_UNVERIFIED', [['code.read'], 'CODE_CONTENT','Code · contenu non vérifié',source,sourceCheck]],
  ['GITHUB_REPOSITORY_READ_INVALID_RESPONSE', [['github.repository.read'], 'GITHUB_REPOSITORY_RESPONSE','GitHub · dépôt incohérent',platform,repoCheck]],
  ['GITHUB_ACTIONS_READ_INVALID_RESPONSE', [['github.actions.runs.read'], 'GITHUB_ACTIONS_RESPONSE','GitHub · exécutions incohérentes',platform,repoCheck]],
]);
const toolCode = key => 'TOOL_'+key+'_FAILED';
const repairs = new Map();
for (const [key,title,paths,action] of readers.values())
  repairs.set(toolCode(key), {title,paths,action});
for (const [reason,[,key,title,paths,action]] of defects)
  repairs.set(toolCode(key), {title,paths,action,reason});

export function readerIncident(name, reason) {
  const match = defects.get(reason);
  if (match?.[0].includes(name)) return toolCode(match[1]);
  return readers.has(name) ? toolCode(readers.get(name)[0]) : null;
}

export const readerLabels = [...repairs].map(([code,entry]) => [code,entry.title]);
export const readerAdvice = code => repairs.get(code)?.action;
export const readerPaths = code => repairs.has(code) ? [...repairs.get(code).paths] : null;

// Select only closed categories from the terminal journal. Raw error bodies
// never leave D1, even when the exception message looks like a path.
export const readerErrorSql = "CASE WHEN json_valid(details_json) THEN CASE json_extract(details_json,'$.error_code') " +
  [...defects.keys()].map(reason => "WHEN '"+reason+"' THEN '"+reason+"'").join(' ') + ' END END AS reader_error';

// Save a closed reason, not the exception text or a localized explanation.
export function readerEvidence(code) {
  const reason = repairs.get(code)?.reason;
  return reason ? {reader_defect:reason} : {};
}

// Called only after the ledger fingerprint, generation, goal and canonical job
// identity have been checked. A generic outage cannot displace the roadmap.
export function isPriorityReaderRepair(code, request, context) {
  const rule = repairs.get(code);
  if (!rule?.reason || request?.evidence?.reader_defect !== rule.reason) return false;
  const paths = JSON.stringify(rule.paths);
  return paths === JSON.stringify(request.inspectionPaths) && paths === JSON.stringify(context?.inspection_paths);
}
