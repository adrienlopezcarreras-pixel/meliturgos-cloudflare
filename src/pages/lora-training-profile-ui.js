// A selected profile is an observation, never permission to start training.
// This helper also runs in browser output, with no dependency on server env.
export function loraProfileView(snapshot) {
  const profile = snapshot?.ok === true ? snapshot.training_profile : null;
  if (profile?.model_profile === 'legacy-kaggle' &&
      profile.status === 'LEGACY_TRAINING_PROFILE_SELECTED' &&
      profile.legacy_actions_allowed === true) {
    return { legacy: true, message: 'Profil historique sélectionné. Les gardes du serveur restent applicables.' };
  }
  if (profile?.model_profile === 'mimo' && profile.status === 'MIMO_LOCAL_TRAINING_REQUIRED' &&
      profile.runtime_model === 'mimo-v2.6:9b-q4_K_M' && profile.legacy_actions_allowed === false) {
    return { legacy: false, message: 'MiMo local · entraînement non qualifié. GPU, corpus, adaptateur et benchmark doivent être vérifiés. Aucun lancement Kaggle historique ni activation.' };
  }
  if (profile?.status === 'LORA_TRAINING_PROFILE_UNSUPPORTED' && profile.legacy_actions_allowed === false) {
    return { legacy: false, message: 'Profil non pris en charge. Aucun entraînement autorisé par cette interface.' };
  }
  return { legacy: false, message: 'Profil d’entraînement non vérifié. Les commandes historiques restent indisponibles.' };
}

export const LORA_TRAINING_PROFILE_UI_SOURCE = loraProfileView.toString();
