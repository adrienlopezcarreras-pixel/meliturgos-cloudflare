// Both inventories and the runtime must agree on whether a linked account
// is usable. A name or an account identifier alone is never health evidence.
export function pipedreamAccountHealthy(row) {
  return (row?.healthy === true || (row?.healthy == null && row?.dead === false))
    && (row?.dead == null || row.dead === false) && !row?.error;
}
