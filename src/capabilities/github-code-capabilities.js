const DEFAULT_BRANCH = 'main';
const MAX_FILE_BYTES = 180_000;
const MAX_RANGE_SOURCE_BYTES = 1_000_000;
const MAX_READ_LINES = 200;
function readRange(options = {}) {
  if (options.start_line == null && options.end_line == null) return null;
  const start = options.start_line ?? 1;
  const end = options.end_line ?? (start + 99);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || end - start + 1 > MAX_READ_LINES) {
    throw Object.assign(new Error('CODE_READ_RANGE_INVALID'), { code:'CODE_READ_RANGE_INVALID' });
  }
  return {start, end};
}
async function boundedText(response, limit) {
  if (!response.body?.getReader) {
    const value = await response.text();
    if (new TextEncoder().encode(value).length > limit) throw Object.assign(new Error('CODE_FILE_TOO_LARGE'), {code:'CODE_FILE_TOO_LARGE'});
    return value;
  }
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let size = 0, value = '';
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > limit) { await reader.cancel(); throw Object.assign(new Error('CODE_FILE_TOO_LARGE'), {code:'CODE_FILE_TOO_LARGE'}); }
      value += decoder.decode(next.value, {stream:true});
    }
    return value + decoder.decode();
  } finally { reader.releaseLock(); }
}
const MAX_SEARCH_FILES = 24;
const MAX_MATCHES = 20;
const DENIED_PATH_RAW = /(^|\/)(?:\.env(?:\.|$)|\.dev\.vars(?:$|\/)|\.wrangler(?:$|\/)|backups?(?:$|\/)|node_modules(?:$|\/)|\.git(?:$|\/)|secrets?(?:$|\/)|credentials?(?:$|\/)|tokens?(?:$|\/))/i;
// MEL's own backup/restore *code* lives in src/backup/ and its tests; only data
// directories named backup(s) stay denied. 30/10: FOUNDER-07 (restore-service)
// could never be read or edited because src/backup/ matched the data rule.
const BACKUP_SOURCE = /^(?:src\/backup\/[A-Za-z0-9_.-]+\.m?js|tests\/[A-Za-z0-9_.-]+\.test\.mjs)$/;
const DENIED_PATH = { test: path => DENIED_PATH_RAW.test(path) && !(BACKUP_SOURCE.test(path) && !DENIED_PATH_RAW.test(String(path).replace(/^src\/backup\//, 'src/'))) };
const TEXT_EXT = /\.(?:js|mjs|cjs|ts|tsx|jsx|json|md|txt|yml|yaml|toml|css|html|sql|sh|ps1)$/i;
const FALLBACK_FILES = [
  'src/index.js','src/router.js','src/api/native-chat.js','src/capabilities/default-bus.js',
  'src/capabilities/github-code-capabilities.js','src/core/orchestrator/gen2-runtime.js',
  'src/core/orchestrator/context-builder.js','src/pages/mvp-interface.js','src/pages/full-interface-v2.js',
  'wrangler.jsonc','package.json','README.md'
];

function text(value, name, max = 500) {
  const out = String(value ?? '').trim();
  if (!out) throw Object.assign(new Error(`${name.toUpperCase()}_REQUIRED`), { code: `${name.toUpperCase()}_REQUIRED` });
  if (out.length > max) throw Object.assign(new Error(`${name.toUpperCase()}_TOO_LONG`), { code: `${name.toUpperCase()}_TOO_LONG` });
  return out;
}
function safePath(value = '') {
  const path = text(value, 'path', 1000).replace(/^\.\//, '');
  if (path.startsWith('/') || path.includes('..') || path.includes('\\') || DENIED_PATH.test(path)) throw Object.assign(new Error('CODE_PATH_DENIED'), { code: 'CODE_PATH_DENIED' });
  return path;
}
function decodeFile(body,path) {
  const invalid=()=>Object.assign(new Error('CODE_CONTENT_UNVERIFIED'),{code:'CODE_CONTENT_UNVERIFIED'});
  if(typeof body.content!=='string'||(body.encoding!==undefined&&body.encoding!=='base64')||
     (body.path!==undefined&&body.path!==path))throw invalid();
  try{
    const raw=atob(body.content.replace(/\s+/g,''));
    // GitHub declares blob size in bytes, before UTF-8 decoding or BOM removal.
    if((body.size!==undefined&&body.size!==raw.length)||(!raw.length&&body.size!==0))throw invalid();
    return new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(raw,c=>c.charCodeAt(0)));
  }catch{throw invalid();}
}
function headers(token) {
  const h = { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'meliturgos-code-reader' };
  if (token) h.authorization = `Bearer ${token}`;
  return h;
}
function githubError(response, code) { const error = new Error(`${code}_${response.status}`); error.code = code; error.status = response.status; return error; }
function rawUrl(repo, ref, path) {
  const enc = value => String(value).split('/').map(encodeURIComponent).join('/');
  return `https://raw.githubusercontent.com/${enc(repo)}/${enc(ref)}/${enc(path)}`;
}
function ensureTextSize(content, limit = MAX_FILE_BYTES) {
  const bytes = new TextEncoder().encode(String(content || '')).length;
  if (bytes > limit) throw Object.assign(new Error('CODE_FILE_TOO_LARGE'), { code: 'CODE_FILE_TOO_LARGE' });
  if (String(content || '').includes('\u0000')) throw Object.assign(new Error('CODE_BINARY_DENIED'), { code: 'CODE_BINARY_DENIED' });
  return String(content || '');
}

function symbolWords(value) {
  return String(value).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase()
    .split(/[^a-z0-9]+/).filter(word => word.length > 2)
    .map(word => word.replace(/ies$/, 'y'));
}
// MEL-CHAT-05: a query that looks like a code symbol (camelCase, snake_case,
// or a plain identifier) is answered by source, not by prose. Ranking on the
// path alone buried a symbol whose file name shares no word with it under
// dozens of tied documentation files, outside the 24-file bound, and the
// search then reported an absence it had never looked for.
const DOC_PATH = /(?:^|\/)(?:docs?|documentation|\.agents)\//i;
const DOC_EXT = /\.(?:md|markdown|mdx|txt|rst|adoc)$/i;
export function looksLikeSymbol(query) {
  const value = String(query || '').trim();
  return value.length >= 3 && !/\s/.test(value) && /^[A-Za-z_$][A-Za-z0-9_$.]*$/.test(value);
}
function sourceRelevance(path, needle, words, { symbolQuery = false } = {}) {
  const lower = path.toLowerCase();
  if (lower === needle) return 20000;
  if (lower.includes(needle)) return 10000;
  const parts = symbolWords(path), basename = symbolWords(path.split('/').at(-1));
  const documentation = DOC_PATH.test(path) || DOC_EXT.test(path);
  let score = path.startsWith('src/') ? 1 : 0;
  for (const word of words) {
    if (basename.includes(word)) score += 6;
    else if (parts.includes(word)) score += 2;
    else if (lower.includes(word)) score += 1;
  }
  // Documentation never outranks source for a symbol query: a prose mention
  // is not a definition, and it must not consume the read bound.
  if (symbolQuery && documentation) score -= 1000;
  return score;
}

export function createGitHubCodeReader({ repository, branch = DEFAULT_BRANCH, token = '', pinnedSha = '', fetchImpl = fetch } = {}) {
  const repo = text(repository, 'repository', 200);
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw Object.assign(new Error('INVALID_REPOSITORY'), { code: 'INVALID_REPOSITORY' });
  const ref = text(branch, 'branch', 200);
  const validSha = value => /^[0-9a-f]{40}$/i.test(String(value || '').trim());
  const requestedPin = String(pinnedSha || '').trim();
  if (requestedPin && !validSha(requestedPin)) {
    throw Object.assign(new Error('CODE_HEAD_PIN_INVALID'), { code: 'CODE_HEAD_PIN_INVALID' });
  }
  const pinned = requestedPin ? requestedPin.toLowerCase() : '';
  const contentRef = pinned || ref;
  const api = path => `https://api.github.com/repos/${repo}/${path}`;

  // workerd rejects redirect error mode before sending the request. Do not
  // follow a redirect with repository credentials or accept its body as proof.
  async function fetchSource(url, init) {
    const response = await fetchImpl(url, {...init, redirect:'manual'});
    if (response?.redirected || (response?.status >= 300 && response.status < 400))
      throw Object.assign(Error('CODE_REDIRECT_REJECTED'), {code:'CODE_REDIRECT_REJECTED'});
    return response;
  }

  function selectedRead(path, content, sha, range) {
    if (!range) return {path, content:ensureTextSize(content), sha, branch:ref, repository:repo};
    const source = ensureTextSize(content, MAX_RANGE_SOURCE_BYTES);
    const lines = source.split(/\r?\n/);
    if (range.start > lines.length) throw Object.assign(new Error('CODE_READ_RANGE_EMPTY'), {code:'CODE_READ_RANGE_EMPTY'});
    const end = Math.min(range.end, lines.length);
    const selected = ensureTextSize(lines.slice(range.start - 1, end).join('\n'));
    return {path, content:selected, sha, branch:ref, repository:repo, start_line:range.start, end_line:end, total_lines:lines.length, partial:range.start > 1 || end < lines.length, source_ref:contentRef};
  }
  async function readRaw(path, range) {
    const response = await fetchSource(rawUrl(repo, contentRef, path), { headers: { 'user-agent': 'meliturgos-code-reader' } });
    if (!response.ok || response.status===206) throw githubError(response, 'CODE_READ_FAILED');
    const content = await boundedText(response, range ? MAX_RANGE_SOURCE_BYTES : MAX_FILE_BYTES);
    return selectedRead(path, content, response.headers?.get?.('etag') || '', range);
  }

  async function read(pathValue, options = {}) {
    const path = safePath(pathValue), range = readRange(options);
    const limit = range ? MAX_RANGE_SOURCE_BYTES : MAX_FILE_BYTES;
    let response;
    try {
      response = await fetchSource(`${api(`contents/${path.split('/').map(encodeURIComponent).join('/')}`)}?ref=${encodeURIComponent(contentRef)}`, { headers: headers(token) });
    } catch (error) {
      if (error?.code === 'CODE_REDIRECT_REJECTED') throw error;
      return readRaw(path, range);
    }
    if (!response.ok) {
      if (response.status === 404) throw githubError(response, 'CODE_READ_FAILED');
      return readRaw(path, range);
    }
    if(response.status===206)throw githubError(response,'CODE_READ_FAILED');
    const body = JSON.parse(await boundedText(response, limit * 2 + 4096));
    if (body.type && body.type !== 'file') throw Object.assign(new Error('CODE_NOT_A_FILE'), { code: 'CODE_NOT_A_FILE' });
    if (Number(body.size || 0) > limit) throw Object.assign(new Error('CODE_FILE_TOO_LARGE'), { code: 'CODE_FILE_TOO_LARGE' });
    const content = ensureTextSize(decodeFile(body,path), limit);
    return selectedRead(path, content, String(body.sha || ''), range);
  }

  async function tree() {
    try {
      const response = await fetchSource(`${api(`git/trees/${encodeURIComponent(contentRef)}`)}?recursive=1`, { headers: headers(token) });
      if (response.ok) {
        const body = await response.json();
        const supported = (Array.isArray(body.tree) ? body.tree : [])
          .filter(x => x && x.type === 'blob' && typeof x.path === 'string')
          .map(x => ({path:x.path, size:Number(x.size || 0)}))
          .filter(x => !DENIED_PATH.test(x.path) && TEXT_EXT.test(x.path));
        return {files:supported.filter(x => x.size <= MAX_FILE_BYTES), largeFiles:supported.filter(x => x.size > MAX_FILE_BYTES), complete:Array.isArray(body.tree) && body.truncated === false};
      }
    } catch {}
    return {files:FALLBACK_FILES.map(path => ({path,size:0})).filter(x => !DENIED_PATH.test(x.path)), largeFiles:[], complete:false};
  }

  async function search({ query, path = '' } = {}) {
    const queryText = text(query, 'query', 300), needle = queryText.toLowerCase();
    const prefix = path ? safePath(path) : '';
    const snapshot = await tree();
    const inScope = file => !prefix || file.path === prefix || file.path.startsWith(`${prefix}/`);
    const files = snapshot.files.filter(inScope);
    const skippedLarge = snapshot.largeFiles.filter(inScope).length;
    // A truncated or unavailable tree can omit the exact file requested by
    // the owner. Try only that safe path, with the original immutable pin,
    // size limit and permissions. Do not promote the tree to complete.
    if (!snapshot.complete && !files.length && !skippedLarge && TEXT_EXT.test(prefix))
      files.push({path:prefix,size:0});
    const words = [...new Set(symbolWords(queryText))].filter(word => !/^(?:create|register|default|handle|build|infer|function|const|export)$/.test(word)).slice(0,8);
    const symbolQuery = looksLikeSymbol(queryText);
    const selected = files.map((file,index) => ({...file,index,score:sourceRelevance(file.path,needle,words,{symbolQuery})}))
      .sort((a,b) => b.score-a.score || a.index-b.index).slice(0,MAX_SEARCH_FILES);
    const matches = [];
    let searched = 0, failed = 0;
    const failedPaths = [];
    for (const file of selected) {
      if (matches.length >= MAX_MATCHES) break;
      let source;
      try { source = await read(file.path); searched++; } catch (error) { failed++; if (failedPaths.length < 10) failedPaths.push({ path: file.path, code: String(error?.code || 'CODE_READ_FAILED').slice(0, 80) }); continue; }
      const lines = source.content.split(/\r?\n/);
      for (let i = 0; i < lines.length && matches.length < MAX_MATCHES; i++) {
        if (!lines[i].toLowerCase().includes(needle)) continue;
        matches.push({path:file.path,line:i+1,excerpt:lines[i].trim().slice(0,500)});
      }
    }
    const limitReached = files.length > MAX_SEARCH_FILES || matches.length >= MAX_MATCHES;
    return {query:String(query),path:prefix,matches,searched_files:searched,failed_files:failed,failed_paths:failedPaths,candidate_files:files.length,
      skipped_large_files:skippedLarge,tree_complete:snapshot.complete,limit_reached:limitReached,
      search_complete:snapshot.complete && !limitReached && !failed && !skippedLarge,
      // Absence is a conclusion only when the whole scope was really read.
      // Anything skipped, truncated or cut by the bound keeps it unproven.
      absence_conclusive:matches.length === 0 && snapshot.complete && !limitReached && !failed && !skippedLarge,
      symbol_query:symbolQuery,
      source_ref:contentRef,branch:ref,repository:repo};
  }

  // Planning-only immutable snapshot. No caller may treat this as proof that
  // the mutable candidate branch is still current for writing or promotion.
  // Positive import existence only, never source text or evidence of
  // absence. Resolve the immutable commit to its exact tree before reuse.
  async function approvedImportIndex() {
    if (!pinned) throw Object.assign(Error('CODE_APPROVED_SNAPSHOT_PIN_REQUIRED'),{code:'CODE_APPROVED_SNAPSHOT_PIN_REQUIRED'});
    const get=async (path,limit)=>{
      const response=await fetchSource(api(path),{headers:headers(token)});
      if(response.status!==200)throw githubError(response,'CODE_APPROVED_PATH_UNAVAILABLE');
      return JSON.parse(await boundedText(response,limit));
    };
    const commit=await get('git/commits/'+pinned,512_000);
    const treeSha=commit?.tree?.sha;
    if(commit?.sha!==pinned||typeof treeSha!=='string'||!/^[a-f0-9]{40}$/.test(treeSha))return null;
    const tree=await get('git/trees/'+treeSha+'?recursive=1',4_000_000);
    if(tree?.sha!==treeSha||tree.truncated!==false||!Array.isArray(tree.tree))return null;
    const seen=new Set(),paths=new Set();
    for(const entry of tree.tree){
      if(typeof entry?.path!=='string'||seen.has(entry.path))return null;
      seen.add(entry.path);
      if(entry.type==='blob'&&['100644','100755'].includes(entry.mode)&&
         typeof entry.sha==='string'&&/^[a-f0-9]{40}$/.test(entry.sha)&&
         Number.isSafeInteger(entry.size)&&entry.size>=0&&entry.size<=MAX_FILE_BYTES&&
         /\.(?:[cm]?js|json)$/.test(entry.path))paths.add(entry.path);
    }
    return path=>paths.has(safePath(path));
  }

  async function approvedSnapshot() {
    if (!pinned) throw Object.assign(new Error('CODE_APPROVED_SNAPSHOT_PIN_REQUIRED'), {code:'CODE_APPROVED_SNAPSHOT_PIN_REQUIRED'});
    const response = await fetchSource(api('commits/' + encodeURIComponent(pinned)), {headers:headers(token)});
    if (!response.ok) throw githubError(response, 'CODE_APPROVED_SNAPSHOT_UNAVAILABLE');
    const body = await response.json();
    if (String(body?.sha || '').toLowerCase() !== pinned) throw Object.assign(new Error('CODE_APPROVED_SNAPSHOT_MISMATCH'), {code:'CODE_APPROVED_SNAPSHOT_MISMATCH'});
    return {sha:pinned,branch:ref,repository:repo,source:'github-immutable-commit',remote_verified:true,pinned:true};
  }

  async function head() {
    const request = async path => {
      try { return await fetchSource(api(path), { headers: headers(token) }); }
      catch { return null; }
    };
    const checked = (sha, source) => {
      const normalized = String(sha || '').trim().toLowerCase();
      if (!validSha(normalized)) throw Object.assign(new Error('CODE_HEAD_SHA_INVALID'), { code: 'CODE_HEAD_SHA_INVALID' });
      if (pinned && normalized !== pinned) {
        const error = new Error('CODE_HEAD_PIN_MISMATCH');
        error.code = 'CODE_HEAD_PIN_MISMATCH';
        error.expected_sha = pinned;
        error.observed_sha = normalized;
        throw error;
      }
      return {
        sha: pinned || normalized,
        branch: ref,
        repository: repo,
        source,
        remote_verified: true,
        pinned: Boolean(pinned),
      };
    };

    // Prefer the canonical branch ref as a freshness check. When a build SHA is
    // pinned, all source reads use that immutable commit. A reachable remote
    // branch must still agree with the pin; disagreement fails closed.
    const refResponse = await request('git/ref/heads/' + ref.split('/').map(encodeURIComponent).join('/'));
    if (refResponse?.ok) {
      const body = await refResponse.json();
      return checked(body?.object?.sha, 'github-ref');
    }

    const commitResponse = await request('commits/' + encodeURIComponent(ref));
    if (commitResponse?.ok) {
      const body = await commitResponse.json();
      return checked(body?.sha, 'github-commit');
    }

    const listResponse = await request('commits?sha=' + encodeURIComponent(ref) + '&per_page=1');
    if (listResponse?.ok) {
      const listBody = await listResponse.json();
      return checked(Array.isArray(listBody) ? listBody[0]?.sha : '', 'github-commit-list');
    }

    // No token in production: Cloudflare's shared egress IPs exhaust GitHub's
    // anonymous REST quota (60/h), which stalled every self-development job on
    // CODE_HEAD_READ_FAILED. Git's smart-HTTP ref advertisement has no such
    // quota and is the same source of truth for a public repository.
    if (!/^[0-9a-f]{40}$/i.test(ref)) {
      let advertised;
      try {
        const adv = await fetchSource(`https://github.com/${repo}.git/info/refs?service=git-upload-pack`, { headers: { 'user-agent': 'git/2.45 meliturgos-code-reader' } });
        if (adv?.ok) {
          const body = await adv.text();
          const escaped = ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const match = body.match(new RegExp('([0-9a-f]{40}) refs/heads/' + escaped + '(?:\\u0000|\\n|$)'));
          advertised = match?.[1];
        }
      } catch {}
      // A transport failure can use an immutable snapshot. A different
      // branch head is positive evidence and must reach the caller.
      if (advertised) return checked(advertised, 'git-smart-http');
    }

    // The Worker preview is itself immutable evidence of the exact candidate
    // commit deployed by CI. If GitHub REST is temporarily unavailable/rate
    // limited, continue inspecting that exact snapshot instead of inventing a
    // head. Freshness is rechecked whenever the remote endpoint becomes usable.
    if (pinned) {
      return {
        sha: pinned,
        branch: ref,
        repository: repo,
        source: 'deployed-build-sha',
        remote_verified: false,
        pinned: true,
      };
    }

    throw githubError(listResponse || commitResponse || refResponse || { status: 0 }, 'CODE_HEAD_READ_FAILED');
  }

  // The reader is request scoped. Share only concurrent probes for the same
  // repository/ref. A later check must be able to observe an outage or recovery.
  let healthInFlight=null;
  function health() {
    if (!healthInFlight) healthInFlight=probeHealth().finally(()=>{healthInFlight=null;});
    return healthInFlight;
  }

  async function probeHealth() {
    try {
      const response = await fetchSource(api('git/ref/heads/' + ref.split('/').map(encodeURIComponent).join('/')), { headers: headers(token) });
      if (response.ok) return 'ONLINE';
      if (response.status === 401) return 'OFFLINE';
      // Any non-auth REST failure can still leave raw.githubusercontent.com
      // usable. Probe the same bounded public file used by the historical
      // compatibility path before reporting degraded health.
      try {
        const probe = await fetchSource(rawUrl(repo, ref, 'package.json'), { headers: { 'user-agent': 'meliturgos-code-reader' } });
        return probe.ok ? 'ONLINE' : 'DEGRADED';
      } catch { return 'DEGRADED'; }
    } catch {
      try {
        const probe = await fetchSource(rawUrl(repo, ref, 'package.json'), { headers: { 'user-agent': 'meliturgos-code-reader' } });
        return probe.ok ? 'ONLINE' : 'DEGRADED';
      } catch { return 'DEGRADED'; }
    }
  }
  const paths = async () => (await tree()).files.map(x => x.path);
  return { read, search, head, approvedSnapshot, approvedImportIndex, health, paths, repository: repo, branch: ref, content_ref: contentRef, pinned_sha: pinned || null };
}

// MEL-CHAT-04: the chat capability cites the exact lines a full read covered
// and the pinned ref, so a diagnosis names what was really read. The reader's
// own complete-file contract is unchanged.
function citedRead(result, reader) {
  if (Number.isInteger(result?.start_line)) return result;
  const total = String(result?.content || '').split(/\r?\n/).length;
  return { ...result, start_line: 1, end_line: total, total_lines: total, partial: false, source_ref: reader.content_ref || result.branch };
}

export function registerGitHubCodeCapabilities(bus, options = {}) {
  const reader = createGitHubCodeReader(options);
  bus.discover({ id: 'code.read', name: 'GitHub code read', category: 'development', version: '1.2.0', provider: 'github', description: 'Read non-secret MEL source; optional 1-based start_line/end_line selects up to 200 lines from a large file. Partial reads do not prove inspection of the whole file.', input_schema: { type: 'object', properties: { path: { type: 'string', minLength: 1, maxLength: 1000 }, start_line:{type:'integer',minimum:1}, end_line:{type:'integer',minimum:1} }, required: ['path'], additionalProperties: false }, output_schema: { type: 'object', properties: { start_line:{type:'integer'}, end_line:{type:'integer'}, total_lines:{type:'integer'}, partial:{type:'boolean'}, source_ref:{type:'string'}, path: { type: 'string', minLength: 1, maxLength: 1000 }, content: { type: 'string', minLength: 0, maxLength: MAX_FILE_BYTES }, sha: { type: 'string', minLength: 0, maxLength: 300 }, branch: { type: 'string', minLength: 1, maxLength: 200 }, repository: { type: 'string', minLength: 1, maxLength: 200 } }, required: ['path','content','sha','branch','repository'], additionalProperties: false }, risk: 'LOW', permissions: [], health: 'DEGRADED', enabled: true }, async input => citedRead(await reader.read(input.path, input), reader), () => reader.health());
  bus.discover({ id: 'code.search', name: 'GitHub code search', category: 'development', version: '1.3.0', provider: 'github', description: 'Search up to 24 non-secret MEL source files, ranked by symbol/path relevance; documentation never outranks source for a symbol query. Inspect search_complete, tree_complete and skipped/failed counts before concluding absence.', input_schema: { type: 'object', properties: { query: { type: 'string', minLength: 1, maxLength: 300 }, path: { type: 'string', minLength: 0, maxLength: 1000 } }, required: ['query'], additionalProperties: false }, output_schema: { type: 'object', properties: { failed_files:{type:'integer'}, failed_paths:{type:'array',items:{type:'object',properties:{path:{type:'string',minLength:1,maxLength:1000},code:{type:'string',minLength:1,maxLength:80}},required:['path','code'],additionalProperties:false}}, candidate_files:{type:'integer'}, skipped_large_files:{type:'integer'}, tree_complete:{type:'boolean'}, limit_reached:{type:'boolean'}, search_complete:{type:'boolean'}, absence_conclusive:{type:'boolean'}, symbol_query:{type:'boolean'}, source_ref:{type:'string'}, query: { type: 'string', minLength: 1, maxLength: 300 }, path: { type: 'string', minLength: 0, maxLength: 1000 }, matches: { type: 'array', items: { type: 'object', properties: { path: { type: 'string', minLength: 1, maxLength: 1000 }, line: { type: 'integer' }, excerpt: { type: 'string', minLength: 0, maxLength: 500 } }, required: ['path','line','excerpt'], additionalProperties: false } }, searched_files: { type: 'integer' }, branch: { type: 'string', minLength: 1, maxLength: 200 }, repository: { type: 'string', minLength: 1, maxLength: 200 } }, required: ['query','path','matches','searched_files','branch','repository'], additionalProperties: false }, risk: 'LOW', permissions: [], health: 'DEGRADED', enabled: true }, input => reader.search(input), () => reader.health());
  return reader;
}
