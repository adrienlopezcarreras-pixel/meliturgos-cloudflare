// Identify connected reads and describe receipts without copying private data.
import { connectedDiscussionOnly, privateConnectedDataRequest } from './connected-data-intent.js';
import { calendarReadRequested, parisTimeWindow } from './assistant-time.js';
import { mediaAnalysisReceipt } from './chat-media.js';
import { describeReadPage } from '../chat/connected-read-summary.js';
import { connectorHealthCode } from './tool-failure-details.js';

// Extract quantities only immediately before the mail noun. Dates, references
// and invoice numbers in the search term must remain searchable.
const MAIL_QUANTITY = /\b([1-9]\d{0,2}|deux|trois|quatre|cinq|six|sept|huit|neuf|dix)(?=\s+(?:(?:derniers?|nouveaux|r[ée]cents?)\s+)?(?:mails?|e-?mails?|courriels?|messages?)\b)/i;
const MAIL_COUNTS = { deux:2, trois:3, quatre:4, cinq:5, six:6, sept:7, huit:8, neuf:9, dix:10 };
function mailReadLimit(text, maximum) {
  const quantity = text.match(MAIL_QUANTITY)?.[1]?.toLowerCase();
  return quantity ? Math.min(maximum, MAIL_COUNTS[quantity] || Number(quantity)) : maximum;
}

function mailSendRequested(text) {
  return /\b(?:envoie|envoyer|send)\b[\s\S]*\b(?:mails?|e-?mails?|messages?|courriels?)\b/i.test(text);
}

function connectedSearchQuery(value, providerPattern) {
  const raw = String(value || '').trim();
  const literals = [];
  const stripped = raw.replace(/[\uE000\uE001]/g,' ')
    .replace(/[\p{L}\p{N}_+@%-]+(?:\.[\p{L}\p{N}_+@%-]+)+/gu, term => '\uE000'+(literals.push(term)-1)+'\uE001')
    .replace(MAIL_QUANTITY, ' ')
    .replace(/^(?:bonjour|bonsoir|salut)\b[,! ]*/i, '')
    .replace(/^(?:peux|pourrais)[- ]tu (?:me )?|^merci de (?:me )?/i, '')
    .replace(/^(?:lire|montrer|afficher|lister|consulter)\b/i, '')
    .replace(/\b(cherche|recherche|trouve|montre|liste|lis|regarde|affiche)[- ]moi\b/gi, ' ')
    .replace(providerPattern, ' ')
    .replace(/\b(?:cherche|recherche|trouve|montre|liste|lis|regarde|affiche|donne[- ]moi|dans|sur|de|des|du|la|le|les|un|une|mes|mon|ma|contacts?|google|mails?|e-?mails?|courriels?|messages?|fichiers?|documents?|sites?|bo[iî]te|r[ée]ception|stp|s['’]il\s+te\s+pla[iî]t)\b/gi, ' ')
    .replace(/[?!.,;:]+/g, ' ')
    .replace(/(?:^|\s)(?:ai[- ]je|j['’]ai|est[- ]ce\s+que|y\s+a[- ]t[- ]il|quels?|quelles?|sont|re[çc]us?|non\s+lus?|nouveaux|nouvelles?|derniers?|derni[eè]res?|r[ée]cents?|r[ée]centes?)(?=\s|$)/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\uE000(\d+)\uE001/g, (_,index)=>literals[Number(index)])
    .trim();
  return stripped.length >= 2 ? stripped.slice(0, 300) : '';
}

function connectedUnreadRequested(raw) {
  return /\b(?:non[\s-]+lu(?:e)?s?|unread)\b/i.test(raw);
}

function withoutConnectedUnread(raw) {
  return raw.replace(/\b(?:non[\s-]+lu(?:e)?s?|unread)\b/gi, ' ');
}

function gmailConnectedQuery(query, unread, defaultQuery) {
  if (!unread) return query || defaultQuery;
  return query ? (query.startsWith('is:unread ') ? query : 'is:unread ' + query) : 'is:unread';
}

export function inferConnectedDataCapability(value) {
  const raw = String(value || '').trim();
  if (!raw || connectedDiscussionOnly(raw) || !privateConnectedDataRequest(raw)) return null;

  const emailSend = /\b(?:envoie|envoyer|send)\b[\s\S]*\b(?:mail|email|message)\b/i.test(raw);
  if (!emailSend && mailSendRequested(raw)) return null;
  if (emailSend) {
    const address = raw.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] || '';
    const subject = raw.match(/\b(?:objet|sujet)\s*[:=-]\s*([^\n]+?)(?=\s+\b(?:message|corps)\s*[:=-]|$)/i)?.[1]?.trim() || '';
    const body = raw.match(/\b(?:message|corps)\s*[:=-]\s*([\s\S]+)$/i)?.[1]?.trim() || '';
    if (address && subject && body) {
      const outlook = /\b(?:outlook|msn|hotmail|live\.com)\b/i.test(raw);
      return {
        id: outlook ? 'outlook.messages.send' : 'gmail.messages.send',
        input: { to: [address], subject: subject.slice(0, 998), body: body.slice(0, 100000) },
        execution_intent: 'CONNECTED_DATA_MUTATION',
      };
    }
    // An incomplete mutation request must never degrade into a read/search
    // operation. Ask the model to clarify the missing fields instead.
    return null;
  }

  if (/\b(?:outlook|msn|hotmail|live\.com)\b/i.test(raw)) {
    const unreadOnly = connectedUnreadRequested(raw);
    const query = connectedSearchQuery(withoutConnectedUnread(raw),
      /\b(?:outlook|msn|hotmail|live\.com)\b/gi);
    return { id: 'outlook.messages.search', input: { ...(query ? { query } : {}), ...(unreadOnly ? { unread_only: true } : {}), limit: mailReadLimit(raw, 20) } };
  }
  if (/\bgmail\b/i.test(raw)) {
    const query = connectedSearchQuery(withoutConnectedUnread(raw), /\bgmail\b/gi);
    return { id: 'gmail.messages.search', input: { query: gmailConnectedQuery(query, connectedUnreadRequested(raw), 'newer_than:30d'), limit: mailReadLimit(raw, 20) } };
  }
  if (calendarReadRequested(raw)) {
    return { id: 'calendar.events.read', input: { ...parisTimeWindow(raw), limit: 20 } };
  }
  if (/\b(?:contacts?|carnet\s+d['’]adresses|r[ée]pertoire)\b/i.test(raw)
      && /\b(?:mes|mon|dans|google|contacts?|carnet|r[ée]pertoire)\b/i.test(raw)) {
    const query = connectedSearchQuery(raw, /\b(?:google\s+contacts|mes\s+contacts|mon\s+carnet\s+d['’]adresses|contacts?)\b/gi);
    return query
      ? { id: 'contacts.search', input: { query, limit: 20 } }
      : { id: 'contacts.list', input: { limit: 20 } };
  }
  if (/\b(?:google\s+tasks|mes\s+t[âa]ches?)\b/i.test(raw)) {
    return { id: 'tasks.tasklists.read', input: { limit: 20 } };
  }
  if (/\bonedrive\b/i.test(raw)) {
    const wantsSearch = /\b(?:cherche|recherche|trouve)\b/i.test(raw);
    const query = connectedSearchQuery(raw, /\bonedrive\b/gi);
    return wantsSearch && query
      ? { id: 'onedrive.files.search', input: { query, limit: 20 } }
      : { id: 'onedrive.files.list', input: { limit: 20 } };
  }
  if (/\b(?:google\s+drive|mon\s+drive|drive)\b/i.test(raw)) {
    const wantsSearch = /\b(?:cherche|recherche|trouve)\b/i.test(raw);
    const query = connectedSearchQuery(raw, /\b(?:google\s+|mon\s+)?drive\b/gi);
    return wantsSearch && query
      ? { id: 'drive.files.search', input: { query, limit: 20 } }
      : { id: 'drive.files.list', input: { limit: 20 } };
  }
  // Mail without a named provider: Gmail is the connected Google account.
  if (/\b(?:mails?|e-?mails?|courriels?|messages?|bo[iî]te\s+(?:mail|de\s+r[ée]ception)|messagerie)\b/i.test(raw)) {
    const query = connectedSearchQuery(withoutConnectedUnread(raw), /\b(?:gmail|derniers?|derni[eè]res?|r[ée]cents?|nouveaux)\b/gi);
    return { id: 'gmail.messages.search', input: { query: gmailConnectedQuery(query, connectedUnreadRequested(raw), 'newer_than:7d'), limit: mailReadLimit(raw, 15) } };
  }
  return null;
}


export function inferConnectedReadPlan(value) {
  const raw = String(value || '').trim();
  if (connectedDiscussionOnly(raw) || !privateConnectedDataRequest(raw) || mailSendRequested(raw)) return [];
  const single = inferConnectedDataCapability(raw);
  if (single?.execution_intent === 'CONNECTED_DATA_MUTATION') return [];
  const plan = [];
  const outlookRequested = /\b(?:outlook|msn|hotmail|live\.com)\b/i.test(raw);
  const onedriveRequested = /\bonedrive\b/i.test(raw);
  const commonProviderQuery = connectedSearchQuery(
    withoutConnectedUnread(raw),
    /\b(?:gmail|outlook|msn|hotmail|live\.com|onedrive|(?:google\s+|mon\s+)?drive)\b/gi,
  ).replace(/\b(?:et|puis)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  const genericMailRequest = /\b(?:mails?|e-?mails?|courriels?|messages?|bo[iî]te\s+(?:mail|de\s+r[ée]ception))\b/i.test(raw)
    && !outlookRequested;
  if (/\bgmail\b/i.test(raw) || genericMailRequest) {
    const carried = single?.id === 'gmail.messages.search'
      ? String(single.input?.query || '').trim()
      : commonProviderQuery;
    const unread = connectedUnreadRequested(raw);
    const leftoverInstruction = !carried
      || /\b(?:agenda|calendrier|calendar|drive|pipedream|outlook|onedrive|[ée]v[ée]nements?|fichiers?)\b/i.test(carried);
    plan.push({
      id: 'gmail.messages.search',
      input: { query: gmailConnectedQuery(leftoverInstruction ? '' : carried, unread, 'in:inbox'), limit: mailReadLimit(raw, 5) },
    });
  }
  if (outlookRequested) {
    const unreadOnly = connectedUnreadRequested(raw);
    plan.push({
      id: 'outlook.messages.search',
      input: { ...(commonProviderQuery ? { query: commonProviderQuery } : {}), ...(unreadOnly ? { unread_only: true } : {}), limit: mailReadLimit(raw, 5) },
    });
  }
  if (/\b(?:google\s+agenda|google\s+calendar|agenda|calendrier|calendar)\b/i.test(raw)) {
    plan.push({ id: 'calendar.events.read', input: { ...parisTimeWindow(raw), limit: 5 } });
  }
  if (/\b(?:google\s+contacts|contacts?\s+google|mes\s+contacts|mon\s+carnet\s+d['’]adresses(?:\s+google)?)\b/i.test(raw)) {
    const query = single?.id === 'contacts.search' ? String(single.input?.query || '').trim() : '';
    plan.push(query
      ? { id: 'contacts.search', input: { query, limit: 5 } }
      : { id: 'contacts.list', input: { limit: 5 } });
  }
  if (/\b(?:google|mon)\s+drive\b/i.test(raw)) {
    const explicitJointSearch = /\b(?:cherche|recherche|trouve)\b/i.test(raw) && commonProviderQuery;
    plan.push(explicitJointSearch
      ? { id: 'drive.files.search', input: { query: commonProviderQuery, limit: 5 } }
      : { id: 'drive.files.list', input: { limit: 5 } });
  }
  if (onedriveRequested) {
    plan.push(commonProviderQuery
      ? { id: 'onedrive.files.search', input: { query: commonProviderQuery, limit: 5 } }
      : { id: 'onedrive.files.list', input: { limit: 5 } });
  }
  const unique = [];
  const seen = new Set();
  for (const step of plan) {
    if (seen.has(step.id)) continue;
    seen.add(step.id);
    unique.push(step);
  }
  return unique.length >= 2 ? unique : [];
}

export function uncertainWriteReceipt(row) {
  if (row?.status !== 'FAILED' || row.action_may_have_run !== true) return '';
  const id = row.partial_creation === true && typeof row.created_file_id === 'string'
    && /^[A-Za-z0-9_-]{1,500}$/.test(row.created_file_id) ? row.created_file_id : '';
  return ' — opération potentiellement exécutée : ne pas relancer sans vérifier son état.'
    + (row.partial_creation === true ? ' Création partielle confirmée.' : '')
    + (id ? ' Identifiant de la ressource : ' + id + '.' : '');
}

// The bus can complete a call that only *requested* work. Preserve the
// observed result without upgrading an acknowledgement to a completed job.
function receiptRows(toolResults) {
  return (Array.isArray(toolResults) ? toolResults : []).filter(Boolean).map(row => {
    const capability = /^[a-zA-Z0-9._:-]{1,160}$/.test(String(row.capability || ''))
      ? String(row.capability) : 'unknown';
    const state = String(row.result?.status || '').toUpperCase();
    let status = row.status;
    if (status === 'SUCCEEDED') {
      if (row.result?.ok === false || ['FAILED','REJECTED','BLOCKED','CANCELLED','CANCELED','EXPIRED'].includes(state)) {
        status = 'FAILED';
      } else if (['QUEUED','ACCEPTED','PENDING','RUNNING','PROCESSING','IN_PROGRESS'].includes(state)) {
        status = 'QUEUED';
      }
    }
    const normalized = { ...row, capability, status };
    if (status === 'FAILED') {
      const error = String(row.error || row.result?.code || 'CAPABILITY_FAILED');
      normalized.error = /^[A-Z][A-Z0-9_]{0,159}$/.test(error) ? error : 'CAPABILITY_FAILED';
    }
    return normalized;
  });
}

const mediaReceipt = row => /^(?:media\.|web\.(?:images|media)\.|image\.|video\.|audio\.)/i.test(row.capability)
  || ['media','images','attachments','artifacts'].some(key => Array.isArray(row.result?.[key]) && row.result[key].length > 0);

export function deterministicToolReceipts(toolResults = []) {
  const rows = receiptRows(toolResults);
  if (!rows.length) return null;
  const succeeded = rows.every(row => row.status === 'SUCCEEDED');
  const failed = rows.every(row => row.status === 'FAILED');
  const queued = rows.some(row => row.status === 'QUEUED');
  const lines = rows.map(row => {
    const id = String(row.capability);
    if (row.status === 'QUEUED') return 'Compétence ' + id + ' mise en attente : exécution non confirmée.';
    if (row.status === 'SUCCEEDED') {
      const analysis = mediaAnalysisReceipt(row);
      if (analysis && rows.length === 1 && !row.status_only) return analysis;
      // Multi-connector receipts preserve status without copying private records into the transcript.
      if (rows.length > 1 || row.status_only || mediaReceipt(row)
        || /^(?:gmail|calendar|contacts|drive|outlook|onedrive|mail|files|tasks|computer|memory|secrets)\./i.test(id)) {
        const partial = row.result?.has_more === true || row.result?.incomplete_search === true || row.result?.content_truncated === true;
        const message = describeReadPage(row) || 'Compétence ' + id + ' exécutée et vérifiée par le bus.';
        return message + (partial ? ' Résultats partiels.' : '');
      }
      const data = JSON.stringify(row.result ?? null);
      return 'Compétence ' + id + ' exécutée et vérifiée par le bus. Résultat :\n'
        + data.slice(0, 7000) + (data.length > 7000 ? '\n[Résultat abrégé, données structurées dans tool_results]' : '');
    }
    const health = row.error === 'CAPABILITY_UNAVAILABLE' && connectorHealthCode(row.health_code);
    if (health) {
      const cause = health.endsWith('_REQUIRED') ? 'Vérifie la connexion du compte.' : 'Vérifie la disponibilité du service.';
      return 'Lecture impossible pour ' + id + '. ' + cause + ' (' + health + ')' + uncertainWriteReceipt(row);
    }
    return 'La compétence ' + id + ' n’a pas été exécutée avec succès : '
      + String(row.error || 'CAPABILITY_FAILED') + '.' + uncertainWriteReceipt(row);
  });
  const status = succeeded ? 200 : failed ? 502 : queued && rows.every(row => ['QUEUED','SUCCEEDED'].includes(row.status)) ? 202 : 207;
  return { ok:succeeded, status, text:lines.join('\n\n') };
}

export function connectorReadsFactualAnswer(toolResults = []) {
  const rows = (Array.isArray(toolResults) ? toolResults : []).filter(row => /^(gmail\.|calendar\.|contacts\.|drive\.|outlook\.|onedrive\.|mail\.|files\.|tasks\.)/.test(String(row?.capability || '')));
  if (!rows.length) return '';
  const lines = rows.map(row => {
    const state = row.status === 'SUCCEEDED' ? 'exécuté' : 'échec';
    const diagnostics = [row.error || 'erreur', connectorHealthCode(row.health_code), row.native_code, row.fallback_code].filter(Boolean);
    const why = row.status === 'FAILED' ? ' — ' + diagnostics.map(code => String(code).slice(0, 160)).join(' ; ') : '';
    const partial = row.status === 'SUCCEEDED' && (row.result?.has_more === true ||
      row.result?.incomplete_search === true || row.result?.content_truncated === true);
    const page = describeReadPage(row);
    if (page) return page + (partial ? ' — résultats partiels' : '');
    return row.capability + ' : ' + state + why + (partial ? ' — résultats partiels' : '') + uncertainWriteReceipt(row);
  });
  return 'Lectures connectées, sans recopier le contenu privé :\n' + lines.join('\n');
}

export { receiptRows, mediaReceipt };
