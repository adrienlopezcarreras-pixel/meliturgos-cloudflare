import {missionChange, changeDigest} from './cloud-catalog-change.mjs';
const repo='adrienlopezcarreras-pixel/meliturgos-cloudflare';
export async function publishProposal({task,env,read,verify,api,graphql}) {
  const sha=env.GITHUB_SHA, run=env.GITHUB_RUN_ID;
  if(env.GITHUB_REPOSITORY!==repo || env.GITHUB_REF!=='refs/heads/main' ||
    !['workflow_dispatch','schedule'].includes(env.GITHUB_EVENT_NAME) ||
    !/^[a-f0-9]{40}$/.test(sha) || !/^[1-9]\d*$/.test(run) ||
    env.OUTCOME!=='PROPOSAL_TESTED' || task?.id!==env.TASK) throw Error('PUBLICATION_REFUSED');
  const change=missionChange(task,read),files=change?.files;
  if(!files || changeDigest(files)!==env.CHANGE_DIGEST) throw Error('TESTED_CONTENT_MISMATCH');
  const ref='fix/max3-'+task.id.toLowerCase()+'-'+sha;
  async function guard(){
    const main=await api('/git/ref/heads/main');
    if(main.object?.sha!==sha) throw Error('BASE_MOVED');
    await verify();
  }
  await guard();
  const existing=await api('/pulls?state=all&head='+encodeURIComponent(repo.split('/')[0]+':'+ref)+'&base=main');
  if(!Array.isArray(existing)) throw Error('PR_LOOKUP_FAILED');
  if(existing.length) return {status:'ALREADY_PROPOSED',number:existing[0].number};
  const base=await api('/git/commits/'+sha);
  if(base.sha!==sha || !/^[a-f0-9]{40}$/.test(base.tree?.sha)) throw Error('INVALID_BASE');
  const tree=await api('/git/trees',{base_tree:base.tree.sha,
    tree:files.map(({path,content})=>({path,mode:'100644',type:'blob',content}))});
  if(!/^[a-f0-9]{40}$/.test(tree.sha) || tree.sha===base.tree.sha) throw Error('INVALID_TREE');
  const title='MAX3 · '+task.id+' · '+change.title;
  const refs=await api('/git/matching-refs/heads/'+ref);
  if(!Array.isArray(refs)) throw Error('REF_LOOKUP_FAILED');
  const branch=refs.find(r=>r.ref==='refs/heads/'+ref);
  let head;
  if(branch){
    const commit=await api('/git/commits/'+branch.object.sha);
    head=branch.object.sha;
    if(commit.tree?.sha!==tree.sha || commit.parents?.length!==1 || commit.parents[0].sha!==sha)
      throw Error('BRANCH_DIVERGED');
  }else{
    const commit=await api('/git/commits',{tree:tree.sha,parents:[sha],message:title+'\n\nMAX3 run '+run});
    head=commit.sha;
    await guard();
    await api('/git/refs',{ref:'refs/heads/'+ref,sha:commit.sha});
  }
  await guard();
  if(!/^[a-f0-9]{40}$/.test(head)||(await api('/git/ref/heads/'+ref)).object?.sha!==head)throw Error('HEAD_MOVED');
  const pr=await api('/pulls',{base:'main',head:ref,title,
    body:'Proposition testée sur '+sha+' par https://github.com/'+repo+'/actions/runs/'+run+
      '\n\nEmpreinte des fichiers testés : '+env.CHANGE_DIGEST+'\n\nTests : '+task.tests.join(', ')+
      '\n\nLa fusion et la livraison exigent leurs propres contrôles.'});
  if(pr.head?.sha!==head || pr.base?.sha!==sha || !Number.isSafeInteger(pr.number)||pr.number<1)throw Error('PR_UNCONFIRMED');
  if(!graphql)return {status:'PULL_REQUEST',number:pr.number};
  // Request GitHub's protected merge only. No fallback to a direct merge or deploy.
  if(!pr.node_id)throw Error('PR_NODE_MISSING');
  const state=await graphql(`query($id:ID!){node(id:$id){... on PullRequest{
    headRefOid baseRefOid baseRefName isDraft state
    baseRef{branchProtectionRule{requiresStatusChecks requiredStatusCheckContexts}}
  }}}`,{id:pr.node_id});
  const current=state?.data?.node;
  if(state?.errors || current?.headRefOid!==head || current.baseRefOid!==sha ||
     current.baseRefName!=='main'||current.state!=='OPEN'||current.isDraft!==false)
    throw Error('PR_STATE_UNCONFIRMED');
  const rule=current.baseRef?.branchProtectionRule;
  if(!rule?.requiresStatusChecks || !rule.requiredStatusCheckContexts?.length)
    return {status:'PR_WAITING_REQUIRED_CHECKS_CONFIGURATION',number:pr.number};
  await guard();
  const result=await graphql(`mutation($input:EnablePullRequestAutoMergeInput!){
    enablePullRequestAutoMerge(input:$input){pullRequest{number headRefOid autoMergeRequest{enabledAt}}}
  }`,{input:{pullRequestId:pr.node_id,expectedHeadOid:head,mergeMethod:'MERGE'}});
  const queued=result?.data?.enablePullRequestAutoMerge?.pullRequest;
  if(result?.errors||queued?.number!==pr.number||queued.headRefOid!==head||!queued.autoMergeRequest?.enabledAt)
    throw Error('AUTO_MERGE_UNCONFIRMED');
  return {status:'AUTO_MERGE_PENDING',number:pr.number};
}
