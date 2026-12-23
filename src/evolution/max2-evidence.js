const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const wait = code => ({kind:'WAIT',code,releaseAuthorized:false,completionAuthorized:false});

export function requireMax2ActualDiff({baseSha,candidateSha,files=[],patch,ciSha}={}) {
  if (!sha(baseSha) || !sha(candidateSha) || baseSha===candidateSha ||
      !Array.isArray(files) || !files.length || files.length>8 ||
      typeof patch!=='string' || !patch.trim() ||
      (ciSha!==undefined && ciSha!==candidateSha))
    return wait('MAX2_IMPLEMENTATION_DIFF_UNVERIFIED');
  if (files.some(file=>typeof file?.path!=='string'||typeof file?.content!=='string'))
    return wait('MAX2_IMPLEMENTATION_DIFF_UNVERIFIED');
  return {kind:'MAX2_ACTUAL_DIFF_VERIFIED',baseSha,candidateSha,
    patchDigest:digest(patch)?patch:null,releaseAuthorized:false,completionAuthorized:false};
}

export function correlateMax2MissionEvidence({missionDigest,planDigest,batchDigest,commitSha,testSha,receiptDigests=[]}={}) {
  if (![missionDigest,planDigest,batchDigest].every(digest) || !sha(commitSha) ||
      (testSha!==undefined&&!sha(testSha)) ||
      !Array.isArray(receiptDigests)||!receiptDigests.length||
      receiptDigests.some(value=>!digest(value)))
    return wait('MAX2_MISSION_EVIDENCE_CORRELATION_INVALID');
  if (testSha!==undefined && testSha!==commitSha)
    return wait('MAX2_STALE_CI_EVIDENCE');
  return {kind:'MAX2_MISSION_EVIDENCE_CORRELATED',missionDigest,planDigest,batchDigest,
    commitSha,receiptDigests:[...receiptDigests],releaseAuthorized:false};
}

export function classifyMax2Completion({kind,actualDiffVerified,candidateSha,objectiveVerified,verifyExisting=false}={}) {
  if (!sha(candidateSha)) return wait('MAX2_COMPLETION_CANDIDATE_SHA_REQUIRED');
  if (verifyExisting===true && objectiveVerified!==true)
    return wait('MAX2_VERIFY_EXISTING_NO_FUNCTIONAL_PROOF');
  if (kind==='VERIFY_EXISTING') {
    return objectiveVerified===true
      ? {kind:'MAX2_VERIFY_EXISTING_EVIDENCE_VALID',releaseAuthorized:false}
      : wait('MAX2_VERIFY_EXISTING_NO_FUNCTIONAL_PROOF');
  }
  if (actualDiffVerified!==true||objectiveVerified!==true)
    return wait('MAX2_NOOP_OR_UNPROVEN_COMPLETION');
  return {kind:'MAX2_COMPLETION_EVIDENCE_VALID',candidateSha,
    releaseAuthorized:false,completionAuthorized:false};
}
