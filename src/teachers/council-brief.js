// Pure construction of independent briefs and their evidence. This module
// does not discover providers, permit execution or validate a verdict.
export const COUNCIL_ROLES = Object.freeze([
  Object.freeze({
    id: 'ARCHITECTURE_REUSE',
    label: 'Architecture et réutilisation',
    focus: 'Réutiliser les briques existantes, limiter les doublons, proposer le plus petit changement cohérent.'
  }),
  Object.freeze({
    id: 'SECURITY_GOVERNANCE',
    label: 'Sécurité et gouvernance',
    focus: 'Chercher les risques, permissions, secrets, coûts, régressions, rollback et comportements fail-closed.'
  }),
  Object.freeze({
    id: 'TESTS_EVIDENCE',
    label: 'Tests et preuves',
    focus: 'Définir des critères d’acceptation observables, tests ciblés, non-régression et preuves exactes.'
  }),
  Object.freeze({
    id: 'PRODUCT_INTEGRATION',
    label: 'Produit et intégration',
    focus: 'Vérifier la valeur réelle, l’intégration à la roadmap, l’UX système et les dépendances entre modules.'
  }),
  Object.freeze({
    id: 'MEMORY_AUTONOMY',
    label: 'Mémoire et autonomie',
    focus: 'Vérifier continuité, mémoire, reprise, provenance, idempotence et capacité à continuer sans duplication.'
  }),
]);

export const REQUIRED_COUNCIL_ROLE_IDS = Object.freeze([
  'ARCHITECTURE_REUSE',
  'SECURITY_GOVERNANCE',
  'TESTS_EVIDENCE',
  'PRODUCT_INTEGRATION',
]);

function roleFor(index) {
  return COUNCIL_ROLES[index % COUNCIL_ROLES.length];
}

export function buildAssignments(eligible) {
  const assignments = eligible.map((provider, index) => ({
    memberId: provider.id,
    provider,
    role: roleFor(index),
    supplemental: false,
  }));
  const assignedRoles = new Set(assignments.map(row => row.role.id));
  let cursor = 0;
  for (const roleId of REQUIRED_COUNCIL_ROLE_IDS) {
    if (assignedRoles.has(roleId)) continue;
    const role = COUNCIL_ROLES.find(candidate => candidate.id === roleId);
    const provider = eligible[cursor % eligible.length];
    assignments.push({
      memberId: `${provider.id}::${role.id}`,
      provider,
      role,
      supplemental: true,
    });
    assignedRoles.add(role.id);
    cursor += 1;
  }
  return assignments;
}

export function promptFor(member, brief, role) {
  return [
    'Tu participes au Council technique de MELITURGOS.',
    'Ta réponse doit être indépendante, concrète, prudente et fondée sur les éléments fournis.',
    'Ne suppose jamais qu’une capacité existe si elle n’est pas prouvée dans le contexte.',
    `RÔLE: ${role.label} (${role.id})`,
    `FOCUS: ${role.focus}`,
    'OBJECTIF:', brief.goal,
    'CONTEXTE:', JSON.stringify(brief.context || {}),
    'QUESTIONS:', ...brief.questions.map((q, i) => `${i + 1}. ${q}`),
    'Réponds en six points courts (EXISTANT, MANQUES, OPTIONS, RISQUES, RECOMMANDATION, TESTS), 200 mots maximum. Conserve les preuves manquantes explicites.',
    `MEMBRE: ${member}`
  ].join('\n');
}

export function boundedText(value, max = 7000) {
  return String(value || '').trim().slice(0, max);
}

function stableDigest(value) {
  const text = JSON.stringify(value);
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function critiqueRows(report) {
  return (report?.responses || []).map((row, index) => {
    const answer = row?.answer || {};
    return Object.freeze({
      index: index + 1,
      member_id: row?.member || null,
      role: answer.role || null,
      role_label: answer.role_label || null,
      assigned_provider_id: answer.assigned_provider_id || null,
      responding_provider_id: answer.provider_id || null,
      provider_fallback_used: answer.provider_fallback_used === true,
      provider_attempts: Array.isArray(answer.provider_attempts) ? [...answer.provider_attempts] : [],
      provider: answer.provenance?.provider || null,
      model: answer.provenance?.model || null,
      content: boundedText(answer.content),
    });
  });
}

export function critiqueEvidence(report) {
  const rows = critiqueRows(report);
  const assigned = [...new Set(rows.map(row => row.assigned_provider_id).filter(Boolean))];
  const responding = [...new Set(rows.map(row => row.responding_provider_id).filter(Boolean))];
  const roles = [...new Set(rows.map(row => row.role).filter(Boolean))];
  return Object.freeze({
    review_count: rows.length,
    required_role_count: REQUIRED_COUNCIL_ROLE_IDS.length,
    role_coverage: roles,
    all_required_roles_present: REQUIRED_COUNCIL_ROLE_IDS.every(role => roles.includes(role)),
    unique_assigned_providers: assigned,
    unique_responding_providers: responding,
    provider_reuse: rows.length > assigned.length,
    fallback_reviews: rows.filter(row => row.provider_fallback_used).length,
    critiques_digest: stableDigest(rows),
    critiques: Object.freeze(rows),
  });
}

export function synthesisPrompt({ goal, context, report }) {
  const independent = critiqueRows(report);
  const inputDigest = stableDigest(independent);
  return {
    inputDigest,
    text: [
    'Tu es MEL, coordinatrice du Council multi-IA de MELITURGOS.',
    'Les avis ci-dessous ont été produits indépendamment. Ne les fusionne pas aveuglément.',
    'Identifie les accords, désaccords, hypothèses non prouvées et risques.',
    'Privilégie la réutilisation de l’existant, le plus petit diff réversible, les preuves et le zéro coût ajouté.',
    'N’invente aucune capacité ni aucun résultat de test.',
    'OBJECTIF:', goal,
    'CONTEXTE:', JSON.stringify(context || {}),
    'AVIS INDÉPENDANTS:', JSON.stringify(independent),
    `CRITIQUES_DIGEST: ${inputDigest}`,
    'En 300 mots maximum, produis une SYNTHÈSE MEL avec: CONSENSUS, DÉSACCORDS, DÉCISION RECOMMANDÉE, PLAN MINIMAL, TESTS, RISQUES, QUESTIONS POUR LE TEACHER.'
  ].join('\n'),
  };
}
