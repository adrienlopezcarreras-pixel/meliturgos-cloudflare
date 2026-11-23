import { WorkerEntrypoint } from 'cloudflare:workers';
import { OAuthAuthorizationServer } from '@cloudflare/workers-oauth-provider';

const resource = 'https://meliturgos.adrien-lopezcarreras.workers.dev/mcp';
const issuer = 'https://mel-companion-auth.adrien-lopezcarreras.workers.dev';

const oauth = new OAuthAuthorizationServer({
  issuer,
  resources: [resource],
  scopesSupported: ['companion:status', 'companion:control', 'offline_access'],
  clientIdMetadataDocumentEnabled: true
});

/**
 * Initial secure bootstrap: OAuth discovery/token/revocation are delegated
 * to Cloudflare's maintained provider. Authorization deliberately denies
 * until a separately audited owner sign-in and consent flow is installed.
 * Never auto-approve the owner or grant control on the basis of a cookie.
 */
export default class CompanionAuthorizationWorker extends WorkerEntrypoint {
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/authorize') {
      return new Response('Owner sign-in and consent are not configured', {
        status: 503,
        headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' }
      });
    }
    return oauth.fetch(request, this.env, this.ctx);
  }

  validateToken(resourceUrl, token) {
    return oauth.validateToken(resourceUrl, token, this.env);
  }
}
