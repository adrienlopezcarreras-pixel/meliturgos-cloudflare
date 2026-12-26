function compactInferenceText(value, limit) {
  const text = String(value || '');
  if (text.length <= limit) return text;
  const marker = '\n[CONTEXTE COMPACTÉ POUR REPRISE INFERENCE]\n';
  const room = Math.max(0, limit - marker.length);
  const head = Math.ceil(room * 0.55);
  const tail = Math.max(0, room - head);
  return `${text.slice(0, head)}${marker}${tail ? text.slice(-tail) : ''}`;
}

export function compactInferenceMessages(messages = [], {
  systemChars = 24000,
  historyChars = 12000,
  maxHistoryMessages = 8,
} = {}) {
  const rows = Array.isArray(messages) ? messages : [];
  const system = rows.find(row => String(row?.role || '') === 'system');
  const nonSystem = rows.filter(row => String(row?.role || '') !== 'system');
  const current = nonSystem.length ? nonSystem.at(-1) : null;
  const history = current ? nonSystem.slice(0, -1) : nonSystem.slice();
  const selected = history.slice(-Math.max(0, Math.min(12, Number(maxHistoryMessages) || 8)));
  let remaining = Math.max(2000, Math.min(30000, Number(historyChars) || 12000));
  const compactHistory = [];

  for (let i = selected.length - 1; i >= 0; i -= 1) {
    const row = selected[i];
    const content = String(row?.content || '');
    if (!remaining) break;
    const bounded = compactInferenceText(content, Math.min(content.length || 0, remaining));
    compactHistory.push({ role: String(row?.role || 'user'), content: bounded });
    remaining = Math.max(0, remaining - bounded.length);
  }
  compactHistory.reverse();

  return [
    ...(system ? [{ role: 'system', content: compactInferenceText(system.content, Math.max(8000, Math.min(40000, Number(systemChars) || 24000))) }] : []),
    ...compactHistory,
    ...(current ? [{ role: String(current.role || 'user'), content: String(current.content || '') }] : []),
  ];
}

