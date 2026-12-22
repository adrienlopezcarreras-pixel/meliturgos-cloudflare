// Shared validation for persisted inspection coverage. This is not a grant,
// a remote freshness check or proof of byte-identical reconstructed content.
export function hasValidMax2InspectionCoverage(e) {
  return Number.isSafeInteger(e?.bytes) && e.bytes > 0 &&
    ((e.read_mode === undefined && e.start_line === undefined &&
      e.end_line === undefined && e.total_lines === undefined && e.partial === undefined) ||
      (e.read_mode === 'segmented' && (e.partial === undefined || e.partial === false) &&
      e.start_line === 1 && Number.isSafeInteger(e.total_lines) &&
      e.total_lines > 0 && e.total_lines <= 4000 &&
      e.end_line === e.total_lines && e.bytes <= 1_000_000));
}
