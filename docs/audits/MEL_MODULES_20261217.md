# MEL · Contrats, composants et matrices historiques

[Synthèse et scénarios](MEL_INVENTAIRE_20261217.md) · [Roadmap](MEL_EXIGENCES_20261217.md) · [Registre](MEL_CAPACITES_20261217.md) · [Modules et contrats](MEL_MODULES_20261217.md)

Sources et tests sur `cc05a5d7e4fa8bf39927da699a213adce3abcf0e`. Mesure en production sur `3df439f02d8b8baa26f491766a8a8b3b3a20598b` après retour arrière. Les identifiants de la roadmap sont communs aux deux révisions.

## Contrats de livraison

Les 40 contrats de [la source canonique](../../src/roadmap/roadmap-code-contracts.js) citent des fichiers existants. Tous les chemins de test déclarés apparaissent dans la suite locale réussie. Parmi les 23 symboles ciblés, jfetch est présent dans full-interface-v2.js, hors des chemins désignés par MEL-UI-AUDIT-06. Le comptage est textuel. La réussite du fichier de test ne prouve ni chaque assertion métier ni une recette de bout en bout.

| Exigence | Sources | Tests passés |
| --- | --- | --- |
| MEL-LIFE-01 | [life-contingency.js](../../src/continuity/life-contingency.js) | [life-contingency.test.mjs](../../tests/life-contingency.test.mjs) |
| MEL-AUDIT-02 | [development-audit.js](../../src/diagnostics/development-audit.js) | [development-audit.test.mjs](../../tests/development-audit.test.mjs) |
| MEL-AUDIT-03 | [domain-audit.js](../../src/diagnostics/domain-audit.js) | [domain-audit.test.mjs](../../tests/domain-audit.test.mjs) |
| MEL-AUDIT-04 | [architecture-audit-store.js](../../src/diagnostics/architecture-audit-store.js) | [architecture-audit.test.mjs](../../tests/architecture-audit.test.mjs), [ui-production-audit.test.mjs](../../tests/ui-production-audit.test.mjs) |
| MEL-AUDIT-05 | [domain-audit.js](../../src/diagnostics/domain-audit.js) | [domain-audit.test.mjs](../../tests/domain-audit.test.mjs) |
| MEL-AUDIT-06 | [workers-ai-catalog-diff.mjs](../../scripts/workers-ai-catalog-diff.mjs) | [development-audit.test.mjs](../../tests/development-audit.test.mjs), [workers-ai-catalog-proposals.test.mjs](../../tests/workers-ai-catalog-proposals.test.mjs) |
| MEL-AUDIT-07 | [outcome-loop.js](../../src/diagnostics/outcome-loop.js) | [outcome-loop.test.mjs](../../tests/outcome-loop.test.mjs) |
| MEL-FOUNDER-01 | [agent-tools.js](../../src/api/agent-tools.js), [connected-data-intent.js](../../src/api/connected-data-intent.js), [google-workspace-capabilities.js](../../src/capabilities/google-workspace-capabilities.js) | [native-chat-connected-replay.test.mjs](../../tests/native-chat-connected-replay.test.mjs) |
| MEL-FOUNDER-02 | [autonomy-runtime-core.js](../../src/evolution/autonomy-runtime-core.js), [autonomy-runtime-lease.js](../../src/evolution/autonomy-runtime-lease.js) | [autonomy-runtime.test.mjs](../../tests/autonomy-runtime.test.mjs), [autonomy-runtime-lease.test.mjs](../../tests/autonomy-runtime-lease.test.mjs) |
| MEL-FOUNDER-03 | [autonomy-supervisor.js](../../src/evolution/autonomy-supervisor.js), [evolution-storage.js](../../src/roadmap/evolution-storage.js), [capability-bus.js](../../src/capabilities/capability-bus.js) | [autonomy-runtime-evolution-queue-progress.test.mjs](../../tests/autonomy-runtime-evolution-queue-progress.test.mjs), [expanded-capability-bus.test.mjs](../../tests/expanded-capability-bus.test.mjs) |
| MEL-FOUNDER-04 | [augmentio-council.js](../../src/teachers/augmentio-council.js) | [augmentio-council.test.mjs](../../tests/augmentio-council.test.mjs) |
| MEL-FOUNDER-05 | [autonomous-work-loop.js](../../src/work/autonomous-work-loop.js), [work-dag.js](../../src/work/work-dag.js) | [work-dag-resume.test.mjs](../../tests/work-dag-resume.test.mjs) |
| MEL-FOUNDER-06 | [mini-usb-provision.js](../../src/devices/mini-usb-provision.js), [companion-ci-provider-adapter.js](../../src/portability/companion-ci-provider-adapter.js) | [full-interface-terminal.test.mjs](../../tests/full-interface-terminal.test.mjs), [mini-usb-provision.test.mjs](../../tests/mini-usb-provision.test.mjs), [companion-ci-provider-adapter.test.mjs](../../tests/gen2/companion-ci-provider-adapter.test.mjs) |
| MEL-FOUNDER-07 | [restore-service.js](../../src/backup/restore-service.js) | [restore-service.test.mjs](../../tests/restore-service.test.mjs) |
| MEL-FOUNDER-08 | [lora-plan.js](../../src/learning/lora-plan.js), [operator-actions.js](../../src/learning/operator-actions.js) | [lora-runtime-pipeline.test.mjs](../../tests/lora-runtime-pipeline.test.mjs) |
| MEL-UI-AUDIT-01 | [ui-production-audit.mjs](../../scripts/ui-production-audit.mjs) | [ui-audit-controls.test.mjs](../../tests/ui-audit-controls.test.mjs) |
| MEL-UI-AUDIT-02 | [ui-production-audit.mjs](../../scripts/ui-production-audit.mjs), [mel-chat-stream.js](../../src/pages/mel-chat-stream.js), [chat-rich-renderer.js](../../src/pages/chat-rich-renderer.js) | [full-interface-client-runtime.test.mjs](../../tests/full-interface-client-runtime.test.mjs) |
| MEL-UI-AUDIT-03 | [ui-production-audit.mjs](../../scripts/ui-production-audit.mjs), [objective-panel-runtime.js](../../src/pages/objective-panel-runtime.js), [autonomy-activity.js](../../src/evolution/autonomy-activity.js) | [autonomy-activity-detail.test.mjs](../../tests/autonomy-activity-detail.test.mjs) |
| MEL-UI-AUDIT-04 | [autonomy-activity.js](../../src/evolution/autonomy-activity.js), [autonomy-control.js](../../src/evolution/autonomy-control.js) | [autonomy-activity-detail.test.mjs](../../tests/autonomy-activity-detail.test.mjs) |
| MEL-UI-AUDIT-05 | [ui-production-audit.mjs](../../scripts/ui-production-audit.mjs), [native-companion-fallback.js](../../src/api/native-companion-fallback.js) | [full-interface-computer.test.mjs](../../tests/full-interface-computer.test.mjs), [native-chat-companion-fallback.test.mjs](../../tests/native-chat-companion-fallback.test.mjs) |
| MEL-UI-AUDIT-06 | [ui-production-audit.mjs](../../scripts/ui-production-audit.mjs), [professor-live-learning-entry.js](../../src/professor-live-learning-entry.js), [action-receipt-runtime.js](../../src/pages/action-receipt-runtime.js) | [full-interface-control-surface-audit.test.mjs](../../tests/full-interface-control-surface-audit.test.mjs), [coordination-cleanup.test.mjs](../../tests/coordination-cleanup.test.mjs), [ui-action-receipts.test.mjs](../../tests/ui-action-receipts.test.mjs) |
| MEL-UI-AUDIT-07 | [ui-production-audit.mjs](../../scripts/ui-production-audit.mjs) | [ui-audit-controls.test.mjs](../../tests/ui-audit-controls.test.mjs) |
| MEL-MANIFEST-01 | [manifest-01-acceptance.js](../../src/roadmap/manifest-01-acceptance.js) | [autonomy-readiness.test.mjs](../../tests/autonomy-readiness.test.mjs) |
| MEL-MANIFEST-04 | [system-backup-runtime.js](../../src/backup/system-backup-runtime.js), [restore-service.js](../../src/backup/restore-service.js) | [predeploy-d1-restore-proof.test.mjs](../../tests/predeploy-d1-restore-proof.test.mjs) |
| MEL-MANIFEST-05 | [capability-audit-capability.js](../../src/capabilities/capability-audit-capability.js), [self-audit-capability.js](../../src/capabilities/self-audit-capability.js) | [self-audit-deep.test.mjs](../../tests/self-audit-deep.test.mjs) |
| MEL-MANIFEST-06 | [autonomy-job-epoch.js](../../src/evolution/autonomy-job-epoch.js) | [autonomy-runtime-epoch.test.mjs](../../tests/autonomy-runtime-epoch.test.mjs) |
| MEL-MANIFEST-07 | [capability-watch-runtime.js](../../src/evaluation/capability-watch-runtime.js) | [capability-watch.test.mjs](../../tests/gen2/capability-watch.test.mjs), [capability-watch-runtime.test.mjs](../../tests/capability-watch-runtime.test.mjs) |
| MEL-MANIFEST-08 | [google-workspace-capabilities.js](../../src/capabilities/google-workspace-capabilities.js), [google-oauth-runtime.js](../../src/connectors/google-oauth-runtime.js), [capability-bus.js](../../src/capabilities/capability-bus.js) | [native-chat-connected-replay.test.mjs](../../tests/native-chat-connected-replay.test.mjs) |
| MEL-CHAT-01 | [chat-media-intent.js](../../src/api/chat-media-intent.js) | [chat-media-understanding.test.mjs](../../tests/chat-media-understanding.test.mjs) |
| MEL-CHAT-02 | [chat-media.js](../../src/api/chat-media.js), [generated-media.js](../../src/api/generated-media.js), [chat-rich-renderer.js](../../src/pages/chat-rich-renderer.js) | [chat-media-chain.test.mjs](../../tests/chat-media-chain.test.mjs) |
| MEL-CHAT-03 | [image-vision-runtime.js](../../src/media/image-vision-runtime.js), [video-runtime.js](../../src/media/video-runtime.js) | [chat-verified-media-context.test.mjs](../../tests/chat-verified-media-context.test.mjs), [media-runtime.test.mjs](../../tests/media-runtime.test.mjs) |
| MEL-CHAT-04 | [github-code-capabilities.js](../../src/capabilities/github-code-capabilities.js) | [chat-code-investigation.test.mjs](../../tests/chat-code-investigation.test.mjs) |
| MEL-CHAT-05 | [github-code-capabilities.js](../../src/capabilities/github-code-capabilities.js) | [github-code-search-relevance.test.mjs](../../tests/github-code-search-relevance.test.mjs) |
| MEL-CHAT-06 | [operator-actions.js](../../src/learning/operator-actions.js) | [operator-learning-actions.test.mjs](../../tests/operator-learning-actions.test.mjs) |
| MEL-CHAT-07 | [response-quality.js](../../src/api/response-quality.js) | [response-quality.test.mjs](../../tests/response-quality.test.mjs) |
| MEL-CHAT-08 | [capability-bus.js](../../src/capabilities/capability-bus.js), [google-workspace-capabilities.js](../../src/capabilities/google-workspace-capabilities.js), [agent-tools.js](../../src/api/agent-tools.js) | [expanded-capability-bus.test.mjs](../../tests/expanded-capability-bus.test.mjs) |
| MEL-COUNCIL-OPS-01 | [operational-catalog.js](../../src/council/operational-catalog.js) | [council-operational-catalog.test.mjs](../../tests/council-operational-catalog.test.mjs) |
| MEL-COUNCIL-OPS-02 | [operational-catalog.js](../../src/council/operational-catalog.js), [model-task-learning.js](../../src/council/model-task-learning.js) | [council-operational-catalog.test.mjs](../../tests/council-operational-catalog.test.mjs) |
| MEL-LORA-CHAT-01 | [lora-objective-observer.js](../../src/learning/lora-objective-observer.js), [lora-canonical-dataset.js](../../src/learning/lora-canonical-dataset.js), [lora-impact-benchmark.js](../../src/learning/lora-impact-benchmark.js) | [lora-training-heartbeat.test.mjs](../../tests/lora-training-heartbeat.test.mjs) |
| MEL-LORA-MODE-01 | [chat-lora-binding.js](../../src/learning/chat-lora-binding.js) | [chat-lora-binding.test.mjs](../../tests/chat-lora-binding.test.mjs) |

## Surfaces de code

Le script architecture-audit.mjs compte 727 fichiers source JS et 1 333 fichiers JS sous tests. La CI locale a retenu et réussi 1 309 fichiers de test. Les périmètres diffèrent. 75 modules sont sans import direct détecté dans les tests. Une couverture indirecte reste possible. Huit fichiers dépassent 1 500 lignes et cinq noms exportés sont partagés. Ces nombres incluent les dépendances présentes dans le dépôt. Les composants exclus ne font pas l’objet de travaux.

| Sous src | Fichiers JS | Sans import de test direct | Plus de 1 500 lignes |
| --- | --- | --- | --- |
| . | 8 | 0 | — |
| activity | 1 | 0 | — |
| agents | 3 | 0 | — |
| api | 36 | 4 | native-chat.js (3454) |
| assets | 1 | 0 | — |
| audit | 1 | 0 | — |
| augmentio | 21 | 2 | — |
| automations | 2 | 0 | — |
| backup | 5 | 0 | — |
| capabilities | 41 | 11 | — |
| chat | 1 | 0 | — |
| companion-auth | 13 | 1 | — |
| connectors | 28 | 14 | — |
| continuity | 19 | 0 | shardvault-runtime.js (2425), autonomous-repositories.js (1637) |
| conversations | 4 | 0 | — |
| coordination | 1 | 0 | — |
| core | 14 | 3 | — |
| council | 2 | 0 | — |
| crypto | 1 | 0 | — |
| dev | 12 | 1 | — |
| devices | 59 | 6 | computer-companion-api.js (2245) |
| diagnostics | 17 | 0 | — |
| evaluation | 14 | 1 | — |
| events | 2 | 0 | — |
| evidence | 1 | 0 | — |
| evolution | 121 | 3 | release-launch-bootstrap.js (1890), autonomy-runtime-core.js (1783) |
| identity | 5 | 1 | — |
| learning | 33 | 4 | development-experience-pack.js (2891) |
| legacy | 1 | 0 | — |
| maintenance | 4 | 0 | — |
| mcp | 1 | 0 | — |
| media | 16 | 2 | — |
| memory | 10 | 3 | — |
| models | 15 | 3 | — |
| modules | 3 | 0 | — |
| multimodal | 4 | 1 | — |
| notifications | 2 | 0 | — |
| pages | 37 | 2 | full-interface-v2.js (2561) |
| persistence | 5 | 0 | — |
| planning | 2 | 0 | — |
| platform | 2 | 0 | — |
| plugins | 5 | 0 | — |
| portability | 63 | 5 | — |
| presentation | 1 | 0 | — |
| registry | 1 | 0 | — |
| resilience | 7 | 0 | — |
| revenue | 16 | 1 | — |
| roadmap | 19 | 0 | — |
| search | 3 | 0 | — |
| security | 13 | 2 | — |
| services | 2 | 1 | — |
| teachers | 15 | 4 | — |
| work | 13 | 0 | — |
| workshop | 1 | 0 | — |

## Ancienne matrice de capacités

Les statuts de [septembre](../../CAPABILITY_MATRIX.json) sont historiques. Le rapprochement des références avec les chemins actuels révèle les tests déplacés, manquants ou hors sélection. Un chemin ne vaut pas une preuve de fonctionnement.

| Famille | État historique | Références | Fichiers encore présents | Tests exécutés correspondant exactement |
| --- | --- | --- | --- | --- |
| conversation | EXISTANT_ET_TESTE | 7 | 7 | 7 |
| memory | EXISTANT_ET_TESTE | 9 | 9 | 9 |
| coding | EXISTANT_ET_TESTE | 3 | 3 | 3 |
| planning | EXISTANT_ET_TESTE | 2 | 2 | 2 |
| research | EXISTANT_ET_TESTE | 2 | 2 | 2 |
| tools | EXISTANT_ET_TESTE | 3 | 3 | 3 |
| web_browser | PARTIEL | 1 | 1 | 1 |
| files | EXISTANT_ET_TESTE | 2 | 2 | 2 |
| multimodal | PARTIEL | 3 | 3 | 3 |
| voice | PARTIEL | 1 | 1 | 1 |
| work_agent_mode | EXISTANT_ET_TESTE | 14 | 6 | 4 |
| pc_local_agent | PARTIEL | 9 | 8 | 4 |
| android | PARTIEL | 2 | 2 | 2 |
| reminders_calendar_email | PARTIEL | 2 | 2 | 2 |
| device_control | PARTIEL | 7 | 7 | 7 |
| resilience | EXISTANT_ET_TESTE | 4 | 3 | 3 |
| privacy_security | EXISTANT_ET_TESTE | 4 | 3 | 3 |
| model_routing_augmentio | EXISTANT_ET_TESTE | 5 | 4 | 4 |
| cost_latency | EXISTANT_ET_TESTE | 2 | 2 | 2 |
| deployment_recovery | EXISTANT_ET_TESTE | 3 | 3 | 3 |
| ecosystem_watch | PARTIEL | 4 | 4 | 4 |

## MINI

[Les dix lots spécifiques](../MINI-ROADMAP.md) demandent une validation distincte. La preuve physique reste ouverte. Les dépendances citées dans ces intitulés ne sont pas modifiées.

| Lot | Critère à qualifier |
| --- | --- |
| MINI-ROAD-01 | Réconcilier code, branches, firmware, APK, Companion, Worker et releases réellement déployées |
| MINI-ROAD-02 | Inventorier toutes les compétences et toutes les lignes `DONE_VERIFIED`, distinguer présence, santé, exécution et preuve réelle |
| MINI-ROAD-03 | Vérifier l'autonomie évolutive existante  · détection d'écart → solution gratuite → préflight → code/PR → CI → autorisation → déploiement → preuve, sans doublons |
| MINI-ROAD-04 | Auditer tous les boutons, états, permissions, formulaires et parcours de la MINI, de l'APK et du Companion |
| MINI-ROAD-05 | Vérifier la voix « OK MEL », STT/TTS français, réveil, STOP VOIX, permissions, audio HP/micro et fonctionnement verrouillé selon limites Android |
| MINI-ROAD-06 | Tester Link V2 / BLE, sessions chiffrées, reconnexions, négociation TRIAD, état réel et refus fail-closed |
| MINI-ROAD-07 | Tester les actions MEL Ordi de bout en bout  · application, fichiers, Internet, messages, calendrier, commandes PC distantes avec permissions appropriées |
| MINI-ROAD-08 | Effectuer stress, stabilité et tests de sécurité  · charge, délais, reprise, panne réseau, perte Bluetooth, permissions et HALT |
| MINI-ROAD-09 | Optimiser UX, animation, ergonomie, performances, consommation et fiabilité des trois interfaces |
| MINI-ROAD-10 | Intégrer les correctifs par petites PR, publier fréquemment sans chevauchement et valider production + versions client |
