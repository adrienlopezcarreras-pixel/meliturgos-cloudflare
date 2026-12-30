# MAX3 — audit initial des blocages hérités

Cet audit décrit les choix pour MAX3, sans modifier ni désactiver MAX2.
Le runtime peut réserver une mission de la roadmap attribuée par MEL sous
autorisation propriétaire. Il peut demander une proposition à Qwen via
Companion, mais ne réalise pas encore la mission. Les décisions
ci-dessous ne prouvent pas que le parcours final est implémenté.

L'opt-in de réservation exige `MEL_AUTONOMY_ENGINE=MAX3_ONLY` et
`MAX3_ASSIGNMENT_ENABLED=true`. Le propriétaire primaire autorise le poste lié,
le dépôt configuré, la branche de base configurée et les identifiants de
missions par `POST /api/permissions/v1/max3/authorization`, avec `confirm`,
`action: "authorize"`, `device_id`, `repository`, `base_ref` et `roadmap_ids`.
La même autorisation reste valide entre missions ; ses révisions de contrat
sont figées. `action: "revoke"` et `confirm: true` la révoquent immédiatement.
Avec `MAX3_CODER_ENABLED=true` et `MAX3_MIMO_MODEL_DIGEST` configuré, le
runtime peut envoyer une question au modèle local `mimo-v2.6:9b-q4_K_M`. Son
reçu est lié à la mission et contrôlé au claim et pendant l'exécution.
La révocation et l'arrêt demandent l'annulation coopérative, sans prouver
l'arrêt effectif d'Ollama. L'admission exacte du contexte et l'exécution de
code ne sont pas encore qualifiées physiquement. Pour `MEL-AUDIT-03`, le runtime lit le
fichier sur le HEAD GitHub de la branche autorisée, demande la correction
d'une ligne et conserve une proposition syntaxiquement bornée. Le SHA du
worker et celui du fichier sont distincts. Le runtime réserve ensuite une
commande Git Companion corrélée à cette proposition et à la mission. Le HEAD
distant et l'autorité sont revérifiés avant les effets.

Le test de référence `scripts/max3-audit-regression.mjs` utilise une date
fixe et vérifie l'exclusion des événements futurs ainsi que les bornes de la
semaine. L'exécuter avec `node /chemin/vers/scripts/max3-audit-regression.mjs`
depuis la racine du worktree candidat. Il échoue sur le fichier non corrigé ;
il ne fait pas partie de la suite générale avant la correction. La requête
Qwen inclut le cas de régression et un extrait du fichier, pas le fichier
entier ; l'admission du contexte par le modèle reste à qualifier.

Un adaptateur local borné à cette modification existe dans
`src/max3/local-git-executor.mjs`. Il exige un contrôle d'autorité fourni par
son appelant, vérifie le HEAD distant, teste avant de committer et conserve
le commit sous une référence locale. Un test intégré utilise une réponse Qwen
simulée, le claim Companion et un dépôt Git jetable réel ; ce n'est pas une
mission physique. L'application, les tests, le commit et leur rapport ne
dépendent pas de l'admission de calcul LLM après la réponse. Le reçu indique
`ci_verified: false` : ni publication du commit ni CI sur son SHA exact ne
sont implémentées. Un échec ne relance pas automatiquement Qwen ; il exige
une réconciliation. La mission reste `MAX3_ASSIGNED`.

| Mécanisme MAX2 | Justification et impact observables | Décision MAX3 | Test ou travail restant |
| --- | --- | --- | --- |
| Deux modèles locaux dans `src/evolution/max2-one-click-policy.js` | Politique historique à deux manifestes ; la PR #4400 réduit certains plans V8 à un modèle mais ne supprime pas cette exigence. | Remplacer par un seul codeur, sans enseignant local. | Adaptateur local et preuve physique à créer. |
| Cooldown dans `src/evolution/max2-plan-cpu.js` | Protège le poste après une pression CPU ; peut retarder une reprise. | Remplacer par une admission fondée sur les ressources réellement mesurées, sans délai systématique. | Tests de charge et reprise Windows à créer. |
| Mandat et fences dans `src/evolution/max2-owner-cutover.js` et `max2-runtime-handoff.js` | Conservent l'autorité propriétaire, mais traversent plusieurs contrats. | Conserver autorité, arrêt et périmètre via un seul point d'admission MAX3 ; ne pas importer le mandat MAX2. | Intégration MEL et arrêt concurrent à tester. |
| Préflight et tokenizer de la PR #4399, non fusionnée | Comptage préalable exact et capacité effective nécessaires ; tokenizer encore non qualifié, fournisseur renouvelable non démontré. | Ne pas dépendre de MAX2 ; conserver un refus explicite lorsqu'aucune admission sûre n'est démontrable. | Budget, allocation, rendu et qualification réelle à créer. |
| Journaux et reçus MAX2 dans `src/evolution/max2-local-step.js` | Empêchent le rejeu d'une commande incertaine ; leur reprise dépend de plusieurs états. | Remplacer par un journal MAX3 et réconcilier toute action externe incertaine avant rejeu. | `tests/gen2/max3-mission-journal.test.mjs` couvre CAS et historique, pas les actions externes. |
| Companion dans `src/devices/computer-companion-api.js` et `assets/MEL-Computer-Companion.ps1` | Porte les autorisations et exécutions Windows ; le diagnostic physique rapporte `engine_refresh_status=FAILED` de cause inconnue. | Réutilisation à qualifier sans supprimer consentement, intégrité ni vérification du poste. | Diagnostic de rafraîchissement et rollback signés, tests physiques. |
| Consultation GPT de la PR #4399, non fusionnée | Le chemin réel n'est pas qualifié ; une réponse distante ne constitue pas une autorité. | Fournir une consultation autorisée, corrélée et sans double envoi. | Adaptateur Windows, minimisation des données et qualification physique. |

La branche de qualification MAX3 est expressément demandée par le
propriétaire ; elle ne constitue pas une nouvelle branche de déploiement.
Les contrôles d'unicité de branches existants ne sont pas modifiés.

## RETEX octobre–décembre 2026 : scénarios à vérifier

Source : [commentaire #8008665277](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/pull/4401#issuecomment-8008665277).
Les incidents ci-dessous sont **historiques**, pas une affirmation de défaut
actuel. Les décisions sont des objectifs de conception, non des travaux déjà
terminés. Chaque scénario reste à tester sur le parcours réel dès qu'il existe ;
le test du journal cité ci-dessous ne démontre ni l'exécution ni la sécurité
d'un effet externe.

| Ancien blocage ou incident | Emplacement historique et justification initiale | Impact rapporté ; décision MAX3 motivée | Test ou preuve |
| --- | --- | --- | --- |
| Council insuffisant ou en cooldown | Council externe, lieu exact à recouper ; recherche d'avis indépendants | Mission locale en attente ; **supprimer** sa dépendance obligatoire pour le développement local déjà autorisé. | Vérifier une mission sans Council et la poursuite d'un travail indépendant pendant une consultation indisponible. |
| Teacher local en attente | `src/evolution/max2-local-teacher-review.js` ; revue locale et file du poste | Créneau monopolisé ; **supprimer** le Teacher local obligatoire et utiliser un seul codeur. | Deux missions indépendantes, attente bornée et absence de second modèle. |
| CPU cooldown ou profil rigide | `src/evolution/max2-plan-cpu.js` ; protection du poste | Reprise retardée ; **remplacer** les délais arbitraires par une admission basée sur ressources mesurées. | Charge réelle, raison affichée et reprise sans refroidissement systématique. |
| Runtime affiché local mais routage incohérent | `src/evolution/max2-runtime-handoff.js` ; sélection et isolation de politique | Moteur désactivé ou fallback distant rapporté ; **simplifier** la sélection et **conserver** LOCAL_ONLY pour le codeur. | Vérifier l'activation réelle et zéro appel Workers AI ; GPT reste un canal distinct autorisé. |
| HTTP 429 Workers AI d'un contrôle média | Chemin historique à recouper ; limitation de quota cloud | Développement local indirectement immobilisé ; **supprimer** cette dépendance sans rapport. | Panne média/429 : mission locale indépendante continue. |
| UI active sans mandat transmis | Parcours historique #3740 à recouper ; contrôle d'autorité | État visuel différent du moteur ; **simplifier** autour de l'état réel et **conserver** l'autorisation MEL. | Test vertical UI → MEL → mandat → exécuteur et diagnostic exact. |
| HTTP 409 D1, baux et mission ACTIVE | Persistance et bail MAX2, notamment `src/evolution/autonomy-runtime-lease.js` ; exclusivité et reprise | Concurrence et reprise ambiguës ; **remplacer** la coordination par une reprise ciblée et un CAS, sans libérer un bail valide. | `tests/gen2/max3-mission-journal.test.mjs` couvre le CAS du journal seulement ; ajouter expiration, concurrence et effet externe incertain. |
| Export D1 long | Parcours historique #2783 à recouper ; maintenance du stockage | Travail indépendant en attente ; **isoler** cette indisponibilité, retry borné et diagnostic. | Export indisponible : tâche indépendante progresse, aucune suppression de données. |
| Preuve de test absente ou GitHub indisponible | Validation historique des preuves, lieu exact à recouper ; éviter un faux succès | Échecs confondus ; **simplifier** le contrat en distinguant preuve absente, invalide et service indisponible. | Preuves réelles liées au SHA ; cas panne GitHub distinct d'un test échoué. |
| `release_in_progress`, historique écrasé, erreur de journal | Supervision et persistance historiques, lieux à recouper ; coordination de release | Réparation interrompue ; **remplacer** les signaux ambigus par des états explicites et **isoler** la télémétrie facultative. | Reprise après interruption, historique conservé et panne de métrique non bloquante. |
| Objectif terminé réapparu | Sélection roadmap historique #3164 à recouper ; reprise automatique | Mission déjà achevée relancée ; **conserver** l'identité et la version de mission. | Une mission vérifiée ne redémarre pas après reprise ou nouvelle sélection. |
| Reprise sans `only_job_id` | Scheduler historique #3125 à recouper ; continuité automatique | Un tick ciblé devient global ; **simplifier** vers une reprise explicitement liée à la mission. | Reprise d'une mission sans déclencher d'autres missions. |
| `COMPUTER_AGENT_TIMEOUT_NOT_CLAIMED`, `RELEASE_BATCH_WINDOW` | Commandes Companion et livraison historiques, lieux à recouper ; échéances et orchestration | Soumission confondue avec exécution et fenêtre arbitraire ; **remplacer** par des reçus corrélés et des expirations explicites. | Tester soumis, accepté, exécuté, vérifié et non-réception ; pas de doublon après timeout. |
| Réponse GPT présente mais non reconnue | Lecteur historique SUPERVISION 4.0, lieu à recouper ; corrélation des réponses | Échange non repris ; **remplacer** par une conversation dédiée et une corrélation robuste, sans protocole de réponse inutile. | Variations de présentation, réponse d'une autre conversation, interruption et absence de double envoi. |
| Contrats MAX1 imposés à MAX2 | Migration historique, lieux à recouper ; compatibilité descendante | Dépendances et exigences héritées ; **supprimer** les contrats MAX2 inutiles, **conserver** seulement les interfaces simplifiant la tranche réelle. | Aucun second modèle ou apprentissage préalable ; test du sélecteur et retour arrière. |
| Inventaire 32→35, colonnes SQLite, `DataCloneError`, modèles obsolètes | PR #4386 et schémas/fixtures associés ; cohérence des données | Fixtures cassées et sérialisation d'objets runtime ; **remplacer** par données sérialisables et schéma réel. | Migration SQLite/D1 réelle, fonctions et connexions exclues des données ; inventaire et configuration vérifiés. |
| Contexte théorique, compteurs tardifs et tokenizer | PR #4399 non fusionnée ; empêcher un dépassement | Limite théorique confondue avec allocation et compteurs post-inférence ; **remplacer** par une admission préalable sûre adaptée à Qwen. | 32 768 déclaré / 16 384 observé, template complet, réserve et aucune estimation présentée comme exacte. |
| `engine_refresh_status=FAILED` et rollback | `windows-companion/MEL-Companion.cs`, rafraîchissement Engine ; intégrité et mise à jour | Cause inconnue et sauvegarde potentiellement effacée trop tôt ; **conserver** intégrité et **remplacer** le diagnostic/rollback défaillant après vérification. | Diagnostics sans secrets, sauvegarde authentifiée jusqu'au heartbeat Engine et rollback réel. |
| CI verte sans mission réelle | CI et déploiement historiques ; contrôle logiciel | Succès technique confondu avec résultat métier ; **conserver** la CI et **ajouter** la preuve verticale réelle. | Une mission MEL → Qwen → édition → test → commit → rapport, puis dix missions consécutives. |
| `action_required` sans jobs | GitHub Actions et politique administrative ; autorisation d'exécution | Aucun journal exploitable ; **conserver** les contrôles et **signaler** le blocage externe, sans correctif spéculatif. | Lire le motif avec les permissions appropriées et vérifier les runs du SHA exact. |

Règle : un incident devient un test ciblé ou une simplification motivée,
jamais automatiquement une nouvelle couche de supervision. Les références
historiques mentionnées dans le commentaire restent à recouper.
