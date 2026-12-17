// Keep preflight and native chat aligned before either can select an external tool.
/**
 * A MEL WORK readiness question needs actual runtime observations, not a
 * model-generated prerequisite checklist. This applies to long prompts too.
 * It does not intercept an ordinary request to perform work.
 */
export function isMelWorkReadinessQuestion(input) {
  const value = String(input || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  // "MEL WORK", or plain "work"/"travailler"/"bosser" as the owner says it in chat.
  const named = /\bmel\s*work\b/.test(value);
  if (!named && !/\b(?:work|travaill\w*|bosse\w*)\b/.test(value)) return false;
  const asks = /\b(?:verifi\w*|controle\w*|diagnostic|pret\w*|readiness|connexion\w*|connect\w*|acces|disponib\w*|capacite\w*|outil\w*|permission\w*|configuration\w*|secret\w*|token\w*|jeton\w*|cle\w*|manqu\w*|besoin\w*|bloqu\w*|pourquoi|statut|etat|ou en)\b/.test(value);
  if (named) return asks;
  // Without the product name, only a question about what is missing/blocked;
  // "travailler"/"bosser" must be about MEL herself ("te manque", "tu es prête").
  if (!/\b(?:manqu\w*|besoin\w*|bloqu\w*|pourquoi|pret\w*|statut|ou en)\b/.test(value)) return false;
  return /\bwork\b/.test(value) || /(?:^|[^a-z])(?:te|tu|t')\s*(?:\w+\s+)?(?:manqu|besoin|bloqu|es|est|faut|travaill|bosse)/.test(value);
}

// Public search keywords are common identifiers in source code. Decide
// before running an inferred tool, not after sending its query off-device.
export function suppliedProgrammingExample(text) {
  const value = String(text || '');
  return /\x60{3}[\s\S]*?\x60{3}|\x60[^\x60\n]*(?:[=(){};]|\?\?|\|\|)[^\x60\n]*\x60/.test(value)
    || /\b(?:function\s+[\w$]+|def\s+\w+|fn\s+\w+)\s*\(|\b(?:const|let|var)\s+[\w$]+\s*=|(?:\)|\w)\s*=>/.test(value)
    || (/\b(?:javascript|typescript|python|java|php|rust|sql|code|expression|fonction)\b/i.test(value)
      && /\?\?|\|\||&&|===|!==|\breturn\s+\S/.test(value));
}
