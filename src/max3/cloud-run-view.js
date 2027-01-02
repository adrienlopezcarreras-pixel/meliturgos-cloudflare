import {cloudBranches} from './cloud-runner.js';

const repo='adrienlopezcarreras-pixel/meliturgos-cloudflare';
const positive=n=>Number.isSafeInteger(n)&&n>0;
const time=v=>Number.isFinite(Date.parse(v))?Date.parse(v):null;
const jobs=['claim','test','finish','propose'];
function state(row){
  const value=row?.status==='completed'?row.conclusion:row?.status;
  return ['queued','pending','waiting','in_progress','success','failure','cancelled','skipped','timed_out','neutral','action_required'].includes(value)?value:'unknown';
}

// Read only the workflow attached to this release. Never send logs, raw
// step commands, action outputs or a GitHub-provided URL to the browser.
export async function cloudRunView(cloud,env,fetchImpl=fetch){
  const token=env.MEL_GITHUB_TOKEN;
  if(!token||!cloud?.available||!(/^[a-f0-9]{40}$/).test(cloud.sha))return null;
  const signal=AbortSignal.timeout(3500);
  async function get(path){
    const res=await fetchImpl('https://api.github.com/repos/'+repo+'/'+path,{
      redirect:'manual',signal,headers:{accept:'application/vnd.github+json',
        authorization:'Bearer '+token,'user-agent':'MEL-MAX3-activity'}});
    if(!res.ok)throw Error('READ_FAILED');
    return res.json();
  }
  const matches=r=>positive(r?.id)&&positive(r.run_attempt)&&r.head_sha===cloud.sha&&
    r.path==='.github/workflows/max3-cloud.yml'&&r.repository?.full_name===repo&&
    r.head_repository?.full_name===repo&&cloudBranches.includes(r.head_branch)&&
    (r.event==='workflow_dispatch'||(r.event==='schedule'&&r.head_branch==='main'));
  try{
    const receipt=cloud.receipts.find(r=>r.status==='RUNNING')||cloud.receipts[0];
    const run=receipt?await get('actions/runs/'+receipt.run_id):
      (await get('actions/workflows/max3-cloud.yml/runs?head_sha='+cloud.sha+'&per_page=10')).workflow_runs.find(matches);
    if(!matches(run)||(receipt&&run.id!==receipt.run_id))return null;
    const data=await get('actions/runs/'+run.id+'/attempts/'+run.run_attempt+'/jobs?per_page=100');
    if(!Array.isArray(data.jobs)||data.total_count!==data.jobs.length)return null;
    const steps=[];
    for(const name of jobs){
      const rows=data.jobs.filter(j=>j.name===name);
      if(!rows.length)continue;
      const [job]=rows;
      if(rows.length!==1||job.run_id!==run.id||job.head_sha!==cloud.sha||job.run_attempt!==run.run_attempt)return null;
      const current=job.steps?.find(s=>s.status==='in_progress'||s.conclusion==='failure');
      const detail=({'Run npm ci --ignore-scripts --no-audit --no-fund':'Installation des dépendances',
        'Run node scripts/max3-cloud.mjs run':'Préparation et exécution des tests',
        'Run node scripts/max3-cloud.mjs claim':'Réservation de la mission',
        'Run node scripts/max3-cloud.mjs finish':'Enregistrement du résultat',
        'Run node scripts/max3-cloud.mjs publish':'Publication de la proposition'})[current?.name];
      steps.push({name,state:state(job),start:time(job.started_at),end:time(job.completed_at),
        detail:typeof detail==='string'?detail:null});
    }
    const view={run_id:run.id,attempt:run.run_attempt,branch:run.head_branch,state:state(run),steps,at:time(run.updated_at)};
    if(receipt?.status==='PROPOSAL_TESTED'&&/^MEL-[A-Z0-9-]+$/.test(receipt.id)){
      const ref='fix/max3-'+receipt.id.toLowerCase()+'-'+cloud.sha;
      const pulls=await get('pulls?state=all&head='+encodeURIComponent(repo.split('/')[0]+':'+ref)+'&base=main').catch(()=>null);
      const pr=Array.isArray(pulls)&&pulls.find(p=>positive(p.number)&&p.head?.ref===ref&&
        p.head.repo?.full_name===repo&&p.base?.repo?.full_name===repo&&p.base.ref==='main');
      if(pr)view.pull={number:pr.number,state:time(pr.merged_at)?'merged':pr.state==='open'?'open':'closed'};
    }
    return view;
  }catch{return null;}
}
