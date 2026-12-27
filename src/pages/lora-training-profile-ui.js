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
    const receipt=snapshot.candidate_receipt;
    let message='MiMo local · entraînement non qualifié. GPU, corpus, adaptateur et benchmark doivent être vérifiés. Aucun lancement Kaggle historique ni activation.';
    if (profile.qualification_status === 'UNPROVEN' &&
        receipt?.status === 'MIMO_RECEIPT_BYTES_MATCH_UNATTESTED' &&
        typeof receipt.receipt_sha256 === 'string' && receipt.receipt_sha256.length === 71 && /^sha256:[0-9a-f]{64}$/.test(receipt.receipt_sha256) &&
        receipt.registry_admitted === false && receipt.activated === false &&
        receipt.physical_training_verified === false && receipt.benchmark_verified === false &&
        receipt.independent_review_verified === false && receipt.merged_runtime_benchmark_verified === false &&
        receipt.ollama_compatibility_verified === false && receipt.gpu_qualified === false &&
        receipt.semantic_separation_verified === false && receipt.activation_qualified === false &&
        receipt.reviewer_independence_attested === false) {
      message+=' Dossier candidat reçu : octets conformes à l’empreinte épinglée, mais non attesté et non admis.';
      if (receipt.gguf_pair_reconciled===true && receipt.gguf_review_counts?.cases===48) {
        message+=' Deux séries de 48 paires NF4 et GGUF réconciliées, sans qualification indépendante.';
      } else {
        message+=' Réconciliation GGUF comparative non confirmée.';
      }
    } else if (receipt?.status && receipt.status !== 'MIMO_RECEIPT_NOT_PINNED') {
      message+=' Dossier candidat indisponible ou non vérifié.';
    }
    return { legacy: false, message };
  }
  if (profile?.status === 'LORA_TRAINING_PROFILE_UNSUPPORTED' && profile.legacy_actions_allowed === false) {
    return { legacy: false, message: 'Profil non pris en charge. Aucun entraînement autorisé par cette interface.' };
  }
  return { legacy: false, message: 'Profil d’entraînement non vérifié. Les commandes historiques restent indisponibles.' };
}

export const LORA_TRAINING_PROFILE_UI_SOURCE = loraProfileView.toString();
