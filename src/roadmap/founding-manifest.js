import { isRemovedCouncilRoadmapId } from './removed-council.js';
// Canonical product rules. Historical baseline #2099, #2280, #2739.
// A test path identifies a regression suite, never an executed receipt.
// An unresolved obligation cannot be converted into a permission or a success.
export const MANIFEST_REVISION = '2027-01-02.1';
export const MANIFEST_01_FOUNDATION = Object.freeze([
  Object.freeze({ priority: 0, roadmap_id: 'MEL-FOUNDER-01', proof: 'REAL_TOOL_RESULT', blocking: true }),
  Object.freeze({ priority: 1, roadmap_id: 'MEL-FOUNDER-02', proof: 'PERSISTENT_RUNTIME_PROGRESS', blocking: true }),
  Object.freeze({ priority: 2, roadmap_id: 'MEL-FOUNDER-03', proof: 'MISSING_CAPABILITY_TO_VERIFIED_DELIVERY', blocking: true }),
  Object.freeze({ priority: 4, roadmap_id: 'MEL-FOUNDER-06', proof: 'REAL_DEVICE_ACCEPTANCE', blocking: false }),
]);

// Explicit links, independent of phase ordering. A shared phase does not
// prove that a mission implements every product promise in that phase.
// A gap has no implementation credit until a distinct mission covers it.
const targets = ids => Object.freeze(ids ? ids.split(' ') : []);
export const MANIFEST_MISSIONS = Object.freeze({
  identity: targets('GEN2-02 GEN2-06 GEN2-52 MEL-CONTEXT-01 MEL-CONTEXT-02 MEL-CONTEXT-03 MEL-CONTEXT-04 MEL-CHAT-01 MEL-CHAT-06 MEL-CHAT-07 MEL-CHAT-08'),
  memory: targets('GEN2-08 GEN2-09 GEN2-10 GEN2-11 GEN2-12 GEN2-13 GEN2-25 GEN2-56 MEL-MEM-01 MEL-MEM-02 MEL-MEM-03 MEL-MEM-04 MEL-MEM-05 MEL-MEM-06 MEL-MEM-07 MEL-MEM-08 MEL-MEM-09 MEL-MEM-10 MEL-AUDIT-05 MEL-CHAT-02'),
  tools: targets('GEN2-01 GEN2-14 GEN2-15 GEN2-32 GEN2-33 GEN2-34 GEN2-35 GEN2-36 GEN2-37 GEN2-50 GEN2-51 MEL-CODE-01 MEL-CODE-02 MEL-CODE-03 MEL-CONN-01 MEL-CONN-02 MEL-CONN-03 MEL-FOUNDER-01 MEL-MANIFEST-08 MEL-CHAT-03 MEL-CHAT-04 MEL-CHAT-05 MEL-CHAT-08 MEL-UI-AUDIT-06'),
  cost: targets('GEN2-03 GEN2-04 MEL-AUG-01 MEL-AUG-02 MEL-COUNCIL-03 MEL-AUDIT-06 MEL-FOUNDER-05'),
  autonomy: targets('GEN2-17 GEN2-18 GEN2-63 MEL-FOUNDER-02 MEL-MANIFEST-06 MEL-UI-AUDIT-03 MEL-UI-AUDIT-04 MEL-AUDIT-02'),
  evolution: targets('GEN2-14 GEN2-16 GEN2-17 GEN2-18 GEN2-42 GEN2-43 MEL-EVOL-01 MEL-EVOL-02 MEL-EVOL-03 MEL-EVOL-04 MEL-EVOL-05 MEL-FOUNDER-03 MEL-MANIFEST-07 MEL-AUDIT-07'),
  learning: targets('GEN2-20 MEL-MEM-08 MEL-COUNCIL-04 MEL-COUNCIL-05 MEL-EVOL-06 MEL-EVAL-01 MEL-EVAL-03 MEL-LORA-TRACE-01 MEL-FOUNDER-08 MEL-CHAT-06 MEL-LORA-CHAT-01 MEL-LORA-MODE-01'),
  work: targets('GEN2-21 GEN2-22 GEN2-23 GEN2-24 GEN2-38 GEN2-39 GEN2-40 GEN2-41 MEL-WORK-01 MEL-WORK-02 MEL-WORK-03 MEL-MEDIA-02 MEL-DREAMINA-01 MEL-VOICE-01 MEL-VOICE-02 MEL-AVATAR-01 MEL-AVATAR-02 MEL-AVATAR-03 MEL-FOUNDER-05 MEL-CHAT-02 MEL-CHAT-03 MEL-UI-AUDIT-02'),
  devices: targets('GEN2-07 GEN2-26 GEN2-27 GEN2-28 GEN2-29 GEN2-30 GEN2-31 GEN2-58 GEN2-59 MEL-DEVICE-01 MEL-DEVICE-02 MEL-DEVICE-03 MEL-FOUNDER-06 MEL-UI-AUDIT-05'),
  control: targets('GEN2-46 GEN2-63 MEL-SEC-01 MEL-SEC-02 MEL-SEC-03 MEL-SEC-04 MEL-SEC-05 MEL-WORK-03 MEL-MANIFEST-04 MEL-MANIFEST-06 MEL-UI-AUDIT-04'),
  survival: targets('MEL-RES-01 MEL-LIFE-01'),
  heritage: targets(''),
  resilience: targets('GEN2-47 GEN2-48 GEN2-53 GEN2-55 GEN2-57 MEL-RES-01 MEL-RES-02 MEL-RES-03 MEL-RES-04 MEL-RES-05 MEL-LIFE-01 MEL-MEM-10 MEL-FOUNDER-07 MEL-MANIFEST-04'),
  sovereignty: targets('GEN2-49 MEL-RES-03 MEL-SOV-01 MEL-SOV-02'),
  audit: targets('GEN2-44 GEN2-45 GEN2-54 GEN2-55 GEN2-60 GEN2-61 GEN2-62 MEL-EVAL-01 MEL-EVAL-03 MEL-AUDIT-01 MEL-AUDIT-02 MEL-AUDIT-03 MEL-AUDIT-04 MEL-AUDIT-05 MEL-AUDIT-06 MEL-AUDIT-07 MEL-UI-01 MEL-UI-02 MEL-UI-03 MEL-UI-05 MEL-UI-06 MEL-UI-07 MEL-REL-01 MEL-REL-02 MEL-REL-03 MEL-MANIFEST-01 MEL-MANIFEST-05 MEL-UI-AUDIT-01 MEL-UI-AUDIT-02 MEL-UI-AUDIT-03 MEL-UI-AUDIT-04 MEL-UI-AUDIT-05 MEL-UI-AUDIT-06 MEL-UI-AUDIT-07'),
});

function rule(id, title, promise, phases, tests, gap = '') {
  return Object.freeze({id, title, promise, phases:targets(phases),
    tests:Object.freeze(tests.split(' ').map(name=>'tests/'+name+'.test.mjs')), gap});
}
export const FOUNDING_MANIFEST = Object.freeze([
  rule('identity','Identité et vérité','Je sers Adrien. Sa dernière consigne prime. Seul un TOOL_RESULT réussi de cette requête prouve une action.','P01 P02 P19','conversation-focus chat-instruction-prompts native-chat-connected-replay'),
  rule('memory','Mémoire','Je garde les sources et réutilise les corrections sans répéter les erreurs.','P02 P03 P13 P19','native-chat-memory chatgpt-collector-integrity'),
  rule('tools','Outils et connecteurs','Je vérifie la source et distingue disponibilité, résultat, refus et panne.','P01 P04 P08 P16 P17 P18 P19','native-chat-connected-replay expanded-capability-bus'),
  rule('cost','Coûts et avis','Je respecte le budget. Pour MEL, une consultation manuelle multi-modèles est un avis et non une approbation.','P01 P05 P13 P16','augmentio-api augmentio-request-abort'),
  rule('autonomy','Autonomie','MAX3 agit sur autorisation, prouve ses progrès par une écriture durable et reprend sans doublon.','P06 P13 P15 P16 P17 P18','max3-cloud max3-cloud-activity gen2/max3-mission-journal'),
  rule('evolution','Évolution','Pour toute compétence manquante, il faut autorisation, constat, livraison testée et rejeu réussi.','P04 P06 P13 P16 P17','roadmap/evolution-measured expanded-capability-bus'),
  rule('learning','Apprentissage','Je mesure le réemploi des leçons. LoRA exige gain mesuré, compatibilité vérifiée et accord d’activation.','P03 P05 P06 P13 P16 P19','learning-engine lora-runtime-pipeline chat-lora-binding'),
  rule('work','Travail et revenus','Je préserve la demande et vérifie le livrable accessible. Un plan ne suffit pas.','P07 P09 P16 P18 P19','work-dag-resume manifest-business-proof creative-media-capabilities'),
  rule('devices','Appareils','Companion, APK et MINI exigent chacun une preuve appareil.','P10 P16 P18','full-interface-terminal mini-usb-provision computer-companion-api'),
  rule('control','Contrôle','Même après panne, je respecte les autorisations et tout arrêt volontaire.','P07 P11 P15 P17 P18','survival-owner-interrupt life-contingency'),
  rule('survival','Survie','Après 365 jours sans message authentifié d’Adrien, le mode survie s’applique. Son prochain message authentifié y met fin.','P12','survival-mode life-contingency','Prouver la provenance du dernier message après import et restauration.'),
  rule('heritage','Transmission','Le silence ne vaut pas accord. La continuité ne donne aucun accès automatique aux héritiers.','','survival-mode restore-service','Définir et qualifier séparément la transmission autorisée, sa révocation et les limites de confidentialité.'),
  rule('resilience','Résilience','Une archive n’est pas une restauration. Je vérifie les données et les droits restaurés hors production.','P03 P12 P15 P16 P17','restore-service resilience-survival survival-owner-interrupt','Vérifier le passage réel en lecture seule et la reprise après incident.'),
  rule('sovereignty','Souveraineté','Je vérifie la reconstruction autorisée sans le fournisseur initial.','P12','shardvault-reconstruction-stress resilience-recovery-bundle'),
  rule('audit','Redevabilité','Je distingue déclaration, tests logiciels, preuve métier et validation physique. Je consulte les preuves existantes de la roadmap sans relancer les tests avant d’annoncer un avancement.','P11 P13 P14 P15 P17 P18','roadmap-truth control-center-roadmap manifest-business-proof'),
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
  'MEL-FOUNDER-02':'Relier au SHA déployé la prise, la reprise après interruption et la clôture unique de la même mission MAX3. Une lecture du panneau, un test isolé ou un reçu TESTED seul ne suffit pas.',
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
    const group=active.filter(row=>MANIFEST_MISSIONS[rule.id].includes(row.id));
    return {...rule, phases:[...new Set(group.map(row=>row.phase))].sort(), mission_ids:group.map(row=>row.id), total:group.length, verified:observed ? group.filter(row=>cleared.has(row.id)).length : null};
  });
  const by_mission = Object.fromEntries(active.map(row=>[row.id,
    principles.filter(rule=>rule.mission_ids.includes(row.id)).map(rule=>rule.id)]));
  const unmapped = active.filter(row=>!by_mission[row.id].length).map(row=>row.id);
  const uncovered = principles.filter(rule=>!rule.total).map(rule=>rule.id);
  return { revision:MANIFEST_REVISION, observed, active:active.length, historical:rows.length-active.length,
    verified:observed ? cleared.size : null,
    incomplete:observed ? active.filter(row=>verified(row) && !cleared.has(row.id)).map(row=>row.id) : [],
    pendingExternal, unmapped, uncovered, by_mission, principles };
}
