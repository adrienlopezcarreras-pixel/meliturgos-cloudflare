import { fetchWebContent, validateUrl } from '../devices/web-capability.js';
import {
  rankWebSources,
  summarizeWebSourceQuality,
} from '../search/web-source-quality.js';

/**
 * InternetService — bounded web research with provenance, rate limiting and safe fetches.
 */
const startsByEnvironment = new WeakMap();

class InternetService {
  constructor(env = {}) {
    this.env = env;
    this.sourceId = this.generateSourceId();
    this.lastFetch = 0;
    this.minInterval = 1000;
  }

  generateSourceId() {
    return `web-svc-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
  }

  async ensureRateLimit() {
    if (!this.minInterval) return;
    // Keep only timestamps across requests. Worker promises cannot be shared across request contexts.
    for (;;) {
      const now = Date.now();
      const last = Math.max(this.lastFetch || -Infinity, startsByEnvironment.get(this.env) ?? -Infinity);
      const delay = last + this.minInterval - now;
      if (delay <= 0) {
        this.lastFetch = now;
        startsByEnvironment.set(this.env, now);
        return;
      }
      await new Promise(resolve => setTimeout(resolve, Math.min(delay, this.minInterval)));
    }
  }

  pageSource(page, fallbackUrl, kind = 'DIRECT_SOURCE') {
    const html = typeof page === 'string' ? page : String(page?.content || '');
    if (!html) return null;
    const url = page?.url || fallbackUrl;
    return {
      url,
      content: html,
      title: this.extractTitle(html, url),
      snippet: this.extractSnippet(html),
      image_url: this.extractImageUrl(html, url),
      source_kind: kind,
      provenance: typeof page === 'object' ? {
        source_id: page.source_id,
        fetched_at: page.timestamp,
        requested_url: page.requested_url || fallbackUrl,
        final_url: page.url || fallbackUrl,
        redirect_count: Number(page.redirect_count || 0),
        redirect_chain: Array.isArray(page.redirect_chain) ? [...page.redirect_chain] : [page.url || fallbackUrl],
        content_type: page.content_type,
        fetch_duration_ms: page.fetch_duration_ms,
        truncated: page.truncated,
      } : null,
    };
  }

  normalizeResultLink(href, baseUrl) {
    try {
      let candidate = new URL(String(href || '').trim(), baseUrl);
      const host = candidate.hostname.toLowerCase().replace(/\.$/, '');

      // Unwrap the two search redirects used by our bounded discovery pages.
      if ((host === 'google.com' || host.endsWith('.google.com')) && candidate.pathname === '/url') {
        const target = candidate.searchParams.get('q') || candidate.searchParams.get('url');
        if (!target) return null;
        candidate = new URL(target);
      } else if ((host === 'duckduckgo.com' || host.endsWith('.duckduckgo.com')) && candidate.searchParams.has('uddg')) {
        const target = candidate.searchParams.get('uddg');
        if (!target) return null;
        candidate = new URL(target);
      }

      const normalizedHost = candidate.hostname.toLowerCase().replace(/\.$/, '');
      if (normalizedHost === 'google.com' || normalizedHost.endsWith('.google.com')) return null;
      if (normalizedHost === 'duckduckgo.com' || normalizedHost.endsWith('.duckduckgo.com')) return null;
      const validation = validateUrl(candidate.href);
      return validation.valid ? validation.url.href : null;
    } catch {
      return null;
    }
  }

  extractCandidateLinks(html, baseUrl, limit = 12) {
    const source = String(html || '');
    const pattern = /href\s*=\s*["']([^"']+)["']/gi;
    const links = [];
    const seen = new Set();
    let match;
    while ((match = pattern.exec(source)) !== null && links.length < Math.max(1, Math.min(30, Number(limit) || 12))) {
      const normalized = this.normalizeResultLink(match[1], baseUrl);
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      links.push(normalized);
    }
    return links;
  }

  normalizeSeedUrls(seedUrls, limit = 6) {
    const out = [];
    const seen = new Set();
    for (const raw of Array.isArray(seedUrls) ? seedUrls : []) {
      const validation = validateUrl(String(raw || '').trim());
      if (!validation.valid) continue;
      const url = validation.url.href;
      if (seen.has(url)) continue;
      seen.add(url);
      out.push(url);
      if (out.length >= Math.max(1, Math.min(6, Number(limit) || 6))) break;
    }
    return out;
  }

  async research(query, domains = null, maxDepth = 1, seedUrls = null) {
    const querySanitized = String(query || '').trim();
    if (!querySanitized) throw new Error('INVALID_QUERY');
    const depth = Math.max(1, Math.min(3, Number(maxDepth) || 1));
    const officialSeedUrls = this.normalizeSeedUrls(seedUrls, 6);
    const officialSources = [];
    for (const url of officialSeedUrls) {
      try {
        const page = await this.fetchPage(url);
        const source = this.pageSource(page, url, 'OFFICIAL_SEED');
        if (source) officialSources.push(source);
      } catch (e) {
        console.error(`InternetService official seed failed for ${url}:`, e.message);
      }
    }

    const searchUrls = [];
    if (depth >= 1) searchUrls.push(`https://www.google.com/search?q=${encodeURIComponent(querySanitized)}`);
    if (depth >= 2) searchUrls.push(`https://duckduckgo.com/html/?q=${encodeURIComponent(querySanitized)}`);
    if (depth >= 3 && Array.isArray(domains)) {
      for (const domain of domains.slice(0, 3)) {
        const clean = String(domain || '').trim();
        if (clean) searchUrls.push(`https://${clean}/search?q=${encodeURIComponent(querySanitized)}`);
      }
    }

    const searchResults = officialSources.length ? [] : await Promise.all(searchUrls.slice(0, 3).map(async url => {
      try {
        const page = await this.fetchPage(url);
        return this.pageSource(page, url, 'SEARCH_INDEX');
      } catch (e) {
        console.error(`InternetService research failed for ${url}:`, e.message);
        return null;
      }
    }));
    const searchIndexes = searchResults.filter(Boolean);

    // Depth 2+ means: use search engines for discovery, then inspect a small
    // number of actual public result pages. Search pages remain fallback
    // evidence only; when direct sources resolve, citations point to them.
    const discovered = [];
    const seen = new Set();
    if (depth >= 2) {
      for (const index of searchIndexes) {
        for (const url of this.extractCandidateLinks(index.content, index.url, 12)) {
          if (seen.has(url)) continue;
          seen.add(url);
          discovered.push(url);
          if (discovered.length >= 8) break;
        }
        if (discovered.length >= 8) break;
      }
    }

    const directSources = [];
    const followLimit = depth >= 3 ? 3 : 2;
    for (const url of discovered.slice(0, followLimit)) {
      try {
        const page = await this.fetchPage(url);
        const source = this.pageSource(page, url, 'DIRECT_SOURCE');
        if (source) directSources.push(source);
      } catch (e) {
        console.error(`InternetService direct source failed for ${url}:`, e.message);
      }
    }

    const rawSources = officialSources.length
      ? officialSources
      : (directSources.length ? directSources : searchIndexes);
    const sources = rankWebSources(rawSources, {
      preferredDomains: Array.isArray(domains) ? domains : [],
    });
    const qualitySummary = summarizeWebSourceQuality(sources);
    return {
      query: querySanitized,
      sources,
      citations_count: sources.length,
      quality_summary: qualitySummary,
      depth,
      discovery: {
        official_seed_urls: officialSeedUrls,
        official_sources_loaded: officialSources.length,
        search_indexes: searchIndexes.map(source => ({
          url: source.url,
          title: source.title,
          provenance: source.provenance,
        })),
        candidate_urls_found: discovered.length,
        direct_sources_loaded: directSources.length,
      },
      citation: this.buildCitation(sources),
      summary: this.summarizeSources(sources, qualitySummary),
      provenance: {
        source_id: this.sourceId,
        timestamp: new Date().toISOString(),
        query_performed_at: new Date().toISOString(),
      },
    };
  }

  async fetchPage(url) {
    await this.ensureRateLimit();
    if (String(url).length > 500) throw new Error('URL too long');
    try {
      const fetchImpl = typeof this.env?.MEL_WEB_FETCH === 'function' ? this.env.MEL_WEB_FETCH : fetch;
      return await fetchWebContent(this.sourceId, url, { fetchImpl });
    } catch (e) {
      throw new Error(`fetchPage(${url}) failed: ${e.message}`);
    }
  }

  extractTitle(html, url) {
    const match = String(html).match(/<title[^>]*>([^<]*)<\/title>/i);
    if (match?.[1]) return match[1].trim();
    try { return new URL(url).hostname; } catch { return 'Unknown'; }
  }

  extractImageUrl(html, baseUrl) {
    const source = String(html || '');
    const patterns = [
      /<meta[^>]+property=["']og:image(?::secure_url)?["'][^>]*content=["']([^"']+)["']/i,
      /<meta[^>]+content=["']([^"']+)["'][^>]*property=["']og:image(?::secure_url)?["']/i,
      /<meta[^>]+name=["']twitter:image(?::src)?["'][^>]*content=["']([^"']+)["']/i,
      /<meta[^>]+content=["']([^"']+)["'][^>]*name=["']twitter:image(?::src)?["']/i,
    ];
    for (const pattern of patterns) {
      const match = source.match(pattern);
      if (!match?.[1]) continue;
      try {
        const candidate = new URL(match[1].trim(), baseUrl);
        if (candidate.protocol !== 'https:' || candidate.username || candidate.password) continue;
        return candidate.href.slice(0, 1200);
      } catch {}
    }
    // Generic source-page fallback: inspect explicitly described raster photos,
    // rather than treating a missing social preview as proof of no images.
    // Do not accept anonymous layout icons, logos, data URIs or SVG content.
    const tags = source.match(/<img\b[^>]*>/gi) || [];
    for (const tag of tags.slice(0, 60)) {
      const attrs = Object.fromEntries([...tag.matchAll(/([\w:-]+)\s*=\s*(["'])(.*?)\2/g)].map(m => [m[1].toLowerCase(), m[3]]));
      const description = String([attrs.alt, attrs.title].filter(Boolean).join(' ')).trim();
      if (!description || !/\b(?:portrait|photo|photograph|retrato|fotografia|fotografía|portraiture)\b/i.test(description)
          || /\b(?:logo|icon|icone|icône|banner|bannière|placeholder|avatar default)\b/i.test(description)) continue;
      const raw = attrs.src || attrs['data-src'];
      if (!raw || /^(?:data:|blob:)/i.test(raw)) continue;
      try {
        const candidate = new URL(raw.replace(/&/g, '&'), baseUrl);
        const check = validateUrl(candidate.href);
        if (!check.valid || check.url.protocol !== 'https:' || check.url.username || check.url.password
            || /\.svg(?:[?#]|$)/i.test(check.url.pathname) || !/\.(?:jpg|jpeg|png|webp|avif)(?:[?#]|$)/i.test(check.url.href)) continue;
        // An official page may use its own image CDN. Retain strict public URL
        // validation and cite the page that supplied the photo.
        return check.url.href.slice(0, 1200);
      } catch {}
    }
    return '';
  }

  extractSnippet(html) {
    const source = String(html);
    const snippet = source.match(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']+)["']/i) ||
      source.match(/<meta[^>]+content=["']([^"']+)["'][^>]*name=["']description["']/i);
    if (snippet?.[1]) return snippet[1].trim();
    return source.slice(0, 300).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150);
  }

  buildCitation(sources) {
    return sources.map((source, i) => {
      const quality = source?.quality || {};
      const qualityLine = quality.band
        ? `Evidence quality: ${quality.band} (${quality.score}/100; provenance heuristic, not truth score)\n`
        : '';
      return `[${i + 1}] ${source.title}\nURL: ${source.url}\n${qualityLine}Snippet: ${source.snippet.slice(0, 200)}`;
    }).join('\n\n');
  }

  summarizeSources(sources, qualitySummary = null) {
    if (!sources.length) return 'No sources found or all sources failed to load.';
    const titles = [...new Set(sources.map(source => source.title))];
    const quality = qualitySummary
      ? ` Provenance mix: ${qualitySummary.bands.HIGH_PROVENANCE} high-provenance, ${qualitySummary.bands.DIRECT_EVIDENCE} direct-evidence, ${qualitySummary.bands.DISCOVERY_ONLY} discovery-only.`
      : '';
    return `Found ${sources.length} relevant sources covering: ${titles.slice(0, 5).join(', ') || 'multiple topics'}.${quality}`;
  }
}

export default InternetService;
