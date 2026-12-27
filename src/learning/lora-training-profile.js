// The configured training profile controls legacy training actions, not the
// availability or activation of any model. Keep historical receipts readable.
export function legacyLoraTrainingProfileRefusal(env = {}) {
  const profile = String(env?.MEL_LORA_TRAINING_PROFILE ?? 'legacy-kaggle');
  if (profile === 'mimo') {
    return { status: 'MIMO_LOCAL_TRAINING_REQUIRED', dispatched: false,
      model_profile: 'mimo', runtime_model: 'mimo-v2.6:9b-q4_K_M',
      reason: 'LOCAL_TRAINER_REQUIRES_QUALIFICATION', zero_cost_only: true };
  }
  if (profile !== 'legacy-kaggle') {
    return { status: 'LORA_TRAINING_PROFILE_UNSUPPORTED', dispatched: false };
  }
  return null;
}

export function assertLegacyLoraTrainingProfile(env = {}) {
  const refusal = legacyLoraTrainingProfileRefusal(env);
  if (refusal) throw Object.assign(new Error(refusal.status), { code: refusal.status });
}

// A profile selection alone is not proof of GPU readiness, benchmark results,
// an adapter or its activation. Do not copy legacy checkpoint metrics to MiMo.
export function loraTrainingProfileStatus(env = {}) {
  const refusal = legacyLoraTrainingProfileRefusal(env);
  if (!refusal) return {
    model_profile: 'legacy-kaggle', status: 'LEGACY_TRAINING_PROFILE_SELECTED',
    legacy_actions_allowed: true,
  };
  return { ...refusal, model_profile: refusal.model_profile ?? 'unsupported',
    legacy_actions_allowed: false, qualification_status: 'UNPROVEN' };
}
