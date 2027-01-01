// Relate the answer to observed capability, code and visual evidence.
import { classifyCapabilityTruth, declaredImplementationStatus } from '../diagnostics/capability-truth-audit.js';
import { createToolLeakFilter } from './chat-stream.js';
import { codeObservation, currentCodeObservations } from './response-quality.js';
import { MentorMemoryRepository } from '../learning/mentor-memory.js';
import { LearningEngine } from '../learning/learning-engine.js';
import { isRetiredCouncilExperience } from '../learning/retired-council-experience.js';
import { MEL_RUNTIME_OPERATING_EXPERIENCE } from '../learning/runtime-operating-experience.js';
import { inferChatMediaCapability } from './chat-media-intent.js';
import { stripLeakedToolCalls } from './agent-tools.js';
import { plainTextIfHtml } from './plain-text.js';

export function buildRuntimeCapabilityManifest(runtime) {
  if (!runtime?.bus) return [];
  // Discovery is a projection of the canonical registry, never a connector
  // health sweep. The selected tool gets its own live preflight in bus.execute;
  // dedicated diagnostic capabilities own full health audits.
  return runtime.bus.list().map(row => ({
    id: String(row.id),
    name: String(row.name || row.id || '').slice(0, 160),
    category: String(row.category || String(row.id || '').split('.')[0] || 'other').slice(0, 80),
    description: String(row.description || '').slice(0, 320),
    status: classifyCapabilityTruth(row, null),
    implementation_status: declaredImplementationStatus(row),
    health: String(row.health || 'UNKNOWN'),
    enabled: row.enabled !== false,
    provider: String(row.provider || 'internal'),
    risk: String(row.risk || 'unknown'),
    permissions: Array.isArray(row.permissions) ? row.permissions.slice(0, 12) : [],
    tested_now: false,
    last_execution: null,
  }));
}

// A model sometimes writes its tool call as text ({"name":"d1.query",…})
// instead of calling it; the owner then saw raw JSON (weekly chat audit,
// 2026-10-24). Remove it, and say so when nothing else was answered.
export function stripTextToolCalls(text) {
  const raw = String(text ?? '');
  const filter = createToolLeakFilter();
  const kept = (filter.push(raw) + filter.flush()).trim();
  if (!filter.dropped) return raw;
  return kept || 'Je n’ai pas pu exécuter l’outil nécessaire pour répondre : la demande n’a pas abouti. Reformule ou relance pour que je réessaie.';
}

const codeReaders = new Set(['code.read', 'code.search', 'code.integrity', 'github.repository.read']);

export function applyCapabilityExecutionEvidence(manifest = [], toolResults = [], runtime) {
  const latest = new Map();
  for (const result of Array.isArray(toolResults) ? toolResults : []) {
    const id = String(result?.capability || '');
    if (id) latest.set(id, result);
  }
  return (Array.isArray(manifest) ? manifest : []).map((row) => {
    const result = latest.get(String(row?.id || ''));
    if (!result) return row;
    const observation = codeObservation(result);
    const execution = result.status === 'SUCCEEDED' && observation?.kind !== 'FAILED' && result.result?.ok !== false
      ? { ok: true }
      : { ok: false, code: observation?.code || String(result.error || 'CAPABILITY_FAILED') };
    // A first execution may probe the provider after the discovery snapshot.
    let health = row.health;
    if (codeReaders.has(row.id) && runtime?.bus?.describe) {
      try { health = runtime.bus.describe(row.id)?.health || health; }
      catch { /* Preserve discovery if the reader was unregistered. */ }
    }
    const record = {
      enabled: row.enabled !== false,
      health,
      implementation_status: row.implementation_status,
    };
    return {
      ...row,
      health,
      status: classifyCapabilityTruth(record, execution),
      tested_now: true,
      ...(observation ? { code_observation:observation.kind, partial:observation.partial === true } : {}),
      last_execution: execution.ok
        ? { status: 'SUCCEEDED' }
        : { status: 'FAILED', code: execution.code },
    };
  });
}

export function codeAccessTruth(manifest = []) {
  const rows = (Array.isArray(manifest) ? manifest : []).filter(row => codeReaders.has(String(row?.id || '')));
  const blocked = new Set(['BLOCKED', 'BLOCKED_EXTERNAL', 'NOT_IMPLEMENTED', 'STUB']);
  const available = rows.filter(row => row.id !== 'github.repository.read' && row.enabled !== false
    && !blocked.has(String(row.status || '').toUpperCase())
    && !['OFFLINE', 'UNAVAILABLE'].includes(String(row.health || '').toUpperCase())
    && row.status !== 'EXISTANT_MAIS_ECHEC_RUNTIME');
  return {
    available: available.length > 0,
    source_observed: rows.some(row => row.tested_now === true && row.last_execution?.status === 'SUCCEEDED'
      && ['READ','SEARCH'].includes(row.code_observation)),
    capabilities: rows.map(row => ({
      id: String(row?.id || ''),
      status: String(row?.status || 'UNKNOWN'),
      health: String(row?.health || 'UNKNOWN'),
      tested_now: row?.tested_now === true,
      observation: row.code_observation || null,
      partial: row.partial === true,
    })),
  };
}

// Completed source reads remain evidence when inference is unavailable. This
// is a receipt, never a diagnosis or a diff inferred from a single snapshot.
export function codeReadEvidenceAnswer(rows = []) {
  const lines=[];
  const notices=[];
  for(const {row,evidence} of currentCodeObservations(rows).filter(({row})=>row.capability!=='code.integrity').slice(0,4).reverse()){
    const result=row.result||{};
    const ref=evidence.head?' · SHA '+evidence.head:'';
    if(evidence.kind==='FAILED' && /^CODE_[A-Z0-9_]{1,75}$/.test(row.error||'')) {
      notices.push('Lecture impossible ('+row.error+').');
    }
    for(const failed of (Array.isArray(result.failed_paths)?result.failed_paths:[]).slice(0,5)){
      if(row.status==='SUCCEEDED' && row.capability==='code.search' && /^CODE_[A-Z0-9_]{1,75}$/.test(failed?.code))
        notices.push('Fichier non lu : '+failed.path+' ('+failed.code+').');
    }
    if(evidence.kind==='READ'){
      const range=Number.isInteger(result.start_line)&&!result.content_truncated?' · lignes '+result.start_line+'–'+(result.end_line||result.start_line):'';
      lines.push('Lecture : '+evidence.path+range+ref+(evidence.partial?' · lecture partielle':'')+(result.content_truncated?' (extrait abrégé pour le chat)':''));
    } else if(evidence.code==='CODE_SEARCH_NO_READABLE_SOURCE'){
      notices.push('Je n’ai pu lire aucun fichier. Je dois vérifier l’accès au dépôt et réessayer la lecture ciblée avant de conclure.');
    } else if(evidence.kind==='NO_SOURCE'){
      notices.push('Aucune lecture de fichier confirmée. '+result.matches.length+' extrait(s) signalé(s).');
    } else if(evidence.kind==='SEARCH'){
      if(evidence.partial)lines.push('Recherche partielle. Des fichiers restent à vérifier.');
      if(result.tree_complete===false)lines.push('Arbre incomplet.');
      if(result.skipped_large_files>0)lines.push('Fichiers trop volumineux ignorés : '+result.skipped_large_files+'.');
      lines.push('Recherche effectuée'+ref+' : '+result.matches.length+' extrait(s) retourné(s), dans une recherche bornée.');
      for(const match of result.matches.slice(0,5))if(typeof match?.path==='string')lines.push('Source : '+match.path+(Number.isInteger(match.line)?' · ligne '+match.line:''));
    }
  }
  if(!lines.length)return notices.join('\n')||null;
  lines.push(...notices);
  return 'Éléments de mon code effectivement consultés :\n'+lines.join('\n')+'\n\nCes lectures ne prouvent pas les changements depuis une version précédente, ni une cause de panne. Aucun diagnostic, test ou correctif n’est validé pour ce tour.';
}

export function selectRelevantOperationalExperience(goal, corrections = [], contextual = [], limit = 12) {
  const text = String(goal || '').toLowerCase();
  const terms = [...new Set(text.split(/[^\p{L}\p{N}_-]+/u).filter(x => x.length >= 4))].slice(0, 24);
  const criticalIds = new Set([
    'bootstrap-canonical-cleanup-handoff-20260916',
    'bootstrap-mandatory-xp-checkpoint-20260916',
    'bootstrap-runtime-path-authority-20260918',
    'bootstrap-post-pass-reconcile-adapt-20260918',
    'bootstrap-code-access-capability-truth-20260918',
    'bootstrap-continuous-experience-read-20260918',
  ]);
  const merged = [];
  for (const row of [...(Array.isArray(contextual) ? contextual : []), ...(Array.isArray(corrections) ? corrections : [])]) {
    const id = String(row?.id || '');
    if (!id || isRetiredCouncilExperience(row) || merged.some(x => String(x?.id || '') === id)) continue;
    merged.push(row);
  }
  const scored = merged.map(row => {
    const tests = Array.isArray(row?.tests) ? row.tests : [];
    const hay = [row?.id, row?.domain, row?.task, row?.input, row?.after, row?.rationale, row?.lesson, ...tests, ...(row?.tags || [])].join(' ').toLowerCase();
    const relevance = terms.reduce((n, term) => n + (hay.includes(term) ? 2 : 0), 0);
    const critical = criticalIds.has(String(row?.id || '')) ? 100 : 0;
    const validated = row?.validated === false ? -20 : 5;
    const tags = Array.isArray(row?.tags) ? row.tags : [];
    const learnedCorrection = row?.validated === true && critical === 0 && relevance >= 4
      && (tags.includes('verified-repair') || /^(?:repair|teacher):/.test(String(row?.id || '')));
    return { row, score: critical + relevance + validated, learnedCorrection };
  }).sort((a,b) => b.score - a.score);
  const cap = Math.max(1, Math.min(20, Number(limit) || 12));
  const picked = scored.slice(0, cap);
  // Standing rules stay. A matching validated repair replaces the least relevant
  // non-critical row so a later similar failure can reuse the proven method.
  const learned = scored.find(item => item.learnedCorrection);
  if (learned && !picked.includes(learned)) {
    let index = -1;
    for (let i = picked.length - 1; i >= 0; i -= 1) {
      if (!criticalIds.has(String(picked[i].row?.id || ''))) { index = i; break; }
    }
    if (index >= 0) picked[index] = learned;
  }
  return picked.map(x => x.row);
}

async function loadOperationalExperience(env, goal) {
  const memory = new MentorMemoryRepository(env?.DB || null);
  const engine = new LearningEngine({ memory });
  let corrections = [];
  let contextual = [];
  try { corrections = await engine.corrections({ limit: 500 }); } catch {}
  try {
    const ctx = await memory.experienceContext(goal, { limit: 8 });
    contextual = [...(ctx?.validated || []), ...(ctx?.observations || [])];
  } catch {}
  return selectRelevantOperationalExperience(goal, [...MEL_RUNTIME_OPERATING_EXPERIENCE, ...corrections], contextual, 12);
}

export function summarizeToolResult(result) {
  try {
    const summary = JSON.parse(JSON.stringify(result, function (_k, value) {
      if (typeof value === 'string' && _k !== 'content' && _k !== 'path' && value.length > 200 && /<[a-z!]/i.test(value)) value = plainTextIfHtml(value);
      if (typeof value === 'string' && value.length > 12000) return value.slice(0,6000) + '\n[TRUNCATED_MIDDLE]\n' + value.slice(-6000);
      return value;
    }));
    if (typeof result?.content === 'string' && result.content.length > 12000 && typeof result.path === 'string') {
      summary.content_truncated = true;
      summary.partial = true;
    }
    return summary;
  } catch { return { error: 'TOOL_RESULT_SERIALIZATION_FAILED' }; }
}

function asksForPicture(userText) {
  const asked = String(userText || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return /\b(?:photo|image|portrait)\b/.test(asked.replace(/\bpapae\b/g, 'pape'));
}

export function inferPublicImageLookup(text) {
  const inferred = inferChatMediaCapability(text);
  return inferred?.id === 'web.images.search' ? inferred : null;
}

function validatedPictureUrl(toolResults) {
  const evidence = (toolResults || []).find(row => ['web.research','web.images.search'].includes(row?.capability) && row?.status === 'SUCCEEDED');
  const sources = Array.isArray(evidence?.result?.sources) ? evidence.result.sources : [];
  return sources.map(source => String(source?.image_url || '')).find(url => /^https:\/\//.test(url) && !/\.svg(?:$|\?)/i.test(url)) || '';
}


function hasVisibleImage(text, image) {
  let fence = null;
  const visible = [];
  for (const line of String(text || '').split('\n')) {
    const marker = line.match(/^\s*(`{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null;
      continue;
    }
    if (!fence) visible.push(line.replace(/`[^`\n]*`/g, ''));
  }
  return [...visible.join('\n').matchAll(/!\[[^\]\n]*\]\((https:\/\/[^)\s]+)\)/g)]
    .some(match => match[1] === image);
}

function withOfficialVisual(responseText, userText, toolResults) {
  if (!inferPublicImageLookup(userText)) return responseText;
  const evidence=(toolResults||[]).find(row=>row.capability==='web.images.search');
  if(!evidence)return responseText;
  if(evidence.status!=='SUCCEEDED')return 'La recherche d’images a échoué : '+String(evidence.error||'IMAGE_PROVIDER_FAILED')+'. Tu peux réessayer la recherche.';
  const images=Array.isArray(evidence.result?.images)?evidence.result.images:[];
  if(!images.length){
    const source=evidence.result?.sources?.find(row=>/^https:\/\//.test(String(row.url||'')));
    return 'Aucune photo affichable n’a été obtenue ('+String(evidence.result?.code||'IMAGE_SEARCH_EMPTY')+').'+(source?'\n\n[Consulter la source]('+source.url+')':' Tu peux préciser le sujet ou réessayer.');
  }
  // Keep requested explanations, but only provider-confirmed URLs may create
  // media or citations here. A generated URL is not retrieval evidence.
  const wantsExplanation=/\b(?:explique|expliquer|compare|comparer|d[ée]cris|d[ée]crire|r[ée]sume|r[ée]sumer|pr[ée]sente|pr[ée]senter)\b/i.test(userText);
  const explanation=wantsExplanation?stripLeakedToolCalls(responseText).replace(/!\[[^\]]*\]\([^)]*\)/g,'').replace(/\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/https?:\/\/\S+/g,'').trim().slice(0,6000):'';
  // A provider title is evidence metadata, not conversation text.
  // Preserve each link but answer with a natural, source-backed caption.
  // When the official Vatican page supplies the portrait itself, its exact
  // matching title can identify the sitter without guessing from a URL.
  const officialPortraitSource=(Array.isArray(evidence.result?.sources)?evidence.result.sources:[]).find(source=>{
    try {
      const url=new URL(String(source?.url||''));
      return (url.hostname==='vatican.va'||url.hostname.endsWith('.vatican.va'))
        && String(source?.image_url||'')===String(images[0]?.url||'');
    } catch { return false; }
  });
  const officialTitleName=String(officialPortraitSource?.title||'')
    .match(/\b(?:L[ée]on|Leo|Fran[çc]ois|Beno[iî]t|Jean-Paul|Pie)\s+[IVX]{1,6}\b/i)?.[0]||'';
  const identity=String(evidence.result?.official_identity||officialTitleName)
    .replace(/[\[\]<>\x60*_{}()#!~|]/g,'').trim().slice(0,80);
  const intro=identity
    ? 'Voici '+(images.length===1?'une photo':'des photos')+' du pape '+identity+'.'
    : 'Voici '+(images.length===1?'une photo':'des photos')+' correspondant à ta demande.';
  return (explanation?explanation+'\n\n':'')+intro+'\n\n'+images.map((image,index)=>'![Photo '+(index+1)+']('+image.url+')\n\n[Source '+(index+1)+']('+image.source_url+')').join('\n\n');
}

function responseAdmitsUncertainty(value) {
  return /\b(?:je\s+ne\s+sais\s+pas|je\s+n['’]?ai\s+pas\s+la\s+r[ée]ponse|je\s+ne\s+peux\s+pas\s+(?:r[ée]pondre|faire|ex[ée]cuter|lancer)|je\s+n['’]?arrive\s+pas\s+[àa]|impossible\s+pour\s+moi|aucun\s+chemin\s+d['’]?action|je\s+ne\s+sais\s+pas\s+comment)\b/i.test(String(value || ''));
}

function actionLikeRequest(value) {
  return /\b(?:fais|faire|lance|lancer|ex[ée]cute|ex[ée]cuter|envoie|envoyer|ouvre|ouvrir|cr[ée]e|cr[ée]er|modifie|modifier|corrige|corriger|r[ée]pare|r[ée]parer|d[ée]ploie|d[ée]ployer|teste|tester|v[ée]rifie|v[ée]rifier|mets?\s+[àa]\s+jour|continue|avance)\b/i.test(String(value || ''));
}

export {
  responseAdmitsUncertainty,
  actionLikeRequest,
  loadOperationalExperience,
  withOfficialVisual,
  hasVisibleImage,
  validatedPictureUrl
};
