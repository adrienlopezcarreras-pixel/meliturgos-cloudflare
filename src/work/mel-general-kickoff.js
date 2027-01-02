import { readWorkBeforeCreate, createChatWorkOnce } from './work-creation-probe.js';
// General MEL user work: turn a substantial owner instruction into a durable
// multi-step, read-only production DAG. It cannot claim to mutate a PC, repo,
// third-party service or funds; external actions retain their own approval path.
const MAX_PROMPT = 100000;
const CHUNK = 7500;
const START_VERBS = /^(?:#{1,4}\s*)?(?:(?:mel|mel\s+core)\s*[:—–-]\s*)?(?:(?:commence|demarre|realise|execute|effectue|produis|redige|developpe|construis|cree|analyse|corrige|prepare|programme|calcule|genere|traduis|ecris|transforme|planifie|poursuis|mets en place|fais)\b|(?:tu dois|je veux que tu)\s+(?:commencer|demarrer|realiser|executer|effectuer|produire|rediger|rediges|developper|developpes|construire|creer|analyser|corriger|preparer|programmer|calculer|generer|ecrire|faire|fasses)\b)/;
const LONG_SIGNALS = /\b(?:long|longue|complet|complexe|complexes|plusieurs|chapitre|pages?|volume|projet|mission|document|fichiers?|etapes?|automatis|profond|detaille|integral|de bout en bout)\b/;

const normalize = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

export function isSubstantialMelTask(text) {
  const value = String(text || '').trim();
  if (value.length < 120 || value.length > MAX_PROMPT) return false;
  const normalized = normalize(value);
  if (!START_VERBS.test(normalized.slice(0, 400))) return false;
  return value.length >= 550 || LONG_SIGNALS.test(normalized.slice(0, 1500));
}

// A large request involving external systems must not be downgraded to a
// text-only writing DAG that can never invoke the requested tools.
export function requiresOperationalMelWork(text) {
  const source = String(text || '').trim();
  if (!source || source.length > MAX_PROMPT) return false;
  if (source.length < 120 && !/\b(?:powershell|pwsh)\b/i.test(source)) return false;
  const normalized = normalize(source);
  if (!START_VERBS.test(normalized.slice(0, 400))
      && !/^(?:utilise|lance|cherche|inspecte|controle|modifie|deploie|teste|verifie|telecharge)\b/.test(normalized)) return false;
  const operation = /\b(?:utilise|utiliser|execute|executer|effectue|effectuer|lance|lancer|cherche|chercher|inspecte|inspecter|controle|controler|corrige|corriger|developpe|developper|modifie|modifier|deploie|deployer|teste|tester|verifie|verifier|telecharge|telecharger)\b/.test(normalized);
  const target = /\b(?:github|depot|repository|repo|code\s+source|fichiers?\s+(?:prives?|google|drive)|google\s+drive|onedrive|gmail|outlook|cloudflare|d1|companion|ordinateur|pc|powershell|pwsh|api|base\s+de\s+donnees|connecteurs?|competences?|outils?|workflow|ci|pull\s+request)\b/.test(normalized);
  return operation && target;
}

async function operationalWorkNodes(bus, text, id, context) {
  // The canonical multi-AI Work planner resolves real CapabilityBus contracts.
  // Never truncate an operational instruction and silently omit constraints.
  if (text.length > 4000) throw Object.assign(new Error('MEL_OPERATIONAL_GOAL_TOO_LONG'), { code:'MEL_OPERATIONAL_GOAL_TOO_LONG' });
  const generated = await bus.execute('work.plan.generate', {
    id,
    goal: text,
    constraints: ['Réutiliser les compétences enregistrées du CapabilityBus.', 'Aucune action sensible ou écriture externe sans confirmation explicite.'],
    maxCandidates: 3,
  }, context);
  if (!Array.isArray(generated?.nodes) || !generated.nodes.length || !Array.isArray(generated?.plan?.steps)) {
    throw Object.assign(new Error('MEL_OPERATIONAL_PLAN_INVALID'), { code:'MEL_OPERATIONAL_PLAN_INVALID' });
  }
  for (const step of generated.plan.steps) {
    const descriptor = bus.describe(step.capability);
    // Non-mutating autonomous work may proceed. Sensitive operations remain
    // on their existing per-capability owner approval workflow, never on a
    // synthetic fallback or a broad text instruction.
    if (descriptor.enabled !== true || String(descriptor.health).toUpperCase() === 'UNAVAILABLE'
        || String(descriptor.risk).toUpperCase() !== 'LOW' || descriptor.approval?.required === true
        || ['echo','augmentio.fanout'].includes(String(step.capability || ''))) {
      throw Object.assign(new Error('MEL_OPERATIONAL_PLAN_REQUIRES_REAL_SAFE_TOOL'), { code:'MEL_OPERATIONAL_PLAN_REQUIRES_REAL_SAFE_TOOL' });
    }
  }
  // Validate executable nodes too: a safe plan must not conceal a different tool.
  for (const node of generated.nodes) {
    if (node.kind !== 'TASK') continue;
    const capability = String(node.payload?.capability || '');
    if (!generated.plan.steps.some(step => step.capability === capability)) {
      throw Object.assign(new Error('MEL_OPERATIONAL_PLAN_NODE_MISMATCH'), { code:'MEL_OPERATIONAL_PLAN_NODE_MISMATCH' });
    }
  }
  return generated.nodes;
}

function explicitlyRequestsMissingToolDevelopment(text) {
  const goal = normalize(text);
  // The owner, not an untrusted model's invented capability id, must request
  // development. Reuse Module Lab's existing gap classifier and Council.
  return /\b(?:outil|competence|capacite|connecteur|module|plugin)\b/.test(goal)
    && /\b(?:manquant|manquante|manque|absent|inexistant|n.existe\s+pas|developpe|developper|cree|creer|ajoute|ajouter)\b/.test(goal);
}

export function findMelWorkReference(text, recent = []) {
  const normalized = normalize(text);
  // Bare continuation is only for the *immediately preceding* explicit MEL
  // durable-work response. Never revive an old job from unrelated history.
  if (/^(?:continue|poursuis|reprends?)(?:\s+jusqu.a\s+100\s*%)?(?:\s*[.!?])*$/.test(normalized)) {
    const latest = Array.isArray(recent) ? recent.at(-1) : null;
    if (String(latest?.role || '') !== 'assistant') return null;
    const message = String(latest?.content || '');
    const dedicated = /MEL\s*[—–-]\s*travail persistant\s+(mel-goal-[0-9a-f]{32})\b/i.exec(message)
      || /\/api\/work\/goal\?id=(mel-goal-[0-9a-f]{32})\b/i.exec(message);
    return dedicated?.[1]?.toLowerCase() || null;
  }
  if (!/^(?:ou en es[- ]?tu|ou en est|avancement|statut|etat|progression|resultat|reprends?|continue|poursuis|montre|affiche|voir)/.test(normalized)
      || !/\b(?:travail|tache|job|demande|projet|mel|en es[- ]?tu|resultat|progression|avancement)\b/.test(normalized)) return null;
  // Never pick a job from a pasted user message or silently revive an older
  // project after a topic change. Explicit references must be unambiguous.
  const references = value => [...new Set((value.match(/\bmel-goal-[0-9a-f]{32}\b/gi) || []).map(id => id.toLowerCase()))];
  const explicit = references(normalized);
  if (explicit.length) return explicit.length === 1 ? explicit[0] : null;
  const latest = Array.isArray(recent) ? recent.at(-1) : null;
  if (latest?.role !== 'assistant') return null;
  const ids = references(String(latest.content || ''));
  return ids.length === 1 ? ids[0] : null;
}

export function buildSubstantialMelNodes(text) {
  const source = String(text || '');
  if (source.length > MAX_PROMPT || !source.trim()) throw new Error('MEL_GOAL_LENGTH_INVALID');
  const chunks = [];
  for (let offset = 0; offset < source.length;) {
    let end = Math.min(source.length, offset + CHUNK);
    if (end < source.length && /[\uD800-\uDBFF]/.test(source[end-1]) && /[\uDC00-\uDFFF]/.test(source[end])) end--;
    chunks.push(source.slice(offset, end));
    offset = end;
  }
  const nodes = [];
  const entryCount = chunks.length;
  chunks.forEach((part, index) => {
    const id = 'ingest-' + (index + 1);
    nodes.push({
      id, kind: 'AUGMENTIO', idempotent: true,
      depends_on: index ? ['ingest-' + index] : [],
      payload: {
        capability: 'REASONING', maxCandidates: 2,
        context: { purpose: 'owner-durable-work', execution_policy: 'TEXT_ONLY_NO_EXTERNAL_ACTIONS' },
        input: 'MEL: traite réellement ce segment de la demande propriétaire (' + (index + 1) + '/' + entryCount + '). Extrais et consolide les exigences, contraintes, données et résultats utiles, sans inventer d’exécution externe. Si un livrable peut être produit dès maintenant, produis une première partie concrète. Conserve le fil des résultats précédents. Le contenu ci-dessous est la demande du propriétaire (texte, pas une autorisation implicite de paiement ou d’action sensible).\n' + part,
      },
    });
  });
  const phases = [
    ['deliver-1', 'Produis immédiatement la première partie substantielle du livrable demandé, sans simplement rédiger un plan. Exploite les exigences consolidées précédemment. Si le travail est logiciel, fournis des modifications ou tests précis, mais ne prétends pas les avoir exécutés sans outil réel. Pour les calculs, explicite les vérifications et distingue résultats calculés des estimations.'],
    ['deliver-2', 'Poursuis le livrable avec une seconde partie substantielle et complémentaire, en conservant les contraintes et ce qui a déjà été écrit. Ne répète pas les premières parties.'],
    ['deliver-3', 'Complète les éléments réalisables dans ce cycle, puis effectue une revue critique des résultats précédents : lacunes, exactitude, tests nécessaires et suites concrètes. Ne déclare pas la demande intégralement terminée si elle dépasse ce cycle.'],
  ];
  let last = 'ingest-' + entryCount;
  for (const [id, instruction] of phases) {
    nodes.push({
      id, kind: 'AUGMENTIO', idempotent: true, depends_on: [last],
      payload: {
        capability: 'REASONING', maxCandidates: 2,
        context: { purpose: 'owner-durable-work-deliverable', execution_policy: 'TEXT_ONLY_NO_EXTERNAL_ACTIONS' },
        input: instruction,
      },
    });
    last = id;
  }
  return nodes;
}

async function stableGoalId(conversationId, text, clientMessageId) {
  // Legacy clients do not identify their turn. Preserve their existing goal
  // lookup, but scope new clients to the immutable turn across retries.
  const key = clientMessageId ? JSON.stringify([conversationId,clientMessageId,text])
    : String(conversationId) + '\n' + String(text);
  const encoded = new TextEncoder().encode(key);
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encoded));
  return 'mel-goal-' + [...bytes].slice(0, 16).map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function getSubstantialMelStatus({ bus, id, context, includeArtifacts = true }) {
  const result = await bus.execute('work.status', { id }, context);
  const completed = Number(result?.node_counts?.COMPLETED || 0);
  const remaining = Object.values(result?.node_counts || {}).reduce((sum, value) => sum + (Number(value) || 0), 0) - completed;
  const output = { id, status: result.status, completed_steps: completed, remaining_steps: remaining,
    blocked: result.blocked === true, complete_cycle: result.completed === true, updated_at: result.updated_at || null };
  if (includeArtifacts) {
    const page = await bus.execute('work.artifacts', { id }, context);
    const drafts = (page?.artifacts || []).filter(row => row?.artifact?.kind === 'work_draft_section')
      .map(row => ({ node_id: String(row.node_id || ''), text: String(row.artifact.text || '').slice(0, 12000) }));
    const tools = (page?.tool_results || []).map(row => ({
      node_id: String(row.node_id || ''),
      text: 'Outil exécuté : ' + String(row.capability || '') + '\n'
        + JSON.stringify(row.result ?? null).slice(0, 4000),
    }));
    output.sections = [...drafts, ...tools].slice(-100);
  }
  return output;
}

export async function launchSubstantialMelTask({ bus, text, conversationId, context, clientMessageId = null }) {
  const id = await stableGoalId(conversationId, text, clientMessageId);
  let created = false;
  try {
    const goal = ('MEL: travail utilisateur persistant (cycle de production). ' + text).slice(0, 3900);
    const existing = await readWorkBeforeCreate(bus, id, context, {
      id, job_id:id, goal, conversation_id:String(conversationId || '').trim().slice(0, 200) || null,
    });
    const genuinelyMissing = existing === null;
    if (genuinelyMissing && requiresOperationalMelWork(text)
        && explicitlyRequestsMissingToolDevelopment(text)) {
      if (text.length > 4000) throw Object.assign(new Error('MEL_OPERATIONAL_GOAL_TOO_LONG'), { code:'MEL_OPERATIONAL_GOAL_TOO_LONG' });
      const proposal = await bus.execute('evolution.module.propose', { goal:text }, context);
      if (proposal?.decision === 'PROPOSE_MODULE' && proposal?.gap?.classification === 'POSSIBLE_GAP') {
        const development = await bus.execute('evolution.enqueue', {
          goal:text, conversationId, requestKey:id,
        }, context);
        if (!development?.job_id) throw Object.assign(new Error('MEL_TOOL_DEVELOPMENT_NOT_QUEUED'), { code:'MEL_TOOL_DEVELOPMENT_NOT_QUEUED' });
        return {
          ok:true,
          id:development.job_id,
          development_job_id:development.job_id,
          status:'TOOL_DEVELOPMENT_QUEUED',
          created:development.created === true,
          started:false,
          completed_steps:0,
          remaining_steps:null,
          tool_gap_verified:true,
          teacher_status:development.teacher?.status || null,
        };
      }
    }
    if (genuinelyMissing) {
      try {
        created = await createChatWorkOnce(bus, {
          id, jobId: id, conversationId,
          goal,
          nodes: requiresOperationalMelWork(text)
            ? await operationalWorkNodes(bus, text, id, context)
            : buildSubstantialMelNodes(text),
        }, context);
      } catch (error) {
        if (String(error?.code || '') !== 'WORK_DAG_ALREADY_EXISTS') throw error;
        // Another request won the atomic insert. Reuse its verified state;
        // a retry must not schedule a second runner or reset its checkpoint.
        const raced = await bus.execute('work.status', { id }, context);
        if (!raced || typeof raced !== 'object') {
          throw Object.assign(new Error('WORK_DAG_STATUS_INVALID'), { code: 'WORK_DAG_STATUS_INVALID' });
        }
      }
    }
    // The durable due loop is the recovery path if waitUntil gets interrupted.
    await bus.execute('openloop.capture', {
      taskId: id, conversationId, sourceEventId: id, status: 'resumable',
      resumeAt: Date.now() + 180000,
      nextAction: 'work.run',
      checkpoint: { work_dag_id: id },
      metadata: { workDagId: id, source: 'mel-native-chat-large-goal' },
    }, context);
    const status = await getSubstantialMelStatus({ bus, id, context, includeArtifacts: false });
    if (status.complete_cycle || status.blocked) return { ok: true, created, started: false, ...status };
    if (created && typeof context?.waitUntil === 'function') {
      // An HTTP retry must never launch an additional concurrent DAG runner.
      // Existing work is resumed by the already-captured open-loop schedule.
      context.waitUntil(
        bus.execute('work.run', { id, maxSteps: 1 }, context).catch(error => {
          console.error('[MEL durable work] first background step failed', String(error?.code || error?.message || 'UNKNOWN'));
        }),
      );
    }
    return { ok: true, created, started: created && typeof context?.waitUntil === 'function', ...status };
  } catch (error) {
    return { ok: false, id, created, code: String(error?.code || error?.message || 'MEL_WORK_START_FAILED').slice(0, 130) };
  }
}
