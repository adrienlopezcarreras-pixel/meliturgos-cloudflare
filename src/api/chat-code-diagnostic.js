// Fixed read-only controls. No part of the chat is sent to GitHub.
import {classifyRepositoryIssue,repositoryIssueText} from '../diagnostics/core-reader-sample.js';
const path='src/evolution/semantic-intent.js';
const symbol='classifySemanticOwnerIntent';
const exact=/^[a-f0-9]{40}$/;
const normalized=s=>String(s||'').trim().normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();

export function codeDiagnosticIntent(text) {
  const value=normalized(text);
  if (!value || value.length>240 || /[\n\r/{};]|\b(?:ne|non|pas|sans|jamais|aucun|aucune|ni|interdit|fictif|explique|ecris|modifie|corrige|publie|relance|deploie|redemarre|ensuite|puis|si|exemple|simule|annule|stop)\b/.test(value))return null;
  const check=/\b(?:verifie|tester?|controle|diagnostic|diagnostique|degradee?s?|degraded|etat|fonctionne(?:nt)?|disponibles?)\b/.test(value);
  const target=/\b(?:code\.read|code\.search|github\.repository\.read|acces (?:au |a ton |a mon |a mon propre |a ton propre )code|lecture (?:du |de ton )code)\b/.test(value);
  if (!check || !target)return null;
  // Limit this shortcut to a single access check. A code request, cited
  // example, compound instruction or another tool keeps its normal routing.
  const rest=value.replace(/code\.read|code\.search|github\.repository\.read|github\.actions\.runs\.read/g,' ')
    .replace(/[\s,.'’?!():\x60*-]+/g,' ').trim().split(' ');
  const accepted=/^(?:a|as|au|aux|avec|actuellement|bien|capacites?|chez|ce|ces|comment|code|coder|connexion|controle|dans|de|degradee?s?|degraded|depots?|des|diagnostic|diagnostique|disponibles?|du|elle|elles|en|encore|est|et|etat|fonctionne(?:nt)?|github|il|ils|l|la|le|lecture|les|leur|leurs|maintenant|marquees?|marques?|max2?|mel|mes|mon|outils?|ou|partiel(?:les?|s)?|pourquoi|propre|qu|que|recherche|reel(?:lement)?|repository|sont|sur|t|ta|tes|teste?|ton|toujours|tu|un|une|verifie|workflows?|actions|acces)$/;
  if(!rest.every(word=>accepted.test(word)))return null;
  return {workflows:/\b(?:actions|workflows?)\b/.test(value)};
}

async function observe(bus,capability,input,context,deadline) {
  let timer;
  const remaining=deadline-Date.now();
  if (remaining<=0)return {error:'TIMEOUT'};
  try {
    const value=await Promise.race([
      bus.execute(capability,input,context),
      new Promise(resolve=>{timer=setTimeout(()=>resolve(null),remaining);}),
    ]);
    if(!value)return {error:'TIMEOUT'};
    if(value.ok===false)return {error:'UNAVAILABLE'};
    return {value};
  } catch (e) {
    // No provider text, arbitrary error strings, source, URLs or secrets.
    if(capability==='github.repository.read')return {error:'GITHUB_REPOSITORY_READ_FAILED',
      issue:classifyRepositoryIssue(e?.code==='CAPABILITY_UNAVAILABLE'?e.reason:e?.code)};
    return {error:['CAPABILITY_UNAVAILABLE','CODE_READ_FAILED','GITHUB_REPOSITORY_READ_FAILED',
      'GITHUB_ACTIONS_READ_FAILED','CAPABILITY_NOT_FOUND','CODE_READ_RANGE_EMPTY'].includes(e?.code)
        ?e.code:'UNAVAILABLE'};
  } finally {clearTimeout(timer);}
}

export async function diagnoseChatCodeAccess({bus,env,context,workflows=false,deadlineAt}) {
  const deadline=Math.min(Date.now()+8000,deadlineAt??Infinity);
  const calls=[['code.read',{path}],['code.search',{path,query:symbol}],['github.repository.read',{prefer_live:true}]];
  if(workflows)calls.push(['github.actions.runs.read',{limit:5}]);
  const results=await Promise.all(calls.map(([id,input])=>observe(bus,id,input,context,deadline)));
  const [file,search,repo,runs]=results.map(r=>r.value);
  const configured=String(env?.MEL_GITHUB_REPOSITORY||'adrienlopezcarreras-pixel/meliturgos-cloudflare');
  const compiled=typeof MEL_DEPLOYED_GIT_SHA!=='undefined'?MEL_DEPLOYED_GIT_SHA:'';
  const deployed=String(env?.MEL_DEPLOYED_GIT_SHA||compiled||'').trim().toLowerCase();
  const validSource=row=>row?.repository===configured && row.path===path;
  const lines=typeof file?.content==='string'?file.content.split(/\r?\n/):[];
  const line=lines.findIndex(s=>/^export\s+async\s+function\s+classifySemanticOwnerIntent\s*\(/.test(s.trim()))+1;
  const read=validSource(file)&&file.partial===false&&line>0&&file.start_line===1&&file.total_lines===lines.length&&file.end_line===lines.length;
  const hit=read&&validSource(search)&&search.query===symbol&&search.searched_files===1&&
    Array.isArray(search.matches)&&search.matches.some(m=>m.path===path&&m.line===line&&
      line>0&&m.excerpt===lines[line-1].trim().slice(0,500));
  const complete=hit&&search.search_complete===true&&search.tree_complete===true&&
    search.skipped_large_files===0&&search.failed_files===0&&search.limit_reached===false;
  const pinned=exact.test(deployed)&&file?.source_ref===deployed&&search?.source_ref===deployed;
  const metadata=repo?.repository===configured&&repo.full_name===configured&&Number.isSafeInteger(repo.id)&&repo.id>0;
  const live=metadata&&repo.transport==='direct-github-api'&&repo.snapshot_at==null&&!repo.direct_issue;
  const issue=live?null:repositoryIssueText(repo?.direct_issue)?repo.direct_issue:
    results[2].issue||classifyRepositoryIssue(results[2].error);
  const history=runs?.repository===configured&&Array.isArray(runs.runs)&&runs.count===runs.runs.length&&runs.count<=5;
  const verified=read&&complete&&pinned&&live;
  const state=[read,complete,metadata,history];
  const receipts=calls.map(([capability],i)=>({capability,status:state[i]?'SUCCEEDED':'FAILED',
    ...(state[i]?{}:{error:results[i].error||'CODE_DIAGNOSTIC_INCOMPLETE'})}));
  const text=[
    verified?'J’ai vérifié la lecture et la recherche sur la version déployée '+deployed.slice(0,12)+'.':
      'Je ne peux pas confirmer l’ensemble des accès au code pour cette version.',
    read?'code.read a lu '+path+' et trouvé '+symbol+' à la ligne '+line+'.':'code.read n’a pas confirmé le fichier de référence.',
    complete?'code.search retrouve la même ligne dans ce fichier.':hit?'code.search retrouve la ligne, mais la recherche est partielle.':'code.search n’a pas confirmé la même ligne.',
    live?'github.repository.read a renvoyé les métadonnées du dépôt en direct.':metadata?
      'Les métadonnées du dépôt proviennent d’un instantané. Le direct reste à vérifier.':'La lecture des métadonnées du dépôt reste à vérifier.',
    ...(!live?[repositoryIssueText(issue)]:[]),
    ...(!pinned?['La révision déployée et celles des deux lectures ne sont pas toutes confirmées.']:[]),
    ...(workflows?[history?'GitHub Actions a retourné '+runs.count+' exécution'+(runs.count===1?'':'s')+(runs.transport==='direct-github-api'?' en direct.':' depuis un instantané.')+
      ' Ce relevé ne prouve aucun déploiement.':'La lecture des exécutions GitHub Actions reste à vérifier.']:[]),
    ...(!verified?[!read||!complete?'Prochaine vérification proposée — relire la même ligne sur la révision exacte et contrôler les fichiers ignorés.':
      !pinned?'Prochaine vérification proposée — comparer la version du Worker avec celle lue par les deux outils.':
      'Prochaine vérification proposée — contrôler la disponibilité du dépôt en direct et la date du dernier instantané.']:[]),
    results.some(r=>r.error==='TIMEOUT')?'Au moins une lecture a dépassé le délai.':
      'DEGRADED peut être le statut initial du lecteur. Ce contrôle porte sur un seul fichier.',
  ].join('\n');
  return {text,receipts,summary:{verified,pinned,read,matching_line:Boolean(hit),search_complete:Boolean(complete),
    repository_live:live,...(!live?{repository_issue:issue,...(metadata?{repository_snapshot:true}:{})}:{}),
    scope:'single-file',...(workflows?{workflow_sample:Boolean(history)}:{})}};
}
