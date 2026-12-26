# VIA ONE — reprise fonctionnelle, lot MiMo (6.0.13, revue privée)

**Pas de publication, de signature ou d'installation.** Baseline hôte signé et exécuté : 6.0.12, SHA-256 `e39726c8a597846044adab3c40b6b8444c7821b1512f29169b74f0952edaca66`. Le code préparé précédemment provient d'une reconstruction revue : ne pas le présenter comme le code source original exact.

## Preuves du poste (26 décembre 2026)

- Ollama local détecte `mimo-v2.6:9b-q4_K_M` (digest `cc58eacf0e3e4a96556657fe6f29c80ca38401bf242eec83f4eee074dd02bc86`) et `gpt-oss:20b`.
- `/api/chat` avec MiMo, `num_ctx=8192`, `think=false` : 11,86 s, `done=true`, `done_reason=stop`, réponse JavaScript exploitable. Aucun champ distant dans `show`.
- Invocation de `Local603.Ask` dans l'assembly installé, via réflexion sur le fichier signé vérifié, sans lancer un autre hôte : 16,13 s, réponse de code effectivement obtenue. `Fast609(true)` sélectionne toutefois `gpt-oss:20b`.
- Le compagnon indique Desktop 2.3.25 / moteur 1.5.50 et `engine_refresh_status=FAILED`. Ne pas confondre connectivité du compagnon et actualisation réussie.

## Préparation reproductible

Les entrées privées sont le dossier `compile-inputs-signed-engine` de la revue 6.0.12 (C# + 33 ressources + `input-proof.json`). Le script refuse tout autre jeu d'entrées, conserve le moteur signé à l'identique, génère un nouvel identifiant de composants et un manifeste non approuvé. Ne modifie jamais la version en cours. Aucun binaire ni secret dans ce lot.

```sh
python3 prepare_via_mimo.py /path/to/compile-inputs-signed-engine /new/private/output
VIA_6012_INPUTS=/path/to/compile-inputs-signed-engine python3 test_prepare_via_mimo.py -v
```

Choix automatique exact MiMo, absence bloquante, aucun fallback automatique, contexte 8192, validation du modèle retourné et de la fin de génération, suppression du préchauffage implicite, demande directe sans réponse prédéfinie, reprise d'ancien travail de développement bloquée plutôt que changement de modèle silencieux. Les choix manuels hors développement restent possibles. Pas d'exécution de commandes issue du texte généré.

## Feuille de route de clôture globale (ordre des dépendances)

- [x] Identifier les sources de 6.0.12 et prouver le moteur local réel.
- [x] Préparer un correctif source reproductible et vérifier les contrats statiques et le JavaScript.
- [ ] Compiler en environnement isolé avec les références et le scanner approuvés ; qualification indépendante, signature exacte, installation côte à côte, sauvegarde et retour arrière ; ne pas utiliser l'ancien manifeste d'approbation.
- [ ] Recette de l'interface : demande directe, absence de MiMo, erreur Ollama, réponse tronquée, demande interrompue, génération et modification d'un projet avec consentement ; vérifier le contrôle des ressources et le verrou de l'exécutable en place.
- [ ] Réconcilier #4411 (Code local / MiMo), #4402 (MEL CORE), #4410 (Council), #4406 (retrait MAX2), #4401 (MAX3), #4403 (signature laboratoire), #4404 (isolation Companion), #4412 (interface MEL). Les huit PR sont ouvertes et non fusionnées au relevé ; #4404 et #4412 sont empilées. Ne pas annoncer leur intégration ni activer MAX3 avant les preuves réelles, STOP et autorisations. Confirmer le modèle effectif de MAX3 auprès de son chantier, sans substituer VIA local au moteur MAX3.
- [ ] Résoudre `engine_refresh_status=FAILED`, reconstruire le paquet intégré avec le moteur Companion final signé et les capacités réelles qualifiées (pas de réutilisation des anciennes preuves MAX2). Vérifier impact du retrait Council et MAX2 sur les commandes et routes de VIA. Conserver les données existantes.
- [ ] Tester réellement tous les parcours utiles : MEL, MAX3, Companion, LITE, Éditeur, Média, Promotion, Développement, Jeux et contrôle Firefox. Les propositions locales ne sont pas des actions exécutées. Les modules indisponibles doivent l'indiquer.
- [ ] **Ergonomie en dernier**, sur la version fonctionnelle : audit des doublons, actions mortes, modules et textes inutiles. Un accueil opérationnel (projets, MiMo, travaux en cours, commandes utiles) ; navigation cohérente, états vrais, actions privilégiées soumises aux protections existantes. Réduire les menus et options experts sans supprimer les fonctions utiles ni les données. Recette avec Adrien.
- [ ] CI exact-SHA, tests Windows et recette de bout en bout ; aucune fusion/diffusion prématurée.

Directive IA : `docs/WORKERS_AI_DEPRECATION_20261106.md` reste applicable aux futurs changements Cloudflare ; ce lot est strictement Ollama loopback et ne change aucun fournisseur cloud.

Statut IN_PROGRESS / XP MEL : NON (règles existantes : preuve intégrée, sélection locale explicite et anti-fallback).


## Qualification Windows et diagnostic de rafraîchissement — 26 décembre
- Le poste réel confirme HTTP 404 / `ASSET_NOT_FOUND` sur la route authentifiée de téléchargement de Companion. La branche candidate actuelle contient bien les deux fichiers assets/ et dist/ de même blob Git `e6b5a84110ed5df9f149e224300435da4684ee43`; le code annonce le moteur 1.5.51. Le serveur ne fournit pas le fichier : identifier la provenance du déploiement et le manifeste effectivement servi avant de réparer. Le reçu d'inventaire source ne constitue pas cette preuve.
- Ne pas remplacer le moteur intégré signé 1.5.50 par un téléchargement non signé ; l'hôte doit refuser tout moteur intégré dont les octets diffèrent.
- Qualification privée Windows : commit initial `1b9c8709a2d8f45f6b60ae2e5b8001d27093c41a`, run 51862714006. Defender actif et checkout réussis, première exécution arrêtée par l'encodage Windows implicite des tests Python, avant compilation. Correction explicite UTF-8 ; relancer sur le même patch source, puis vérifier compilation, inventaire statique et scan. Ne pas traiter la CI comme un résultat de recette fonctionnelle.


## Cause racine confirmée et lot rafraîchissement
- Identité réellement servie : d97e2ba0bd3e4479cb9a8b73c1e06b2adf9c1a61 (réponse de preuve interne, HTTP 503 ; aucune activation accordée). Les fichiers Setup, Waveshare et avatar sont servis HTTP 200, donc ce n'est pas une panne générale des assets.
- Le moteur source 1.5.51 a le SHA-256 `f535ee48f84e255da873b07f8464a4c213f0003d375528db745d55e6856ad664`. Le script de déploiement `scripts/stage-approved-companion-engine.py` de ce SHA retire délibérément du dist tout moteur non couvert par l'ancienne référence signée 1.5.46. Le 404 est cohérent avec ce garde-fou et ne doit pas être contourné. Le reçu de déploiement exact reste à récupérer pour preuve de l'exécution du retrait.
- Correctif hôte : conserver FAILED pour les erreurs HTTP, code précis ENGINE_DOWNLOAD_HTTP_404 et message local, aucune lecture de corps d'erreur, délai minimum 30 s même en mode manuel et 300 s en automatique sur 404. Le heartbeat n'émet plus de force=true. Les contrôles de signature, syntaxe et correspondance du moteur intégré restent inchangés.
- Qualification finale à reprendre sur le nouveau digest source. La restauration du moteur nécessite le paquet final Windows signé, sa preuve de provenance, le pin approuvé indépendant, la présence vérifiée de l'asset côté serveur et l'intégration du même moteur au paquet VIA ; ne jamais republier 1.5.50 en substitution de 1.5.51.


## VIA CONTROL — intégration définitive du traitement des suggestions Firefox
- Le défaut réel est une suggestion grisée ProseMirror : `span.ProseMirror-widget[data-cumberbatch][inert][aria-hidden=true][contenteditable=false]` avec le texte dans `span.cumberbatch-content`. Elle ne constitue pas un brouillon utilisateur. Tout contenu ambigu, texte saisi, pièce jointe ou état de génération continue de bloquer la relance ; les garde-fous anti-double-envoi sont conservés.
- Le correctif est désormais appliqué aux deux détecteurs du véritable XPI embarqué de VIA (content et read-test), version 4.2.3. Identifiant, permissions, protocole hôte et moteur signé existant inchangés. Le XPI et son empreinte attendue côté C# sont régénérés ensemble ; 32 des 33 ressources privées restent identiques.
- Reproduction sur les entrées privées de revue 6.0.13 :
```sh
python3 integrate_via_firefox.py /path/to/final-engine-review-inputs-r1 /new/private/output
python3 test_via_firefox_package.py /path/to/final-engine-review-inputs-r1 /new/private/output /path/to/firefox /new/private/test-results.json
```
- Candidat évalué : XPI SHA-256 `c5e8a45f749a1c05f5546ef75a97e46bd81f1b37df65fe4992c27f78e94d17b5`. Les sept scripts passent la vérification syntaxique ; 25/25 scénarios Firefox réussissent sur les deux détecteurs issus du véritable paquet, dans un profil de test séparé. Les relances sur conversations réelles ont été observées avec l'extension temporaire 1.4.10, pas encore avec l'hôte VIA final.
- Le pipeline `rebind_final_companion.py` applique ce correctif lors de la reconstruction finale. L'ancien moteur signé reste intact durant la revue ; le verrou de qualification du nouveau moteur, les vérifications de signature et le contrôle de diffusion restent obligatoires.
- [x] Correctif reproductible du XPI source et références hôte, tests sur le paquet exact et raccordement à la reconstruction finale.
- [ ] Compilation du nouvel hôte, qualification et signature du paquet final avec le moteur approuvé ; installation et recette intégrée réelle, puis retrait de l'extension temporaire. Ne pas déclarer la correction installée ni signée avant ces preuves.


## Signature Mozilla — 4.2.3 approuvée le 26 décembre
- Mozilla a validé le XPI sans avertissement puis affiché la version 4.2.3 approuvée sur le canal de distribution non listé. Les sources de reconstruction ont été soumises ; le paquet retourné est `33e2695e0ad4408ab103-4.2.3.xpi` (48 464 octets), SHA-256 `775d09d1adca3e96a1a138555df06990035a63f6ec0ff4ef5b87ce1962805bfe`.
- Mozilla a uniquement réencodé le manifeste en JSON ASCII (échappements Unicode, sans LF final) et ajouté les cinq métadonnées JAR/COSE. La reconstruction de l'archive initiale après ce seul retour à l'encodage d'origine reproduit exactement le SHA-256 testé `c5e8a45f749a1c05f5546ef75a97e46bd81f1b37df65fe4992c27f78e94d17b5`. Aucun script, permission, identifiant ni autre ressource modifié. 13/13 tests du contrôleur de payload réussis.
- Pour préparer les entrées de revue avec le moteur signé existant, `python3 stage_mozilla_firefox.py REVIEW XPI EXPECTED_SHA OUTPUT`. La recette cryptographique Firefox standard et après redémarrage reste une preuve distincte. Ne pas déclarer la seule présence de fichiers de signature comme preuve de l'acceptation par Firefox.
- La reconstruction finale `rebind_final_companion.py` exige maintenant également `--mozilla-xpi /path/to/33e2695e0ad4408ab103-4.2.3.xpi` ; elle vérifie le digest exact approuvé et le payload, puis recalcule la référence hôte avec les octets signés. Les contrôles de qualification du moteur final restent obligatoires. Aucun XPI signé, secret ni binaire d'hôte n'est publié dans ce dépôt.
