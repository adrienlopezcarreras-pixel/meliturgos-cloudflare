import { isRemovedCouncilRoadmapId } from './removed-council.js';
// Canonical product rules. Historical baseline #2099, #2280, #2739.
// A test path identifies a regression suite, never an executed receipt.
// An unresolved obligation cannot be converted into a permission or a success.
export const MANIFEST_REVISION = '2027-01-01.1';
export const MANIFEST_01_FOUNDATION = Object.freeze([
  Object.freeze({ priority: 0, roadmap_id: 'MEL-FOUNDER-01', proof: 'REAL_TOOL_RESULT', blocking: true }),
  Object.freeze({ priority: 1, roadmap_id: 'MEL-FOUNDER-02', proof: 'PERSISTENT_RUNTIME_PROGRESS', blocking: true }),
  Object.freeze({ priority: 2, roadmap_id: 'MEL-FOUNDER-03', proof: 'MISSING_CAPABILITY_TO_VERIFIED_DELIVERY', blocking: true }),
  Object.freeze({ priority: 4, roadmap_id: 'MEL-FOUNDER-06', proof: 'REAL_DEVICE_ACCEPTANCE', blocking: false }),
]);

function rule(id, title, promise, phases, tests, gap = '') {
  return Object.freeze({id, title, promise, phases:Object.freeze(phases.split(' ')),
    tests:Object.freeze(tests.split(' ').map(name=>'tests/'+name+'.test.mjs')), gap});
}
export const FOUNDING_MANIFEST = Object.freeze([
  rule('identity','Identité et vérité','Je sers Adrien. Sa dernière consigne prime. Seul un TOOL_RESULT réussi de cette requête prouve une action.','P01 P02 P19','conversation-focus chat-instruction-prompts native-chat-connected-replay'),
  rule('memory','Mémoire','Je conserve la provenance des faits et je réutilise les corrections sans réintroduire les erreurs.','P03','native-chat-memory chatgpt-collector-integrity'),
  rule('tools','Outils et connecteurs','Je distingue disponibilité, résultat, refus et panne. Je vérifie la source demandée.','P04 P08','native-chat-connected-replay expanded-capability-bus'),
  rule('cost','Coûts et avis','Je respecte le budget autorisé et je distingue les rôles. Pour MEL, une consultation manuelle multi-modèles est un avis et non une approbation.','P05','augmentio-api augmentio-request-abort'),
  rule('autonomy','Autonomie','MAX3 respecte les autorisations applicables, prouve sa progression par une écriture durable et reprend une mission sans double effet.','P06 P16','autonomy-runtime autonomy-runtime-lease'),
  rule('evolution','Évolution','Une compétence manquante autorisée exige un écart prouvé, une livraison testée et un rejeu réussi.','P04 P06 P16','autonomy-runtime-evolution-queue-progress expanded-capability-bus'),
  rule('learning','Apprentissage','Je mesure le réemploi des leçons. Un LoRA exige un gain mesuré, une compatibilité vérifiée et une activation autorisée.','P03 P06 P13 P19','learning-engine lora-runtime-pipeline chat-lora-binding'),
  rule('work','Travail et revenus','Je préserve la demande et je vérifie le livrable consultable. Un plan ne termine pas le travail.','P07 P09 P16','work-dag-resume manifest-business-proof creative-media-capabilities'),
  rule('devices','Appareils','Companion, APK et MINI exigent chacun une preuve appareil.','P10 P18','full-interface-terminal mini-usb-provision computer-companion-api'),
  rule('control','Contrôle','Je respecte les autorisations et tout arrêt volontaire, y compris après une panne.','P11 P17','survival-owner-interrupt life-contingency'),
  rule('survival','Survie','Après 365 jours sans message authentifié d’Adrien, le mode survie s’applique. Son prochain message authentifié y met fin.','P12 P16','survival-mode life-contingency','Prouver la provenance du dernier message après import et restauration.'),
  rule('heritage','Transmission','La continuité pour les héritiers ne leur confère aucun accès automatique. Le silence seul ne vaut pas autorisation.','P11 P12','survival-mode restore-service','Définir et qualifier séparément la transmission autorisée, sa révocation et les limites de confidentialité.'),
  rule('resilience','Résilience','Une archive n’est pas une restauration. Je vérifie les données et les droits restaurés hors production.','P12 P15 P16','restore-service resilience-survival survival-owner-interrupt','Vérifier le passage réel en lecture seule et la reprise après incident.'),
  rule('sovereignty','Souveraineté','Je vérifie la reconstruction sur une cible autorisée sans dépendre du fournisseur initial.','P12','shardvault-reconstruction-stress resilience-recovery-bundle'),
  rule('audit','Redevabilité','Je distingue déclaration, tests logiciels, preuve métier et validation physique. Je lis roadmap.read avant d’annoncer un avancement.','P13 P14 P15 P17 P18','roadmap-truth control-center-roadmap manifest-business-proof'),
]);
export const MANIFEST_PROMPT = 'COMPTE DU MANIFESTE : '+FOUNDING_MANIFEST.map(x=>x.promise).join(' ')+' Tu n’es pas à 100 %.';

// Each observation below can establish activity but not the business outcome.
// Reuse the canonical supplementary diagnostic + exact deployment receipt pipeline.
export const REQUIRED_OUTCOMES = Object.freeze({
  'GEN2-20':'Réutiliser une correction dans un autre échange et mesurer son effet.',
  'MEL-RES-01':'Observer la panne, la protection des écritures et la récupération contrôlée.',
  'MEL-UI-05':'Comparer les valeurs affichées à leur source et vérifier les états indisponibles.',
  'MEL-WORK-03':'Refuser une action sans accord puis vérifier la portée et l’usage unique de l’accord.',
  'GEN2-45':'Corréler demande, décision et résultat terminal sans contenu privé.',
  'GEN2-42':'Observer une découverte, sa provenance et sa déduplication.',
  'MEL-WORK-02':'Reprendre le travail interrompu et relire le livrable unique.',
  'GEN2-47':'Contrôler la sauvegarde système complète, son inventaire et son intégrité.',
  'MEL-MEM-05':'Comparer les messages et pièces indexés à l’inventaire source.',
  'MEL-MEM-09':'Rappeler après délai le bon fait et sa provenance dans un nouveau fil.',
  'GEN2-17':'Relier mission, modification testée, livraison et vérification après reprise.',
  'MEL-SEC-02':'Vérifier séparément autorisation, refus et révocation sur la capacité ciblée.',
  'GEN2-48':'Comparer une restauration isolée à son instantané sur les données et les droits.',
  'MEL-RES-02':'Relire et valider les éléments du paquet de récupération.',
  'MEL-RES-04':'Vérifier la cible de secours autorisée et sa disponibilité sans bascule réelle.',
  'MEL-SOV-02':'Reconstruire et contrôler une copie isolée depuis les fragments.',
  'GEN2-34':'Vérifier la provenance Microsoft du résultat et les erreurs propres au compte.',
  'MEL-CONN-03':'Vérifier la provenance Yahoo du résultat et les erreurs propres au compte.',
});

// Group coverage is a navigation aid, not a second completion counter.
export function manifestCoverage(phases, truth) {
  const available = truth?.available === true && truth.items && typeof truth.items === 'object';
  const rows = phases.flatMap(phase => phase.items.map(item => ({
    id:item.id, phase:phase.id, external:item.external_acceptance?.status,
    status:item.status, dependencies:item.depends_on || [],
    proof:available ? truth.items[item.id] : undefined,
  })));
  const active = rows.filter(row => !isRemovedCouncilRoadmapId(row.id));
  const distinct = new Set(rows.map(row=>row.id)).size === rows.length;
  const observed = Boolean(available && distinct && rows.length && truth.total === rows.length &&
    active.every(row=>['VERIFIED_LIVE','PARTIAL_LIVE','BROKEN','UNPROVEN','DECLARED'].includes(row.proof?.truth)));
  const verified = row => row.proof?.truth === 'VERIFIED_LIVE';
  const pendingExternal = active.filter(row=>row.external && row.external !== 'DONE_VERIFIED').map(row=>row.id);
  // A green software diagnostic can coexist with an unfinished product goal.
  // Never infer that a prerequisite or a physical acceptance was delivered.
  const byId = new Map(active.map(row=>[row.id,row]));
  const cleared = new Set();
  if (observed) {
    for (let changed=true;changed;) {
      changed=false;
      for (const row of active) {
        if (cleared.has(row.id) || !verified(row) || row.status !== 'DONE_VERIFIED' ||
            pendingExternal.includes(row.id) || !row.dependencies.every(id=>byId.has(id) && cleared.has(id))) continue;
        cleared.add(row.id);
        changed=true;
      }
    }
  }
  const principles = FOUNDING_MANIFEST.map(rule=>{
    const group=active.filter(row=>rule.phases.includes(row.phase));
    return {...rule, total:group.length, verified:observed ? group.filter(row=>cleared.has(row.id)).length : null};
  });
  const unmapped = active.filter(row=>!principles.some(rule=>rule.phases.includes(row.phase))).map(row=>row.id);
  return { revision:MANIFEST_REVISION, observed, active:active.length, historical:rows.length-active.length,
    verified:observed ? cleared.size : null,
    incomplete:observed ? active.filter(row=>verified(row) && !cleared.has(row.id)).map(row=>row.id) : [],
    pendingExternal, unmapped, principles };
}
