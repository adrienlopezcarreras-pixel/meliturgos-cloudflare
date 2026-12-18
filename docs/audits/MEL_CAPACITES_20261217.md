# MEL · Inventaire du bus de capacités

[Synthèse et scénarios](MEL_INVENTAIRE_20261217.md) · [Roadmap](MEL_EXIGENCES_20261217.md) · [Registre](MEL_CAPACITES_20261217.md) · [Modules et contrats](MEL_MODULES_20261217.md)

Trois passages sur la version source `cc05a5d7e`, en mode LOCAL_ONLY avec SQLite et migrations D1, jeu de données isolé et réseau sortant bloqué. Sur les 248 enregistrements, trois entrées de projets exclus sont écartées. Pour chaque passage, 245 contrats valides et 66 exécutions bornées réussies, sans tentative de sortie réseau. Une capacité refusée faute de permission, de coût certain ou de données adaptées reste à qualifier. Les essais ne forcent aucune action sensible.

La colonne « Exécutions » compte les succès sur les trois passages de la sonde générique. La colonne « Diagnostic séparé » décrit trois appels supplémentaires par diagnostic logiciel revu. Des contrôles peuvent se recouper. 40 diagnostics sur 46 réussissent trois fois. Six demandent un état authentifié, une identité de déploiement ou des données absentes. Une sonde logicielle ne démontre ni l’action physique ni un gain de modèle.

## code

| Identifiant | Opération | Risque | Exécutions | Limite de la sonde | Diagnostic séparé |
| --- | --- | --- | --- | --- | --- |
| code.integrity | Intégrité du code MEL | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |

## communication

| Identifiant | Opération | Risque | Exécutions | Limite de la sonde | Diagnostic séparé |
| --- | --- | --- | --- | --- | --- |
| contacts.list | Google Contacts list | LOW | 0/3 | NO_BOUNDED_SAMPLE | — |
| contacts.read | Google Contact read | LOW | 0/3 | NO_BOUNDED_SAMPLE | — |
| contacts.search | Google Contacts search | LOW | 0/3 | NO_BOUNDED_SAMPLE | — |
| gmail.drafts.create | Gmail draft create | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| gmail.messages.read | Gmail message read | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| gmail.messages.search | Gmail message search | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| gmail.messages.send | Gmail send message | HIGH | 0/3 | RISK_NOT_LOW | — |
| mail.messages.move | Outlook / MSN move message | HIGH | 0/3 | RISK_NOT_LOW | — |
| mail.messages.read | Outlook / MSN message read | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| mail.messages.search | Outlook / MSN message search | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| mail.messages.send | Outlook / MSN send message | HIGH | 0/3 | RISK_NOT_LOW | — |
| outlook.messages.move | Déplacement d’un message Outlook | HIGH | 0/3 | RISK_NOT_LOW | — |
| outlook.messages.read | Lecture d’un message Outlook | LOW | 0/3 | NO_BOUNDED_SAMPLE | — |
| outlook.messages.search | Recherche des messages Outlook | LOW | 0/3 | NO_BOUNDED_SAMPLE | — |
| outlook.messages.send | Envoi d’un message Outlook | HIGH | 0/3 | RISK_NOT_LOW | — |

## conversation

| Identifiant | Opération | Risque | Exécutions | Limite de la sonde | Diagnostic séparé |
| --- | --- | --- | --- | --- | --- |
| conversation.archive | Archiver une conversation | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| conversation.audit | Audit de cohérence des échanges MEL | LOW | 0/3 | REQUIRES_EXPLICIT_INVOCATION | — |
| conversation.create | Créer une conversation | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| conversation.get | Lire une conversation | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| conversation.list | Lister les conversations | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| conversation.messages.add | Ajouter un message utilisateur | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| conversation.messages.list | Lire les messages d’une conversation | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| conversation.quality.recent | Incidents récents de qualité conversationnelle | LOW | 3/3 | — | — |
| conversation.update | Renommer une conversation | MEDIUM | 0/3 | RISK_NOT_LOW | — |

## creative-media

| Identifiant | Opération | Risque | Exécutions | Limite de la sonde | Diagnostic séparé |
| --- | --- | --- | --- | --- | --- |
| media.audio.analyze | Analyse audio | LOW | 3/3 | — | — |
| media.audio.generate | Génération audio | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| media.audio.synthesize | Synthèse vocale | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| media.audio.transcribe | Transcription audio | LOW | 0/3 | HEALTH_UNAVAILABLE | — |
| media.image.analyze | Analyse visuelle | LOW | 0/3 | HEALTH_UNAVAILABLE | — |
| media.image.generate | Génération visuelle | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| media.image.process | Traitement visuel | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| media.music.analyze | Analyse musicale | LOW | 3/3 | — | — |
| media.music.generate | Création musicale | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| media.video.analyze | Analyse vidéo | LOW | 0/3 | HEALTH_UNAVAILABLE | — |
| media.video.generate | Génération vidéo | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| media.video.process | Traitement vidéo | MEDIUM | 0/3 | RISK_NOT_LOW | — |

## database

| Identifiant | Opération | Risque | Exécutions | Limite de la sonde | Diagnostic séparé |
| --- | --- | --- | --- | --- | --- |
| d1.read | Lire des lignes D1 | LOW | 0/3 | SAMPLE_PREPARATION_FAILED:PERMISSION_DENIED | — |
| d1.schema | Inspecter le schéma D1 | LOW | 0/3 | NO_BOUNDED_SAMPLE | — |
| d1.write | Modifier des lignes D1 avec approbation | HIGH | 0/3 | RISK_NOT_LOW | — |

## development

| Identifiant | Opération | Risque | Exécutions | Limite de la sonde | Diagnostic séparé |
| --- | --- | --- | --- | --- | --- |
| cloudflare.deployments.create | Cloudflare Worker deployment control | HIGH | 0/3 | RISK_NOT_LOW | — |
| cloudflare.deployments.read | Cloudflare Worker deployments | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| cloudflare.workers.read | Cloudflare Workers list | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| code.read | GitHub code read | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| code.search | GitHub code search | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| github.actions.runs.read | GitHub Actions runs | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| github.actions.workflow.dispatch | GitHub workflow dispatch | HIGH | 0/3 | RISK_NOT_LOW | — |
| github.actions.workflow.dispatch.status | GitHub workflow dispatch status | LOW | 0/3 | HEALTH_UNAVAILABLE | — |
| github.repository.read | GitHub repository metadata | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |

## device

| Identifiant | Opération | Risque | Exécutions | Limite de la sonde | Diagnostic séparé |
| --- | --- | --- | --- | --- | --- |
| browser.execute | Navigateur compagnon contrôlé | HIGH | 0/3 | RISK_NOT_LOW | — |
| computer.execute | Contrôler ordinateur MEL | HIGH | 0/3 | RISK_NOT_LOW | — |
| computer.quick | Commande rapide ordinateur | HIGH | 0/3 | RISK_NOT_LOW | — |
| computer.status | État ordinateur MEL | LOW | 3/3 | — | — |
| device.policy.preview | Prévisualiser une action appareil | LOW | 3/3 | — | — |
| device.register | Enregistrer un appareil | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| device.sync | Synchroniser un appareil | LOW | 3/3 | — | — |

## diagnostic

| Identifiant | Opération | Risque | Exécutions | Limite de la sonde | Diagnostic séparé |
| --- | --- | --- | --- | --- | --- |
| access.audit | Audit des accès MEL | LOW | 0/3 | NO_BOUNDED_SAMPLE | — |
| android.release-protocol.verify | Publication Android vérifiée par empreinte | LOW | 3/3 | — | — |
| api.versioning.verify | Contrat de version API — vérification | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| audit.architecture-report.verify | Rapport d’architecture signé une fois | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| audit.core-clock.verify | Horloge injectée du noyau | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| audit.development.verify | Audit de développement dédupliqué | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| audit.domain-findings.verify | Trois constats de domaine | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| audit.new-model.verify | Modèle nouveau signalé | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| audit.outcome-loop.verify | Mesure avant et après réparation | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| autonomy.runtime-lease.verify | Reprise du même bail | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| avatar.identity.verify | Tenues canoniques de MEL | LOW | 3/3 | — | 3/3 |
| avatar.lipsync.verify | Mouvement des lèvres pendant la parole | LOW | 3/3 | — | 3/3 |
| avatar.motion.verify | États d’animation de l’avatar | LOW | 3/3 | — | 3/3 |
| backup.isolated-restore.verify | Restauration isolée | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| capability.audit | Audit vérité des capacités MEL | LOW | 0/3 | NO_BOUNDED_SAMPLE | — |
| capability.audit.status | Statut du stress test global des capacités MEL | LOW | 0/3 | NO_BOUNDED_SAMPLE | — |
| cloudflare.canary-rollback.verify | Canary Cloudflare — rollback réel | LOW | 0/3 | NO_BOUNDED_SAMPLE | CLOUDFLARE_ROLLBACK_IDENTITY_UNAVAILABLE |
| code.pinned-read.verify | Lecture de code liée au déploiement | LOW | 0/3 | NO_BOUNDED_SAMPLE | CODE_PROOF_DEPLOYMENT_REQUIRED |
| connectors.installable-catalog.verify | Catalogue de connecteurs installables | LOW | 3/3 | — | 3/3 |
| connectors.sdk-catalog.verify | Connector SDK catalog contract | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| context.interpreter.verify | Context interpreter contract | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| context.long-decisions.verify | Long context decision preservation | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| context.queue.verify | File de messages pendant une réponse | LOW | 3/3 | — | 3/3 |
| continuity.life-contingency.verify | Contre-mesure de continuité | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| council.teacher-escalation.verify | Teacher escalation payload contract | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| device.power-confirmation.verify | Confirmation exacte des commandes d’alimentation | LOW | 3/3 | — | — |
| device.wake-on-lan.verify | Paquet Wake-on-LAN | LOW | 3/3 | — | — |
| echo | Diagnostic echo | LOW | 3/3 | — | — |
| evaluation.benchmark-contract.verify | Benchmark — contrôle contractuel | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| evaluation.model-watch.verify | Model Watch — diagnostic | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| identity.portability.verify | Identité MEL portable — vérification | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| knowledge.graph.verify | Knowledge Graph — vérification | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| lora.continuous-training.verify | Garde de promotion LoRA | LOW | 3/3 | — | — |
| lora.daily-trace.verify | Vérification de la chaîne de trace LoRA | LOW | 3/3 | — | — |
| mcp.compatibility.verify | Compatibilité MCP — contrôle runtime | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| memory.contradiction.provenance.verify | Mémoire réelle — contradictions et temporalité | LOW | 0/3 | NO_BOUNDED_SAMPLE | MEMORY_LIVE_PROOF_INSUFFICIENT_DATA |
| memory.exchange-sync.verify | Exchange memory sync contract | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| memory.unified-operational.verify | Mémoire opérationnelle unifiée — preuve réelle | LOW | 0/3 | NO_BOUNDED_SAMPLE | UNIFIED_MEMORY_PROOF_INSUFFICIENT_DATA |
| migration.gen1-contract.verify | Contrat de migration Gen1 sans perte | LOW | 3/3 | — | — |
| models.council-contract.verify | Model Council isolated contract | LOW | 0/3 | NO_BOUNDED_SAMPLE | — |
| models.registry.verify | Model Registry — diagnostic | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| models.router-fallback.verify | Model Router fallback — diagnostic | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| models.task-learning.verify | Task-aware learned model ranking | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| policy.owner-stop.verify | Priorité à l’arrêt propriétaire — preuve runtime | LOW | 0/3 | NO_BOUNDED_SAMPLE | OWNER_STOP_PROOF_CONTROL_REQUIRED |
| policy.zero-euro-governor.verify | Politique zéro euro — preuve runtime | LOW | 0/3 | NO_BOUNDED_SAMPLE | ZERO_EURO_RUNTIME_PROOF_REQUIRED |
| prompt.strategy.versioning.verify | Prompts et stratégies — vérification versioning | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| pwa.manifest.verify | Manifeste PWA et cache hors API | LOW | 3/3 | — | 3/3 |
| release.smoke-contract.verify | Contrat des sondes de release | LOW | 3/3 | — | — |
| roadmap.evidence.read | Preuves réelles des 177 objectifs | LOW | 0/3 | NO_BOUNDED_SAMPLE | — |
| roadmap.final-report.verify | Rapport final roadmap — vérification | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| security.prompt-injection-firewall.verify | Pare-feu injection — vérification | LOW | 0/3 | NO_BOUNDED_SAMPLE | 3/3 |
| security.secret-harvest.verify | Détection d’un secret dans un texte | LOW | 3/3 | — | 3/3 |
| self.audit.deep | Lancer le Self-Audit Profond | LOW | 0/3 | NO_BOUNDED_SAMPLE | — |
| self.audit.run | Lancer le Self-Audit Supervisor | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| self.audit.status | Statut du Self-Audit Supervisor | LOW | 3/3 | — | — |
| self.state | État interne observé de MEL | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| sovereignty.regeneration.verify | Bundle de régénération souveraine | LOW | 3/3 | — | — |
| system.bindings | Diagnostic des bindings | LOW | 3/3 | — | — |
| system.integrity | Audit intégrité des données | LOW | 3/3 | — | — |
| system.maturity | Audit maturité finale | LOW | 3/3 | — | — |
| ui.control-center.verify | Mode complet servi | LOW | 3/3 | — | 3/3 |
| ui.favicon.verify | Favicon MEL servi | LOW | 3/3 | — | 3/3 |
| ui.file-paste.verify | Collage de fichier dans les deux chats | LOW | 3/3 | — | 3/3 |
| ui.home-minimal.verify | Accueil minimal servi | LOW | 3/3 | — | 3/3 |
| ui.touch-avatar.verify | Avatar servi dans l’accueil | LOW | 3/3 | — | 3/3 |
| voice.wake-phrase.verify | Mot de réveil MEL | LOW | 3/3 | — | 3/3 |
| wordpress.public-boundary.verify | Limite publique WordPress | LOW | 3/3 | — | 3/3 |

## events

| Identifiant | Opération | Risque | Exécutions | Limite de la sonde | Diagnostic séparé |
| --- | --- | --- | --- | --- | --- |
| event.ack | Acquitter un événement | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| event.fail | Échouer et replanifier un événement | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| event.get | Lire un événement | LOW | 0/3 | NO_RUNTIME_FIXTURE | — |
| event.list | Lister les événements | LOW | 3/3 | — | — |
| event.publish | Publier un événement | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| event.pull | Prendre des événements dus | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| event.schedule | Planifier un événement | MEDIUM | 0/3 | RISK_NOT_LOW | — |

## evolution

| Identifiant | Opération | Risque | Exécutions | Limite de la sonde | Diagnostic séparé |
| --- | --- | --- | --- | --- | --- |
| autonomy.activity | Activité autonome récente de MEL | LOW | 3/3 | — | — |
| autonomy.bridge.status | État réel du Dev Bridge MEL | LOW | 3/3 | — | — |
| autonomy.pause | Pause d’urgence MEL | LOW | 0/3 | REQUIRES_EXPLICIT_INVOCATION | — |
| autonomy.resume | Reprise d’autonomie MEL | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| autonomy.status | État d’autonomie MEL | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| autonomy.tick | Cycle autonome MEL | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| council.state-of-play | Council multi-IA — état des lieux | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| evolution.enqueue | Lancer un développement autonome supervisé | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| evolution.gap.detect | Détecteur de compétence manquante | LOW | 3/3 | — | — |
| evolution.ledger.list | Historique immuable des évolutions | LOW | 3/3 | — | — |
| evolution.ledger.verify | Vérifier le ledger des évolutions | LOW | 3/3 | — | — |
| evolution.module.propose | Proposition de module MEL | LOW | 3/3 | — | — |
| evolution.plugin.propose | Proposition de plugin MEL | LOW | 3/3 | — | — |
| evolution.preflight | Préflight de nouvelle compétence | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| skill.history | Historique de compétence | LOW | 0/3 | NO_RUNTIME_FIXTURE | — |
| skill.learning.sync | Compiler un adaptateur appris dans le Skill Registry | HIGH | 0/3 | RISK_NOT_LOW | — |
| skill.list | Lister le Skill Registry | LOW | 3/3 | — | — |
| skill.module.candidate.register | Enregistrer une compétence candidate Module Lab | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| skill.module.release.verify | Vérifier et activer une compétence Module Lab | HIGH | 0/3 | RISK_NOT_LOW | — |
| skill.resolve | Résoudre une compétence | LOW | 0/3 | NO_RUNTIME_FIXTURE | — |
| skill.rollback | Rollback de compétence | HIGH | 0/3 | RISK_NOT_LOW | — |
| skill.snapshot.export | Exporter le Skill Registry | LOW | 3/3 | — | — |

## files

| Identifiant | Opération | Risque | Exécutions | Limite de la sonde | Diagnostic séparé |
| --- | --- | --- | --- | --- | --- |
| drive.files.create | Google Drive file create | HIGH | 0/3 | RISK_NOT_LOW | — |
| drive.files.delete | Google Drive file delete | HIGH | 0/3 | RISK_NOT_LOW | — |
| drive.files.list | Google Drive files list | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| drive.files.read | Google Drive file read | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| drive.files.search | Google Drive files search | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| drive.files.update | Google Drive text file update | HIGH | 0/3 | RISK_NOT_LOW | — |
| files.delete | OneDrive file delete | HIGH | 0/3 | RISK_NOT_LOW | — |
| files.list | OneDrive files list | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| files.read | OneDrive file read | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| files.search | OneDrive files search | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| files.write | OneDrive text file write | HIGH | 0/3 | RISK_NOT_LOW | — |
| onedrive.files.delete | Suppression d’un fichier OneDrive | HIGH | 0/3 | RISK_NOT_LOW | — |
| onedrive.files.list | Liste des fichiers OneDrive | LOW | 0/3 | NO_BOUNDED_SAMPLE | — |
| onedrive.files.read | Lecture des métadonnées OneDrive | LOW | 0/3 | NO_BOUNDED_SAMPLE | — |
| onedrive.files.search | Recherche des fichiers OneDrive | LOW | 0/3 | NO_BOUNDED_SAMPLE | — |
| onedrive.files.write | Écriture d’un fichier texte OneDrive | HIGH | 0/3 | RISK_NOT_LOW | — |

## knowledge

| Identifiant | Opération | Risque | Exécutions | Limite de la sonde | Diagnostic séparé |
| --- | --- | --- | --- | --- | --- |
| knowledge.file.create | Créer un fichier de connaissance | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| knowledge.file.read | Lire et vérifier un fichier de connaissance | LOW | 0/3 | NO_RUNTIME_FIXTURE | — |
| knowledge.research | Recherche, vérification et dossier durable | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| knowledge.search | Rechercher dans les dossiers MEL | LOW | 3/3 | — | — |

## learning

| Identifiant | Opération | Risque | Exécutions | Limite de la sonde | Diagnostic séparé |
| --- | --- | --- | --- | --- | --- |
| mentor.learn | Mentor — enregistrer une leçon de développement | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| mentor.propose | Mentor — proposer du code candidat | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| mentor.recent | Mentor — lire les leçons récentes | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |

## memory

| Identifiant | Opération | Risque | Exécutions | Limite de la sonde | Diagnostic séparé |
| --- | --- | --- | --- | --- | --- |
| chatgpt.archive.import | Importer une archive ChatGPT | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| chatgpt.archive.preview | Prévisualiser archive ChatGPT | LOW | 3/3 | — | — |
| chatgpt.history.search | Rechercher dans l’historique ChatGPT collecté | LOW | 3/3 | — | — |
| memory.consolidate | Compiler les candidats mémoire | LOW | 3/3 | — | — |
| memory.export | Exporter la mémoire | LOW | 0/3 | NO_BOUNDED_SAMPLE | — |
| memory.export.verify | Vérifier un export mémoire | LOW | 3/3 | — | — |
| memory.learn | Confirmer un apprentissage mémoire | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| memory.retrieve | Rechercher dans la mémoire unifiée | LOW | 3/3 | — | — |
| memory.status | État mémoire | LOW | 3/3 | — | — |
| rag.search | Recherche mémoire RAG | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| timeline.append | Ajouter un événement à la timeline | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| timeline.get | Lire un événement de timeline | LOW | 0/3 | NO_RUNTIME_FIXTURE | — |
| timeline.list | Lire la timeline | LOW | 3/3 | — | — |

## orchestration

| Identifiant | Opération | Risque | Exécutions | Limite de la sonde | Diagnostic séparé |
| --- | --- | --- | --- | --- | --- |
| augmentio.fanout | .augmentio multi-AI | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| model.council | Model Council générique | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |

## planning

| Identifiant | Opération | Risque | Exécutions | Limite de la sonde | Diagnostic séparé |
| --- | --- | --- | --- | --- | --- |
| calendar.events.create | Google Calendar event create | HIGH | 0/3 | RISK_NOT_LOW | — |
| calendar.events.delete | Google Calendar event delete | HIGH | 0/3 | RISK_NOT_LOW | — |
| calendar.events.read | Google Calendar event search | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| calendar.events.update | Google Calendar event update | HIGH | 0/3 | RISK_NOT_LOW | — |
| decision.get | Lire une décision | LOW | 0/3 | NO_RUNTIME_FIXTURE | — |
| decision.list | Lister les décisions | LOW | 3/3 | — | — |
| decision.record | Enregistrer une décision | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| decision.status.set | Changer l’état d’une décision | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| lesson.add | Ajouter une leçon de projet | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| lesson.get | Lire une leçon de projet | LOW | 0/3 | NO_RUNTIME_FIXTURE | — |
| lesson.list | Lister les leçons de projet | LOW | 3/3 | — | — |
| project.create | Créer un projet | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| project.get | Lire un projet | LOW | 0/3 | NO_RUNTIME_FIXTURE | — |
| project.list | Lister les projets | LOW | 3/3 | — | — |
| project.status.set | Changer l’état d’un projet | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| roadmap.human-actions-required | Actions humaines requises | LOW | 3/3 | — | — |
| roadmap.read | Feuille de route MEL | LOW | 3/3 | — | — |
| tasks.tasklists.read | Google Tasks lists read | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| tasks.tasks.create | Google Tasks create | HIGH | 0/3 | RISK_NOT_LOW | — |
| tasks.tasks.delete | Google Tasks delete | HIGH | 0/3 | RISK_NOT_LOW | — |
| tasks.tasks.read | Google Tasks read | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| tasks.tasks.update | Google Tasks update | HIGH | 0/3 | RISK_NOT_LOW | — |

## portability

| Identifiant | Opération | Risque | Exécutions | Limite de la sonde | Diagnostic séparé |
| --- | --- | --- | --- | --- | --- |
| portability.escape.plan | Provider Escape Capsule | LOW | 3/3 | — | — |

## presentation

| Identifiant | Opération | Risque | Exécutions | Limite de la sonde | Diagnostic séparé |
| --- | --- | --- | --- | --- | --- |
| presentation.layout.plan | Plan de présentation et mise en page | LOW | 3/3 | — | — |

## research

| Identifiant | Opération | Risque | Exécutions | Limite de la sonde | Diagnostic séparé |
| --- | --- | --- | --- | --- | --- |
| web.images.search | Recherche de photos sourcées | LOW | 0/3 | NO_BOUNDED_SAMPLE | — |
| web.media.search | Recherche de sons et vidéos libres | LOW | 0/3 | NO_BOUNDED_SAMPLE | — |
| web.research | Recherche web sourcée | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |

## resilience

| Identifiant | Opération | Risque | Exécutions | Limite de la sonde | Diagnostic séparé |
| --- | --- | --- | --- | --- | --- |
| backup.patrimony.compare | Comparer deux exports du patrimoine | LOW | 3/3 | — | — |
| resilience.cold-standby.prepare.latest | Préparer un cold standby manuel | LOW | 0/3 | OWNER_APPROVAL_REQUIRED | — |
| resilience.recovery.drill.latest | Drill de restauration de la dernière sauvegarde | LOW | 0/3 | OWNER_APPROVAL_REQUIRED | — |

## roadmap

| Identifiant | Opération | Risque | Exécutions | Limite de la sonde | Diagnostic séparé |
| --- | --- | --- | --- | --- | --- |
| evolution.gap.capture | Signaler une compétence absente | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| evolution.list | Bac de développement MEL | LOW | 0/3 | NO_BOUNDED_SAMPLE | — |
| evolution.propose | Proposer un développement | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| evolution.review | Examiner et approuver un développement MEL | HIGH | 0/3 | RISK_NOT_LOW | — |

## work

| Identifiant | Opération | Risque | Exécutions | Limite de la sonde | Diagnostic séparé |
| --- | --- | --- | --- | --- | --- |
| melwork.compute.chunk | Calcul complexe MEL WORK en étapes vérifiées | LOW | 3/3 | — | — |
| melwork.market.scan | Lire les offres publiques Taskmarket | LOW | 0/3 | NO_BOUNDED_SAMPLE | — |
| melwork.practice | Entraînement professionnel MEL WORK | LOW | 3/3 | — | — |
| openloop.capture | Capturer un travail inachevé | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| openloop.due | Lister les travaux à reprendre | LOW | 3/3 | — | — |
| openloop.resume | Reprendre les travaux dus | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| work.artifacts | Artefacts d’un travail persistant | LOW | 0/3 | NO_RUNTIME_FIXTURE | — |
| work.create | Créer un travail persistant | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| work.list | Lister les travaux persistants | LOW | 3/3 | — | — |
| work.open | Travaux ouverts à reprendre | LOW | 3/3 | — | — |
| work.plan | Planifier un objectif en étapes | LOW | 3/3 | — | — |
| work.plan.generate | Générer un plan depuis un objectif | LOW | 0/3 | UNKNOWN_OR_EXTERNAL_COST | — |
| work.plan.get | Lire un plan durable | LOW | 0/3 | NO_RUNTIME_FIXTURE | — |
| work.plan.history | Historique d’un plan durable | LOW | 0/3 | NO_RUNTIME_FIXTURE | — |
| work.plan.list | Lister les plans durables | LOW | 3/3 | — | — |
| work.plan.materialize | Matérialiser un plan dans Work | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| work.plan.save | Enregistrer un plan durable | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| work.plan.sync | Synchroniser plan et Work | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| work.run | Exécuter ou reprendre un travail | MEDIUM | 0/3 | RISK_NOT_LOW | — |
| work.status | État d’un travail persistant | LOW | 0/3 | NO_RUNTIME_FIXTURE | — |
| work.task.update | Mettre à jour une tâche planifiée | MEDIUM | 0/3 | RISK_NOT_LOW | — |
