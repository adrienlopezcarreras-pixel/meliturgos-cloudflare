// The read-only audit may navigate local panels. It never submits forms or
// clicks operational controls to find out what they do.
export const PANELS = ['overview', 'chat', 'skills', 'roadmap', 'multi', 'memory', 'lora', 'connections', 'computer', 'diagnostics', 'terminal'];
const shaPattern = /^[a-f0-9]{40}$/i;

// Page.reload can resolve while the previous document still reports "complete".
// Check the main frame on both sides of the readiness observation.
export async function navigateAuditDocument({ send, evaluate, pause }, url) {
  const loader = async () => (await send('Page.getFrameTree')).frameTree.frame.loaderId;
  const previous = await loader();
  if (!previous) throw new Error('AUDIT_LOADER_MISSING');
  const result = url ? await send('Page.navigate', { url }) : await send('Page.reload');
  if (result.errorText) throw new Error('AUDIT_NAVIGATION_FAILED');
  for (let attempt = 0; attempt < 100; attempt++) {
    const current = await loader();
    if (current && current !== previous && (!result.loaderId || current === result.loaderId)
        && await evaluate('document.readyState==="complete"') === true) {
      if (await loader() !== current) throw new Error('AUDIT_DOCUMENT_CHANGED');
      return;
    }
    await pause(50);
  }
  throw new Error('AUDIT_NAVIGATION_TIMEOUT');
}

// Inline links may wrap into disjoint line fragments. The centre of their
// bounding union can lie over plain text, so require a real hit in a visible
// client rectangle. Never fall back to element.click() or a covered point.
export function pointerHitPoint(element,doc,width,height) {
  if(!element||!doc||!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0)return null;
  for(const rect of Array.from(element.getClientRects())) {
    const left=Math.max(0,rect.left),top=Math.max(0,rect.top);
    const right=Math.min(width,rect.right),bottom=Math.min(height,rect.bottom);
    if(!(right>left&&bottom>top))continue;
    for(const fraction of [0.5,0.25,0.75]) {
      const x=left+(right-left)*fraction,y=top+(bottom-top)*0.5;
      const hit=doc.elementFromPoint(x,y);
      if(hit&&element.contains(hit))return {x,y};
    }
  }
  return null;
}

// A pointer navigation must observe a new committed document, including its
// exact query string and destination marker. A pre-existing ready page is not
// evidence of clicking a document link.
export async function observePointerDocument({send,evaluate,pause},previous,href,marker) {
  if(typeof previous!=='string'||!previous||typeof href!=='string'||!href.startsWith('/')||
      typeof marker!=='string'||!marker)return false;
  const loader=async ()=>(await send('Page.getFrameTree')).frameTree.frame.loaderId;
  for(let attempt=0;attempt<100;attempt++){
    try{
      const current=await loader();
      if(current&&current!==previous&&await evaluate(
        'location.pathname+location.search==='+JSON.stringify(href)+
        '&&document.readyState==="complete"&&Boolean('+marker+')'
      )===true&&await loader()===current)return true;
    }catch{ /* navigation may temporarily replace the execution context */ }
    await pause(50);
  }
  return false;
}

const PROFESSOR_DOCUMENT_LINKS=Object.freeze({
  'desktop-mode':['/','/professor?mode=workshop'],
  'mobile-mode':['/','/professor?mode=workshop'],
  'primary-nav':['/revenus','/test/contingence'],
  'home':['/'],
  'desktop-watch':['/veille'],
  'mobile-watch':['/veille'],
  'memory-shardvault':['/shardvault'],
});
export function professorDocumentLinkReceipt({controls,scope,href,clicked,destination,traffic}={}){
  const allowed=Object.hasOwn(PROFESSOR_DOCUMENT_LINKS,scope)&&PROFESSOR_DOCUMENT_LINKS[scope].includes(href);
  const matches=allowed&&Array.isArray(controls)?controls.filter(c=>c?.linkScope===scope&&c.href===href):[];
  const control=matches.length===1&&matches[0].tag==='A'&&matches[0].disabled===false?matches[0]:null;
  const commandRisk=Array.isArray(traffic)?traffic.filter(r=>!['HTTP_READ','SKILL_LIST_READ'].includes(r?.operation_class)).length:null;
  return {control,commandRisk,passed:Boolean(control&&clicked===true&&destination===true&&commandRisk===0)};
}

export function objectivePositionRestored(moved, observed) {
  return observed.visible === true && ['left', 'top'].every(axis =>
    Number.isFinite(moved[axis]) && Number.isFinite(observed.stored?.[axis]) && Number.isFinite(observed[axis])
    && Math.abs(moved[axis] - observed.stored[axis]) < 3
    && Math.abs(moved[axis] - observed[axis]) < 3
    && Math.abs(observed.stored[axis] - observed[axis]) < 3);
}

export async function readDeployment(baseUrl, headers, request = fetch) {
  try {
    const url = new URL('/api/gen2/code/self-check', baseUrl);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    const r = await request(url, { headers, redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (r.status !== 200) return null;
    const data = await r.json();
    return data?.ok === true && data.exact_deployment_identity_known === true && shaPattern.test(data.deployed_sha)
      ? data.deployed_sha.toLowerCase() : null;
  } catch { return null; }
}

export function pairedObservations(rows, viewports) {
  if (!Array.isArray(rows) || !Array.isArray(viewports) || !viewports.length) return false;
  const key = (viewport, path, panel) => JSON.stringify([viewport, path, panel]);
  const expected = new Set(viewports.flatMap(v => [
    key(v.name, '/', null),
    ...PANELS.map(panel => key(v.name, '/professor', panel)),
  ]));
  if (rows.length !== expected.size) return false;
  for (const r of rows) {
    if (!r || typeof r !== 'object' ||
      !expected.delete(key(r.viewport, r.path, r.panel ?? null)) ||
      r.loaded !== true || r.navigation_ok !== true || r.keyboard_complete !== true ||
      typeof r.focus_restored !== 'boolean' || typeof r.horizontal_scroll !== 'boolean' ||
      !Array.isArray(r.controls) || !r.controls.length ||
      !r.controls.every(c => c?.id && typeof c.focusable === 'boolean' && typeof c.disabled === 'boolean')) return false;
  }
  return expected.size === 0;
}

async function pressNavigation(page, selector) {
  const button = page.locator(selector).first();
  if (!await button.isVisible() || !await button.isEnabled()) return false;
  await button.press('Enter', { timeout: 2500 });
  return true;
}

export async function openPanel(page, panel) {
  if (!panel) return page.locator('#promptInput').isVisible();
  if (!PANELS.includes(panel)) return false;
  const direct = '#nav button[data-view="' + panel + '"]';
  if (!await pressNavigation(page, direct)) {
    if (!await pressNavigation(page, '#mobileMoreNav')) return false;
    const menu = page.locator('#mobileMoreMenu');
    if (!await menu.isVisible()) return false;
    await menu.locator('a:visible,button:visible').first().press('Escape', { timeout: 2500 });
    if (await menu.isVisible() || !await page.locator('#mobileMoreNav').evaluate(el => el === document.activeElement)) return false;
    if (!await pressNavigation(page, '#mobileMoreNav')) return false;
    if (!await pressNavigation(page, '#mobileMoreMenu button[data-jump="' + panel + '"]')) return false;
    if (await menu.isVisible() || !await page.locator('#mobileMoreNav').evaluate(el => el === document.activeElement)) return false;
  }
  return page.locator('section.view.active[data-panel="' + panel + '"]').isVisible();
}

const interactive = 'button,input:not([type=hidden]),textarea,select,summary,a[href],[role=button],[role=tab],[contenteditable=true]';
export async function measureControls(page, inventory) {
  // Obtain names from the browser accessibility tree. Keep only a boolean,
  // never user content, field values, or text labels in the report.
  const handles = await page.locator(interactive).elementHandles();
  const visible = [];
  for (const [index, handle] of handles.entries()) {
    if (!await handle.isVisible()) continue;
    const row = await handle.evaluate(el => {
      const box = el.getBoundingClientRect();
      if (box.right <= 0 || box.left >= innerWidth || el.closest('[hidden],[inert]')) return null;
      const native = el.matches(':disabled');
      return {
        id: /^[a-zA-Z][\w-]{0,62}$/.test(el.id) ? el.id : null,
        tag: el.localName, disabled: native || el.getAttribute('aria-disabled') === 'true',
        navigation: el.closest('#nav') ? el.dataset.view || null : null,
        mode_tab: el.matches('#melUnifiedTabs [role=tab][data-mode]'),
        handler: typeof el.onclick === 'function', focusable: false,
      };
    });
    if (!row) continue;
    if (page.accessibility?.snapshot) {
      const node = await page.accessibility.snapshot({ root: handle, interestingOnly: false });
      row.accessible_name = Boolean(node?.name?.trim());
    } else {
      // Recent Playwright exposes the accessibility tree on locators.
      const locator = page.locator(interactive).nth(index);
      const snapshot = await locator.ariaSnapshot();
      row.accessible_name = /^- [\w-]+ "[^"\n]+"/.test(snapshot) &&
        await locator.evaluate((node, original) => node === original, handle);
    }
    const sourceId = row.id;
    if (!sourceId) row.id = row.tag + '-' + visible.length;
    visible.push({ handle, row, sourceId });
  }
  // Exercise actual Tab navigation. A positive tabindex by itself would miss
  // hidden, inert and trapped controls. Do not send Enter on arbitrary inputs.
  const nodes = await page.evaluateHandle(nodes => nodes, visible.map(v => v.handle));
  const active = () => nodes.evaluate(nodes => nodes.indexOf(document.activeElement));
  let restored = null, complete = false;
  const visited = new Set();
  for (let i = 0; i < Math.min(220, handles.length + 12); i++) {
    await page.keyboard.press('Tab');
    const index = await active();
    if (index < 0) continue;
    if (visited.has(index)) { complete = true; break; }
    visited.add(index);
    visible[index].row.focusable = true;
    if (visible[index].row.mode_tab) {
      // A roving tablist intentionally has only one Tab stop. Exercise the
      // actual arrow handler and verify that the initial mode is restored.
      await page.keyboard.press('ArrowRight');
      const other = await active();
      if (other >= 0 && other !== index && visible[other].row.mode_tab &&
        await visible[other].handle.getAttribute('aria-selected') === 'true') visible[other].row.focusable = true;
      await page.keyboard.press('ArrowLeft');
      if (await active() !== index || await visible[index].handle.getAttribute('aria-selected') !== 'true') {
        restored = false;
        break;
      }
    }
    if (restored === null) {
      await page.keyboard.press('Tab');
      await page.keyboard.press('Shift+Tab');
      restored = (await active()) === index;
      if (!restored) break;
    }
  }
  await nodes.dispose();
  // A generated receipt label is never a DOM binding. Count visible
  // occurrences independently of HTML order and hidden templates.
  const seen = new Set();
  const controls = visible.map(({ row, sourceId }) => {
    const match = sourceId && inventory.find(item => item.id === sourceId);
    const duplicate_id = Boolean(sourceId && seen.has(sourceId));
    if (sourceId) seen.add(sourceId);
    return { ...row, via: match?.via || (row.handler ? 'onclick' : null), api: match?.api || [],
      duplicate_id, mutating: Boolean(match?.mutating) };
  });
  return { controls, focus_restored: restored, keyboard_complete: complete,
    horizontal_scroll: await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1) };
}

export function liveReceipts(observation) {
  const controls = observation.controls.map(row => {
    const defect = row.duplicate_id || !row.accessible_name || row.disabled === row.focusable || observation.errors.length;
    const tested = row.tag === 'button' && row.navigation && row.navigation === observation.panel && observation.navigation_ok;
    return { id: row.id, via: row.via, api: row.api,
      status: defect ? 'FAIL' : row.disabled || row.mutating || !tested ? 'BLOCKED' : 'PASS' };
  });
  if (observation.panel && !observation.controls.some(row => row.navigation === observation.panel)) {
    controls.push({ id: 'menu-' + observation.panel, via: 'menu', api: [],
      status: !observation.loaded ? 'BLOCKED' : observation.navigation_ok && !observation.errors.length ? 'PASS' : 'FAIL' });
  }
  const count = status => controls.filter(row => row.status === status).length;
  return { path: observation.path, panel: observation.panel, viewport: observation.viewport, controls,
    pass: count('PASS'), fail: count('FAIL'), blocked: count('BLOCKED'), mutations_performed: 0 };
}

export function finalizeUiAudit(observations, summary, releaseAuditReport, { before, after, baseUrl }) {
  const sha = before && before === after ? before : null;
  const release = releaseAuditReport(observations, { sha, baseUrl });
  const controls = observations.map(liveReceipts);
  const findings = [...summary.findings, ...release.findings].slice(0, 40);
  // A complete read-only run does not qualify blocked actions or hardware.
  release.blocked_controls = controls.reduce((sum, r) => sum + r.blocked, 0);
  release.failed_controls = controls.reduce((sum, r) => sum + r.fail, 0);
  release.read_only_checks_passed = release.conclusive && !findings.length && !release.failed_controls
    && !summary.blocked_calls && !summary.blocked_stuck && !observations.some(o => o.aborted.length);
  return { ...summary, release, controls, findings };
}

// The registry exposes this read through the capability dispatcher. Only this
// exact method, unqualified path and input are recognized as a navigation read.
// All other non-read methods remain command-risk, even if they return an error.
// The classifier is for local audit evidence, never runtime authorization.
export function classifyNavigationRequest(method, path, body) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return 'HTTP_READ';
  if (method === 'POST' && path === '/api/gen2/capabilities/execute') {
    try {
      const payload = JSON.parse(String(body));
      if (payload && Object.keys(payload).length === 2 &&
          payload.id === 'skill.list' &&
          payload.input && Object.keys(payload.input).length === 1 &&
          payload.input.active_only === true) return 'SKILL_LIST_READ';
    } catch { /* malformed requests must not be exempted */ }
  }
  if(method==='POST'&&path==='/api/gen2/import/chatgpt-archive'){
    try{
      const payload=JSON.parse(String(body));
      if(payload&&Object.keys(payload).length===2&&Object.hasOwn(payload,'archive')&&payload.preview===true)return 'ARCHIVE_PREVIEW_READ';
    }catch{ /* malformed request remains command-risk */ }
  }
  return 'COMMAND_OR_UNKNOWN';
}

// A visible panel is not proof that a particular inventory control was used.
// Bind only a unique direct navigation control actually clicked, and only
// to the local UI transition observed inside the read-only traffic window.
export function directNavigationReceipt({ controls, view, directClicked, active, traffic } = {}) {
  const matches = Array.isArray(controls)
    ? controls.filter(c => c?.directNav === true && c.tag === 'BUTTON' && c.view === view)
    : [];
  const observed = Array.isArray(traffic);
  const commandRisk = observed
    ? traffic.filter(r => !['HTTP_READ', 'SKILL_LIST_READ'].includes(r?.operation_class)).length
    : null;
  const registryReads = observed ? traffic.filter(r => r?.operation_class === 'SKILL_LIST_READ').length : null;
  const control = matches.length === 1 ? matches[0] : null;
  return { control, commandRisk, registryReads, passed: Boolean(
    control && typeof view === 'string' && view && directClicked === true &&
    active === view && observed && commandRisk === 0
  ) };
}

// Credit a local disclosure/mode selector only after its own exact interaction.
// A duplicate ID, disabled control, absent observation or unknown traffic
// cannot qualify an inventory row. No runtime permission is inferred.
export function localControlReceipt({controls,id,clicked,observed,traffic}={}) {
  const matches=Array.isArray(controls)?controls.filter(c=>c?.id===id):[];
  const control=matches.length===1&&matches[0].tag==='BUTTON'&&matches[0].disabled===false?matches[0]:null;
  const commandRisk=Array.isArray(traffic)?traffic.filter(r=>!['HTTP_READ','SKILL_LIST_READ'].includes(r?.operation_class)).length:null;
  return {control,commandRisk,passed:Boolean(typeof id==='string'&&id&&control&&clicked===true&&observed===true&&commandRisk===0)};
}

export function fidesLocalReceipt({control,clicked,observed,traffic}={}){
  return control?.tag==='BUTTON' && control.disabled===false && !control.id &&
    ((control.visible===true && ['presentation','method','chat'].includes(control.view)) ||
     (control.panel==='chat' && !control.view && control.type==='button' && !!control.label)) &&
    clicked===true && observed===true && Array.isArray(traffic) && traffic.length===0;
}

// A text field is qualified only for reversible editing in this isolated UI.
// This does not certify sending, durable persistence, model inference or a live service.
export function draftEditReceipt({path,id,controls,clicked,edited,restored,unchangedLog,traffic}={}) {
  const fields={'/':{promptInput:'TEXTAREA'},'/professor':{chatInput:'TEXTAREA',multiInput:'TEXTAREA',workGoal:'TEXTAREA',computerText:'INPUT'},'/fides':{message:'TEXTAREA'},'/public/wordpress-chat':{q:'TEXTAREA'}};
  const page=Object.hasOwn(fields,path)?fields[path]:null;
  const tag=page&&Object.hasOwn(page,id)?page[id]:null;
  const matches=tag&&Array.isArray(controls)?controls.filter(c=>c?.id===id):[];
  const control=matches.length===1&&matches[0].tag===tag&&matches[0].disabled===false?matches[0]:null;
  const commandRisk=Array.isArray(traffic)?traffic.filter(r=>r?.operation_class!=='HTTP_READ').length:null;
  return {control,commandRisk,passed:Boolean(control&&clicked===true&&edited===true&&restored===true&&unchangedLog===true&&commandRisk===0)};
}

// The learning disclosure is the one existing keyboard-enabled span, not a
// generic permission to certify arbitrary role=button or operational controls.
export function learningDisclosureReceipt({controls,clicked,opened,keyboardClosed,traffic}={}){
 const matches=Array.isArray(controls)?controls.filter(c=>c?.id==='learningChip'):[];
 const control=matches.length===1&&matches[0].tag==='SPAN'&&matches[0].accessibleName===true&&matches[0].disabled===false?matches[0]:null;
 const commandRisk=Array.isArray(traffic)?traffic.filter(r=>r?.operation_class!=='HTTP_READ').length:null;
 return {control,commandRisk,passed:Boolean(control&&clicked===true&&opened===true&&keyboardClosed===true&&commandRisk===0)};
}

// Bind an actual selection to its exact delegated control, not an anonymous
// label or any other button. These receipts certify the local interaction only.
export function delegatedSelectionReceipt({controls,family,value,clicked,observed,traffic}={}){
 const allowed=family==='chatChannel'?['mel','chat','all']:family==='secondaryMode'?['meeting','development']:[];
 const matches=allowed.includes(value)&&Array.isArray(controls)
   ?controls.filter(c=>c?.[family]===value&&c.tag==='BUTTON'&&
      (family==='chatChannel'?c.panel==='chat':c.secondaryNav===true&&c.view==='multi')):[];
 const control=matches.length===1&&matches[0].disabled===false?matches[0]:null;
 const commandRisk=Array.isArray(traffic)?traffic.filter(r=>r?.operation_class!=='HTTP_READ').length:null;
 return {control,commandRisk,passed:Boolean(control&&clicked===true&&observed===true&&commandRisk===0)};
}

// Exact home shortcuts, not generic data-jump buttons or action controls.
export function overviewJumpReceipt({controls,view,before,clicked,active,visible,traffic}={}){
 const allowed=['chat','roadmap','diagnostics'].includes(view);
 const matches=allowed&&Array.isArray(controls)?controls.filter(c=>c?.overviewJump===view&&c.panel==='overview'&&c.tag==='BUTTON'):[];
 const control=matches.length===1&&matches[0].disabled===false?matches[0]:null;
 const commandRisk=Array.isArray(traffic)?traffic.filter(r=>!['HTTP_READ','SKILL_LIST_READ'].includes(r?.operation_class)).length:null;
 return {control,commandRisk,passed:Boolean(control&&before==='overview'&&clicked===true&&active===view&&visible===true&&commandRisk===0)};
}

// Only the two consultation options which do not execute a request on change.
// A changed selection cannot certify model/provider/Teacher availability.
export function consultationOptionReceipt({controls,id,focused,before,changed,restored,unchangedOutput,traffic}={}){
 const allowed=id==='multiN'?['2','4','6','8','12']:id==='multiTeacher'?['false','true']:[];
 const matches=allowed.length&&Array.isArray(controls)?controls.filter(c=>c?.id===id&&c.panel==='multi'&&c.tag==='SELECT'):[];
 const control=matches.length===1&&matches[0].disabled===false?matches[0]:null;
 const commandRisk=Array.isArray(traffic)?traffic.filter(r=>r?.operation_class!=='HTTP_READ').length:null;
 return {control,commandRisk,passed:Boolean(control&&focused===true&&allowed.includes(before)&&allowed.includes(changed)&&before!==changed&&restored===before&&unchangedOutput===true&&commandRisk===0)};
}

// Credentials and Android endpoints are local drafts only. Never test a
// populated value, submit a form, pair a device or expose an entered value.
// Tie the receipt to an exact allowlisted input, including its type and form.
export function setupFieldReceipt({path,key,controls,initialEmpty,focused,edited,restored,traffic}={}) {
 const allowed={
  '/revenus':{
   api_key:{name:'api_key',formId:'devtoForm',type:'password'},
   handle:{name:'handle',formId:'blueskyForm',type:'text'},
   app_password:{name:'app_password',formId:'blueskyForm',type:'password'},
  },
  '/professor':{
   androidPairHost:{id:'androidPairHost',panel:'terminal',type:'text'},
   androidPairCode:{id:'androidPairCode',panel:'terminal',type:'text'},
   androidConnectHost:{id:'androidConnectHost',panel:'terminal',type:'text'},
   pipedreamProjectId:{id:'pipedreamProjectId',panel:'connections',type:'text'},
   pipedreamClientId:{id:'pipedreamClientId',panel:'connections',type:'text'},
   pipedreamClientSecret:{id:'pipedreamClientSecret',panel:'connections',type:'password'},
   googleClientId:{id:'googleClientId',panel:'connections',type:'text'},
   googleClientSecret:{id:'googleClientSecret',panel:'connections',type:'password'},
  },
 };
 const page=Object.hasOwn(allowed,path)?allowed[path]:null;
 const rule=page&&Object.hasOwn(page,key)?page[key]:null;
 const matches=rule&&Array.isArray(controls)?controls.filter(c=>c?.tag==='INPUT'&&
  Object.entries(rule).every(([k,v])=>c[k]===v)): [];
 const control=matches.length===1&&matches[0].disabled===false&&matches[0].accessibleName===true?matches[0]:null;
 const requestCount=Array.isArray(traffic)?traffic.length:null;
 return {control,requestCount,passed:Boolean(control&&initialEmpty===true&&focused===true&&edited===true&&restored===true&&requestCount===0)};
}

// A periodic read can overlap the narrow input window. Allow ONE completely
// new attempt only after empty restoration and known existing GET polling.
// Never accept the interrupted attempt, unknown GET, POST or other traffic.
export function setupFieldRetryAllowed({initialEmpty,focused,edited,restored,traffic}={}) {
 const polling=new Set(['/api/gen2/autonomy/activity','/api/gen2/autonomy/state',
  '/api/gen2/autonomy/control','/api/gen2/dashboard-summary','/api/mel/owner-requests',
  '/api/mel/conversations/by-id','/api/computer/v1/status','/sw.js']);
 return initialEmpty===true&&focused===true&&edited===true&&restored===true&&
  Array.isArray(traffic)&&traffic.length>0&&traffic.every(r=>r?.method==='GET'&&
   r.operation_class==='HTTP_READ'&&polling.has(r.path));
}

// An intentional isolated synthetic upload is a narrow exception, not a
// navigation allowlist entry and never proof of live persistence or chat send.
export function attachmentPickerReceipt({path,controls,initialEmpty,staged,removed,reselected,restored,traffic,completed}={}){
 const id=path==='/'?'fileInput':path==='/professor'?'chatFileInput':null;
 const matches=id&&Array.isArray(controls)?controls.filter(c=>c?.id===id):[];
 const control=matches.length===1&&matches[0].tag==='INPUT'&&matches[0].type==='file'&&
   matches[0].disabled===false&&matches[0].accessibleName===true?matches[0]:null;
 const upload=r=>r?.method==='POST'&&r.path==='/api/files/upload'&&r.operation_class==='COMMAND_OR_UNKNOWN';
 const exact=Array.isArray(traffic)&&traffic.filter(upload).length===2&&
   traffic.every(r=>upload(r)||(r?.method==='GET'&&r.operation_class==='HTTP_READ'));
 const succeeded=Array.isArray(completed)&&completed.filter(upload).length===2&&
   completed.filter(upload).every(r=>r.status===200)&&
   completed.every(r=>upload(r)||(r?.method==='GET'&&r.operation_class==='HTTP_READ'));
 return {control,passed:Boolean(control&&initialEmpty===true&&staged===true&&removed===true&&
   reselected===true&&restored===true&&exact&&succeeded)};
}

// A reversible local-compute checkbox interaction, not proof of Companion
// availability, model selection or permission to run inference.
export function computePreferenceReceipt({path,controls,initial,adapterSelected,localSelected,restored,traffic}={}){
 const adapterId=path==='/'?'uncensored':path==='/professor'?'chatLoraMode':null;
 const exact=(id,tag,type)=>{const a=Array.isArray(controls)?controls.filter(c=>c?.id===id):[];
  return a.length===1&&a[0].tag===tag&&a[0].type===type&&a[0].disabled===false&&a[0].accessibleName===true?a[0]:null;};
 const control=adapterId?exact('melLocalChat','INPUT','checkbox'):null;
 const adapter=adapterId?exact(adapterId,'BUTTON','button'):null;
 const commandRisk=Array.isArray(traffic)?traffic.filter(r=>r?.method!=='GET'||r?.operation_class!=='HTTP_READ').length:null;
 return {control,adapter,commandRisk,passed:Boolean(control&&adapter&&initial===true&&adapterSelected===true&&
   localSelected===true&&restored===true&&commandRisk===0)};
}

// A chooser opener is not qualified merely by directly setting a hidden input.
export function attachmentOpenerReceipt({path,controls,clicked,chooserCount,matchedInput,attached}={}){
 const id=path==='/'?'drop':path==='/professor'?'chatAttach':null;
 const matches=id&&Array.isArray(controls)?controls.filter(c=>c?.id===id):[];
 const control=matches.length===1&&matches[0].tag===(path==='/'?'DIV':'BUTTON')&&
   matches[0].disabled===false&&matches[0].accessibleName===true?matches[0]:null;
 return {control,passed:Boolean(control&&clicked===true&&chooserCount===1&&matchedInput===true&&attached===true)};
}

export function normalFullNavigationReceipt({controls,clicked,destination,traffic}={}){
 const matches=Array.isArray(controls)?controls.filter(c=>c?.id==='full'):[];
 const control=matches.length===1&&matches[0].tag==='BUTTON'&&matches[0].type==='button'&&
   matches[0].disabled===false&&matches[0].accessibleName===true?matches[0]:null;
 const commandRisk=Array.isArray(traffic)?traffic.filter(r=>r?.method!=='GET'||r?.operation_class!=='HTTP_READ').length:null;
 return {control,commandRisk,passed:Boolean(control&&clicked===true&&destination===true&&commandRisk===0)};
}

// A synthetic, explicitly local CORE notice can prove the jump interaction,
// never real feed delivery or durable read state.
export function coreJumpReceipt({controls,fixtureRendered,visibleBefore,clicked,targetFocused,targetVisible,scrollChanged,readUnchanged,restored,traffic}={}){
 const matches=Array.isArray(controls)?controls.filter(c=>c?.id==='coreJump'):[];
 const control=matches.length===1&&matches[0].tag==='A'&&matches[0].href==='#chatlog'&&
   matches[0].disabled===false&&matches[0].accessibleName===true?matches[0]:null;
 const commandRisk=Array.isArray(traffic)?traffic.filter(r=>r?.method!=='GET'||r?.operation_class!=='HTTP_READ').length:null;
 return {control,commandRisk,passed:Boolean(control&&fixtureRendered===true&&visibleBefore===true&&clicked===true&&
   targetFocused===true&&targetVisible===true&&scrollChanged===true&&readUnchanged===true&&restored===true&&commandRisk===0)};
}

// A free-only environment selector must not offer a paid alternative. This is
// a local presentation/keyboard check, not an OAuth or provider status proof.
export function pipedreamFreeSelectorReceipt({controls,focused,initial,after,blurred,traffic}={}){
 const matches=Array.isArray(controls)?controls.filter(c=>c?.id==='pipedreamEnvironment'):[];
 const control=matches.length===1&&matches[0].tag==='SELECT'&&matches[0].type==='select-one'&&
   matches[0].panel==='connections'&&matches[0].disabled===false&&matches[0].accessibleName===true?matches[0]:null;
 const free=state=>state?.value==='development'&&Array.isArray(state.options)&&state.options.length===1&&
   state.options[0]?.value==='development'&&state.options[0].disabled===false&&state.options[0].selected===true&&
   typeof state.options[0].label==='string'&&state.options[0].label.includes('gratuit');
 const commandRisk=Array.isArray(traffic)?traffic.filter(r=>r?.method!=='GET'||r?.operation_class!=='HTTP_READ').length:null;
 return {control,commandRisk,passed:Boolean(control&&focused===true&&free(initial)&&free(after)&&blurred===true&&commandRisk===0)};
}

// Validate exact local roadmap filtering of the authenticated read response.
// This is not a proof of the truth or durability of the underlying statuses.
export function roadmapFilterReceipt({id,controls,readSucceeded,initialMatches,selected,filteredMatches,properSubset,restored,traffic}={}){
 const allowed=['rmStatus','rmPriority'].includes(id);
 const matches=allowed&&Array.isArray(controls)?controls.filter(c=>c?.id===id):[];
 const control=matches.length===1&&matches[0].tag==='SELECT'&&matches[0].type==='select-one'&&
   matches[0].panel==='roadmap'&&matches[0].disabled===false&&matches[0].accessibleName===true?matches[0]:null;
 const commandRisk=Array.isArray(traffic)?traffic.filter(r=>r?.method!=='GET'||r?.operation_class!=='HTTP_READ').length:null;
 return {control,commandRisk,passed:Boolean(control&&readSucceeded===true&&initialMatches===true&&selected===true&&
   filteredMatches===true&&properSubset===true&&restored===true&&commandRisk===0)};
}

// Qualify only an inert local selection, never an archive pre-audit or import.
export function memoryArchivePickerReceipt({controls,clicked,matched,initial,selected,cleared,traffic}={}){
 const matches=Array.isArray(controls)?controls.filter(c=>c?.id==='chatgptFile'):[];
 const control=matches.length===1&&matches[0].tag==='INPUT'&&matches[0].type==='file'&&
   matches[0].panel==='memory'&&matches[0].disabled===false&&matches[0].accessibleName===true?matches[0]:null;
 const safe=s=>s?.active===true&&s.importDisabled===true&&Array.isArray(s.files);
 const commandRisk=Array.isArray(traffic)?traffic.filter(r=>r?.method!=='GET'||r?.operation_class!=='HTTP_READ').length:null;
 return {control,commandRisk,passed:Boolean(control&&clicked===true&&matched===true&&safe(initial)&&safe(selected)&&safe(cleared)&&
   initial.files.length===0&&selected.files.length===1&&selected.files[0]?.name==='local-audit-inert.json'&&selected.files[0]?.size===2&&
   selected.verdict==='Nouveau fichier sélectionné : lance le pré-audit.'&&cleared.files.length===0&&commandRisk===0)};
}

// Deliberately isolated: a preview POST is not exempted by navigation receipts.
export function memoryArchivePreviewReceipt({controls,positiveClick,locked,positive,invalidated,negativeClick,negative,traffic,completed}={}){
 const matches=Array.isArray(controls)?controls.filter(c=>c?.id==='chatgptPreaudit'):[];
 const control=matches.length===1&&matches[0].tag==='BUTTON'&&matches[0].panel==='memory'&&
  matches[0].disabled===false&&matches[0].accessibleName===true?matches[0]:null;
 const risk=Array.isArray(traffic)?traffic.filter(r=>!(r?.method==='GET'&&r?.operation_class==='HTTP_READ')&&
  !(r?.method==='POST'&&r?.path==='/api/gen2/import/chatgpt-archive'&&r?.operation_class==='ARCHIVE_PREVIEW_READ')).length:null;
 const reads=Array.isArray(traffic)?traffic.filter(r=>r?.method==='POST'&&r?.path==='/api/gen2/import/chatgpt-archive'&&r?.operation_class==='ARCHIVE_PREVIEW_READ').length:null;
 const statuses=Array.isArray(completed)?completed.filter(r=>r?.method==='POST'&&r?.path==='/api/gen2/import/chatgpt-archive'&&r?.operation_class==='ARCHIVE_PREVIEW_READ').map(r=>r.status):[];
 return {control,risk,reads,statuses,passed:Boolean(control&&positiveClick===true&&locked===true&&positive===true&&invalidated===true&&
  negativeClick===true&&negative===true&&risk===0&&reads===2&&statuses.length===2&&statuses.every(s=>s===200))};
}


// Synthetic archive only: known local text, no owner data, no external assets.
export const localMemoryArchiveFixture=Object.freeze({
 conversations:[{id:'local-browser-memory-fixture',title:'LOCAL BROWSER AUDIT',mapping:{
  a:{id:'a',parent:null,message:{id:'local-browser-m1',author:{role:'user'},create_time:1700001000,content:{parts:['LOCAL AUDIT USER']},metadata:{attachments:[{id:'local-browser-asset',name:'local-audit.txt',mime_type:'text/plain'}]}}},
  b:{id:'b',parent:'a',message:{id:'local-browser-m2',author:{role:'assistant'},create_time:1700001001,content:{parts:['LOCAL AUDIT ASSISTANT']}}}
 }}],
 files:[{id:'local-browser-asset',name:'local-audit.txt',mime_type:'text/plain',data_base64:'TE9DQUwgQVVESVQ='}]
});

// The database is bound only to these exact routes during the local audit.
// Never interpret this classification as general authorization.
export function localMemoryArchiveOperation(method,path,body){
 if(method==='GET'&&['/api/gen2/import/chatgpt-status','/api/gen2/migration/chatgpt-memory-status'].includes(path))return 'ARCHIVE_LOCAL_READ';
 if(method!=='POST')return null;
 try{
  const payload=JSON.parse(String(body));
  if(path==='/api/gen2/import/chatgpt-archive'&&Object.keys(payload).length===3&&payload.preview===false&&payload.confirm_full_export===true&&
    JSON.stringify(payload.archive)===JSON.stringify(localMemoryArchiveFixture))return 'ARCHIVE_LOCAL_FIXTURE_WRITE';
  if(path==='/api/gen2/migration/chatgpt-memory-backfill'&&Object.keys(payload).length===1&&payload.conversation_limit===50)return 'ARCHIVE_LOCAL_BACKFILL_WRITE';
 }catch{}
 return null;
}

export function memoryArchiveImportReceipt({controls,previewQualified,clicked,finished,stored,traffic,completed}={}){
 const matches=Array.isArray(controls)?controls.filter(c=>c?.id==='chatgptImport'):[];
 const control=matches.length===1&&matches[0].tag==='BUTTON'&&matches[0].panel==='memory'&&matches[0].disabled===true&&matches[0].accessibleName===true?matches[0]:null;
 const classes=['ARCHIVE_LOCAL_READ','ARCHIVE_LOCAL_FIXTURE_WRITE','ARCHIVE_LOCAL_BACKFILL_WRITE'];
 const writes=Array.isArray(traffic)?traffic.filter(r=>r?.operation_class==='ARCHIVE_LOCAL_FIXTURE_WRITE'&&r.method==='POST'&&r.path==='/api/gen2/import/chatgpt-archive').length:null;
 const reads=Array.isArray(traffic)?traffic.filter(r=>r?.operation_class==='ARCHIVE_LOCAL_READ'&&r.method==='GET').map(r=>r.path):[];
 const risk=Array.isArray(traffic)?traffic.filter(r=>!(r?.method==='GET'&&r.operation_class==='HTTP_READ')&&!classes.includes(r?.operation_class)).length:null;
 const observed=Array.isArray(completed)?completed.filter(r=>classes.includes(r?.operation_class)):[];
 const stores=observed.filter(r=>r.operation_class==='ARCHIVE_LOCAL_FIXTURE_WRITE');
 const statuses=observed.map(r=>r.status);
 const success=stored?.conversations===1&&stored?.messages===2&&stored?.candidates===2&&stored?.exact===true;
 return {control,risk,writes,reads,statuses,passed:Boolean(control&&previewQualified===true&&clicked===true&&finished===true&&success&&risk===0&&writes===1&&
  stores.length===1&&reads.includes('/api/gen2/import/chatgpt-status')&&reads.includes('/api/gen2/migration/chatgpt-memory-status')&&statuses.length>=3&&statuses.every(s=>s===200))};
}


// Read-only use of the already verified synthetic archive. No chat or model
// request receives the disposable database, and no other ID is accepted.
export function localChatArchiveOperation(method,path){
 if(method!=='GET')return null;
 if(path==='/api/mel/conversations/latest'||path==='/api/mel/conversations/by-id?id=chatgpt%3Alocal-browser-memory-fixture')return 'CHAT_LOCAL_ARCHIVE_READ';
 return null;
}

export function chatArchiveSessionReceipt({controls,id,clicked,observed,unchanged,traffic,completed}={}){
 const allowed=['resumeLatestChat','newCleanChat'].includes(id);
 const matches=allowed&&Array.isArray(controls)?controls.filter(c=>c?.id===id):[];
 const control=matches.length===1&&matches[0].tag==='BUTTON'&&matches[0].panel==='chat'&&matches[0].disabled===false&&matches[0].accessibleName===true?matches[0]:null;
 const risk=Array.isArray(traffic)?traffic.filter(r=>!(r?.method==='GET'&&['HTTP_READ','CHAT_LOCAL_ARCHIVE_READ'].includes(r.operation_class))).length:null;
 const reads=Array.isArray(traffic)?traffic.filter(r=>r?.method==='GET'&&r.path==='/api/mel/conversations/latest'&&r.operation_class==='CHAT_LOCAL_ARCHIVE_READ').length:null;
 const statuses=Array.isArray(completed)?completed.filter(r=>r?.method==='GET'&&r.path==='/api/mel/conversations/latest'&&r.operation_class==='CHAT_LOCAL_ARCHIVE_READ').map(r=>r.status):[];
 const expected=id==='resumeLatestChat'?1:0;
 return {control,risk,reads,statuses,passed:Boolean(control&&clicked===true&&observed===true&&unchanged===true&&risk===0&&reads===expected&&statuses.length===expected&&statuses.every(s=>s===200))};
}


export function localMemoryPortableOperation(method,path){
 return method==='GET'&&['/api/memory/status','/api/export'].includes(path)?'MEMORY_LOCAL_PORTABLE_READ':null;
}
export function localMemoryPortableReceipt({controls,id,clicked,observed,unchanged,traffic,completed}={}){
 const exportLink=id==='export';
 const matches=Array.isArray(controls)?controls.filter(c=>exportLink?c?.tag==='A'&&c.href==='/api/export'&&c.panel==='memory':
  id==='memoryRefresh'&&c?.id===id&&c.tag==='BUTTON'&&c.panel==='memory'):[];
 const control=matches.length===1&&matches[0].disabled===false?matches[0]:null;
 const path=exportLink?'/api/export':'/api/memory/status';
 const risk=Array.isArray(traffic)?traffic.filter(r=>!(r?.method==='GET'&&['HTTP_READ','ARCHIVE_LOCAL_READ','MEMORY_LOCAL_PORTABLE_READ'].includes(r.operation_class))).length:null;
 const reads=Array.isArray(traffic)?traffic.filter(r=>r?.method==='GET'&&r.path===path&&r.operation_class==='MEMORY_LOCAL_PORTABLE_READ').length:null;
 const statuses=Array.isArray(completed)?completed.filter(r=>r?.method==='GET'&&r.path===path&&r.operation_class==='MEMORY_LOCAL_PORTABLE_READ').map(r=>r.status):[];
 return {control,risk,reads,statuses,passed:Boolean(control&&clicked===true&&observed===true&&unchanged===true&&risk===0&&reads===1&&statuses.length===1&&statuses[0]===200)};
}

// Only exact authenticated terminal status GET may access the disposable DB.
export function localTerminalOperation(method,path){
 return method==='GET'&&path==='/api/device/v1/status'?'TERMINAL_LOCAL_READ':null;
}
export function localTerminalReceipt({controls,clicked,observed,unchanged,traffic,completed}={}){
 const matches=Array.isArray(controls)?controls.filter(c=>c?.id==='terminalRefresh'): [];
 const control=matches.length===1&&matches[0].tag==='BUTTON'&&matches[0].panel==='terminal'&&matches[0].disabled===false?matches[0]:null;
 const risk=Array.isArray(traffic)?traffic.filter(r=>!(r?.method==='GET'&&['HTTP_READ','TERMINAL_LOCAL_READ'].includes(r.operation_class))).length:null;
 const reads=Array.isArray(traffic)?traffic.filter(r=>r?.method==='GET'&&r.path==='/api/device/v1/status'&&r.operation_class==='TERMINAL_LOCAL_READ').length:null;
 const statuses=Array.isArray(completed)?completed.filter(r=>r?.method==='GET'&&r.path==='/api/device/v1/status'&&r.operation_class==='TERMINAL_LOCAL_READ').map(r=>r.status):[];
 return {control,risk,reads,statuses,passed:Boolean(control&&clicked===true&&observed===true&&unchanged===true&&risk===0&&reads===1&&statuses.length===1&&statuses[0]===200)};
}

export function localShardVaultOperation(method,path){
 return method==='GET'&&path==='/api/gen2/shardvault/status'?'SHARDVAULT_LOCAL_STATUS_READ':null;
}
export function localShardVaultReceipt({controls,id,observations,traffic,completed}={}){
 const valid=id==='shardVaultRefresh'||id==='refresh';
 const matches=valid&&Array.isArray(controls)?controls.filter(c=>c?.id===id):[];
 const control=matches.length===1&&matches[0].tag==='BUTTON'&&matches[0].disabled===false&&
  (id==='refresh'?matches[0].panel===null:matches[0].panel==='memory')?matches[0]:null;
 const risk=Array.isArray(traffic)?traffic.filter(r=>!(r?.method==='GET'&&['HTTP_READ','SHARDVAULT_LOCAL_STATUS_READ'].includes(r.operation_class))).length:null;
 const reads=Array.isArray(traffic)?traffic.filter(r=>r?.method==='GET'&&r.path==='/api/gen2/shardvault/status'&&r.operation_class==='SHARDVAULT_LOCAL_STATUS_READ').length:null;
 const statuses=Array.isArray(completed)?completed.filter(r=>r?.method==='GET'&&r.path==='/api/gen2/shardvault/status'&&r.operation_class==='SHARDVAULT_LOCAL_STATUS_READ').map(r=>r.status):[];
 const expected=['DISABLED','CONFIG_MISSING'];
 const observed=Array.isArray(observations)&&observations.length===expected.length&&observations.every((x,i)=>x?.status===expected[i]&&x.clicked===true&&x.exact===true);
 return {control,risk,reads,statuses,passed:Boolean(control&&observed&&risk===0&&reads===2&&statuses.length===2&&statuses.every(s=>s===200))};
}
