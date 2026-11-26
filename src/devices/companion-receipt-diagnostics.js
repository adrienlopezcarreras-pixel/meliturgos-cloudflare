export function isCompanionReceiptReason(reason) {
  return typeof reason === "string" &&
    /^(SIGNED_PROPOSAL_[A-Z_]{1,64}|APP_OUTSIDE_LOCAL_ALLOWLIST|APP_NOT_MAPPED|REMOTE_ACCESS_DISABLED_LOCALLY|NATIVE_ACTION_ERROR)$/.test(reason);
}
