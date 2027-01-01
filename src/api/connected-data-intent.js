import { personalScheduleQuestion } from './assistant-time.js';

// Keep private requests out of public searches even with intervening words.
export function privateConnectedDataRequest(value) {
  const raw = String(value || '').normalize('NFC');
  if (personalScheduleQuestion(raw)) return true;
  if (/\b(?:mes|mon|ma)\s+(?:[\wàâçéèêëîïôûùüÿœ'’-]+\s+){0,2}(?:mails?|e-?mails?|courriels?|messages?|fichiers?|documents?|photos?|contacts?|calendriers?|agendas?|t[âa]ches?|rendez[- ]?vous|rdv|r[ée]unions?|[ée]v[éeè]nements?|planning|journ[ée]e|bo[iî]te\s+(?:mail|de\s+r[ée]ception)|messagerie|drive)\b/i.test(raw)) return true;
  if (/\b(?:gmail|outlook|hotmail|msn|live\.com|onedrive|google\s+drive|google\s+tasks|google\s+agenda|google\s+calendar|google\s+contacts|sharepoint)\b/i.test(raw)) return true;
  return /\b(?:ai[- ]je|j['’]ai|est[- ]ce\s+que\s+j['’]ai)\b[\s\S]{0,40}(?:^|[^\p{L}\p{N}_])(?:rendez[- ]?vous|rdv|r[ée]unions?|[ée]v[éeè]nements?|de\s+pr[ée]vu|au\s+programme|mails?|messages?)\b/iu.test(raw);
}

// Keep a private question private even when no connector should be called.
export function connectedDiscussionOnly(raw) {
  return privateConnectedDataRequest(raw) && /^(?:(?:bonjour|merci)[, ]+)?(?:explique(?:-moi)?\b|comment\b|(?:donne|montre)(?:-moi)? un exemple\b|ne (?:me )?(?:lis|ouvre|consulte|cherche|montre|liste|v[ée]rifie|envoie) (?:pas|jamais)\b)/i.test(raw);
}
