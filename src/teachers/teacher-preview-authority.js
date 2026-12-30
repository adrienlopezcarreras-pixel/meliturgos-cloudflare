// Qualification-only read adapter. No public admission, grant mutation,
// automatic resume, generation, release or fallback to production authority.
const SHA = /^[a-f0-9]{40}$/;
const HEX = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BRANCH = /^candidate\/teacher-preview-[A-Za-z0-9._/-]{1,140}$/;
const MAX_AGE = 15 * 60_000;
const FIELDS = ['MEL_TEACHER_AUTHORITY_ENABLED','MEL_TEACHER_AUTHORITY_DB',
  'MEL_TEACHER_AUTHORITY_REPOSITORY','MEL_TEACHER_AUTHORITY_BRANCH','MEL_TEACHER_AUTHORITY_TARGET_SHA','MEL_TEACHER_AUTHORITY_GLOBAL_STOP'];
const SELECT = 'SELECT seq,state,repository,branch,target_sha,request_id,request_sha256,admitted_at,expires_at,owner_control_version,owner_control_revision FROM teacher_preview_authority_event ORDER BY seq DESC LIMIT 1';

export function createTeacherPreviewAuthority({env={},now=Date.now}={}) {
  const active = async () => {
    try {
      const config = FIELDS.map(key=>env[key]);
      const [enabled,db,repository,branch,target,globalStop]=config;
      if(enabled!=='true'||typeof db?.withSession!=='function'||!REPO.test(repository||'')||
        typeof globalStop?.readTeacherStop!=='function'||!BRANCH.test(branch||'')||branch.includes('..')||branch.includes('//')||!SHA.test(target||''))return null;
      // No owner-control service, unavailable state or STOP means denial.
      // No direct production DB binding and no fallback to Preview STOP alone.
      const owner=await globalStop.readTeacherStop();
      if(owner?.schema!=='mel.teacher.global-stop/v1'||owner.allowed!==true||
        !Number.isSafeInteger(owner.owner_control_version)||owner.owner_control_version<=0||!HEX.test(owner.revision||''))return null;
      // Each admission check starts on the primary; replica reads, cached
      // decisions and fallback to a previous ACTIVE event are forbidden.
      const session=db.withSession('first-primary');
      if(typeof session?.prepare!=='function')return null;
      const row=await session.prepare(SELECT).first();
      if(!FIELDS.every((k,i)=>env[k]===config[i]))return null;
      const t=now();
      if(!Number.isSafeInteger(t)||!row||row.state!=='ACTIVE'||!Number.isSafeInteger(row.seq)||row.seq<=0||
        row.repository!==repository||row.branch!==branch||row.target_sha!==target||
        row.owner_control_version!==owner.owner_control_version||row.owner_control_revision!==owner.revision||
        !ID.test(row.request_id||'')||!HEX.test(row.request_sha256||'')||
        !Number.isSafeInteger(row.admitted_at)||!Number.isSafeInteger(row.expires_at)||row.admitted_at<=0||
        t<row.admitted_at||t>=row.expires_at||row.expires_at-row.admitted_at>MAX_AGE)return null;
      // A canonical or Preview STOP/rearm can commit while the first
      // cross-store read is suspended. Revalidate both on fresh primary
      // reads before returning; never accept a newer grant in this check.
      const [currentOwner,currentRow]=await Promise.all([
        globalStop.readTeacherStop(),
        db.withSession('first-primary').prepare(SELECT).first()
      ]);
      if(!FIELDS.every((k,i)=>env[k]===config[i])||
        currentOwner?.schema!==owner.schema||currentOwner.allowed!==true||
        currentOwner.owner_control_version!==owner.owner_control_version||
        currentOwner.revision!==owner.revision||!currentRow||
        !Object.keys(row).every(k=>currentRow[k]===row[k]))return null;
      const finished=now();
      if(!Number.isSafeInteger(finished)||finished<row.admitted_at||finished>=row.expires_at)return null;
      return row;
    } catch { return null; }
  };
  return Object.freeze({
    async getTeacherEpoch(){const row=await active();return row ? 'teacher_preview_'+row.seq : null;},
    async authorizeTeacherPrivate({phase,identity=null}={}) {
      if(!['dispatch','complete'].includes(phase))return false;
      const row=await active();if(!row)return false;
      // Pre-body private service admission is not a request approval.
      // Relay independently calls this method again with its parsed identity.
      if(identity===null)return true;
      if(!identity||typeof identity!=='object'||Array.isArray(identity))return false;
      return identity.request_id===row.request_id&&identity.request_sha256===row.request_sha256&&
        identity.target_sha===row.target_sha&&(!Object.hasOwn(identity,'repository')||identity.repository===row.repository)&&
        (!Object.hasOwn(identity,'branch')||identity.branch===row.branch);
    }
  });
}
