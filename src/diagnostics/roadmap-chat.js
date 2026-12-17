// A status question must still work when all inference providers are down.
// Match complete questions only. Mixed instructions retain normal routing.
export function isRoadmapStatusQuestion(text) {
  const question = String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/\s+/g,' ').trim().replace(/[?.!]+$/, '').trim();
  return /^(?:mel[, ]+)?(?:(?:ou en (?:est|es[- ]tu (?:sur|dans|avec))|(?:quel est )?(?:le |l['’])?(?:etat|bilan|statut|avancement|progression) de|(?:montre|affiche)(?:-moi)?) )?(?:(?:la|ta) )?(?:roadmap|feuille de route)(?: (?:de )?mel)?$/.test(question);
}

export async function roadmapChatStatus(bus, context) {
  const capability = 'roadmap.evidence.read';
  const unavailable = 'Je ne peux pas vérifier la progression de MEL pour le moment. Les preuves d’exécution sont indisponibles.';
  try {
    const ledger = await bus.execute(capability, {}, context);
    const rows = ledger?.items;
    if (!ledger?.production_truth_available || !Array.isArray(rows) || !rows.length ||
        rows.length !== ledger.summary?.total || new Set(rows.map(r => r.id)).size !== rows.length) {
      return { text:unavailable, available:false, executed:true };
    }
    const counts = { VERIFIED_LIVE:0, BROKEN:0, PARTIAL_LIVE:0, UNPROVEN:0, DECLARED:0 };
    for (const row of rows) {
      if (!Object.hasOwn(counts, row.production_verification)) return { text:unavailable, available:false, executed:true };
      counts[row.production_verification]++;
    }
    const lines = [
      'Sur les 7 derniers jours, MEL a des preuves pour ' + counts.VERIFIED_LIVE + (counts.VERIFIED_LIVE === 1 ? ' objectif sur ' : ' objectifs sur ') + rows.length + '.',
      counts.BROKEN + ' en échec, ' + counts.PARTIAL_LIVE + (counts.PARTIAL_LIVE === 1 ? ' partiellement vérifié, ' : ' partiellement vérifiés, ') + counts.UNPROVEN + ' sans preuve récente et ' + counts.DECLARED + (counts.DECLARED === 1 ? ' déclaré sans validation.' : ' déclarés sans validation.'),
    ];
    for (const [status, label] of [['BROKEN','En échec'],['PARTIAL_LIVE','À vérifier']]) {
      for (const row of rows.filter(r => r.production_verification === status).slice(0, 6)) {
        lines.push(label + ' · ' + row.id + ' — ' + row.title);
      }
    }
    return { text:lines.join('\n'), available:true, executed:true, counts, total:rows.length };
  } catch {
    return { text:unavailable, available:false, executed:false };
  }
}
