function requireStageEvidence(stage, value, predicate, code) {
  if (!predicate(value)) {
    throw Object.assign(new Error(code), { code, stage, status: 409 });
  }
  return value;
}

const completeInspection = value => value?.status === 'COMPLETE' &&
  Array.isArray(value.evidence) && value.evidence.length > 0;
const nonempty = value => typeof value === 'string' && value.trim().length > 0;

export function assertModuleLabInspection(inspection) {
  requireStageEvidence('inspect', inspection, completeInspection, 'MODULE_LAB_INSPECTION_INCOMPLETE');
}

/**
 * Pure consistency check for already-delivered artifacts. No stage is
 * executed, no candidate is created, and no authority is conferred. The
 * registry uses this to validate historical detailed reports before recording
 * candidate-only metadata; activation still requires independent release proof.
 */
export function assertModuleLabArtifacts(evidence, { moduleId, candidateRef } = {}) {
  assertModuleLabInspection(evidence?.inspection);
  requireStageEvidence('spec', evidence?.specification,
    v => v?.status === 'COMPLETE' && nonempty(v.module_id) && v.module_id === moduleId &&
      Array.isArray(v.acceptance_criteria) && v.acceptance_criteria.length > 0,
    'MODULE_LAB_SPEC_INCOMPLETE');
  requireStageEvidence('generate', evidence?.generated,
    v => v?.status === 'GENERATED' && nonempty(v.candidate_ref) && v.candidate_ref === candidateRef,
    'MODULE_LAB_GENERATION_INCOMPLETE');
  requireStageEvidence('validate', evidence?.validation, v => v?.status === 'PASS', 'MODULE_LAB_VALIDATION_FAILED');
  requireStageEvidence('test', evidence?.test,
    v => v?.status === 'PASS' && Number.isSafeInteger(v.tests_run) && v.tests_run > 0 && v.tests_failed === 0,
    'MODULE_LAB_TESTS_FAILED');
  requireStageEvidence('sandbox', evidence?.sandbox, v => v?.status === 'PASS', 'MODULE_LAB_SANDBOX_FAILED');
  requireStageEvidence('securityReview', evidence?.security,
    v => v?.status === 'PASS' && v.blocking_findings === false, 'MODULE_LAB_SECURITY_REVIEW_FAILED');
}
