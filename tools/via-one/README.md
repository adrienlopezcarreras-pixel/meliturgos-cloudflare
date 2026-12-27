# VIA ONE — reprise fonctionnelle, lot MiMo (6.0.13, revue privée)

**Pas de publication ni de release approuvée.** Historique du premier lot (les preuves actuelles sont en bas de ce document). Baseline hôte signé et exécuté : 6.0.12, SHA-256 `e39726c8a597846044adab3c40b6b8444c7821b1512f29169b74f0952edaca66`. Le code préparé précédemment provient d'une reconstruction revue : ne pas le présenter comme le code source original exact.

## Preuves du poste (26 décembre 2026)

- Ollama local détecte `mimo-v2.6:9b-q4_K_M` (digest `cc58eacf0e3e4a96556657fe6f29c80ca38401bf242eec83f4eee074dd02bc86`) et `gpt-oss:20b`.
- `/api/chat` avec MiMo, `num_ctx=8192`, `think=false` : 11,86 s, `done=true`, `done_reason=stop`, réponse JavaScript exploitable. Aucun champ distant dans `show`.
- Invocation de `Local603.Ask` dans l'assembly installé, via réflexion sur le fichier signé vérifié, sans lancer un autre hôte : 16,13 s, réponse de code effectivement obtenue. `Fast609(true)` sélectionne toutefois `gpt-oss:20b`.
- Le compagnon indique Desktop 2.3.25 / moteur 1.5.50 et `engine_refresh_status=FAILED`. Ne pas confondre connectivité du compagnon et actualisation réussie.

## Préparation reproductible

Les entrées privées sont le dossier `compile-inputs-signed-engine` de la revue 6.0.12 (C# + 33 ressources + `input-proof.json`). Le script exige une empreinte SHA-256 indépendante du fichier `input-proof.json` exact, reçue de la référence de revue approuvée hors du dossier des entrées (ne pas calculer le pin à partir du dossier à qualifier). Il refuse tout autre jeu d'entrées, conserve le moteur signé à l'identique, génère un nouvel identifiant de composants et un manifeste non approuvé. Ne modifie jamais la version en cours. Aucun binaire ni secret dans ce lot.

```sh
python3 prepare_via_mimo.py /path/to/compile-inputs-signed-engine /new/private/output --expected-input-proof-sha256 "$VIA_6012_INPUT_PROOF_SHA256"
VIA_6012_INPUTS=/path/to/compile-inputs-signed-engine VIA_6012_INPUT_PROOF_SHA256="$VIA_6012_INPUT_PROOF_SHA256" python3 test_prepare_via_mimo.py -v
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


## État actuel — 6.0.13 vert / Firefox 4.2.5 / moteur final NON autorisé

**Paquet de revue local uniquement.** Les sections précédentes décrivent des étapes historiques ; ne pas les réutiliser comme instructions du paquet final. Le candidat vert exact est issu de la CI Windows privée `51966533752` : 9 contrôles statiques, 33 ressources vérifiées, Defender actif et propre ; signé localement (Authenticode valide), SHA-256 `202dad3bd939bb61d3173f659db553088ca381740c3a1d0143c528f768dae70c`. XPI Mozilla 4.2.5 `fc7c4a6b5b1172dda19c8c6be7377e2f5affc9f4bbe8327966658ddcce2acfca`, accepté dans Firefox normal, persistant après redémarrage en profil isolé ; installé et actif dans le profil habituel avec sauvegarde 4.2.4. Redémarrage du profil habituel et lancement Main du nouveau candidat non confirmés.

### Vérifications reproductibles
- Sur le candidat signé : 9/9 tests ClassicTabs natifs (six onglets synthétiques), MiMo réel via WebView2 (« CINQ », 13,4 s), 8/8 contrôles UI WebView2 avec état et passerelle synthétiques. Aucun effet réel ChatGPT pour ces tests.
- 18 tests du XPI exact (reconnexion et session/STOP), plus deux refus d'entrées modifiées. `python tools/via-one/test_signed_firefox_425.py /path/to/33e2695e0ad4408ab103-4.2.5.xpi`. Ne pas confondre navigateur simulé et recette physique.
- `powershell -NoProfile -STA -File tools/via-one/test_real_green_webview_classic_ui.ps1 -CandidatePath <candidat-signé> -OutputDirectory <nouveau-dossier>` : WebView2 isolé, sans exécuter Main ni dispatcher à Firefox.
- Preuves : [CI et MiMo](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/pull/4413#issuecomment-8096389782), [4.2.5 installé](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/pull/4413#issuecomment-8096538294), [suite XPI](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/pull/4413#issuecomment-8096845980), [UI WebView2](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/pull/4413#issuecomment-8096967899).

### Reconstruction finale sans régression de l'interface
Le commit `5d63837c` corrige le chemin de reconstruction qui repartait du candidat historique 4.2.4. Le seul input final accepté par `rebind_final_companion.py --review` est maintenant le dossier privé issu de `stage_via_green_425_direct_mimo.py` (manifest canonique `0af7b6695767f064b0615a06087b63d8fe2467ec411a86ed830e7f741809756b`, source `4e13874a9631b99391560655c8b1e3ebbfc4fabd1c1ac57a5912252598d25788`). `--mozilla-xpi` exige les octets signés 4.2.5 identiques aux ressources ; 4.2.4 est refusé. Le préflight du moteur final intégré reste **obligatoire**. Seuls le moteur signé qualifié, ses références C# et l'identité de composant sont remplacés ; les 32 autres ressources, dont le HTML vert et le XPI, restent inchangées. Aucun indicateur de release/qualification du nouveau host n'est promu. 12 tests unitaires existants et 8 vérifications du chemin pur sur les véritables entrées privées avec un moteur synthétique passent ; pas de compilation ni de signature du moteur final.

### Recette physique restante
1. Préserver les travaux en cours de Firefox (notamment Kaggle) et convenir d'une fenêtre de bascule sans autre pilote concurrent.
2. Quitter proprement l'ancien VIA ONE par la zone de notification : le mutex et le moteur Companion actif empêchent une seconde instance d'obtenir le pilotage. Ne pas tuer le moteur ni modifier manuellement le registre. Exécuter le fichier signé de revue déjà vérifié sur le bureau, après fermeture effective de l'ancien.
3. Depuis la nouvelle VIA, utiliser Relance automatique → Connexion Firefox ; vérifier la passerelle, l'inventaire exact, le manifeste natif et la liaison au bon XPI 4.2.5. Si un autre mécanisme de relance indépendant est actif, le suspendre sur la seule conversation de test dédiée avant de tester VIA pour éviter deux envois.
4. Sur une conversation de test dédiée, valider une relance limitée, suggestion visuelle, protection d'un vrai brouillon et des pièces jointes, génération, STOP et non-duplication. Redémarrer normalement Firefox (pas en mode sans échec), vérifier la signature/activation et refaire la recette ; conserver les traces factuelles.
5. Intégrer les huit PR dépendantes dans l'ordre autorisé, qualifier et signer le moteur final (version intégrée approuvée **au minimum 1.5.52**, conformément à `MIN_VERSION` de `preflight_final_companion.py` ; 1.5.51 est refusée), vérifier sa distribution, reconstruire avec le nouvel input exact, requalifier le paquet et tous les modules utiles. Aucune diffusion avant preuve de recette et approbation indépendante.

Toutes les validations notées comme isolées ou synthétiques restent de portée limitée. VIA n'est pas déclarée définitivement réparée.


### Recette réelle 4.2.5 — relance NON qualifiée

Conversation dédiée, Firefox normal, suggestion grise visible, champ vide, réponse assistant reconnue : 0/1 après 5 tentatives. Arrêt confirmé, aucun message ni doublon. Le compteur d'essais est incrémenté après insertion et identification du bouton, avant sauvegarde durable et revalidation. Le motif exact n'a pas encore été capturé ; le journal l'effaçait sous les comptes à rebours. La 4.2.6 **diagnostic uniquement, non signée** conserve un code fixe et arrête le suivi en cas de refus après armement, sans relâcher les protections. 24/24 tests simulés, SHA-256 XPI non signé `ccefe40b7755f9ae331fd83da761d05373c3b46e5642ce035890501631f686c1`.

`python test_classic_real_extension_session.py <Firefox> <XPI-non-signé-exact-425-ou-426> <nouveau-dossier>` : véritable API de messagerie WebExtension, stockage de session du navigateur, clic dans DOM synthétique, vrai brouillon et restauration d'onglet non confirmé. Extension temporaire dédiée à loopback uniquement ; contrôles d'identité/conversation et code d'envoi conservés ; périmètre hôte adapté à la fixture et intégration native exclue. Ne pas confondre avec test de production/relance ChatGPT. [CI Windows privée](https://github.com/adrienlopezcarreras-pixel/gamedev-private-builds/actions/runs/51985490090) : première tentative stoppée avant exécution (Defender non actif), relance sans modifier les contrôles. Aucun déploiement, rebind, ni signature finale autorisés sur cette seule preuve.

**Résultat du test intégré (26/12/2026)** : [CI Linux 51985771186](https://github.com/adrienlopezcarreras-pixel/gamedev-private-builds/actions/runs/51985771186) réussie. 5/5 scénarios pour chacun des XPI épinglés (10/10) : vrai sender et session neuve, relance automatique avec suggestion (1 clic exact, 1 confirmation, puis arrêt), brouillon protégé, cycle non confirmé et récupération après fermeture/restauration sans doublon. Le code de session fonctionne donc sur la fixture Firefox réelle ; cela n'exclut ni les divergences du DOM ChatGPT, ni le contexte du profil Windows. [CI Windows 51985641434](https://github.com/adrienlopezcarreras-pixel/gamedev-private-builds/actions/runs/51985641434) refusée avant exécution après deux minutes d'attente passive (Defender non actif). Aucune protection désactivée. Le test physique dédié 4.2.5/4.2.6 reste obligatoire ; profil habituel et session Kaggle n'ont pas été touchés pendant cette passe.


### 4.2.7 — cause SPA reproduite et corrigée en fixture Firefox réelle

[CI 51986231513](https://github.com/adrienlopezcarreras-pixel/gamedev-private-builds/actions/runs/51986231513) : preuve que `MessageSender.url` demeure l'adresse initiale après `history.pushState`, tandis que `sender.tab.url` et `tabs.get` ont la nouvelle conversation. 4.2.5/4.2.6 ont 0 clic après cette navigation; 4.2.6 indique explicitement SESSION_SENDER. Ne pas supprimer le contrôle de route : 4.2.7 exige l'attestation de la route vivante du script de confiance, identique à la route du navigateur, contrôle de l'origine initiale, id/frame/conteneur inchangés et revérification fraîche avant accès à la session. 28/28 tests simulés; [CI 4.2.7 51986807132](https://github.com/adrienlopezcarreras-pixel/gamedev-private-builds/actions/runs/51986807132) **7/7** contrôles Firefox réel avec host loopback adapté : même après le sender obsolète, lecture réussie et 1 clic, 1 confirmation, puis arrêt; brouillon, tentative non confirmée et restauration sans doublon préservés. XPI 4.2.7 non signé SHA-256 `a39645866e0899a4c834aef5bc4f43585d8bdf86668990a01276bbd66ffcbbd8`. Source Mozilla reproductible générée. Les CI Windows 2025 et 2022 refusent avant tests (Defender non actif) : aucune protection désactivée. Ne pas réintégrer ce XPI non signé dans VIA, ni déclarer sa recette ChatGPT Windows réussie. Prochaines étapes : signature Mozilla de l'exact payload, vérification cryptographique et comparaison des ressources, installation normale avec sauvegarde, test ChatGPT réel (incluant changement de conversation et redémarrage) dans une fenêtre réservée; réintégration de l'extension signée et moteur final qualifié seulement après réussite.


### Porte de signature 4.2.7 et réintégration VIA — préparation, pas un déploiement

Les instructions historiques de rebind avec XPI 4.2.5 sont maintenant **supersédées** : cette version est seulement un rollback de revue, pas une entrée finale acceptable. Les fichiers `qualify_mozilla_427_runtime.py`, `stage_via_green_427_host.py` et le rebind final sont prêts. La qualification exige l'exact XPI Mozilla signé, une empreinte indépendante, une signature du navigateur Firefox Authenticode valide (éditeur Mozilla), Defender actif, aucune passerelle native déjà enregistrée, et une installation normale dans un profil jetable puis un vrai redémarrage. Les trois index de signature/identité doivent confirmer les mêmes octets. L'entrée non signée est rejetée. Les empreintes approuvées du retour Mozilla et du reçu sont **volontairement absentes** tant que les preuves réelles n'existent pas : aucune préparation d'hôte ou rebind final ne peut aboutir en leur absence.

Après réception et vérification, opérateur/CI de revue uniquement :

```text
python qualify_mozilla_427_runtime.py <firefox.exe> <unsigned-427.xpi> <mozilla-returned-427.xpi> <expected-signed-sha256> <new-proof-dir>
python stage_via_green_427_host.py <exact-green-425-review-inputs> <unsigned-427.xpi> <mozilla-returned-427.xpi> <verified-receipt.json> <new-review-dir>
````

La seconde commande reste fermée tant que les deux empreintes indépendamment approuvées ne sont pas publiées dans le code. Seuls cinq contrôles de version C#, l'empreinte XPI et l'identité de composant sont modifiés; les 32 autres ressources (dont HTML vert et moteur signé existant) sont préservées. Le rebind final exige toujours le préflight moteur intégré, puis les arguments `--mozilla-xpi`, `--mozilla-unsigned`, `--mozilla-receipt`. Tous les indicateurs host/release/install et qualification live restent faux jusqu'aux preuves distinctes. Tests synthétiques : 12/12 garde 4.2.7, 18/18 rebind; le XPI 4.2.7 non signé est effectivement refusé par le contrôleur d'inventaire. Aucun nouveau binaire, signature, installation, déploiement ni modification du PC pendant cette passe.

## Préparation finale — protocole 4.2.8 et accueil simple

La reconstruction finale `rebind_final_companion.py` applique `stage_via_simple_428_host.bind_verified` à la revue privée verte épinglée. Les arguments `--mozilla-xpi`, `--mozilla-unsigned` et `--mozilla-receipt` doivent correspondre aux octets 4.2.8 épinglés dans ce module ; les anciennes versions 4.2.5/4.2.7 ne constituent plus des entrées finales. La préparation conserve les empreintes exactes du XPI et de l’accueil simple et remet les attestations natives à faux après substitution du moteur. Le préflight de signature/provenance du Companion intégré reste obligatoire ; aucun paquet n’est compilé, signé, installé ni approuvé par cette transformation.
