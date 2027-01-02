import {cloudPlan} from './cloud-plan.js';
import {flattenRoadmap} from '../roadmap/master-roadmap.js';

export const claimTTL = 30 * 60 * 1000;
export const nextCloudTask = `SELECT t.value AS id FROM json_each(?) t
  LEFT JOIN dev_bridge_state s ON s.bridge_id=? || t.value
  WHERE s.bridge_id IS NULL OR s.status='CLOUD_DEFERRED' OR
    (s.status='CLOUD_RUNNING' AND s.last_seen<=? AND json_extract(s.metadata_json,'$.attempt')<3)
  ORDER BY CASE WHEN s.status='CLOUD_DEFERRED' THEN s.last_seen ELSE 0 END,t.key LIMIT 1`;

export function projectQueue(receipts, decisions, now) {
  const rows=flattenRoadmap(), titles=new Map(rows.map(r=>[r.id,r]));
  const plan=cloudPlan(rows);
  const known=new Map([...receipts,...decisions].map(r=>[r.id,r]));
  const waiting=[],active=[],issues=[];
  const onPlan=new Set(plan.map(t=>t.id));
  const others=rows.filter(r=>!onPlan.has(r.id)).map(({id,title,status})=>({id,title,status:({DONE_VERIFIED:'Validée dans la roadmap',IN_PROGRESS:'En cours dans la roadmap',PLANNED:'Planifiée'})[status]||status}));
  for(const task of plan){
    const row=known.get(task.id);
    const item={id:task.id,title:titles.get(task.id).title,priority:task.priority,
      blocked:task.blockedBy,can_edit:task.canEdit,tests:task.tests.length,at:row?.at||0,run_id:row?.run_id||0};
    if(row?.status==='FAILED'||row?.status==='CLAIM_STALE')issues.push({...item,status:row.status,attempt:row.attempt});
    if(row)Object.assign(row,{title:item.title,tests:task.tests});
    if(row?.status==='RUNNING')active.push({...item,goal:titles.get(task.id).next,paths:task.tests});
    else if(!row||row.status==='DEFERRED'||(row.status==='CLAIM_STALE'&&row.at<=now-claimTTL&&row.attempt<3))
      waiting.push({...item,deferred:row?.status==='DEFERRED'});
  }
  waiting.sort((a,b)=>(a.deferred?a.at:0)-(b.deferred?b.at:0));
  if(waiting.length)waiting[0].goal=titles.get(waiting[0].id).next;
  return {total:plan.length,roadmap:rows.length,others,issues,active:active[0]||null,waiting,decisions};
}

// The UI can only act on the displayed run or, while idle, the exact queue head.
// A changed claim, owner decision, deployment or queue position invalidates the click.
export async function changeCloudQueue(db, report, body, remove, snapshot, now=Date.now()){
  const queue=report?.queue, target=queue?.active||queue?.waiting[0];
  if(!report?.available||!report.launch_authorized||!target||body?.sha!==report.sha||
    body.id!==target.id||body.at!==target.at||body.run_id!==target.run_id||
    (!remove&&!queue.waiting.some(t=>t.id!==target.id)))return null;
  const [key,seen,status,,raw]=snapshot;
  const prefix='max3-cloud:'+report.sha+':';
  const action=remove?'REMOVED':'DEFERRED';
  const active=!!queue.active;
  const guard=active ? `EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status='CLOUD_RUNNING'
    AND last_seen=? AND last_seen>? AND json_extract(metadata_json,'$.run')=?)`
    : `NOT EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id GLOB 'max3-cloud:*'
      AND status='CLOUD_RUNNING' AND last_seen>?) AND ?=(${nextCloudTask})
      AND COALESCE((SELECT last_seen FROM dev_bridge_state WHERE bridge_id=?),0)=?`;
  const args=active?[prefix+target.id,target.at,now-claimTTL,target.run_id]:
    [now-claimTTL,target.id,JSON.stringify(cloudPlan().map(t=>t.id)),prefix,now-claimTTL,prefix+target.id,target.at];
  const result=await db.prepare(`INSERT INTO dev_bridge_state(bridge_id,status,last_seen,metadata_json)
    SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND last_seen=? AND status=? AND metadata_json=?)
    AND NOT EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id='mel-global-maintenance-fence' AND upper(status)='PAUSED')
    AND ${guard}
    ON CONFLICT(bridge_id) DO UPDATE SET status=excluded.status,last_seen=excluded.last_seen
    RETURNING bridge_id`).bind(prefix+target.id,'CLOUD_'+action,now,'{}',key,seen,status,raw,...args).first();
  return result?{ok:true,id:target.id,sha:report.sha,action}:null;
}
