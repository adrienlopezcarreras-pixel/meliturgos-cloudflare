// Only source-reviewed, deterministic one-line edit contracts are admitted.
// Roadmap text is not an executable patch or an authority to add a contract.
const target='src/diagnostics/domain-audit.js';
const testPath='tests/domain-audit.test.mjs';
const definitions=[
  {
    roadmapId:'MEL-AUDIT-03',
    before:'const week = events.filter(row => time(row?.created_at) >= now - WEEK_MS);',
    expected:'const week = events.filter(row => time(row?.created_at) >= now - WEEK_MS && time(row?.created_at) <= now);',
    instruction:'Corrige uniquement cette ligne de auditChat pour exclure les événements futurs.',
    regression:`const now=Date.parse('2026-10-24T10:00:00Z');
assert.deepEqual(auditChat([{id:'future',created_at:now+1,response_excerpt:'{"name":"d1.query","arguments":{}}'}],{now}),[]);`,
    regressionName:'max3-audit-regression',
    commitTitle:'fix(audit): exclude future chat events',
  },
  {
    roadmapId:'MEL-AUDIT-05',
    before:'const backup = time(lastBackupAt);',
    expected:'const backup = time(lastBackupAt) <= now ? time(lastBackupAt) : 0;',
    instruction:'Corrige uniquement cette déclaration de auditCore : une sauvegarde de date future est une preuve invalide, traite-la comme absente (0), sans modifier les sauvegardes passées.',
    regression:`const now=Date.parse('2026-10-24T10:00:00Z');
assert.equal(auditCore({lastBackupAt:now+1},{now})[0].code,'BACKUP_STALE');
assert.deepEqual(auditCore({lastBackupAt:now},{now}),[]);`,
    regressionName:'max3-audit-backup-regression',
    commitTitle:'fix(audit): reject future backup evidence',
  },
  {
    roadmapId:'MEL-AUDIT-07',
    path:'src/diagnostics/outcome-loop.js',
    testPath:'tests/outcome-loop.test.mjs',
    testName:'outcome-loop',
    contextSymbol:'validOutcomeFinding',
    before:'const blocked = new Set(escalated.map(row => row.code));',
    expected:'const blocked = new Set(escalated.map(row => row.code)); findings = Array.isArray(findings) ? findings.filter(validOutcomeFinding) : [];',
    instruction:'Dans findingsForRepair, conserve la déclaration blocked puis filtre findings avec validOutcomeFinding (tableau invalide = []). Aucun constat malformé ne peut créer une réparation ; ne modifie pas les règles de délai ou d’escalade.',
    regression:`assert.deepEqual(findingsForRepair([null,{}, {code:'__proto__'}, {code:'WATCH',detail:'ok'}]).map(row=>row.code),['WATCH']);
assert.deepEqual(findingsForRepair(null),[]);`,
    regressionName:'max3-audit-outcome-regression',
    commitTitle:'fix(audit): exclude malformed repair findings',
  },
];
const contracts=new Map(definitions.map(row=>[row.roadmapId,Object.freeze({
  path:target,testPath,contextSymbol:'time',...row,
  tests:Object.freeze([row.regressionName,row.testName||'domain-audit']),
})]));

export function auditEditContract(id) { return contracts.get(id) || null; }
export function auditContractForTask(task) {
  const c=auditEditContract(task?.roadmapId);
  return c && Array.isArray(task.files) && task.files.includes(c.path) &&
    task.files.includes(c.testPath) && Array.isArray(task.tests) && task.tests.includes(c.testPath) ? c : null;
}
export async function validAuditReplacement(contract,after) {
  if(!contract || typeof after!=='string' || after.length>500) return false;
  try {
    // Read-only routes can load contract metadata without Node dependencies;
    // a write proposal cannot be admitted without the actual parser.
    const {parse}=await import('acorn');
    const ast=source=>JSON.stringify(parse(source,{ecmaVersion:'latest',sourceType:'module'}),
      (key,value)=>['start','end','raw'].includes(key)?undefined:value);
    return ast(after)===ast(contract.expected);
  } catch { return false; }
}
export async function auditProposalMatches(contract,proposal) {
  return !!contract && proposal?.path===contract.path && proposal?.before===contract.before &&
    validAuditReplacement(contract,proposal.after);
}
