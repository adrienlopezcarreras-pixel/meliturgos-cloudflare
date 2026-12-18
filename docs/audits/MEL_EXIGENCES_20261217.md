# MEL · Les 173 exigences et leurs preuves

[Synthèse et scénarios](MEL_INVENTAIRE_20261217.md) · [Roadmap](MEL_EXIGENCES_20261217.md) · [Registre](MEL_CAPACITES_20261217.md) · [Modules et contrats](MEL_MODULES_20261217.md)

Sources et tests sur `cc05a5d7e4fa8bf39927da699a213adce3abcf0e`. Mesure en production sur `3df439f02d8b8baa26f491766a8a8b3b3a20598b` après retour arrière. Les identifiants de la roadmap sont communs aux deux révisions.

La colonne source reprend la déclaration du code. La mesure reprend le rapport de production 50112966899 selon [les règles de preuve](../../src/roadmap/roadmap-truth.js), avec une fenêtre de sept jours pour les activités récentes. Une ligne vérifiée atteste uniquement le critère du registre. La dernière colonne nomme les capacités ou actions attendues. Un tiret indique une absence de correspondance automatique. Le détail des tests de code figure dans la table des contrats.

Les 31 lignes déclarées terminées sans preuve complète se répartissent entre 25 sans preuve récente, quatre partielles et deux en échec. Inversement, dix autres lignes ont une preuve du registre sans déclaration de fin. Ne pas additionner ces compteurs. Les contrôles historiques du manifeste 02, 03, 09 et 10 sont repris respectivement par FOUNDER-02, FOUNDER-03, FOUNDER-03 et MANIFEST-01.

## P01 · Fondations, identité et contrats

| ID | Fonction attendue | Source | Production | Critère instrumenté |
| --- | --- | --- | --- | --- |
| GEN2-01 | Core minimal · config, erreurs, HTTP, sécurité, audit | DONE_VERIFIED | VERIFIED_LIVE | system.integrity |
| GEN2-02 | Identité MEL et System Prompt portable | DONE_VERIFIED | VERIFIED_LIVE | identity.portability.verify |
| GEN2-03 | Model Registry provider-neutral | DONE_VERIFIED | VERIFIED_LIVE | models.registry.verify |
| GEN2-04 | Model Router + fallback | DONE_VERIFIED | VERIFIED_LIVE | models.router-fallback.verify |
| GEN2-51 | Versioning API | DONE_VERIFIED | VERIFIED_LIVE | api.versioning.verify |
| GEN2-52 | Versioning prompts et stratégies | DONE_VERIFIED | VERIFIED_LIVE | prompt.strategy.versioning.verify |

## P02 · Conversation, contexte et continuité

| ID | Fonction attendue | Source | Production | Critère instrumenté |
| --- | --- | --- | --- | --- |
| GEN2-06 | Conversation Service | DONE_VERIFIED | VERIFIED_LIVE | conversation.list, conversation.get |
| GEN2-08 | Archivage exhaustif des messages | DONE_VERIFIED | VERIFIED_LIVE | conversation.messages.list |
| MEL-CONTEXT-01 | Saisie continue pendant la réflexion / file de messages | DONE_VERIFIED | VERIFIED_LIVE | context.queue.verify |
| MEL-CONTEXT-02 | Contexte long avec compression sans perte de décisions | DONE_VERIFIED | VERIFIED_LIVE | context.long-decisions.verify |
| MEL-CONTEXT-03 | Open loops · reprendre automatiquement les travaux inachevés | DONE_VERIFIED | VERIFIED_LIVE | openloop.resume, openloop.due |
| MEL-CONTEXT-04 | Interpréteur de contexte pré-LLM · pédagogique, scientifique et laboratoire | DONE_VERIFIED | VERIFIED_LIVE | context.interpreter.verify |

## P03 · Mémoire personnelle et connaissance

| ID | Fonction attendue | Source | Production | Critère instrumenté |
| --- | --- | --- | --- | --- |
| GEN2-09 | Memory 2.0 cognitive | DONE_VERIFIED | VERIFIED_LIVE | memory.status, memory.retrieve |
| GEN2-10 | Contradictions, provenance et temporalité | DONE_VERIFIED | UNPROVEN | memory.contradiction.provenance.verify |
| GEN2-11 | Knowledge Graph | DONE_VERIFIED | VERIFIED_LIVE | knowledge.graph.verify |
| GEN2-12 | Timeline personnelle | DONE_VERIFIED | VERIFIED_LIVE | timeline.list |
| GEN2-13 | Projects / Decisions | DONE_VERIFIED | VERIFIED_LIVE | project.list, decision.list |
| GEN2-25 | Personal Search / RAG | DONE_VERIFIED | VERIFIED_LIVE | knowledge.search |
| GEN2-56 | Import contexte ChatGPT | DONE_VERIFIED | VERIFIED_LIVE | chatgpt.history.search, chatgpt.archive.preview |
| MEL-MEM-01 | Memory Compiler · faits, préférences, décisions, compétences | DONE_VERIFIED | VERIFIED_LIVE | memory.consolidate |
| MEL-MEM-02 | Synchronisation continue des nouveaux échanges vers la mémoire | DONE_VERIFIED | VERIFIED_LIVE | memory.exchange-sync.verify |
| MEL-MEM-03 | Export mémoire portable et lisible | DONE_VERIFIED | VERIFIED_LIVE | memory.export.verify |
| MEL-MEM-04 | Complétude des archives ChatGPT récupérables | DONE_VERIFIED | VERIFIED_LIVE | chatgpt.archive.preview |
| MEL-MEM-05 | Indexation complète messages et pièces jointes | DONE_VERIFIED | VERIFIED_LIVE | chatgpt.history.search |
| MEL-MEM-06 | Pont archives vers mémoire opérationnelle unifiée | DONE_VERIFIED | VERIFIED_LIVE | memory.unified-operational.verify |
| MEL-MEM-07 | Recherche mémoire hybride sémantique, exacte et filtrable | DONE_VERIFIED | PARTIAL_LIVE | memory.retrieve, rag.search |
| MEL-MEM-08 | Apprentissage mémoire avec provenance conservée | DONE_VERIFIED | UNPROVEN | memory.learn |
| MEL-MEM-09 | Validation de rappel historique difficile | DONE_VERIFIED | VERIFIED_LIVE | chatgpt.history.search |
| MEL-MEM-10 | Reconstruction mémoire identique après panne | DONE_VERIFIED | VERIFIED_LIVE | memory.export.verify, resilience.recovery.drill.latest |

## P04 · Capability Bus, outils et accès au code

| ID | Fonction attendue | Source | Production | Critère instrumenté |
| --- | --- | --- | --- | --- |
| GEN2-14 | Capability Bus central | DONE_VERIFIED | VERIFIED_LIVE | echo, skill.list |
| MEL-CODE-01 | Lecture sécurisée du propre code de MEL | DONE_VERIFIED | VERIFIED_LIVE | code.read |
| MEL-CODE-02 | Recherche sécurisée dans le dépôt | DONE_VERIFIED | VERIFIED_LIVE | code.search |
| MEL-CODE-03 | Diagnostic self-code et branche réellement déployée | DONE_VERIFIED | VERIFIED_LIVE | code.integrity |
| GEN2-15 | Plugin SDK | DONE_VERIFIED | VERIFIED_LIVE | evolution.plugin.propose |
| GEN2-50 | Compatibilité MCP | DONE_VERIFIED | VERIFIED_LIVE | mcp.compatibility.verify |

## P05 · Multi-IA, .augmentio et Council

| ID | Fonction attendue | Source | Production | Critère instrumenté |
| --- | --- | --- | --- | --- |
| MEL-AUG-01 | .augmentio fan-out parallèle | DONE_VERIFIED | BROKEN | augmentio.fanout |
| MEL-AUG-02 | Zero-Euro Governor fail-closed | DONE_VERIFIED | BROKEN | policy.zero-euro-governor.verify |
| GEN2-05 | Model Council / benchmarks | DONE_VERIFIED | VERIFIED_LIVE | model.council |
| MEL-COUNCIL-01 | Pré-audit multi-IA obligatoire avant développement | DONE_VERIFIED | UNPROVEN | council.state-of-play |
| MEL-COUNCIL-02 | Critiques indépendantes + synthèse MEL | DONE_VERIFIED | VERIFIED_LIVE | model.council |
| MEL-COUNCIL-03 | Teacher escalation vers ChatGPT/autres IA | DONE_VERIFIED | VERIFIED_LIVE | council.teacher-escalation.verify |
| MEL-COUNCIL-04 | Apprentissage du meilleur modèle selon la tâche | DONE_VERIFIED | VERIFIED_LIVE | models.task-learning.verify |
| MEL-COUNCIL-05 | Récupération automatique après feedback négatif propriétaire | DONE_VERIFIED | VERIFIED_LIVE | conversation.quality.recent |

## P06 · Module Lab, évolution et apprentissage

| ID | Fonction attendue | Source | Production | Critère instrumenté |
| --- | --- | --- | --- | --- |
| GEN2-16 | Module Lab | DONE_VERIFIED | UNPROVEN | skill.module.candidate.register |
| GEN2-17 | Dev Agent / auto-évolution supervisée | DONE_VERIFIED | VERIFIED_LIVE | autonomy.status, autonomy.activity |
| MEL-EVOL-01 | Détecter une compétence manquante à partir d’une demande | DONE_VERIFIED | VERIFIED_LIVE | evolution.gap.detect |
| MEL-EVOL-02 | Proposer ou générer un module | DONE_VERIFIED | VERIFIED_LIVE | evolution.module.propose |
| MEL-EVOL-03 | Tests, benchmark, critique et correction en boucle | DONE_VERIFIED | UNPROVEN | mentor.propose, mentor.recent |
| MEL-EVOL-04 | EVOLUTION_LEDGER immuable et explicable | DONE_VERIFIED | VERIFIED_LIVE | evolution.ledger.verify |
| MEL-EVOL-05 | Skill Registry durable | DONE_VERIFIED | VERIFIED_LIVE | skill.list, skill.snapshot.export |
| MEL-EVOL-06 | Fine-tuning / LoRA open-weight continu | DONE_VERIFIED | VERIFIED_LIVE | lora.continuous-training.verify |
| GEN2-18 | Self Healing contrôlé | DONE_VERIFIED | VERIFIED_LIVE | self.audit.run |
| GEN2-20 | Learning Engine | DONE_VERIFIED | VERIFIED_LIVE | lesson.list |

## P07 · Work, agents et automatisations

| ID | Fonction attendue | Source | Production | Critère instrumenté |
| --- | --- | --- | --- | --- |
| MEL-WORK-01 | Work Engine persistant | DONE_VERIFIED | VERIFIED_LIVE | work.list, work.open |
| GEN2-38 | Tasks / goals / planning | DONE_VERIFIED | VERIFIED_LIVE | work.plan, work.plan.list |
| GEN2-39 | Agents / automations | DONE_VERIFIED | UNPROVEN | event.schedule |
| GEN2-40 | Event Bus idempotent / follow-ups | DONE_VERIFIED | VERIFIED_LIVE | event.list |
| GEN2-41 | Notifications | DONE_VERIFIED | UNPROVEN | event.publish |
| MEL-WORK-02 | Planifier, reprendre et terminer un travail multi-étapes | DONE_VERIFIED | VERIFIED_LIVE | work.plan.save, work.plan.get |
| MEL-WORK-03 | Actions destructives avec confirmation explicite | DONE_VERIFIED | VERIFIED_LIVE | capability.audit |

## P08 · Connecteurs et web

| ID | Fonction attendue | Source | Production | Critère instrumenté |
| --- | --- | --- | --- | --- |
| GEN2-32 | Connector SDK | DONE_VERIFIED | VERIFIED_LIVE | connectors.sdk-catalog.verify |
| GEN2-33 | Gmail / Google | DONE_VERIFIED | UNPROVEN | gmail.messages.search, calendar.events.read, tasks.tasklists.read, drive.files.list |
| GEN2-34 | Outlook / Microsoft | DONE_VERIFIED | UNPROVEN | mail.messages.search |
| GEN2-35 | OneDrive / SharePoint | DONE_VERIFIED | UNPROVEN | files.list |
| GEN2-36 | Connecteurs GitHub et Cloudflare | DONE_VERIFIED | VERIFIED_LIVE | cloudflare.workers.read, cloudflare.deployments.read, github.actions.workflow.dispatch.status |
| GEN2-37 | Web / recherche | DONE_VERIFIED | VERIFIED_LIVE | web.research |
| MEL-CONN-01 | WordPress Vérité Interdite | DONE_VERIFIED | VERIFIED_LIVE | wordpress.public-boundary.verify |
| MEL-CONN-03 | Mail Yahoo/Ymail | DONE_VERIFIED | UNPROVEN | mail.messages.search |
| MEL-CONN-02 | Catalogue de connecteurs installables | DONE_VERIFIED | VERIFIED_LIVE | connectors.installable-catalog.verify |

## P09 · Voix, avatar et multimodal

| ID | Fonction attendue | Source | Production | Critère instrumenté |
| --- | --- | --- | --- | --- |
| GEN2-21 | Images / vision | DONE_VERIFIED | UNPROVEN | media.image.analyze, media.image.generate |
| GEN2-22 | Audio / transcription / voix | DONE_VERIFIED | UNPROVEN | media.audio.transcribe, media.audio.synthesize |
| GEN2-23 | Vidéo | DONE_VERIFIED | UNPROVEN | media.video.analyze |
| MEL-MEDIA-02 | Activer les 12 capacités média avec de vrais providers | DONE_VERIFIED | PARTIAL_LIVE | media.image.analyze, media.image.process, media.image.generate, media.audio.transcribe, media.audio.synthesize, media.audio.analyze, media.audio.generate, media.music.analyze, media.music.generate, media.video.analyze, media.video.process, media.video.generate |
| MEL-DREAMINA-01 | Dreamina  · moteur créatif image / vidéo / avatar | DONE_VERIFIED | UNPROVEN | media.image.generate, media.video.generate |
| GEN2-24 | Documents | DONE_VERIFIED | UNPROVEN | files.read, files.write |
| MEL-VOICE-01 | Réveil Bonjour MEL / Allô MEL | DONE_VERIFIED | VERIFIED_LIVE | voice.wake-phrase.verify |
| MEL-VOICE-02 | Conversation audio transcrite en mémoire | DONE_VERIFIED | UNPROVEN | media.audio.transcribe |
| MEL-AVATAR-01 | Avatar animé temps réel | DONE_VERIFIED | VERIFIED_LIVE | avatar.motion.verify |
| MEL-AVATAR-02 | Talking avatar lip-sync | DONE_VERIFIED | VERIFIED_LIVE | avatar.lipsync.verify |
| MEL-AVATAR-03 | Tenue/identité visuelle moderne de MEL | DONE_VERIFIED | VERIFIED_LIVE | avatar.identity.verify |

## P10 · Téléphone, PC et appareils

| ID | Fonction attendue | Source | Production | Critère instrumenté |
| --- | --- | --- | --- | --- |
| GEN2-07 | Sync PC / téléphone | DONE_VERIFIED | VERIFIED_LIVE | device.sync |
| GEN2-29 | Device Bus | DONE_VERIFIED | VERIFIED_LIVE | device.register, device.sync |
| GEN2-26 | PWA | DONE_VERIFIED | VERIFIED_LIVE | pwa.manifest.verify |
| GEN2-27 | Android Companion runtime / app | DONE_VERIFIED | VERIFIED_LIVE | android.companion-protocol.verify |
| GEN2-58 | Build et release Android | DONE_VERIFIED | VERIFIED_LIVE | android.release-protocol.verify |
| GEN2-28 | Windows Companion runtime / agent | DONE_VERIFIED | PARTIAL_LIVE | windows.companion-live.verify, system.info, process.list, screen.capture |
| GEN2-59 | Build et release Windows | DONE_VERIFIED | VERIFIED_LIVE | windows.companion-selection.verify |
| GEN2-30 | Computer Use abstraction | DONE_VERIFIED | PARTIAL_LIVE | pointer.click, keyboard.type, ui.snapshot |
| GEN2-31 | Browser capability | DONE_VERIFIED | VERIFIED_LIVE | browser.execute |
| MEL-DEVICE-01 | Ouvrir/fermer applications et fichiers | DONE_VERIFIED | UNPROVEN | app.open, app.close |
| MEL-DEVICE-02 | Commandes système / arrêt contrôlé | DONE_VERIFIED | VERIFIED_LIVE | device.power-confirmation.verify |
| MEL-DEVICE-03 | Wake-on-LAN séparé | DONE_VERIFIED | VERIFIED_LIVE | device.wake-on-lan.verify |

## P11 · Sécurité, audit et gouvernance

| ID | Fonction attendue | Source | Production | Critère instrumenté |
| --- | --- | --- | --- | --- |
| GEN2-44 | Observability / diagnostics | DONE_VERIFIED | VERIFIED_LIVE | system.integrity, system.bindings |
| GEN2-45 | Audit log | DONE_VERIFIED | VERIFIED_LIVE | capability.audit |
| GEN2-46 | Secrets / authentification | DONE_VERIFIED | VERIFIED_LIVE | system.bindings |
| MEL-SEC-01 | Prompt-injection firewall outils/RAG | DONE_VERIFIED | VERIFIED_LIVE | security.prompt-injection-firewall.verify |
| MEL-SEC-02 | Permissions par capacité | DONE_VERIFIED | VERIFIED_LIVE | capability.audit.status |
| MEL-SEC-03 | Supply-chain / dependances / CI | DONE_VERIFIED | UNPROVEN | github.actions.runs.read |
| MEL-SEC-04 | Owner shutdown always wins | DONE_VERIFIED | VERIFIED_LIVE | policy.owner-stop.verify |
| MEL-SEC-05 | Pas de réplication cachée ni récolte de secrets | DONE_VERIFIED | VERIFIED_LIVE | security.secret-harvest.verify |

## P12 · Résilience, sauvegarde et indépendance

| ID | Fonction attendue | Source | Production | Critère instrumenté |
| --- | --- | --- | --- | --- |
| GEN2-47 | Backups / export système | DONE_VERIFIED | UNPROVEN | memory.export |
| GEN2-48 | Restore / disaster recovery | DONE_VERIFIED | VERIFIED_LIVE | resilience.recovery.drill.latest |
| GEN2-49 | Portabilité système provider-neutral | DONE_VERIFIED | VERIFIED_LIVE | portability.escape.plan |
| MEL-RES-01 | Survival Mode · NORMAL/DEGRADED/READ_ONLY/RECOVERY/HALTED | DONE_VERIFIED | VERIFIED_LIVE | self.state |
| MEL-RES-02 | Recovery Bundle | DONE_VERIFIED | VERIFIED_LIVE | resilience.recovery.drill.latest |
| MEL-RES-03 | Provider Escape Capsule | DONE_VERIFIED | VERIFIED_LIVE | portability.escape.plan |
| MEL-RES-04 | Cold standby autorisé | DONE_VERIFIED | UNPROVEN | resilience.cold-standby.prepare.latest |
| MEL-RES-05 | Intégrité mémoire et sauvegardes chiffrées | DONE_VERIFIED | VERIFIED_LIVE | memory.export.verify |
| MEL-SOV-02 | Régénération souveraine et reconstruction depuis ShardVault | DONE_VERIFIED | UNPROVEN | resilience.cold-standby.prepare.latest |
| MEL-SOV-01 | Souveraineté technique complète et architecture remplaçable | DONE_VERIFIED | VERIFIED_LIVE | sovereignty.regeneration.verify |
| MEL-LIFE-01 | Contre-mesures de survie, d evolution et de mise a jour | IN_PROGRESS | VERIFIED_LIVE | continuity.life-contingency.verify |

## P13 · Évaluation et amélioration continue

| ID | Fonction attendue | Source | Production | Critère instrumenté |
| --- | --- | --- | --- | --- |
| GEN2-42 | Capability Watch + veille multi-IA/plugins/arts | DONE_VERIFIED | VERIFIED_LIVE | capability.audit |
| GEN2-43 | Model Watch / découverte | DONE_VERIFIED | VERIFIED_LIVE | evaluation.model-watch.verify |
| MEL-EVAL-01 | Suites de benchmark conversation / code / recherche / mémoire | DONE_VERIFIED | VERIFIED_LIVE | evaluation.benchmark-contract.verify |
| MEL-EVAL-03 | Qualité mesurée avant/après évolution | DONE_VERIFIED | VERIFIED_LIVE | conversation.quality.recent |
| MEL-AUDIT-01 | Self-Audit Supervisor autonome · heartbeat, audit quotidien, stress hebdomadaire et exercice de survie mensuel | DONE_VERIFIED | VERIFIED_LIVE | self.audit.status, self.audit.run |
| MEL-AUDIT-02 | Automatiser le rapport hebdomadaire du développement MAX | IN_PROGRESS | VERIFIED_LIVE | audit.development.verify |
| MEL-AUDIT-03 | Raccorder les résultats chat, veille et WORK au rapport de domaine | IN_PROGRESS | VERIFIED_LIVE | audit.domain-findings.verify |
| MEL-AUDIT-04 | Automatiser la réception et la validation du rapport architecture | IN_PROGRESS | VERIFIED_LIVE | audit.architecture-report.verify |
| MEL-AUDIT-05 | Ajouter les contrôles mémoire, sessions et sauvegardes à l’audit | IN_PROGRESS | VERIFIED_LIVE | audit.core-clock.verify |
| MEL-AUDIT-06 | Coder la comparaison du catalogue de modèles et la proposition de mesure | IN_PROGRESS | VERIFIED_LIVE | audit.new-model.verify |
| MEL-AUDIT-07 | Raccorder les constats à une réparation suivie avant et après | IN_PROGRESS | VERIFIED_LIVE | audit.outcome-loop.verify |
| MEL-LORA-TRACE-01 | LoRA Daily Trace durable et exploitable par MEL | DONE_VERIFIED | VERIFIED_LIVE | lora.daily-trace.verify |

## P14 · Interface et expérience

| ID | Fonction attendue | Source | Production | Critère instrumenté |
| --- | --- | --- | --- | --- |
| GEN2-54 | Control Center / Mode complet | DONE_VERIFIED | VERIFIED_LIVE | ui.control-center.verify |
| MEL-UI-01 | Accueil minimal et contemporain | DONE_VERIFIED | VERIFIED_LIVE | ui.home-minimal.verify |
| MEL-UI-02 | Avatar grand / cible tactile mobile | DONE_VERIFIED | VERIFIED_LIVE | ui.touch-avatar.verify |
| MEL-UI-03 | Favicon visage MEL | DONE_VERIFIED | VERIFIED_LIVE | ui.favicon.verify |
| MEL-UI-05 | État réel, pas de cartes factices | DONE_VERIFIED | VERIFIED_LIVE | self.state |
| MEL-UI-06 | Copier-coller direct de fichiers et images dans la zone d’échange Normal + Complet | DONE_VERIFIED | VERIFIED_LIVE | ui.file-paste.verify |
| MEL-UI-07 | Réponses riches et compétence de présentation adaptative | DONE_VERIFIED | VERIFIED_LIVE | presentation.layout.plan |

## P15 · Release, migration et maturité finale

| ID | Fonction attendue | Source | Production | Critère instrumenté |
| --- | --- | --- | --- | --- |
| GEN2-53 | Canary pré-release / rollback | DONE_VERIFIED | UNPROVEN | cloudflare.canary-rollback.verify |
| GEN2-57 | Migration Gen1 sans perte | DONE_VERIFIED | VERIFIED_LIVE | migration.gen1-contract.verify |
| GEN2-55 | Data integrity / final maturity tests | DONE_VERIFIED | VERIFIED_LIVE | system.maturity |
| GEN2-60 | Completion matrix | DONE_VERIFIED | VERIFIED_LIVE | roadmap.read |
| GEN2-61 | Final status report | DONE_VERIFIED | VERIFIED_LIVE | roadmap.final-report.verify |
| GEN2-62 | human-actions-required | DONE_VERIFIED | VERIFIED_LIVE | roadmap.human-actions-required |
| GEN2-63 | Sélection du travail admissible et respect des pauses | DONE_VERIFIED | UNPROVEN | autonomy.tick |
| MEL-REL-01 | Release figée sur commit exact | DONE_VERIFIED | VERIFIED_LIVE | cloudflare.deployments.read |
| MEL-REL-02 | CI complet vert avant déploiement | DONE_VERIFIED | UNPROVEN | github.actions.runs.read |
| MEL-REL-03 | Smoke tests production après déploiement | DONE_VERIFIED | VERIFIED_LIVE | release.smoke-contract.verify |

## P16 · Autonomie durable, livraison et preuves métier

| ID | Fonction attendue | Source | Production | Critère instrumenté |
| --- | --- | --- | --- | --- |
| MEL-FOUNDER-01 | Fiabiliser le dispatch et le rendu des lectures Gmail, Agenda et Drive | IN_PROGRESS | DECLARED | — |
| MEL-FOUNDER-02 | Corriger la reprise durable et le verrou unique de MAX | IN_PROGRESS | VERIFIED_LIVE | autonomy.runtime-lease.verify |
| MEL-FOUNDER-03 | Livrer une capacité versionnée depuis un écart prouvé jusqu’au bus canonique | PLANNED | DECLARED | — |
| MEL-FOUNDER-04 | Rendre le Council indépendant, borné et lié au SHA | PLANNED | DECLARED | — |
| MEL-FOUNDER-05 | Raccorder une demande WORK gratuite à un livrable consultable | PLANNED | DECLARED | — |
| MEL-FOUNDER-06 | Construire les tests de protocole Companion, Android et MINI hors matériel | PLANNED | DECLARED | — |
| MEL-FOUNDER-07 | Coder une restauration isolée et sa comparaison d’intégrité | PLANNED | VERIFIED_LIVE | backup.isolated-restore.verify |
| MEL-FOUNDER-08 | Coder le garde de promotion LoRA et les reçus avant/après | PLANNED | DECLARED | — |

## P17 · Contrôles du manifeste et critères de livraison

| ID | Fonction attendue | Source | Production | Critère instrumenté |
| --- | --- | --- | --- | --- |
| MEL-MANIFEST-01 | Calculer les priorités et l’avancement vérifiable du manifeste | PLANNED | DECLARED | — |
| MEL-MANIFEST-04 | Raccorder la sauvegarde vérifiée au garde de changement risqué | PLANNED | DECLARED | — |
| MEL-MANIFEST-05 | Corriger le comptage d’appels de l’audit profond | PLANNED | DECLARED | — |
| MEL-MANIFEST-06 | Renforcer la recette d’époque et de non-reprise des jobs annulés | PLANNED | DECLARED | — |
| MEL-MANIFEST-07 | Rendre l’admission des découvertes atomique et dédupliquée | PLANNED | DECLARED | — |
| MEL-MANIFEST-08 | Coder le contrat des cinq lectures Gmail et de leurs erreurs | PLANNED | DECLARED | — |

## P18 · Audit interface et fonctionnalités — acceptation réelle

| ID | Fonction attendue | Source | Production | Critère instrumenté |
| --- | --- | --- | --- | --- |
| MEL-UI-AUDIT-01 | Construire un inventaire exécutable des contrôles de l’interface | IN_PROGRESS | DECLARED | — |
| MEL-UI-AUDIT-02 | Automatiser la recette navigateur des parcours chat et média | PLANNED | DECLARED | — |
| MEL-UI-AUDIT-03 | Automatiser la recette du panneau d’activité et de ses commandes | PLANNED | DECLARED | — |
| MEL-UI-AUDIT-04 | Aligner les boutons MAX et les états UI/API durables | PLANNED | DECLARED | — |
| MEL-UI-AUDIT-05 | Automatiser la recette hors ligne des contrôles matériels | PLANNED | DECLARED | — |
| MEL-UI-AUDIT-06 | Automatiser la recette des contrôles WORK, mémoire, Council, LoRA et connexions | PLANNED | DECLARED | — |
| MEL-UI-AUDIT-07 | Automatiser la régression d’accessibilité et des parcours de release | PLANNED | DECLARED | — |

## P19 · Chat professionnel  · compréhension, médias et diagnostics prouvés

| ID | Fonction attendue | Source | Production | Critère instrumenté |
| --- | --- | --- | --- | --- |
| MEL-CHAT-01 | Compléter les cas contrastifs du dispatch d’intention du chat | IN_PROGRESS | DECLARED | — |
| MEL-CHAT-02 | Fiabiliser livraison, archive et relecture des médias du chat | IN_PROGRESS | DECLARED | — |
| MEL-CHAT-03 | Raccorder les preuves de lecture des octets multimédias au rendu | IN_PROGRESS | DECLARED | — |
| MEL-CHAT-04 | Compléter le diagnostic de code par lectures fixées au SHA | IN_PROGRESS | VERIFIED_LIVE | code.pinned-read.verify |
| MEL-CHAT-05 | Corriger le classement et la couverture de recherche de symboles | IN_PROGRESS | DECLARED | — |
| MEL-CHAT-06 | Implémenter le corpus versionné et le collecteur de recette chat | PLANNED | DECLARED | — |
| MEL-CHAT-07 | Raccorder les sous-demandes et corrections utilisateur au garde qualité | IN_PROGRESS | DECLARED | — |
| MEL-CHAT-08 | Fiabiliser les contrats de dispatch et de rendu des outils du chat | IN_PROGRESS | DECLARED | — |
| MEL-COUNCIL-OPS-01 | Raccorder le catalogue opérationnel au contexte des avis Council | IN_PROGRESS | DECLARED | — |
| MEL-COUNCIL-OPS-02 | Implémenter les demandes Council typées vers les files canoniques | PLANNED | DECLARED | — |
| MEL-LORA-CHAT-01 | Raccorder les défauts comportementaux au corpus LoRA et à sa recette | PLANNED | DECLARED | — |
| MEL-LORA-MODE-01 | Fiabiliser le routage UNCENSORED et ses preuves de modèle effectif | PLANNED | DECLARED | — |
