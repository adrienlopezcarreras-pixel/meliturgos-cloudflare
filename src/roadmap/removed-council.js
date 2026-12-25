// The owner retired Council itself, with no successor and no transferred proof.
export const REMOVED_COUNCIL_ROADMAP_IDS = Object.freeze([
  'GEN2-05', 'MEL-COUNCIL-01', 'MEL-COUNCIL-02',
  'MEL-COUNCIL-OPS-01', 'MEL-COUNCIL-OPS-02', 'MEL-FOUNDER-04',
]);
export function isRemovedCouncilRoadmapId(id) {
  const parent = String(id || '').replace(/^ROADMAP-PROOF-/, '');
  return REMOVED_COUNCIL_ROADMAP_IDS.includes(parent);
}
