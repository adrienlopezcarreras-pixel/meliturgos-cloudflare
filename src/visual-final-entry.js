import app from './preview-auth-entry.js';
import { rejectCrossSiteMutation } from './core/security.js';
import { withStoredZeroCostProofs, requestZeroCostProofRefresh } from './augmentio/zero-cost-proof-store.js';
import { withRuntimeNeuronMeter } from './augmentio/neuron-meter-entry.js';
import { errorCodeOf, recordError } from './diagnostics/error-ledger.js';

// Crons run MAX, mentor and watches: they get the background share only.
const BACKGROUND_AI_BUDGET = Object.freeze({ background: true });

const NORMAL_PATHS = new Set(['/', '/mvp']);
const PROFESSOR_PATHS = new Set(['/professor']);
const RETIRED_VISUAL_IDS = Object.freeze([
  'mel-owner-visual-fix',
  'mel-new-hd-scenes',
  'mel-normal-release-runtime',
  'mel-normal-page-cleanup',
  'mel-theme-decor-style',
  'mel-theme-avatar-runtime',
  'mel-normal-canonical-visuals',
  'mel-normal-canonical-runtime',
]);

// Final asset selection happens once, at the canonical response boundary. This
// is a deterministic URL replacement only: no extra CSS, DOM or runtime layer.
const NORMAL_ASSET_REWRITES = Object.freeze([]);

const PROFESSOR_ASSET_REWRITES = Object.freeze([
  ['/meliturgos-avatar-fille.png', '/assets/avatars/mel-full.webp'],
]);

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  // Public media results are validated by the shared renderer before insertion.
  // Allow their HTTPS bodies without granting remote scripts or API access.
  "img-src 'self' data: blob: https:",
  "media-src 'self' data: blob: https:",
  "frame-src 'self' https://www.youtube-nocookie.com https://player.vimeo.com",
  "connect-src 'self'",
  "font-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self' 'unsafe-inline'",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
].join('; ');

export function hardenResponseHeaders(response) {
  if (!(response instanceof Response)) return response;
  const headers = new Headers(response.headers);
  headers.set('content-security-policy', CONTENT_SECURITY_POLICY);
  headers.set('x-content-type-options', 'nosniff');
  headers.set('referrer-policy', 'no-referrer');
  headers.set('x-frame-options', 'DENY');
  headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
  headers.set('permissions-policy', 'camera=(), geolocation=(), payment=(), microphone=(self)');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
    // Cloudflare Workers requires the socket on reconstructed HTTP 101 responses.
    ...(response.status === 101 ? { webSocket: response.webSocket } : {}),
  });
}

function stripElementById(html, id) {
  const escaped = String(id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return String(html)
    .replace(new RegExp(`<style[^>]*\\bid=["']${escaped}["'][^>]*>[\\s\\S]*?<\\/style>`, 'gi'), '')
    .replace(new RegExp(`<script[^>]*\\bid=["']${escaped}["'][^>]*>[\\s\\S]*?<\\/script>`, 'gi'), '');
}

export function stripLegacyVisualLayers(html) {
  let output = String(html ?? '');
  for (const id of RETIRED_VISUAL_IDS) output = stripElementById(output, id);
  return output;
}

function rewriteAssets(html, rewrites) {
  let output = String(html ?? '');
  for (const [from, to] of rewrites) output = output.split(from).join(to);
  return output;
}

export function normalizeCanonicalNormalAssets(html) {
  return rewriteAssets(html, NORMAL_ASSET_REWRITES);
}

export function normalizeProfessorAssets(html) {
  return rewriteAssets(html, PROFESSOR_ASSET_REWRITES);
}

export async function finalizeVisualResponse(response, pathname) {
  if (!(response instanceof Response)) return response;
  const type = response.headers.get('content-type') || '';
  if (!response.ok || !/text\/html/i.test(type)) return response;

  let html = stripLegacyVisualLayers(await response.text());
  if (NORMAL_PATHS.has(pathname)) html = normalizeCanonicalNormalAssets(html);
  else if (PROFESSOR_PATHS.has(pathname)) html = normalizeProfessorAssets(html);

  const headers = new Headers(response.headers);
  headers.delete('content-length');
  headers.set('cache-control', 'no-store, no-cache, must-revalidate');
  return new Response(html, { status: response.status, statusText: response.statusText, headers });
}

export default {
  async fetch(request, env, ctx) {
    const crossSiteDenied = rejectCrossSiteMutation(request);
    if (crossSiteDenied) return hardenResponseHeaders(crossSiteDenied);
    env = await withStoredZeroCostProofs(env);
    env = withRuntimeNeuronMeter(env);
    // Canonical pages now own their visuals directly. Keep the exported
    // finalizer as a compatibility/audit helper, but do not parse and rebuild
    // every HTML response in the deployed hot path.
    const response = await app.fetch(request, env, ctx);
    // Golden rule: every server error is recorded, then repaired by MAX.
    if (response.status >= 500 && env?.DB) {
      const source = request.method + ' ' + new URL(request.url).pathname;
      const work = errorCodeOf(response).then(code => recordError(env.DB, { source, code })).catch(() => null);
      if (ctx?.waitUntil) ctx.waitUntil(work);
    }
    return hardenResponseHeaders(response);
  },
  async scheduled(controller, env, ctx) {
    env = await withStoredZeroCostProofs(env);
    env = withRuntimeNeuronMeter(env, BACKGROUND_AI_BUDGET);
    // Refresh evidence while MAX is paused too; provider authorization stays
    // fail-closed until the existing privileged workflow publishes a new proof.
    await requestZeroCostProofRefresh(env).catch(() => null);
    return app.scheduled(controller, env, ctx);
  },
};

export { CompanionProposalWake } from "./devices/companion-proposal-wake.js";
// Export only; registry provisioning and bindings require a separate release decision.
export { CompanionHistoricalFenceRegistry } from "./devices/companion-historical-fence-registry.js";
// Private read-only owner STOP projection; no production deployment or binding here.
export { TeacherGlobalStop } from "./evolution/teacher-global-stop-worker.js";
