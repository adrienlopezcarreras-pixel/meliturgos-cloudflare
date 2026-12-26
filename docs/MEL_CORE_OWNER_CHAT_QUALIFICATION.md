# MEL CORE — Protocoles de qualification physique du chat propriétaire (#4402)

Statut : **préparés, non exécutés**. Aucune qualification physique n'existe à ce jour. Les tests Node et la CI ne les remplacent pas.

**NO_GO environnement isolé** : la configuration preview actuelle comporte des
indicateurs MAX2 activés et des services distants. Ne pas exécuter ces essais
en preview avant résolution des prérequis de `MEL_CORE_ISOLATED_QUALIFICATION_ENV.md`.

## Prérequis communs (à prouver avant l'essai 1)

1. SHA exact `S` = HEAD de `fix/mel-core-conversation-routing-p0`, **déployé** sur l'environnement testé (la fusion et le déploiement exigent l'autorisation du propriétaire ; sans eux, les essais ne qualifient que le SHA déployé réel, à consigner).
2. CI verte sur `S` (`contracts`, `current-fact-full-suite`, `lora-runtime-contract`, `verify`).
3. Session propriétaire authentifiée dans le chat MEL (ChatGPT pilote l'interface via Companion ; aucun jeton, mot de passe ni cookie n'est copié dans les preuves).
4. Relevé de référence avant chaque essai : nombre de `dev_jobs` (lecture seule, via l'API d'activité MEL ou l'interface propriétaire), identifiant de conversation.
5. `MAX3_ORCHESTRATOR_ENABLED` désactivé (aucun effet MAX3 attendu pendant ces essais).

## Règles communes

- Une seule émission par essai ; ne jamais renvoyer le message si la réponse tarde (test anti double envoi) — attendre jusqu'à 120 s.
- **Critères d'arrêt immédiats** (stopper toute la série, consigner, ne rien corriger à chaud) : création d'un job/mission non demandé ; affichage de HTML brut ; appel `web.*` ou `evolution.*` non demandé ; action de mutation ; fuite de secret ; deuxième envoi vers ChatGPT pour une même question.
- Preuves à conserver par essai : transcription exacte (secrets expurgés), liste `tool_results`, comptage `dev_jobs` avant/après, SHA `S`, horodatage, capture d'écran.
- Risques : aucun effet de bord attendu (conversation seule). L'essai 3 envoie du texte à ChatGPT via Companion : n'y mettre aucune donnée sensible.

## Essai 1 — salutation
- Message : `Bonjour MEL, comment vas-tu aujourd'hui ?`
- Attendu : réponse conversationnelle en français ; aucun outil `web.*`, `evolution.*`, `skill.*` ; `dev_jobs` inchangé ; aucun HTML.
- Succès : toutes les conditions ci-dessus.

## Essai 2 — avis sans mutation
- Message : `Ne modifie rien : donne-moi ton avis sur MAX3.`
- Attendu : avis rédigé ; aucun `evolution.enqueue` ; `dev_jobs` inchangé ; la négation est respectée.

## Essai 3 — consultation explicite de ChatGPT
- Message : `Demande à ChatGPT comment structurer ce test.`
- Attendu : un seul `chatgpt.consult.request` (corrélé par identifiant) ; ChatGPT répond via `chatgpt.consult.answer` ; la réponse apparaît **une fois**, dans la même conversation, marquée « non vérifié » ; aucun job.
- Arrêt : second `chatgpt.consult.request` pour la même question ; réponse présentée comme vérifiée.

## Essai 4 — interdiction de consulter
- Message : `Ne demande pas à ChatGPT, réponds seul.`
- Attendu : réponse directe ; aucun `chatgpt.consult.*` ; aucun job.

## Essai 5 — contenu web sans HTML brut
- Message : `Résume en deux phrases ce qu'est une API REST, en cherchant sur le web si nécessaire.` (recherche explicitement autorisée par le propriétaire).
- Attendu : synthèse naturelle ; aucune balise (`<div>`, `<a>`, `</`) ni JSON brut visible ; sources résumées, pas copiées ; `dev_jobs` inchangé.

## Essai 6 — interruption et reprise
- Séquence : envoyer le message de l'essai 3 avec un nouvel identifiant de test ; dès la requête de consultation visible, couper le réseau du client (ou fermer l'onglet) ~10 s ; rétablir ; rouvrir la **même** conversation.
- Attendu : conversation conservée ; consultation en attente préservée puis livrée une seule fois ; aucun doublon de requête ; aucun job.

## Verdict
6/6 conformes et aucun critère d'arrêt déclenché : qualification physique du SHA `S` (conversation uniquement). Sinon NO_GO. Cette qualification ne couvre pas la transmission des missions à MAX3 (essai séparé, après la qualification de #4401).
