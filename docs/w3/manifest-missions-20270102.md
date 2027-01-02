# Manifeste et missions de MEL au 2 janvier 2027

Révision 2027-01-02.1 proposée. Les 170 identifiants et les 57 dépendances sont conservés. Le registre déclare 133 objectifs terminés, 17 en cours et 20 planifiés. Trois déclarations concernent des archives. Les 167 autres objectifs sont reliés individuellement à 14 des 15 principes. Une mission peut servir plusieurs principes. Un lien ne valide aucune promesse.

Le [relevé du 1er janvier à 21 h 29 UTC](roadmap-20270101.md) fournit la colonne « Ancien relevé ». Ses 99 résultats vérifiés, 6 partiels, 2 en échec, 36 sans preuve et 27 déclaratifs précèdent la publication #1741. Aucune actualisation à partir de ces chiffres. Le 2 janvier, l’accès à /api/v1/roadmap?snapshot=1 exige une authentification absente de la session W3. Les sources indiquent les signaux attendus. Les [tests du premier inventaire](tests-20270101.md) restent datés.

## Décisions et preuves manquantes

- GEN2-05, MEL-COUNCIL-01 et MEL-COUNCIL-02 demeurent hors plan, sans transfert de preuve. Les identifiants 03 à 05 désignent des fonctions distinctes de conseil externe, de choix de modèle et de retour utilisateur.
- MEL-FOUNDER-02 était vert au relevé sur un bail simulé. Exiger une reprise unique de la même mission au SHA publié. Le diagnostic complémentaire de reprise reste à fournir. Une simple lecture d’activité reste insuffisante.
- MEL-FOUNDER-03 vise le stockage des évolutions et le bus de capacités. MEL-MANIFEST-06 vérifie les états terminaux du journal MAX3. MEL-AUDIT-02 et MEL-UI-AUDIT-03/04 distinguent les reçus courants de l’historique. Ces six contrats changent de révision. Aucun module MAX3 ou écran n’est modifié.
- MEL-AUG-01 et GEN2-30 attendent un instantané authentifié avec les derniers événements horodatés. Les anciens codes agrégés ne permettent pas d’attribuer la panne au dernier événement. Aucun essai physique ni appel fournisseur.
- Transmission reste sans mission dédiée. Définir les droits, la révocation et les essais de refus avant tout développement. Le silence du propriétaire ne vaut jamais autorisation.

## Principes

Principe | Clé | Missions | Point ouvert explicite | Tests de référence sous tests/
---|---|---:|---|---
Identité et vérité | identity | 11 | — | conversation-focus.test.mjs, chat-instruction-prompts.test.mjs, native-chat-connected-replay.test.mjs
Mémoire | memory | 20 | — | native-chat-memory.test.mjs, chatgpt-collector-integrity.test.mjs
Outils et connecteurs | tools | 24 | — | native-chat-connected-replay.test.mjs, expanded-capability-bus.test.mjs
Coûts et avis | cost | 7 | — | augmentio-api.test.mjs, augmentio-request-abort.test.mjs
Autonomie | autonomy | 8 | — | max3-cloud.test.mjs, max3-cloud-activity.test.mjs, gen2/max3-mission-journal.test.mjs
Évolution | evolution | 14 | — | roadmap/evolution-measured.test.mjs, expanded-capability-bus.test.mjs
Apprentissage | learning | 12 | — | learning-engine.test.mjs, lora-runtime-pipeline.test.mjs, chat-lora-binding.test.mjs
Travail et revenus | work | 22 | — | work-dag-resume.test.mjs, manifest-business-proof.test.mjs, creative-media-capabilities.test.mjs
Appareils | devices | 14 | — | full-interface-terminal.test.mjs, mini-usb-provision.test.mjs, computer-companion-api.test.mjs
Contrôle | control | 11 | — | survival-owner-interrupt.test.mjs, life-contingency.test.mjs
Survie | survival | 2 | Prouver la provenance du dernier message après import et restauration. | survival-mode.test.mjs, life-contingency.test.mjs
Transmission | heritage | 0 | Définir et qualifier séparément la transmission autorisée, sa révocation et les limites de confidentialité. | survival-mode.test.mjs, restore-service.test.mjs
Résilience | resilience | 14 | Vérifier le passage réel en lecture seule et la reprise après incident. | restore-service.test.mjs, resilience-survival.test.mjs, survival-owner-interrupt.test.mjs
Souveraineté | sovereignty | 4 | — | shardvault-reconstruction-stress.test.mjs, resilience-recovery-bundle.test.mjs
Redevabilité | audit | 34 | — | roadmap-truth.test.mjs, control-center-roadmap.test.mjs, manifest-business-proof.test.mjs

## Missions et prérequis

Le plan local contient 37 missions. 31 sont limitées aux tests de référence. Sur les 6 autres, 2 ont un contrat d’édition renvoyé par cloudPlan. Cela ne prouve aucune exécution. Les 28 renvois à #4457, #4458 et #4459 indiquent une case cochée le 2 janvier. Contrôler le diff, les tests au SHA et le reçu avant de redévelopper ou de clôturer. Les dépendances portent sur les identifiants du registre.

Mission | Intitulé | Registre | Principes | Dépendances | Ancien relevé | Prérequis de preuve | Plan local et suivi
---|---|---|---|---|---|---|---
GEN2-01 | Core minimal: config, erreurs, HTTP, sécurité, audit | DONE_VERIFIED | tools | — | VERIFIED_LIVE | system.integrity | —
GEN2-02 | Identité MEL et System Prompt portable | DONE_VERIFIED | identity | — | VERIFIED_LIVE | identity.portability.verify | —
GEN2-03 | Model Registry provider-neutral | DONE_VERIFIED | cost | — | VERIFIED_LIVE | models.registry.verify | —
GEN2-04 | Model Router + fallback | DONE_VERIFIED | cost | — | VERIFIED_LIVE | models.router-fallback.verify | —
GEN2-51 | Versioning API | DONE_VERIFIED | tools | — | VERIFIED_LIVE | api.versioning.verify | —
GEN2-52 | Versioning prompts et stratégies | DONE_VERIFIED | identity | — | VERIFIED_LIVE | prompt.strategy.versioning.verify | —
GEN2-06 | Conversation Service | DONE_VERIFIED | identity | — | UNPROVEN | conversation.list, conversation.get | —
GEN2-08 | Archivage exhaustif des messages | DONE_VERIFIED | memory | — | UNPROVEN | conversation.messages.list | —
MEL-CONTEXT-01 | Saisie continue pendant la réflexion / file de messages | DONE_VERIFIED | identity | — | VERIFIED_LIVE | context.queue.verify | —
MEL-CONTEXT-02 | Contexte long avec compression sans perte de décisions | DONE_VERIFIED | identity | — | VERIFIED_LIVE | context.long-decisions.verify | —
MEL-CONTEXT-03 | Open loops: reprendre automatiquement les travaux inachevés | DONE_VERIFIED | identity | — | VERIFIED_LIVE | openloop.resume, openloop.due | —
MEL-CONTEXT-04 | Interpréteur de contexte pré-LLM: pédagogique, scientifique et laboratoire | DONE_VERIFIED | identity | — | VERIFIED_LIVE | context.interpreter.verify | —
GEN2-09 | Memory 2.0 cognitive | DONE_VERIFIED | memory | — | VERIFIED_LIVE | memory.status, memory.retrieve | —
GEN2-10 | Contradictions, provenance et temporalité | DONE_VERIFIED | memory | — | UNPROVEN | memory.contradiction.provenance.verify | —
GEN2-11 | Knowledge Graph | DONE_VERIFIED | memory | — | VERIFIED_LIVE | knowledge.graph.verify | —
GEN2-12 | Timeline personnelle | DONE_VERIFIED | memory | — | VERIFIED_LIVE | timeline.list | —
GEN2-13 | Projects / Decisions | DONE_VERIFIED | memory | — | VERIFIED_LIVE | project.list, decision.list | —
GEN2-25 | Personal Search / RAG | DONE_VERIFIED | memory | — | VERIFIED_LIVE | knowledge.search | —
GEN2-56 | Import contexte ChatGPT | DONE_VERIFIED | memory | — | VERIFIED_LIVE | chatgpt.history.search, chatgpt.archive.preview | —
MEL-MEM-01 | Memory Compiler: faits, préférences, décisions, compétences | DONE_VERIFIED | memory | — | VERIFIED_LIVE | memory.consolidate | —
MEL-MEM-02 | Synchronisation continue des nouveaux échanges vers la mémoire | DONE_VERIFIED | memory | — | VERIFIED_LIVE | memory.exchange-sync.verify | —
MEL-MEM-03 | Export mémoire portable et lisible | DONE_VERIFIED | memory | — | VERIFIED_LIVE | memory.export.verify | —
MEL-MEM-04 | Complétude des archives ChatGPT récupérables | DONE_VERIFIED | memory | — | VERIFIED_LIVE | chatgpt.archive.preview | —
MEL-MEM-05 | Indexation complète messages et pièces jointes | DONE_VERIFIED | memory | — | VERIFIED_LIVE | chatgpt.history.search, résultat métier | —
MEL-MEM-06 | Pont archives vers mémoire opérationnelle unifiée | DONE_VERIFIED | memory | — | UNPROVEN | memory.unified-operational.verify | —
MEL-MEM-07 | Recherche mémoire hybride sémantique, exacte et filtrable | DONE_VERIFIED | memory | — | PARTIAL_LIVE | memory.retrieve, rag.search | —
MEL-MEM-08 | Apprentissage mémoire avec provenance conservée | DONE_VERIFIED | memory, learning | — | UNPROVEN | memory.learn | —
MEL-MEM-09 | Validation de rappel historique difficile | DONE_VERIFIED | memory | — | VERIFIED_LIVE | chatgpt.history.search, résultat métier | —
MEL-MEM-10 | Reconstruction mémoire identique après panne | DONE_VERIFIED | memory, resilience | — | VERIFIED_LIVE | memory.export.verify, resilience.recovery.drill.latest | —
GEN2-14 | Capability Bus central | DONE_VERIFIED | tools, evolution | — | VERIFIED_LIVE | echo, skill.list | —
MEL-CODE-01 | Lecture sécurisée du propre code de MEL | DONE_VERIFIED | tools | — | VERIFIED_LIVE | code.read | —
MEL-CODE-02 | Recherche sécurisée dans le dépôt | DONE_VERIFIED | tools | — | VERIFIED_LIVE | code.search | —
MEL-CODE-03 | Diagnostic self-code et branche réellement déployée | DONE_VERIFIED | tools | — | UNPROVEN | code.integrity | —
GEN2-15 | Plugin SDK | DONE_VERIFIED | tools | — | VERIFIED_LIVE | evolution.plugin.propose | —
GEN2-50 | Compatibilité MCP | DONE_VERIFIED | tools | — | VERIFIED_LIVE | mcp.compatibility.verify | —
MEL-AUG-01 | .augmentio fan-out parallèle | DONE_VERIFIED | cost | — | BROKEN | augmentio.fanout | —
MEL-AUG-02 | Zero-Euro Governor fail-closed | DONE_VERIFIED | cost | — | UNPROVEN | policy.zero-euro-governor.verify | —
GEN2-05 | [Archive] Model Council / benchmarks | DONE_VERIFIED | — | — | UNPROVEN | archive | hors plan
MEL-COUNCIL-01 | [Archive] Pré-audit multi-IA obligatoire avant développement | DONE_VERIFIED | — | — | UNPROVEN | archive | hors plan
MEL-COUNCIL-02 | [Archive] Critiques indépendantes + synthèse MEL | DONE_VERIFIED | — | — | UNPROVEN | archive | hors plan
MEL-COUNCIL-03 | Teacher escalation vers ChatGPT/autres IA | DONE_VERIFIED | cost | — | PARTIAL_LIVE | teacher.escalation.verify, teacher.external-roundtrip | —
MEL-COUNCIL-04 | Apprentissage du meilleur modèle selon la tâche | DONE_VERIFIED | learning | — | VERIFIED_LIVE | models.task-learning.verify | —
MEL-COUNCIL-05 | Récupération automatique après feedback négatif propriétaire | DONE_VERIFIED | learning | — | VERIFIED_LIVE | conversation.quality.recent | —
GEN2-16 | Module Lab | DONE_VERIFIED | evolution | — | UNPROVEN | skill.module.candidate.register, qualification indépendante | —
GEN2-17 | Dev Agent / auto-évolution supervisée | DONE_VERIFIED | autonomy, evolution | — | PARTIAL_LIVE | autonomy.status, autonomy.activity, résultat métier | —
MEL-EVOL-01 | Détecter une compétence manquante à partir d’une demande | DONE_VERIFIED | evolution | — | VERIFIED_LIVE | evolution.gap.detect | —
MEL-EVOL-02 | Proposer ou générer un module | DONE_VERIFIED | evolution | — | VERIFIED_LIVE | evolution.module.propose | —
MEL-EVOL-03 | Tests, benchmark, critique et correction en boucle | DONE_VERIFIED | evolution | — | UNPROVEN | evolution.proof-loop.verify | —
MEL-EVOL-04 | EVOLUTION_LEDGER immuable et explicable | DONE_VERIFIED | evolution | — | VERIFIED_LIVE | evolution.ledger.verify | —
MEL-EVOL-05 | Skill Registry durable | DONE_VERIFIED | evolution | — | VERIFIED_LIVE | skill.list, skill.snapshot.export | —
MEL-EVOL-06 | Fine-tuning / LoRA open-weight continu | DONE_VERIFIED | learning | — | VERIFIED_LIVE | lora.continuous-training.verify | —
GEN2-18 | Self Healing contrôlé | DONE_VERIFIED | autonomy, evolution | — | VERIFIED_LIVE | self.audit.run | —
GEN2-20 | Learning Engine | DONE_VERIFIED | learning | — | VERIFIED_LIVE | lesson.list, résultat métier | —
MEL-WORK-01 | Work Engine persistant | DONE_VERIFIED | work | — | VERIFIED_LIVE | work.list, work.open | —
GEN2-38 | Tasks / goals / planning | DONE_VERIFIED | work | — | VERIFIED_LIVE | work.plan, work.plan.list | —
GEN2-39 | Agents / automations | DONE_VERIFIED | work | — | UNPROVEN | event.schedule | —
GEN2-40 | Event Bus idempotent / follow-ups | DONE_VERIFIED | work | — | VERIFIED_LIVE | event.list | —
GEN2-41 | Notifications | DONE_VERIFIED | work | — | UNPROVEN | event.publish | —
MEL-WORK-02 | Planifier, reprendre et terminer un travail multi-étapes | DONE_VERIFIED | work | — | VERIFIED_LIVE | work.plan.save, work.plan.get, résultat métier | —
MEL-WORK-03 | Actions destructives avec confirmation explicite | DONE_VERIFIED | work, control | — | VERIFIED_LIVE | capability.audit, résultat métier | —
GEN2-32 | Connector SDK | DONE_VERIFIED | tools | — | VERIFIED_LIVE | connectors.sdk-catalog.verify | —
GEN2-33 | Gmail / Google | DONE_VERIFIED | tools | — | UNPROVEN | gmail.messages.search, calendar.events.read, tasks.tasklists.read, drive.files.list | —
GEN2-34 | Outlook / Microsoft | DONE_VERIFIED | tools | — | UNPROVEN | mail.messages.search, résultat métier | —
GEN2-35 | OneDrive / SharePoint | DONE_VERIFIED | tools | — | UNPROVEN | files.list | —
GEN2-36 | Connecteurs GitHub et Cloudflare | DONE_VERIFIED | tools | — | VERIFIED_LIVE | cloudflare.workers.read, cloudflare.deployments.read, github.actions.workflow.dispatch.status | —
GEN2-37 | Web / recherche | DONE_VERIFIED | tools | — | VERIFIED_LIVE | web.research | —
MEL-CONN-01 | WordPress Vérité Interdite | DONE_VERIFIED | tools | — | VERIFIED_LIVE | wordpress.public-boundary.verify | —
MEL-CONN-03 | Mail Yahoo/Ymail | DONE_VERIFIED | tools | — | UNPROVEN | mail.messages.search, résultat métier | —
MEL-CONN-02 | Catalogue de connecteurs installables | DONE_VERIFIED | tools | — | VERIFIED_LIVE | connectors.installable-catalog.verify | —
GEN2-21 | Images / vision | DONE_VERIFIED | work | — | UNPROVEN | media.image.analyze, media.image.generate | —
GEN2-22 | Audio / transcription / voix | DONE_VERIFIED | work | — | UNPROVEN | media.local-voice-roundtrip.verify, media.audio.transcribe, media.audio.synthesize | —
GEN2-23 | Vidéo | DONE_VERIFIED | work | — | UNPROVEN | media.video.analyze | —
MEL-MEDIA-02 | Activer les 12 capacités média avec de vrais providers | DONE_VERIFIED | work | — | PARTIAL_LIVE | media.image.analyze, media.image.process, media.image.generate, media.audio.transcribe, media.audio.synthesize, media.audio.analyze, media.audio.generate, media.music.analyze, media.music.generate, media.video.analyze, media.video.process, media.video.generate | —
MEL-DREAMINA-01 | Dreamina : moteur créatif image / vidéo / avatar | DONE_VERIFIED | work | — | UNPROVEN | media.image.generate, media.video.generate | —
GEN2-24 | Documents | DONE_VERIFIED | work | — | UNPROVEN | files.read, files.write | —
MEL-VOICE-01 | Réveil Bonjour MEL / Allô MEL | DONE_VERIFIED | work | — | VERIFIED_LIVE | voice.wake-phrase.verify | —
MEL-VOICE-02 | Conversation audio transcrite en mémoire | DONE_VERIFIED | work | — | UNPROVEN | media.audio.transcribe | —
MEL-AVATAR-01 | Avatar animé temps réel | DONE_VERIFIED | work | — | VERIFIED_LIVE | avatar.motion.verify | —
MEL-AVATAR-02 | Talking avatar lip-sync | DONE_VERIFIED | work | — | VERIFIED_LIVE | avatar.lipsync.verify | —
MEL-AVATAR-03 | Tenue/identité visuelle moderne de MEL | DONE_VERIFIED | work | — | VERIFIED_LIVE | avatar.identity.verify | —
GEN2-07 | Sync PC / téléphone | DONE_VERIFIED | devices | — | VERIFIED_LIVE | device.sync | —
GEN2-29 | Device Bus | DONE_VERIFIED | devices | — | PARTIAL_LIVE | device.register, device.sync | —
GEN2-26 | PWA | DONE_VERIFIED | devices | — | VERIFIED_LIVE | pwa.manifest.verify | —
GEN2-27 | Android Companion runtime / app | DONE_VERIFIED | devices | — | VERIFIED_LIVE | android.companion-protocol.verify | —
GEN2-58 | Build et release Android | DONE_VERIFIED | devices | — | VERIFIED_LIVE | android.release-protocol.verify | —
GEN2-28 | Windows Companion runtime / agent | DONE_VERIFIED | devices | — | PARTIAL_LIVE | windows.companion-live.verify, system.info, process.list, screen.capture | —
GEN2-59 | Build et release Windows | DONE_VERIFIED | devices | — | VERIFIED_LIVE | windows.companion-selection.verify | —
GEN2-30 | Computer Use abstraction | DONE_VERIFIED | devices | — | BROKEN | pointer.click, keyboard.type, ui.snapshot | —
GEN2-31 | Browser capability | DONE_VERIFIED | devices | — | VERIFIED_LIVE | browser.execute | —
MEL-DEVICE-01 | Ouvrir/fermer applications et fichiers | DONE_VERIFIED | devices | — | UNPROVEN | app.open, app.close | —
MEL-DEVICE-02 | Commandes système / arrêt contrôlé | DONE_VERIFIED | devices | — | VERIFIED_LIVE | device.power-confirmation.verify | —
MEL-DEVICE-03 | Wake-on-LAN séparé | DONE_VERIFIED | devices | — | VERIFIED_LIVE | device.wake-on-lan.verify | —
GEN2-44 | Observability / diagnostics | DONE_VERIFIED | audit | — | VERIFIED_LIVE | system.integrity, system.bindings | —
GEN2-45 | Audit log | DONE_VERIFIED | audit | — | VERIFIED_LIVE | capability.audit, résultat métier | —
GEN2-46 | Secrets / authentification | DONE_VERIFIED | control | — | VERIFIED_LIVE | system.bindings | —
MEL-SEC-01 | Prompt-injection firewall outils/RAG | DONE_VERIFIED | control | — | VERIFIED_LIVE | security.prompt-injection-firewall.verify | —
MEL-SEC-02 | Permissions par capacité | DONE_VERIFIED | control | — | VERIFIED_LIVE | capability.audit.status, résultat métier | —
MEL-SEC-03 | Supply-chain / dependances / CI | DONE_VERIFIED | control | — | UNPROVEN | github.actions.runs.read | —
MEL-SEC-04 | Owner shutdown always wins | DONE_VERIFIED | control | — | UNPROVEN | policy.owner-stop.verify | —
MEL-SEC-05 | Pas de réplication cachée ni récolte de secrets | DONE_VERIFIED | control | — | VERIFIED_LIVE | security.secret-harvest.verify | —
GEN2-47 | Backups / export système | DONE_VERIFIED | resilience | — | UNPROVEN | memory.export, résultat métier | —
GEN2-48 | Restore / disaster recovery | DONE_VERIFIED | resilience | — | VERIFIED_LIVE | resilience.recovery.drill.latest, résultat métier | —
GEN2-49 | Portabilité système provider-neutral | DONE_VERIFIED | sovereignty | — | VERIFIED_LIVE | portability.escape.plan | —
MEL-RES-01 | Survival Mode: NORMAL/DEGRADED/READ_ONLY/RECOVERY/HALTED | DONE_VERIFIED | survival, resilience | — | UNPROVEN | self.state, résultat métier | —
MEL-RES-02 | Recovery Bundle | DONE_VERIFIED | resilience | — | VERIFIED_LIVE | resilience.recovery.drill.latest, résultat métier | —
MEL-RES-03 | Provider Escape Capsule | DONE_VERIFIED | resilience, sovereignty | — | VERIFIED_LIVE | portability.escape.plan | —
MEL-RES-04 | Cold standby autorisé | DONE_VERIFIED | resilience | — | UNPROVEN | resilience.cold-standby.prepare.latest, résultat métier | —
MEL-RES-05 | Intégrité mémoire et sauvegardes chiffrées | DONE_VERIFIED | resilience | — | VERIFIED_LIVE | memory.export.verify | —
MEL-SOV-02 | Régénération souveraine et reconstruction depuis ShardVault | DONE_VERIFIED | sovereignty | — | UNPROVEN | resilience.cold-standby.prepare.latest, résultat métier | —
MEL-SOV-01 | Souveraineté technique complète et architecture remplaçable | DONE_VERIFIED | sovereignty | — | VERIFIED_LIVE | sovereignty.regeneration.verify, sovereignty.live.layers | —
MEL-LIFE-01 | Contre-mesures de survie, d evolution et de mise a jour | IN_PROGRESS | survival, resilience | — | VERIFIED_LIVE | continuity.life-contingency.verify | contrat disponible
GEN2-42 | Capability Watch + veille multi-IA/plugins/arts | DONE_VERIFIED | evolution | — | VERIFIED_LIVE | capability.audit, résultat métier | —
GEN2-43 | Model Watch / découverte | DONE_VERIFIED | evolution | — | VERIFIED_LIVE | evaluation.model-watch.verify | —
MEL-EVAL-01 | Suites de benchmark conversation / code / recherche / mémoire | DONE_VERIFIED | learning, audit | — | VERIFIED_LIVE | evaluation.benchmark-contract.verify | —
MEL-EVAL-03 | Qualité mesurée avant/après évolution | DONE_VERIFIED | learning, audit | — | VERIFIED_LIVE | conversation.quality.recent | —
MEL-AUDIT-01 | Self-Audit Supervisor autonome: heartbeat, audit quotidien, stress hebdomadaire et exercice de survie mensuel | DONE_VERIFIED | audit | — | VERIFIED_LIVE | self.audit.status, self.audit.run | —
MEL-AUDIT-02 | Rapprocher le rapport hebdomadaire des reçus MAX3 | IN_PROGRESS | autonomy, audit | MEL-FOUNDER-02 | VERIFIED_LIVE | audit.development.verify | tests seuls
MEL-AUDIT-03 | Raccorder les résultats chat, veille et WORK au rapport de domaine | IN_PROGRESS | audit | MEL-FOUNDER-01, MEL-FOUNDER-05 | VERIFIED_LIVE | audit.domain-findings.verify | tests seuls #4459
MEL-AUDIT-04 | Automatiser la réception et la validation du rapport architecture | IN_PROGRESS | audit | MEL-FOUNDER-02 | VERIFIED_LIVE | audit.architecture-report.verify | tests seuls #4459
MEL-AUDIT-05 | Ajouter les contrôles mémoire, sessions et sauvegardes à l’audit | IN_PROGRESS | memory, audit | MEL-FOUNDER-02 | VERIFIED_LIVE | audit.core-clock.verify | tests seuls #4459
MEL-AUDIT-06 | Coder la comparaison du catalogue de modèles et la proposition de mesure | IN_PROGRESS | cost, audit | — | VERIFIED_LIVE | audit.new-model.verify | contrat disponible #4459
MEL-AUDIT-07 | Raccorder les constats à une réparation suivie avant et après | IN_PROGRESS | evolution, audit | MEL-AUDIT-02, MEL-AUDIT-03, MEL-FOUNDER-03 | VERIFIED_LIVE | audit.outcome-loop.verify | tests seuls
MEL-LORA-TRACE-01 | LoRA Daily Trace durable et exploitable par MEL | DONE_VERIFIED | learning | — | VERIFIED_LIVE | lora.daily-trace.verify | —
GEN2-54 | Control Center / Mode complet | DONE_VERIFIED | audit | — | VERIFIED_LIVE | ui.control-center.verify | —
MEL-UI-01 | Accueil minimal et contemporain | DONE_VERIFIED | audit | — | VERIFIED_LIVE | ui.home-minimal.verify | —
MEL-UI-02 | Avatar grand / cible tactile mobile | DONE_VERIFIED | audit | — | VERIFIED_LIVE | ui.touch-avatar.verify | —
MEL-UI-03 | Favicon visage MEL | DONE_VERIFIED | audit | — | VERIFIED_LIVE | ui.favicon.verify | —
MEL-UI-05 | État réel, pas de cartes factices | DONE_VERIFIED | audit | — | UNPROVEN | self.state, résultat métier | —
MEL-UI-06 | Copier-coller direct de fichiers et images dans la zone d’échange Normal + Complet | DONE_VERIFIED | audit | — | VERIFIED_LIVE | ui.file-paste.verify | —
MEL-UI-07 | Réponses riches et compétence de présentation adaptative | DONE_VERIFIED | audit | — | VERIFIED_LIVE | presentation.layout.plan | —
GEN2-53 | Canary pré-release / rollback | DONE_VERIFIED | resilience | — | UNPROVEN | cloudflare.canary-rollback.verify | —
GEN2-57 | Migration Gen1 sans perte | DONE_VERIFIED | resilience | — | VERIFIED_LIVE | migration.gen1-contract.verify | —
GEN2-55 | Data integrity / final maturity tests | DONE_VERIFIED | resilience, audit | — | VERIFIED_LIVE | system.maturity | —
GEN2-60 | Completion matrix | DONE_VERIFIED | audit | — | VERIFIED_LIVE | roadmap.read | —
GEN2-61 | Final status report | DONE_VERIFIED | audit | — | VERIFIED_LIVE | roadmap.final-report.verify | —
GEN2-62 | human-actions-required | DONE_VERIFIED | audit | — | VERIFIED_LIVE | roadmap.human-actions-required | —
GEN2-63 | Sélection du travail admissible et respect des pauses | DONE_VERIFIED | autonomy, control | — | UNPROVEN | autonomy.tick | —
MEL-REL-01 | Release figée sur commit exact | DONE_VERIFIED | audit | — | VERIFIED_LIVE | cloudflare.deployments.read | —
MEL-REL-02 | CI complet vert avant déploiement | DONE_VERIFIED | audit | — | UNPROVEN | github.actions.runs.read | —
MEL-REL-03 | Smoke tests production après déploiement | DONE_VERIFIED | audit | — | VERIFIED_LIVE | release.smoke-contract.verify | —
MEL-FOUNDER-01 | Fiabiliser le dispatch et le rendu des lectures Gmail, Agenda et Drive | IN_PROGRESS | tools | — | DECLARED | livraison au SHA | sans contrat d’édition #4458
MEL-FOUNDER-02 | Garantir la reprise et la mission unique dans MAX3 Cloud | IN_PROGRESS | autonomy | — | VERIFIED_LIVE | autonomy.activity, résultat métier | sans contrat d’édition
MEL-FOUNDER-03 | Livrer une capacité versionnée depuis un écart prouvé jusqu’au bus canonique | PLANNED | evolution | MEL-FOUNDER-02 | DECLARED | livraison au SHA | tests seuls
MEL-FOUNDER-05 | Raccorder une demande WORK gratuite à un livrable consultable | PLANNED | cost, work | MEL-FOUNDER-01, MEL-FOUNDER-02 | DECLARED | livraison au SHA | tests seuls
MEL-FOUNDER-06 | Construire les tests de protocole Companion, Android et MINI hors matériel | PLANNED | devices | MEL-FOUNDER-02 | DECLARED | livraison au SHA, REAL_DEVICE_ACCEPTANCE | tests seuls #4457
MEL-FOUNDER-07 | Coder une restauration isolée et sa comparaison d’intégrité | PLANNED | resilience | — | VERIFIED_LIVE | backup.isolated-restore.verify | sans contrat d’édition #4459
MEL-FOUNDER-08 | Coder le garde de promotion LoRA et les reçus avant/après | PLANNED | learning | MEL-CHAT-06 | DECLARED | livraison au SHA, EXACT_ADAPTER_BENCHMARK_AND_OWNER_APPROVAL | tests seuls #4459
MEL-UI-AUDIT-01 | Construire un inventaire exécutable des contrôles de l’interface | IN_PROGRESS | audit | — | DECLARED | livraison au SHA | sans contrat d’édition #4457
MEL-UI-AUDIT-02 | Automatiser la recette navigateur des parcours chat et média | PLANNED | work, audit | MEL-UI-AUDIT-01, MEL-CHAT-01, MEL-CHAT-02, MEL-CHAT-03 | DECLARED | livraison au SHA | tests seuls #4457
MEL-UI-AUDIT-03 | Vérifier le panneau d’activité MAX3 et ses commandes | PLANNED | autonomy, audit | MEL-UI-AUDIT-01, MEL-FOUNDER-02 | DECLARED | livraison au SHA | tests seuls #4457
MEL-UI-AUDIT-04 | Raccorder les commandes du panneau aux états durables MAX3 | PLANNED | autonomy, control, audit | MEL-UI-AUDIT-01, MEL-FOUNDER-02 | DECLARED | livraison au SHA | tests seuls #4457
MEL-UI-AUDIT-05 | Automatiser la recette hors ligne des contrôles matériels | PLANNED | devices, audit | MEL-UI-AUDIT-01, MEL-FOUNDER-06 | DECLARED | livraison au SHA, REAL_DEVICE_UI_ACCEPTANCE | tests seuls #4457
MEL-UI-AUDIT-06 | Automatiser la recette des contrôles WORK, mémoire, LoRA et connexions | PLANNED | tools, audit | MEL-UI-AUDIT-01, MEL-FOUNDER-05, MEL-FOUNDER-08 | DECLARED | livraison au SHA | tests seuls #4457
MEL-UI-AUDIT-07 | Automatiser la régression d’accessibilité et des parcours de release | PLANNED | audit | MEL-UI-AUDIT-01, MEL-UI-AUDIT-02, MEL-UI-AUDIT-03, MEL-UI-AUDIT-04, MEL-UI-AUDIT-05, MEL-UI-AUDIT-06 | DECLARED | livraison au SHA | tests seuls #4457
MEL-MANIFEST-01 | Calculer les priorités et l’avancement vérifiable du manifeste | PLANNED | audit | MEL-FOUNDER-02 | DECLARED | livraison au SHA | tests seuls
MEL-MANIFEST-04 | Raccorder la sauvegarde vérifiée au garde de changement risqué | PLANNED | control, resilience | MEL-FOUNDER-07 | DECLARED | livraison au SHA | tests seuls #4459
MEL-MANIFEST-05 | Corriger le comptage d’appels de l’audit profond | PLANNED | audit | MEL-FOUNDER-01 | DECLARED | livraison au SHA | tests seuls #4459
MEL-MANIFEST-06 | Empêcher la reprise des missions MAX3 terminées ou annulées | PLANNED | autonomy, control | MEL-FOUNDER-02 | DECLARED | livraison au SHA | tests seuls
MEL-MANIFEST-07 | Rendre l’admission des découvertes atomique et dédupliquée | PLANNED | evolution | MEL-FOUNDER-02, MEL-FOUNDER-03 | DECLARED | livraison au SHA | tests seuls
MEL-MANIFEST-08 | Coder le contrat des cinq lectures Gmail et de leurs erreurs | PLANNED | tools | MEL-FOUNDER-01 | DECLARED | livraison au SHA | tests seuls #4458
MEL-CHAT-01 | Compléter les cas contrastifs du dispatch d’intention du chat | IN_PROGRESS | identity | MEL-FOUNDER-01 | DECLARED | livraison au SHA | tests seuls #4458
MEL-CHAT-02 | Fiabiliser livraison, archive et relecture des médias du chat | IN_PROGRESS | memory, work | MEL-CHAT-01 | DECLARED | livraison au SHA | tests seuls #4458
MEL-CHAT-03 | Raccorder les preuves de lecture des octets multimédias au rendu | IN_PROGRESS | tools, work | MEL-CHAT-02 | DECLARED | livraison au SHA | tests seuls #4458
MEL-CHAT-04 | Compléter le diagnostic de code par lectures fixées au SHA | IN_PROGRESS | tools | MEL-FOUNDER-01 | UNPROVEN | code.pinned-read.verify | tests seuls #4458
MEL-CHAT-05 | Corriger le classement et la couverture de recherche de symboles | IN_PROGRESS | tools | MEL-CHAT-04 | DECLARED | livraison au SHA | tests seuls #4458
MEL-CHAT-06 | Implémenter le corpus versionné et le collecteur de recette chat | PLANNED | identity, learning | MEL-CHAT-01, MEL-CHAT-02, MEL-CHAT-03, MEL-CHAT-04, MEL-CHAT-05, MEL-CHAT-08 | DECLARED | livraison au SHA | tests seuls #4458
MEL-CHAT-07 | Raccorder les sous-demandes et corrections utilisateur au garde qualité | IN_PROGRESS | identity | MEL-CHAT-06 | DECLARED | livraison au SHA | tests seuls #4458
MEL-CHAT-08 | Fiabiliser les contrats de dispatch et de rendu des outils du chat | IN_PROGRESS | identity, tools | MEL-FOUNDER-01 | DECLARED | livraison au SHA | tests seuls #4458
MEL-LORA-CHAT-01 | Raccorder les défauts comportementaux au corpus LoRA et à sa recette | PLANNED | learning | MEL-CHAT-06, MEL-CHAT-07, MEL-FOUNDER-08 | DECLARED | livraison au SHA, REAL_MODEL_BEFORE_AFTER_BENCHMARK | tests seuls #4459
MEL-LORA-MODE-01 | Fiabiliser le routage UNCENSORED et ses preuves de modèle effectif | PLANNED | learning | MEL-FOUNDER-08, MEL-CHAT-08 | DECLARED | livraison au SHA, ACTIVATED_COMPATIBLE_ADAPTER_RECEIPT | tests seuls #4459

## Régressions des six contrats révisés

- MEL-AUDIT-02 — tests/development-audit.test.mjs
- MEL-FOUNDER-02 — tests/max3-cloud.test.mjs, tests/max3-cloud-activity.test.mjs
- MEL-FOUNDER-03 — tests/roadmap/evolution-measured.test.mjs, tests/expanded-capability-bus.test.mjs
- MEL-UI-AUDIT-03 — tests/autonomy-activity-detail.test.mjs, tests/max3-cloud-activity.test.mjs
- MEL-UI-AUDIT-04 — tests/autonomy-api.test.mjs, tests/max3-cloud-activity.test.mjs, tests/max3-cloud.test.mjs
- MEL-MANIFEST-06 — tests/gen2/max3-mission-journal.test.mjs

Les tests roadmap-manifest-links et manifest-business-proof vérifient les liens réciproques, les exclusions, les dépendances et le refus des preuves insuffisantes en isolation. La validation en production reste distincte.
