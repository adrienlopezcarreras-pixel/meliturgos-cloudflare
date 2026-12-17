// Fenêtres de temps en français, calculées dans le fuseau d'Adrien
// (Europe/Paris), pour les demandes d'agenda : « aujourd'hui », « demain »,
// « après-demain », « ce week-end », « cette semaine », « la semaine
// prochaine », un jour de la semaine (« mardi »). Sans indication : les 7
// prochains jours à partir de maintenant.

const DAY_MS = 86_400_000;
const WEEKDAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];

const parisFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', timeZoneName: 'longOffset',
});
function parisParts(date) {
  const parts = Object.fromEntries(parisFormatter.formatToParts(date).map(p => [p.type, p.value]));
  const offset = (parts.timeZoneName || 'GMT+00:00').replace('GMT', '') || '+00:00';
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  return { y: parts.year, m: parts.month, d: parts.day, offset: offset === '' ? '+00:00' : offset, weekday };
}

// Minuit (heure de Paris) du jour situé `days` jours après la date de référence.
function parisMidnight({y,m,d}, days) {
  // Advance the civil date, not the elapsed hours. In Paris the DST change
  // is after midnight, so 00:00 UTC still has the offset of local midnight.
  const day = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d) + days));
  return day.toISOString().slice(0, 10) + 'T00:00:00' + parisParts(day).offset;
}

// An explicit question about the owner's schedule can omit "agenda".
// Keep it anchored so a general question about tomorrow stays public.
export function personalScheduleQuestion(value) {
  const text = String(value || '').normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
  if (/^(?:(?:affiche|montre|resume)(?:[- ]moi)?\s+)?ma\s+journee[?!. ]*$/.test(text)) return true;
  return /^(?:(?:bonjour|salut|mel)[,!\s]+)?(?:qu['’]est[- ]ce\s+que\s+j['’]ai|qu['’]ai[- ]je|j['’]ai\s+quoi|quel\s+est\s+mon\s+programme|mon\s+programme)(?:\s+de\s+prevu)?\s+(?:aujourd['’]?hui|(?:apres[- ]?)?demain|ce\s+(?:soir|matin|week[- ]?end)|cette\s+semaine|la\s+semaine\s+prochaine|(?:ce\s+)?(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche))(?:\s+(?:matin|soir|apres[- ]midi))?(?:[ ,]+(?:stp|svp))?[\s?!.]*$/.test(text);
}

export function calendarReadRequested(value) {
  return personalScheduleQuestion(value) ||
    /(?:^|[^\p{L}\p{N}_])(?:agendas?|calendriers?|calendar|rendez[- ]?vous|rdv|r[ée]unions?|[ée]v[éeè]nements?|planning|de\s+pr[ée]vu|au\s+programme)\b/iu.test(String(value || '').normalize('NFC'));
}

export function parisTimeWindow(text, now = new Date()) {
  const value = String(text || '').toLowerCase();
  const local = parisParts(now);
  const today = local.weekday;
  const range = (startDays, endDays) => ({ time_min: parisMidnight(local, startDays), time_max: parisMidnight(local, endDays) });
  if (/apr[eè]s[- ]demain/.test(value)) return range(2, 3);
  if (/\bdemain\b/.test(value)) return range(1, 2);
  if (/\baujourd['’]?hui\b|\bce\s+soir\b|\bcette\s+journ[ée]e\b|\bma\s+journ[ée]e\b/.test(value)) {
    return { time_min: now.toISOString(), time_max: parisMidnight(local, 1) };
  }
  if (/\bce\s+week[- ]?end\b/.test(value)) {
    if (today === 0) return { time_min: now.toISOString(), time_max: parisMidnight(local, 1) };
    const toSaturday = (6 - today + 7) % 7;
    return range(toSaturday, toSaturday + 2);
  }
  if (/\bsemaine\s+prochaine\b|\bla\s+semaine\s+qui\s+vient\b/.test(value)) {
    const toMonday = ((1 - today + 7) % 7) || 7;
    return range(toMonday, toMonday + 7);
  }
  if (/\bcette\s+semaine\b/.test(value)) {
    const toNextMonday = ((1 - today + 7) % 7) || 7;
    return { time_min: now.toISOString(), time_max: parisMidnight(local, toNextMonday) };
  }
  const named = WEEKDAYS.findIndex(day => new RegExp(`\\b${day}\\b`).test(value));
  if (named >= 0) {
    const ahead = ((named - today + 7) % 7) || 7;
    return range(ahead, ahead + 1);
  }
  return { time_min: now.toISOString(), time_max: new Date(now.getTime() + 7 * DAY_MS).toISOString() };
}
