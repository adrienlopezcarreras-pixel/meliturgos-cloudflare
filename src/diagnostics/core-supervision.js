import {readCoreReaderCheck} from './core-reader-check.js';
// Summarize the existing cron, audit and repair lanes. Nothing in this
// observer invokes a capability, changes owner control or approves a repair.
import {deploymentObservation,observeDevelopment,developmentMessage} from './core-development.js';
import {readCoreLesson} from './core-learning.js';
import {toolAreas,toolIncident,incidentWrites,probeWork,readToolsInRepair,workEvidence,trackWork,checkCompletedReads} from './core-tool-incidents.js';
import {readerErrorSql} from './core-reader-incidents.js';
import {recordError} from './error-ledger.js';

const prefix = 'runtime-watchdog:core:';
const cadence = {minute:180000, hourly:75*60000, daily:26*3600000};
const labels = {
  autonomy:'MAX2', work:'Work', stress:'Tests', drain:'Reprise des tests', loops:'Suivi des missions',
  lora:'LoRA', receipts:'Reçus', maintenance:'Maintenance', housekeeping:'Entretien Work',
  offers:'Sources Work', media:'Médias', ecosystem:'Veille des outils', dependencies:'Dépendances',
  replacements:'Continuité locale', models:'Validation des modèles', inference:'IA locale',
  source:'Gestion des sources', infrastructure:'Infrastructure', continuity:'Survie',
  discovery:'Recherche de secours', audit:'Auto-audit', revenue:'Veille Work', tournament:'Comparaison des modèles',
};
const statuses = new Set(['FAILED','BLOCKED','PAUSED','WAITING','RUNNING','REPORTED','SKIPPED','UNKNOWN']);
const valid = n => Number.isSafeInteger(n) && n>=0;
const parse = raw => { try { return JSON.parse(raw); } catch { return null; } };
const classify = result => {
  if (!result || typeof result!=='object') return 'UNKNOWN';
  const status=result.status;
  if (result.paused===true || status==='PAUSED') return 'PAUSED';
  if (result.skipped===true || /^SKIPPED(?:_|$)/.test(status||'')) return 'SKIPPED';
  if (result.watchdog?.status==='BLOCKED'||status==='BLOCKED') return 'BLOCKED';
  if (result.ok===false || ['FAILED','HEARTBEAT_ERROR','SELF_AUDIT_DEGRADED','COMPLETE_WITH_FAILURES'].includes(status)) return 'FAILED';
  if (result.progress?.waiting_external || ['WAITING','WAITING_EXTERNAL','QUEUED'].includes(status)) return 'WAITING';
  if (['RUNNING','IN_PROGRESS'].includes(status)) return 'RUNNING';
  return result.ok===true || status ? 'REPORTED' : 'UNKNOWN';
};

// Consume only terminal event metadata. Ordered keyset pagination survives
// restarts and bursts. Initial installation has no claim to pre-install history.
const limit=256;
async function toolPage(db, previous, incidents,at) {
  const last=valid(previous?.cursor) ? previous.cursor : 0;
  // Zero is a valid high-water mark after an empty scan. Treating it as
  // a cold start would skip everything before the newest 256 events.
  const initialized=last>0||(previous?.cursor===0&&(previous.observed===true||previous.initialized===true));
  const order=initialized?'ASC':'DESC';
  const {results}=await db.prepare("SELECT id, timestamp AS occurred, CASE WHEN json_valid(details_json) THEN json_extract(details_json,'$.status') END AS status, "+
    "CASE WHEN json_valid(details_json) THEN json_extract(details_json,'$.capability') END AS capability, "+readerErrorSql+' '+
    "FROM audit_logs WHERE action='capability_bus' AND id>? ORDER BY id "+order+" LIMIT ?").bind(last,limit+1).all();
  if (!Array.isArray(results)) throw Error('AUDIT_UNAVAILABLE');
  const page=results.slice(0,limit);
  if (!initialized) page.reverse();
  const evidence=workEvidence(previous?.work,at);
  let cursor=last;
  const counts={SUCCEEDED:0,FAILED:0,DENIED:0,UNKNOWN:0};
  const failures=new Set();
  for (const row of page) {
    if (!valid(row.id)||row.id<=cursor) throw Error('AUDIT_POSITION');
    cursor=row.id;
    trackWork(evidence,row,at);
    const key=Object.hasOwn(counts,row.status)?row.status:'UNKNOWN';
    counts[key]++;
    // Only namespace labels from this fixed list, never raw identifiers,
    // owner text, arguments, tool outputs, hostnames, error bodies or secrets.
    const area=String(row.capability||'').split('.')[0];
    if(key==='FAILED'){
      failures.add(toolAreas.includes(area)?area:'other');
      // On the first scan, old history is useful for counts but must never
      // manufacture new incidents on deployment.
      if(initialized||(valid(row.occurred)&&row.occurred<=at+60000&&at-row.occurred<=180000)){
        const code=toolIncident(row.capability,row.reader_error);
        incidents.set(code,(incidents.get(code)||0)+1);
      }
    }
  }
  if(results.length<=limit)await checkCompletedReads(db,evidence,incidents,at).catch(()=>{});
  return {cursor,counts,work:evidence,failures:[...failures],backlog:initialized&&results.length>limit,
    partial:previous?.partial===true || (!initialized&&results.length>limit),observed:true};
}

async function previousRow(db,key) {
  return db.prepare('SELECT last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id=?').bind(key).first();
}

export function createCoreObserver(env={},controller={},now=Date.now) {
  const db=env.DB;
  const lane=controller.cron==='17 * * * *'?'hourly':controller.cron==='43 2 * * *'?'daily':'minute';
  const started=now(), at=controller.scheduledTime||started, key=prefix+lane;
  const modules={};
  function observe(id, promise) {
    return Promise.resolve(promise).then(value=>{
      try { modules[id]=classify(value); } catch {modules[id]='UNKNOWN';}
      return value;
    },err=>{ modules[id]='FAILED';throw err; });
  }

  async function persist() {
    if (!db?.prepare||!valid(at)||!at||at>now()+60000) return false;
    const row=await previousRow(db,key);
    if (row && (!valid(row.last_seen)||row.last_seen>=at)) return false;
    const previous=parse(row?.metadata_json);
    const snapshot={schema:1,modules,elapsed_ms:Math.max(0,now()-started)};
    const incidents=new Map();
    if(lane==='minute') {
      snapshot.development=await observeDevelopment(env,previous?.development,at).catch(()=>null);
      try { snapshot.tools=await toolPage(db,previous?.tools,incidents,at); }
      catch {incidents.clear();snapshot.tools={observed:false,work:workEvidence(previous?.tools?.work,at),initialized:previous?.tools?.observed===true||previous?.tools?.initialized===true,cursor:valid(previous?.tools?.cursor)?previous.tools.cursor:0,partial:true};}
    }
    if(lane==='minute'){
      const checks=await probeWork(db,incidents);
      const previousChecks=previous?.checks||{};
      snapshot.checks={};
      for(const code of ['TOOL_WORK_LIST_FAILED','TOOL_WORK_OPEN_FAILED']){
        const observed=checks[code]?{at,value:checks[code]}:previousChecks[code];
        if(valid(observed?.at)&&observed.at<=at&&at-observed.at<180000&&
          ['READABLE','EMPTY','UNAVAILABLE'].includes(observed.value))snapshot.checks[code]=observed;
      }
      snapshot.tools.tracked=incidents.size>0;
    }
    if(lane==='hourly') snapshot.coverage=await readCoverage(db,now()).catch(()=>null);
    const broken=Object.keys(modules).filter(k=>Object.hasOwn(labels,k)&&modules[k]==='FAILED');
    const degraded=broken.length||Object.values(modules).includes('BLOCKED')||snapshot.tools?.counts?.FAILED||snapshot.tools?.observed===false;
    // Compare the cursor's generation before replacing it. Concurrent cron
    // deliveries never admit two repair reports for the same observation.
    const cursor=db.prepare('INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?) '+
      'ON CONFLICT(bridge_id) DO UPDATE SET last_seen=excluded.last_seen,status=excluded.status,metadata_json=excluded.metadata_json '+
      'WHERE dev_bridge_state.last_seen=? AND dev_bridge_state.last_seen<excluded.last_seen')
      .bind(key,at,degraded?'ATTENTION':'OBSERVED',JSON.stringify(snapshot),row?.last_seen??-1);
    const prepared=incidents.size?await incidentWrites(db,incidents,
      Object.fromEntries(Object.entries(snapshot.checks).map(([k,v])=>[k,v.value])),at,key,row?.last_seen??-1):[];
    const saved=prepared.length?(await db.batch([...prepared,cursor])).at(-1):await cursor.run();
    if(saved?.meta?.changes!==1) return false;
    // The existing supervisors share the fenced repair queue.
    // It checks STOP, the owner grant, the lease and duplicate repairs.
    for(const id of broken) {
      if (['autonomy','stress','drain','audit','receipts'].includes(id)) continue;
      await recordError(db,{source:'scheduled '+id,code:'SCHEDULED_MODULE_FAILED',
        detail:'Vérifier le cycle '+labels[id]+' dans src/index.js et sa régression avant reprise.',now:at});
    }
    return true;
  }
  return {observe, persist:()=>persist().catch(()=>{console.error('[MEL CORE] observation unavailable');return false;})};
}

async function readCoverage(db,now) {
  // Reduce the existing inventory inside D1. Never copy the ledger, error
  // messages, requests or files into chats or the heartbeat.
  const row=await db.prepare("SELECT s.updated_at AS at, COUNT(*) AS total, "+
    "SUM(CASE WHEN json_extract(e.value,'$.last_tested_at')>0 AND json_extract(e.value,'$.stale_test')=0 THEN 1 ELSE 0 END) AS tested, "+
    "SUM(CASE WHEN json_extract(e.value,'$.last_test_failure_at')>0 AND json_extract(e.value,'$.last_test_failure_at') >= COALESCE(json_extract(e.value,'$.last_test_success_at'),0) THEN 1 ELSE 0 END) AS failed "+
    "FROM mel_self_audit_state s,json_each(s.state_json,'$.capability_ledger') e WHERE s.id='mel-self-audit-supervisor' GROUP BY s.id").first();
  return row && [row.at,row.total,row.tested,row.failed].every(valid) && row.at<=now && row.at>0 &&
    row.tested<=row.total && row.failed<=row.total ? {at:row.at,total:row.total,tested:row.tested,failed:row.failed} : null;
}

const pairs = [['minute','Cycle minute'],['hourly','Cycle horaire'],['daily','Cycle quotidien']];
async function readCycles(db,now){
  const data=await db.prepare('SELECT bridge_id,last_seen,metadata_json FROM dev_bridge_state WHERE bridge_id IN (?,?,?)')
    .bind(...pairs.map(([lane])=>prefix+lane)).all();
  const cycles={};
  for(const [lane,label] of pairs){
    const row=data.results?.find(r=>r.bridge_id===prefix+lane),raw=parse(row?.metadata_json);
    if (!valid(row?.last_seen)||!row.last_seen||row.last_seen>now||raw?.schema!==1||!raw.modules) {
      cycles[lane]={label,status:'UNKNOWN'};continue;
    }
    const entries=Object.entries(raw.modules).filter(([key])=>Object.hasOwn(labels,key));
    if(!entries.length){cycles[lane]={label,status:'UNKNOWN'};continue;}
    const modules=entries.map(([key,value])=>({label:labels[key],status:statuses.has(value)?value:'UNKNOWN'}));
    const fresh=now-row.last_seen<=cadence[lane];
    cycles[lane]={label,at:row.last_seen,status:fresh?'OBSERVED':'STALE',modules};
    if (lane==='hourly' && fresh && raw.coverage){
      const {at,total,tested,failed}=raw.coverage;
      if ([at,total,tested,failed].every(valid)&&at<=now&&now-at<=cadence.hourly&&tested<=total&&failed<=total)
        cycles.hourly.coverage={at,total,tested,failed};
    }
    if(lane==='minute'&&fresh) {
      const projection=deploymentObservation(raw.development,now);
      if(projection)cycles.minute.development=developmentMessage(projection);
    }
    if (lane==='minute' && fresh && raw.tools?.observed===true) {
      const {counts,failures}=raw.tools;
      if(raw.tools.backlog===false){
        const evidence=workEvidence(raw.tools.work,row.last_seen);
        if(Object.keys(evidence).length)cycles.minute.workEvidence=evidence;
      }
      const checks={};
      for(const code of ['TOOL_WORK_LIST_FAILED','TOOL_WORK_OPEN_FAILED']){
        const check=raw.checks?.[code];
        if(valid(check?.at)&&now>=check.at&&now-check.at<180000&&
          ['READABLE','EMPTY','UNAVAILABLE'].includes(check.value))checks[code]=check.value;
      }
      if(Object.keys(checks).length)cycles.minute.checks=checks;
      if (counts && ['SUCCEEDED','FAILED','DENIED','UNKNOWN'].every(k=>valid(counts[k])&&counts[k]<=limit)) {
        cycles.minute.tools={succeeded:counts.SUCCEEDED,failed:counts.FAILED,denied:counts.DENIED,unknown:counts.UNKNOWN,
          ...(raw.tools.tracked===true?{tracked:true}:{}),
          backlog:raw.tools.backlog===true,partial:raw.tools.partial===true,
          affected:Array.isArray(failures)?failures.filter(x=>toolAreas.includes(x)).slice(0,12):[]};
      }
    }
  }
  return cycles;
}
async function readRepairs(db){
  const row=await db.prepare("SELECT COUNT(CASE WHEN status='OPEN' THEN 1 END) AS pending, "+
    "COUNT(CASE WHEN status='QUEUED' THEN 1 END) AS linked FROM mel_error_ledger "+
    "WHERE status IN ('OPEN','QUEUED')").first();
  return valid(row?.pending)&&valid(row.linked)?{pending:row.pending,linked:row.linked}:null;
}
export async function readCoreSupervision(db,now=Date.now(),workerSha) {
  if(!db?.prepare) return null;
  const [cycles,repairs,lesson]=await Promise.all([readCycles(db,now).catch(()=>null),readRepairs(db).catch(()=>null),readCoreLesson(db,now).catch(()=>null)]);
  if(!cycles) return null;
  const report={cycles,repairs};
  const minute=cycles.minute, tools=minute.tools;
  const lines=[];
  const compiled=typeof MEL_DEPLOYED_GIT_SHA!=='undefined'?MEL_DEPLOYED_GIT_SHA:'';
  const sample=await readCoreReaderCheck(db,now,workerSha||compiled).catch(()=>null);
  if(sample){report.code_sample=sample;lines.push(sample.text);}
  const followup=await readToolsInRepair(db,now,minute.checks,minute.workEvidence).catch(()=>null);
  if(followup)report.followup=followup;
  if(minute.status!=='OBSERVED') lines.push(minute.status==='STALE'?'Le dernier cycle de surveillance date de plus de trois minutes. État actuel inconnu.':'Je n’ai pas de relevé récent du cycle minute.');
  else lines.push('Dernier cycle observé à '+new Date(minute.at).toISOString().slice(11,16)+' UTC.');
  for (const cycle of Object.values(cycles)){
    if (cycle.status!=='OBSERVED') continue;
    const failed=cycle.modules.filter(m=>m.status==='FAILED').map(m=>m.label);
    if(failed.length) lines.push('Échec signalé par '+failed.join(', ')+'.');
  }
  if(tools) {
    lines.push('Dernier lot d’outils · '+tools.succeeded+' succès · '+tools.failed+(tools.failed===1?' échec':' échecs')+(tools.affected.length?' ('+tools.affected.join(', ')+')':'')+
      ' · '+tools.denied+' refus'+(tools.unknown?' · '+tools.unknown+' inconnus':'')+'.'+(tools.backlog?' Lecture à poursuivre au prochain cycle.':''));
  } else lines.push('Journal des outils non vérifié.');
  if(cycles.hourly.status==='OBSERVED' && cycles.hourly.coverage) {
    const a=cycles.hourly.coverage;
    lines.push('Dernier audit · '+a.tested+' outils testés récemment sur '+a.total+' · '+a.failed+' derniers tests en échec.');
  } else lines.push('Couverture des tests non vérifiée.');
  if(repairs) lines.push('Registre des corrections · '+repairs.pending+' à examiner · '+repairs.linked+' associées à une mission.');
  for(const note of (followup||[]).slice(0,4))lines.push('Suivi · '+note.title+' · '+note.text);
  if(minute.development){
    lines.push(minute.development.text);
    lines.push('Mon objectif permanent est de détecter les incidents, préparer une correction locale et en vérifier le résultat. Je distingue les travaux du dépôt des avancées mesurées par MAX2.');
  }
  if(lesson)lines.push(lesson.text);
  return {...report,lesson,lines};
}
