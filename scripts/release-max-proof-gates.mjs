export function validateReleaseMaxProofGates(source) {
  const deploy = source.split('\n  deploy:\n')[1]?.split('\n  post-release-health:\n')[0];
  const health = source.split('\n  post-release-health:\n')[1]?.split('\n  full-autonomy-certification:\n')[0];
  const callback = source.split('\n  resume-verified-repair:\n')[1]?.split('\n  owner-start-after-native-health:\n')[0];
  const native = source.split('\n  owner-start-after-native-health:\n')[1]?.split('\n  companion-auth-refresh-preflight:\n')[0];
  if (!deploy || !health || !callback || !native) throw new Error('RELEASE_MAX_PROOF_JOBS_MISSING');
  if (deploy.includes('gen2-42-owner-max') || deploy.includes('release_restore=true') ||
      deploy.includes('steps.restore_max.outputs'))
    throw new Error('RELEASE_EARLY_MAX_RESTORE_FORBIDDEN');
  const preflight = deploy.split('      - name: Checkout exact release pointer')[0];
  const marker = deploy.split('      - name: Confirm native owner grant version ${{ inputs.expected_owner_control_version }}\n')[1]?.split('\n      - name:')[0];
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
  if (!marker || !marker.includes("if: github.event_name == 'workflow_dispatch' && inputs.owner_start_after_verified_release && !inputs.full_certification") ||
      !marker.includes("String(control.owner_control_version)!==expected") ||
      !preflight.includes('if [ "${OWNER_START:-false}" = "true" ]; then') ||
      !preflight.includes('test "$GITHUB_ACTOR" = "$GITHUB_REPOSITORY_OWNER"') ||
      !preflight.includes('test "$EXPECTED_SHA" = "$GITHUB_SHA"') ||
      !native.includes('    needs: [deploy, post-release-health, full-autonomy-certification]') ||
      !native.includes("needs.deploy.result == 'success'") ||
      !native.includes("needs.post-release-health.result == 'success'") ||
      !native.includes("needs.full-autonomy-certification.result == 'skipped'") ||
      !native.includes("github.event_name == 'workflow_dispatch'") ||
      !native.includes('inputs.owner_start_after_verified_release && !inputs.full_certification') ||
      !native.includes("phase:'verified-owner-release-start'") ||
      !native.includes('actions: read') || !native.includes('id-token: write') || native.includes('actions: write'))
    throw new Error('RELEASE_NATIVE_OWNER_GATE_MISSING');
}
