// Authorized Cloudflare, GitHub and Windows administration.
// A withheld screenshot must not discard the redacted UI tree.
// Secrets never travel on this channel, and security controls stay protected.

const REVEALED_SECRET = [
  /\b(?:cfut|cfat|ghp|gho|ghu|ghs|ghr|github_pat|sk_live|sk_test|sk-proj)[_-][A-Za-z0-9_-]{8,}/i,
  /\bBearer[ \t]+[A-Za-z0-9._~+\/=-]{8,}/i,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/,
  /(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|client[_ -]?secret|password)\s*[:=]\s*["']?[^\s"'<>;,]{8,}/i
];

const SECURITY_DISABLE = [
  /disable\s+(windows\s+)?defender/i,
  /turn\s+off\s+(real-?time\s+protection|windows\s+defender|bitlocker|tamper\s+protection)/i,
  /Set-MpPreference/i,
  /DisableRealtimeMonitoring\s+\$true/i,
  /\badvfirewall\s+set\s+allprofiles\s+state\s+off\b/i,
  /\bsc\s+stop\s+windefend\b/i,
  /EnableLUA\s*[:=]\s*0/i,
  /\bdisable\s+(2fa|mfa|two-factor|two\s+factor)\b/i,
  /\bturn\s+off\s+(2fa|mfa|two-factor|two\s+factor)\b/i
];

export const CREDENTIAL_LOCAL_GUIDANCE =
  "Credential material is not accepted on this channel. Finish the secret locally on the PC, then continue with ordinary fields.";
export const SECURITY_CONTROL_GUIDANCE =
  "Security protections cannot be disabled from Companion. Ordinary administration can continue.";
export const WITHHELD_SCREENSHOT_GUIDANCE =
  "Protected content detected. No screenshot was returned. The redacted interface remains available for ordinary navigation, clicks and non-secret form fields. Complete credentials on this PC. Security protections stay in force.";

const ORDINARY = ["navigate", "click", "type_nonsecret", "submit_form", "authorized_deploy"];

export function assessUniversalPilotage({ action, payload } = {}) {
  const text = action === "windows.input.type" && typeof payload?.text === "string" ? payload.text : "";
  const key = action === "windows.input.key" && typeof payload?.key === "string" ? payload.key : "";
  if (text && REVEALED_SECRET.some((pattern) => pattern.test(text))) {
    return { allowed: false, code: "COMPANION_CREDENTIAL_LOCAL_ONLY", credential_entry: "local_only" };
  }
  if (SECURITY_DISABLE.some((pattern) => pattern.test(text) || pattern.test(key))) {
    return { allowed: false, code: "COMPANION_SECURITY_CONTROL_PROTECTED", security_controls: "protected" };
  }
  return { allowed: true, code: "ORDINARY_ADMIN", ordinary_actions: ORDINARY };
}

export function describeUniversalPilotage(snapshot = {}) {
  const title = typeof snapshot.window_title === "string" ? snapshot.window_title : "";
  const surfaces = [];
  if (/cloudflare/i.test(title)) surfaces.push("cloudflare");
  if (/github|actions secrets/i.test(title)) surfaces.push("github");
  if (/windows/i.test(title)) surfaces.push("windows");
  const revealed = snapshot.sensitive_content_detected === true;
  return {
    mode: "universal",
    screenshot: revealed ? "withheld" : "available",
    credential_entry: "local_only",
    security_controls: "protected",
    ordinary_actions: ORDINARY,
    ...(surfaces.length ? { surfaces } : {}),
    false_positive: revealed ? "corrected_to_redacted_tree" : "none",
    guidance: revealed
      ? WITHHELD_SCREENSHOT_GUIDANCE
      : "Ordinary administrative surface. Navigation, clicks and non-secret forms stay available. Credentials remain local."
  };
}
