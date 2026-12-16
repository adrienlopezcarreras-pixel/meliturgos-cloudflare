// Pure laboratory validator for the existing MEL cloud-bridge handoff.
// It never writes D1, creates a package, claims a job, dispatches Actions,
// invokes a provider, or grants production readiness.
const wait=code=>({kind:'WAIT',code});
const SHA=/^[a-f0-9]{40}$/i;
const REQUEST=/^[A-Za-z0-9_.:-]{1,180}$/;
const PATH=/^(?!\/)(?!.*\\)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_.@/-]{1,240}$/;
const plain=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
function filesValid(rows){
 return Array.isArray(rows)&&rows.length>=1&&rows.length<=10
  &&rows.every(x=>plain(x)&&typeof x.path==='string'&&PATH.test(x.path)
   &&typeof x.content==='string'&&x.content.length<=200000);
}
function testsValid(rows){
 return Array.isArray(rows)&&rows.length>=1&&rows.length<=4
  &&rows.every(x=>plain(x)&&typeof x.name==='string'&&x.name.trim().length>0&&x.name.length<=200
   &&typeof x.command==='string'&&x.command.trim().length>0&&x.command.length<=100);
}
export function readMax2BridgeHandoffContractLab(job){
 if(!plain(job)||job.requested_by!=='mel-autonomy'||typeof job.id!=='string'||!REQUEST.test(job.id)
  ||!['TEACHER_APPROVED','READY_FOR_REVIEW'].includes(String(job.status||'').toUpperCase()))return wait('MAX2_HANDOFF_JOB_INVALID');
 const result=plain(job.result_json)?job.result_json:{};
 const teacher=result.teacher_bridge;
 const impl=result.implementation_proposal;
 const bridge=result.bridge_preparation;
 const requestId=teacher?.request?.request_id;
 if(teacher?.status!=='ANSWERED'||teacher?.review?.verdict!=='APPROVE_PLAN'
  ||teacher?.review?.development_allowed!==true||teacher?.review?.request_id!==requestId
  ||typeof teacher?.request?.candidate?.branch!=='string'||!teacher.request.candidate.branch.startsWith('candidate/')
  ||!REQUEST.test(String(requestId||'')))return wait('MAX2_HANDOFF_TEACHER_APPROVAL_INVALID');
 if(impl?.status!=='READY'||impl?.schema!=='mel.approved-implementation-proposal'||impl?.version!==2
  ||impl.teacher_request_id!==requestId||!SHA.test(String(impl.candidate_sha||''))
  ||typeof impl.candidate_branch!=='string'||!impl.candidate_branch.startsWith('candidate/')
  ||impl.candidate_branch!==teacher.request.candidate.branch
  ||impl.production_touched!==false||impl.candidate_write_performed!==false
  ||!Array.isArray(impl.inspected_files)||!impl.inspected_files.length||impl.inspected_files.length>30
  ||!impl.inspected_files.every(x=>plain(x)&&typeof x.path==='string'&&PATH.test(x.path)))return wait('MAX2_HANDOFF_IMPLEMENTATION_INVALID');
 if(bridge?.status!=='READY'||bridge?.schema!=='mel.dev-bridge-package'||bridge?.version!==1
  ||bridge.teacher_request_id!==requestId||bridge.candidate_sha!==impl.candidate_sha
  ||bridge.candidate_branch!==impl.candidate_branch||!SHA.test(String(bridge.candidate_sha||''))
  ||bridge.production_deploy_allowed!==false||bridge.human_release_approval_required!==true
  ||!Array.isArray(bridge.source_files)||!bridge.source_files.length||bridge.source_files.length>30
  ||!bridge.source_files.every(p=>typeof p==='string'&&PATH.test(p))
  ||!Array.isArray(bridge.files)||bridge.files.length<1||bridge.files.length>10
  ||!bridge.files.every(p=>typeof p==='string'&&PATH.test(p)))return wait('MAX2_HANDOFF_BRIDGE_PACKAGE_INVALID');
 if(!filesValid(job.files_json)||!testsValid(job.tests_json))return wait('MAX2_HANDOFF_PAYLOAD_INVALID');
 const payloadPaths=job.files_json.map(x=>x.path),sourcePaths=impl.inspected_files.map(x=>x.path);
 const testNames=job.tests_json.map(x=>x.name);
 if(new Set(payloadPaths).size!==payloadPaths.length||new Set(bridge.files).size!==bridge.files.length||payloadPaths.length!==bridge.files.length
  ||bridge.files.some(p=>!payloadPaths.includes(p)))return wait('MAX2_HANDOFF_FILE_LIST_MISMATCH');
 if(new Set(sourcePaths).size!==sourcePaths.length||new Set(bridge.source_files).size!==bridge.source_files.length||sourcePaths.length!==bridge.source_files.length
  ||bridge.source_files.some(p=>!sourcePaths.includes(p)))return wait('MAX2_HANDOFF_SOURCE_LIST_MISMATCH');
 if(!Array.isArray(bridge.tests)||new Set(bridge.tests).size!==bridge.tests.length
  ||new Set(testNames).size!==testNames.length||testNames.length!==bridge.tests.length
  ||bridge.tests.some(name=>!testNames.includes(name)))return wait('MAX2_HANDOFF_TEST_LIST_INVALID');
 if(result.max2_synthetic_only===true||bridge.synthetic_only===true||impl.synthetic_only===true)return wait('MAX2_SYNTHETIC_PACKAGE_CANNOT_BE_PUBLISHED');
 return {kind:'HANDOFF_CONTRACT_VALIDATED',labOnly:true,productionReadiness:false,
  jobId:job.id,teacherRequestId:requestId,candidateBranch:impl.candidate_branch,candidateSha:impl.candidate_sha,
  fileCount:job.files_json.length,testCount:job.tests_json.length,
  productionDeployAllowed:false,humanReleaseApprovalRequired:true};
}
