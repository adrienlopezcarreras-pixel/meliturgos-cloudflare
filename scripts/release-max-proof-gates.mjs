export function validateReleaseMaxProofGates(source) {
  const deploy = source.split('\n  deploy:\n')[1]?.split('\n  post-release-health:\n')[0];
  const health = source.split('\n  post-release-health:\n')[1]?.split('\n  full-autonomy-certification:\n')[0];
  const callback = source.split('\n  resume-verified-repair:\n')[1]?.split('\n  companion-auth-refresh-preflight:\n')[0];
  if (!deploy || !health || !callback) throw new Error('RELEASE_MAX_PROOF_JOBS_MISSING');
  if (deploy.includes('gen2-42-owner-max') || deploy.includes('release_restore=true') ||
      deploy.includes('steps.restore_max.outputs'))
    throw new Error('RELEASE_EARLY_MAX_RESTORE_FORBIDDEN');
  const preflight = deploy.split('      - name: Checkout exact release pointer')[0];
  if (!deploy.includes("if(control.paused!==true || control.max_autonomy!==false)\n            throw new Error('POSTDEPLOY_MAX_PAUSE_NOT_VERIFIED');") ||
      !preflight.includes('if [ "$OWNER_MAX_AUTORELEASE" = "true" ]; then') ||
      !preflight.includes('owner_max_autorelease cannot prove post-release health'))
    throw new Error('RELEASE_MAX_PAUSE_GATE_MISSING');
  if (!health.includes('    needs: deploy') ||
      !callback.includes('    needs: [deploy, post-release-health, full-autonomy-certification]') ||
      !callback.includes("    if: needs.full-autonomy-certification.result == 'success'") ||
      !callback.includes("const body={phase:'verified-repair-complete'}") ||
      !callback.includes('body.expected_owner_control_version=version'))
    throw new Error('RELEASE_MAX_POST_HEALTH_GATE_MISSING');
}
