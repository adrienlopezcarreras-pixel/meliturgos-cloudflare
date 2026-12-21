// PowerShell Process-Command starts with @() and appends only completed
// steps. The result endpoint stores JSON.stringify(result ?? null) verbatim.
// Accept only this canonical empty envelope and the legacy empty forms.
// Parsing arbitrary JSON here would also accept duplicate keys or extra data.
export const teacherCpuGuard = 'SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED';

export function hasEmptyTeacherOutput(row) {
  return row?.result_json === null || row?.result_json === 'null' || row?.result_json === '{"outputs":[]}';
}

export function isEmptyTeacherCpuAbort(row) {
  return row?.status === 'FAILED' && row.error_code === teacherCpuGuard &&
    Number.isSafeInteger(row.created_at) && row.created_at > 0 &&
    Number.isSafeInteger(row.claimed_at) && row.claimed_at >= row.created_at &&
    Number.isSafeInteger(row.finished_at) && row.finished_at >= row.claimed_at &&
    hasEmptyTeacherOutput(row);
}
