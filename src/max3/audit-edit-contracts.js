// Only source-reviewed, deterministic one-line edit contracts are admitted.
// Roadmap text is not an executable patch or an authority to add a contract.
const target='src/diagnostics/domain-audit.js';
const testPath='tests/domain-audit.test.mjs';
const boundedAuditOutputFooter="\nRÉPONSE FINALE : écris uniquement le remplacement de la déclaration cible originale ci-dessus, sans recopier la définition de contexte ni le test. Aucune clôture Markdown, aucun commentaire, aucun caractère d’échappement littéral. Pour deux instructions, sépare-les uniquement par un point-virgule, jamais une virgule.\n";
// Keep the four physically successful prompt byte sequences unchanged.
// The remaining six need a separated target and a bounded, read-only context.
// This changes prompts only, never the canonical AST acceptance predicate.
const scopedTargetIds=new Set(['MEL-AUDIT-02','MEL-AUDIT-06','MEL-LIFE-01','MEL-MANIFEST-04','MEL-MANIFEST-05','MEL-MANIFEST-01']);
const scopedTargetFooter="\nRÉPONSE FINALE : retourne uniquement le remplacement de la LIGNE CIBLE, sans recopier la fonction, le contexte, les tests ni les titres. Pas de Markdown, commentaire, échappement littéral ni explication. Une seule ligne ; si deux instructions sont nécessaires, sépare-les par un point-virgule.\n";
const definitions=[
  {
    roadmapId:'MEL-AUDIT-03',
    before:'const week = events.filter(row => time(row?.created_at) >= now - WEEK_MS);',
    expected:'const week = events.filter(row => time(row?.created_at) >= now - WEEK_MS && time(row?.created_at) <= now);',
    instruction:'Corrige uniquement cette ligne de auditChat : conserve impérativement le filtre actuel qui exclut les événements plus anciens que now - WEEK_MS, et ajoute avec && un second critère qui exclut les événements futurs. Les deux bornes sont inclusives. Ne supprime ni ne remplace la condition existante.',
    regression:`const now=Date.parse('2026-10-24T10:00:00Z');
assert.deepEqual(auditChat([{id:'future',created_at:now+1,response_excerpt:'{"name":"d1.query","arguments":{}}'}],{now}),[]);`,
    regressionName:'max3-audit-regression',
    commitTitle:'fix(audit): exclude future chat events',
  },
  {
    roadmapId:'MEL-AUDIT-05',
    before:'const backup = time(lastBackupAt);',
    expected:'const backup = time(lastBackupAt) <= now ? time(lastBackupAt) : 0;',
    instruction:"Dans auditCore, modifie uniquement le membre droit de la déclaration existante const backup. Utilise un opérateur ternaire : si time(lastBackupAt) <= now, conserve time(lastBackupAt), sinon 0. Utilise le now déjà disponible, ne déclare rien d'autre et ne retourne pas de tableau.",
    outputFooter:boundedAuditOutputFooter,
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
    instruction:"Dans findingsForRepair, conserve exactement la déclaration const blocked existante. Sur la même ligne, ajoute une seconde instruction qui réaffecte findings (variable existante, pas de const) avec un ternaire : Array.isArray(findings) ? findings.filter(validOutcomeFinding) : []. Ne renvoie ni la définition auxiliaire, ni la suite de la fonction.",
    outputFooter:boundedAuditOutputFooter,
    regression:`assert.deepEqual(findingsForRepair([null,{}, {code:'__proto__'}, {code:'WATCH',detail:'ok'}]).map(row=>row.code),['WATCH']);
assert.deepEqual(findingsForRepair(null),[]);`,
    regressionName:'max3-audit-outcome-regression',
    commitTitle:'fix(audit): exclude malformed repair findings',
  },
  {
    roadmapId:'MEL-AUDIT-04',
    path:'src/diagnostics/architecture-audit-store.js',
    testPath:'tests/architecture-audit.test.mjs',
    testPaths:['tests/architecture-audit.test.mjs','tests/ui-production-audit.test.mjs'],
    testNames:['architecture-audit','ui-production-audit'],
    contextSymbol:'KEY',
    before:"const existing = await db.prepare('SELECT source_sha FROM mel_architecture_audit WHERE id = ?').bind(KEY).first().catch(() => null);",
    expected:"const existing = await db.prepare('SELECT source_sha FROM mel_architecture_audit WHERE id = ?').bind(KEY).first();",
    instruction:"Dans storeArchitectureReport, supprime intégralement le suffixe .catch(() => null) de la déclaration existante. Termine la déclaration directement après .first() par un point-virgule. Ne remplace pas le catch et ne modifie rien d'autre ; toute exception doit se propager.",
    outputFooter:boundedAuditOutputFooter,
    regression:"await assert.rejects(storeArchitectureReport(dbWithFailedIdentityRead, changedReport, {sha, now}), /fixture identity read failed/); assert.deepEqual(await readArchitectureReport(db), original);",
    regressionName:'max3-audit-architecture-regression',
    commitTitle:'fix(audit): refuse unverified architecture report identity',
  },
  {
    roadmapId:'MEL-AUDIT-02',
    path:'src/diagnostics/development-audit.js',
    testPath:'tests/development-audit.test.mjs',
    testName:'development-audit',
    contextSymbol:'WEEK_MS',
    before:"if (!Number.isFinite(at)) throw Object.assign(new Error('DEVELOPMENT_AUDIT_TIME_INVALID'), { code: 'DEVELOPMENT_AUDIT_TIME_INVALID' });",
    expected:"if (!Number.isSafeInteger(now) || now <= 0) throw Object.assign(new Error('DEVELOPMENT_AUDIT_TIME_INVALID'), { code: 'DEVELOPMENT_AUDIT_TIME_INVALID' });",
    instruction:'Dans persistWeeklyDevelopmentAudit, corrige uniquement la garde de temps : teste exclusivement la variable originale now, et non at (sa conversion). now doit être un entier sûr strictement positif, pas une chaîne, un booléen, null, une fraction ou une date négative. Remplace la condition existante, sans en conserver le test de at. Préserve le code erreur et les écritures transactionnelles existantes. Forme requise : un seul if, sans accolades ni déclaration. Deux motifs de rejet reliés par ||, dans cet ordre : négation de Number.isSafeInteger sur now, puis comparaison de now à zéro avec <=. Recopie le throw existant sans le modifier.',
    regression:"for (const now of [null,false,'123',0,-1,1.5,Number.MAX_SAFE_INTEGER+1]) await assert.rejects(persistWeeklyDevelopmentAudit(db,report,{now}), {code:'DEVELOPMENT_AUDIT_TIME_INVALID'});",
    regressionName:'max3-audit-development-regression',
    commitTitle:'fix(audit): reject invalid weekly report timestamps',
  },
  {
    roadmapId:'MEL-AUDIT-06',
    path:'scripts/workers-ai-catalog-diff.mjs',
    testPath:'tests/development-audit.test.mjs',
    testPaths:['tests/development-audit.test.mjs','tests/workers-ai-catalog-proposals.test.mjs'],
    testNames:['development-audit','workers-ai-catalog-proposals'],
    contextSymbol:'catalogCandidates',
    before:'if (/^text generation$/i.test(row.task?.name)) candidates.add(name);',
    expected:'if (/^text generation$/i.test(row.task?.name)) candidates.add(name); else excluded.add(name);',
    instruction:'Dans catalogCandidates, corrige uniquement cette ligne : une ligne contradictoire du même modèle dont le type de tâche n’est pas Text Generation doit exclure le modèle entier, quel que soit l’ordre. Ne change pas les critères de prix, de retrait ou d’autorisation.',
    regression:"assert.deepEqual(benchmarkProposals({result:[freeText,conflictingTask]}),[]); assert.deepEqual(benchmarkProposals({result:[conflictingTask,freeText]}),[]);",
    regressionName:'max3-audit-catalog-regression',
    commitTitle:'fix(audit): veto conflicting catalog task declarations',
  },
  {
    roadmapId:'MEL-LIFE-01',
    path:'src/continuity/life-contingency.js',
    testPath:'tests/life-contingency.test.mjs',
    testName:'life-contingency',
    contextSymbol:'dueLifeEvents',
    before:'const due = [];',
    expected:"const due = []; facts = facts && typeof facts === 'object' && !Array.isArray(facts) ? Object.assign(Object.create(null), facts) : Object.create(null);",
    instruction:'Dans dueLifeEvents, conserve le tableau due puis copie uniquement les propriétés propres des faits non-tableaux vers un objet sans prototype ; transforme les entrées invalides en objet vide sans prototype. Aucun changement de priorité ni des règles de pause de sécurité. Deux instructions sur la même ligne. Garde la déclaration due inchangée. Réaffecte facts par un ternaire : vérifie dans cet ordre sa présence, le type objet, puis que ce n’est pas un tableau. Pour la copie utilise Object.assign avec un nouvel Object.create(null) comme destination. Aucune boucle.',
    regression:"assert.deepEqual(dueLifeEvents(Object.create({pausedByMistake:true,ownerAbsent:true,detected:['EVOLUTION_IDLE']})),[]); assert.deepEqual(dueLifeEvents(null),[]);",
    regressionName:'max3-life-own-facts-regression',
    commitTitle:'fix(survival): ignore inherited recovery signals',
  },
  {
    roadmapId:'MEL-MANIFEST-04',
    path:'src/backup/system-backup-runtime.js',
    testPath:'tests/predeploy-d1-restore-proof.test.mjs',
    testName:'predeploy-d1-restore-proof',
    contextSymbol:'riskyChangeBackupGate',
    before:"const tables = Object.values(restoreProof.tables || {});",
    expected:"const tables = ['evolution_ledger','conversations','dev_jobs'].every(name => Object.hasOwn(restoreProof.tables || {}, name)) ? Object.values(restoreProof.tables).map(row => Number.isSafeInteger(row?.before) && row.before >= 0 && row.before === row.after ? row : {}) : [];",
    instruction:'Dans riskyChangeBackupGate, corrige uniquement la déclaration tables : tableau vide si une des trois tables obligatoires evolution_ledger, conversations ou dev_jobs manque comme propriété propre. Sinon mappe chaque ligne : conserve-la si before est un entier sûr non négatif égal à after, sinon remplace-la par un objet vide (y compris null). La garde suivante conserve ses vérifications same et fingerprint_match. Une seule déclaration, sans variable intermédiaire. Utilise le tableau des trois noms dans cet ordre, every avec le paramètre name, Object.hasOwn et le repli || {}. Le ternaire externe choisit entre le map de Object.values et []. Le map utilise le paramètre row et un ternaire. Commence par Number.isSafeInteger avec accès optionnel à before, puis teste >= 0 et enfin l’égalité stricte avec after.',
    regression:"assert.equal(gate({tables:{other:validRow}}).promotion_allowed,false); assert.equal(gate({tables:{...validTables,dev_jobs:{...validRow,after:3}}}).promotion_allowed,false); assert.equal(gate({tables:validTables}).promotion_allowed,true);",
    regressionName:'max3-backup-proof-regression',
    commitTitle:'fix(backup): require complete matching restore table evidence',
  },
  {
    roadmapId:'MEL-MANIFEST-05',
    path:'src/capabilities/self-audit-capability.js',
    testPath:'tests/self-audit-deep.test.mjs',
    testName:'self-audit-deep',
    contextSymbol:'registerSelfAuditCapabilities',
    before:'const rows = Array.isArray(auditResult?.rows) ? auditResult.rows : [];',
    expected:"const rows = auditResult?.persistent===true?(['COMPLETE','COMPLETE_WITH_FAILURES'].includes(auditResult.status)&&auditResult.report?.partial===false?auditResult.report.capabilities:null):(auditResult?.range?.complete===false?null:auditResult?.capabilities??auditResult?.rows); if (!Array.isArray(rows)||(auditResult?.persistent===true&&rows.length!==auditResult.progress?.total)) throw Object.assign(new Error('SELF_AUDIT_RESULT_INCOMPLETE'),{code:'SELF_AUDIT_RESULT_INCOMPLETE'});",
    instruction:'Dans self.audit.deep, remplace seulement la déclaration rows : pour un audit durable (persistent true), lis report.capabilities uniquement si status COMPLETE ou COMPLETE_WITH_FAILURES et report.partial false. Sinon, lis capabilities ou ancien rows, sauf range.complete false. Si pas de tableau ou longueur durable différente de progress.total, lève Error SELF_AUDIT_RESULT_INCOMPLETE avec le même code. Conserve les compteurs. Deux instructions compactes. Déclare rows avec un ternaire sur persistent strictement vrai. Branche durable : utilise includes sur les deux statuts puis vérifie report?.partial strictement faux, sinon null. Branche ordinaire : range?.complete strictement faux donne null, sinon repli par ?? de capabilities vers rows. Puis un seul if sans accolades, throw Object.assign avec objet code. Aucun compteur.',
    regression:"assert.equal((await directAudit()).called,1); assert.equal((await completedPersistentAudit()).called,1); await assert.rejects(pendingPersistentAudit(),{code:'SELF_AUDIT_RESULT_INCOMPLETE'});",
    regressionName:'max3-audit-real-report-regression',
    commitTitle:'fix(audit): count completed runtime report evidence',
  },
  {
    roadmapId:'MEL-MANIFEST-01',
    path:'src/roadmap/manifest-01-acceptance.js',
    testPath:'tests/autonomy-readiness.test.mjs',
    testName:'autonomy-readiness',
    contextSymbol:'manifest01FoundationPrerequisites',
    before:"const status = String((requirement.priority === 4 ? found?.external_acceptance?.status : null) || found?.status || 'NOT_FOUND').trim().toUpperCase();",
    expected:"const status = String((requirement.priority === 4 ? found?.external_acceptance?.status || (found ? ROADMAP_STATUSES.BLOCKED_HUMAN : 'NOT_FOUND') : found?.status) || 'NOT_FOUND').trim().toUpperCase();",
    instruction:'Dans manifest01FoundationPrerequisites, remplace uniquement la déclaration status : pour P4 utilise exclusivement external_acceptance.status, ou BLOCKED_HUMAN si la ligne existe sans statut externe, ou NOT_FOUND si absente. Pour les autres priorités conserve found.status et NOT_FOUND. Conserve trim et uppercase ainsi que le caractère nonbloquant de P4. Une seule déclaration. Conserve la chaîne String, trim, toUpperCase. Place le repli général NOT_FOUND après le ternaire. Dans la branche P4 utilise || pour tester le statut externe puis un ternaire sur found et la constante ROADMAP_STATUSES.BLOCKED_HUMAN. Ne crée pas de variable.',
    regression:"assert.equal(reportWithoutPhysical.priorities.find(row=>row.priority===4).status,'BLOCKED_HUMAN'); assert.equal(reportWithoutPhysical.all_verified,false); assert.equal(reportWithoutPhysical.ready,true);",
    regressionName:'max3-physical-acceptance-regression',
    commitTitle:'fix(roadmap): separate software and physical acceptance',
  },
];
const contracts=new Map(definitions.map(row=>[row.roadmapId,Object.freeze({
  path:target,testPath,contextSymbol:'time',...row,
  ...(scopedTargetIds.has(row.roadmapId)?{outputFooter:scopedTargetFooter,scopedTarget:true}:{}),
  testPaths:Object.freeze(row.testPaths||[row.testPath||testPath]),
  tests:Object.freeze([row.regressionName,...(row.testNames||[row.testName||'domain-audit'])]),
})]));

export function auditEditContract(id) { return contracts.get(id) || null; }
export function auditContractForTask(task) {
  const c=auditEditContract(task?.roadmapId);
  return c && Array.isArray(task.files) && task.files.includes(c.path) &&
    Array.isArray(task.tests) && c.testPaths.every(file=>task.files.includes(file) && task.tests.includes(file)) ? c : null;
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

// Keep the tested output contract after the context and regression evidence.
export function buildAuditPrompt(contract, contextDefinition) {
  // Normalize only the read-only prompt excerpt before slicing it. Git source,
  // patch bytes and the AST admission check remain unchanged.
  contextDefinition = String(contextDefinition).replace(/\r\n/g, '\n');
  if(contract.scopedTarget===true){
    // When the declaration contains the actual target, bracket an excerpt around
    // it and remove its duplicate. The original source is still pinned upstream.
    const context=String(contextDefinition);
    const at=context.indexOf(contract.before);
    let excerpt;
    if(at>=0&&context.indexOf(contract.before,at+contract.before.length)===-1){
      const start=Math.max(0,at-600), end=Math.min(context.length,at+contract.before.length+600);
      excerpt=(start>0?'[extrait tronqué]\n':'')+context.slice(start,at)+'[ligne cible omise : voir ci-dessous]'+context.slice(at+contract.before.length,end)+(end<context.length?'\n[extrait tronqué]':'');
    }else{
      excerpt=context.slice(0,1200)+(context.length>1200?'\n[extrait tronqué]':'');
    }
    return `Contexte source en lecture seule (ne pas recopier) :\n${excerpt}\n\nTest de régression en lecture seule :\n${contract.regression}\n\nLIGNE CIBLE (seule ligne remplaçable) :\n${contract.before}\n\nMODIFICATION : ${contract.instruction}${contract.outputFooter}`;
  }
  return `${contract.instruction} Retourne uniquement la ligne corrigée.\n${contextDefinition}\n${contract.before}\nTest de régression :\n${contract.regression}${contract.outputFooter || ''}`;
}
