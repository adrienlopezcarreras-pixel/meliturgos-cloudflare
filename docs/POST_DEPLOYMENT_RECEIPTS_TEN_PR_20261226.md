# Suivi de release et recettes post-déploiement — 10 PR

Périmètre : #4401, #4402, #4403, #4404, #4406, #4410, #4411, #4412, #4413, #4414.

Ce document regroupe les obligations qui n'ont de sens qu'au moment de la release ou après sa publication. Il n'autorise ni fusion, ni déploiement, ni activation, ni modification du système. Aucun workflow ou comportement du produit n'est modifié. Les recettes pouvant être faites sur un candidat isolé et les préconditions de sécurité restent dans les PR métier.

## Obligations de release (hors compteur de préparation des PR métier)

- [ ] Consigner une décision explicite de release du propriétaire sur les versions qualifiées (#4401, #4402, #4406, #4413). Aucune autorisation d'activation implicite ; STOP et les gardes restent en vigueur.
- [ ] Consigner les références des fusions et de la release réellement autorisée, la preuve de sauvegarde et l'identité des versions servies (#4406). Un échec ou une absence de preuve reste bloquant pour la release ; aucune opération non qualifiée.

## Recettes strictement post-déploiement

- [ ] Comparer en lecture seule les versions effectivement servies et les preuves de provenance aux versions approuvées (#4401, #4402, #4403, #4404, #4406, #4410, #4411, #4412, #4413, #4414).
- [ ] Consigner les constats de disponibilité et d'état D1/Companion, et vérifier que MAX2 reste retiré, que STOP/pause et les autorisations sont respectés (#4406, #4404). Aucun changement d'état demandé par ce contrôle. Vérifier aussi les constats de récupération **de la version réellement publiée**, en lecture seule et uniquement si une récupération autorisée a effectivement eu lieu ; aucune récupération de production à déclencher pour cocher cette case. Les essais de récupération sur le candidat isolé, le plan de retour et les preuves pré-release de STOP/pause demeurent dans #4406.
- [ ] Consigner la recette utilisateur du parcours complet dans l'application effectivement déployée (#4411). Elle ne remplace ni la recette physique du candidat ni la validation du modèle exact.
- [ ] Consigner les résultats de la recette de l'interface et de la disponibilité des modules réellement publiés (#4412, #4413), sans action modifiant les autorisations ou les états de contrôle.
- [ ] Réconcilier le compte rendu post-release, les liens vers les preuves et les éventuels écarts (#4410, #4414). Ne pas assimiler un état non testé à un succès.

## Préconditions non transférées

Signature et provenance exactes, isolation physique et qualification du candidat, CI de l'arbre final, examen d'intégration, autorisations, refus par défaut, STOP et guards de release restent obligatoires et indépendants. Une preuve simulée ne valide pas une recette physique. Cette PR ne constitue aucune preuve d'achèvement de ces préconditions. Aucune case de cette liste ne peut être cochée avant l'observation correspondante.


## Rapprochement des suivis parallèles #4416 et #4417

Cette PR est proposée comme suivi transversal unique (première ouverte), sans réécrire les preuves historiques ou autoriser une opération. Les documents #4416 et #4417 ont explicité les exigences suivantes ; elles sont toutes conservées ci-dessous. Le retarget d'une branche empilée, la revue finale et les qualifications possibles sur candidat isolé restent des opérations préalables, non reportées après promotion.

| PR | Release / constat après promotion | À terminer avant promotion |
|---|---|---|
| #4401 MAX3 | Décision propriétaire de fusion/release et activation MAX3 séparée ; aucun STOP levé implicitement. | Runner, dix missions réelles en laboratoire autorisé, transport, isolation, signataire Git, revue et CI exactes. |
| #4402 MEL CORE | Décision explicite de release et recette du chat propriétaire/routes réellement servies. | Environnement physique isolé, six scénarios du chat sur candidat, zéro surcoût, gardes STOP. |
| #4403 signature | Vérifier les octets distribués, Authenticode et provenance exactes ; aucune clé laboratoire utilisée en production. | Qualification réelle de la chaîne de signature et isolation de la clé. |
| #4404 Companion | Vérifier package signé réellement distribué/installé et coexistence en production après autorisation. | Admission physique, superviseur, moteur, transport authentifié, STOP/révocation et coexistence isolée. |
| #4406 retrait MAX2 | Sauvegarde préalable, fusion/promotion ordonnée, preuve Worker exact, D1/R2/Companion, PAUSED/STOP, absence de redémarrage MAX2 ; récupération seulement si autorisée. | Réconciliation intégrée, CI, récupération sur candidat et recette OAuth/consentement. |
| #4410 Council | Rapprocher preuve de release effective du candidat Module Lab réel et décision distincte d'activation/enregistrement du registre et vérité roadmap GEN2-16. | Génération locale isolée, STOP, candidat et commit exacts, tests/sandbox/sécurité/provenance, refus par défaut, Teacher externe facultatif et qualification ChatGPT/Companion. |
| #4411 Code/MiMo | Valider le parcours complet du modèle exact dans l'app publiée, sans fallback Qwen. | Relecture intégrée, gardes release et qualification sur candidat isolé. |
| #4412 UI | Constat des statuts et commandes effectivement servis, sans modification de production non autorisée. | Recette Adrien, intégration/retarget selon dépendances, résolution des blocages et contrôles STOP. |
| #4413 VIA | Vérifier distribution/actualisation moteur final approuvé et signé, engine_refresh_status réel, parcours projets/MiMo/Companion et modules publiés. | Compilation, Defender, provenance, signature, recette côte à côte, compatibilité, modules, parcours projets et ergonomie, diagnostic refresh et CI physique du candidat. |
| #4414 LoRA | Décision de fusion/release puis activation séparée ; absence de réactivation de l'ancienne chaîne. | Prévol GPU réel, corpus/holdout, entraînement et benchmark, conversion, réception Companion, registre/UI et revue intégrée. |

### Ordre opérationnel et preuve attendue

1. Confirmer les dix HEAD exacts, leurs dépendances, la revue intégrée et les CI de l'arbre assemblé. Fermer uniquement les préconditions réellement qualifiées. Obtenir l'autorisation de release du propriétaire pour le périmètre et le SHA, sauvegarder et vérifier une possibilité de récupération préqualifiée.
2. Exécuter uniquement le parcours canonique de fusion/promotion sous les gardes existants. Consigner ordre, SHA de chaque fusion, SHA final, run/attempt, attestations de package et décision propriétaire. Aucun force-push, aucune promotion prématurée, aucun contournement.
3. Vérifier Worker/versions réellement servis, D1/R2, Companion, signature et provenance, stabilité STOP/PAUSED et autorisations, absence de réactivation MAX2/Council. Documenter les anomalies ; récupération/rollback uniquement si autorisé, sans effacement, rejeu aveugle ou modification de poste hors fenêtre autorisée.
4. Recetter les parcours effectivement publiés (MEL CORE, Code/MiMo, VIA/projets, Companion et UI), rapprocher la preuve de release Module Lab, et vérifier la configuration LoRA. Activation MAX3/LoRA et registre distincte de la publication, soumise à une décision explicite et aux protections existantes.

Chaque reçu doit préciser SHA, run/attempt le cas échéant, horodatage, source, résultat, anomalies, autorisation et impact. Une case reste ouverte jusqu'au constat correspondant. Ne pas fusionner cette PR documentaire comme déclencheur de la production. XP MEL : NON.


## Cadre de qualification supervisée sous STOP — 31 décembre 2026

**Statut : cadre documentaire de recette prêt pour revue, IN_PROGRESS pour l'acceptation réelle.** Ce registre est le seul suivi transversal ; il n'ajoute pas de route, de job, de workflow, de permission, de moyen d'exécution ou de voie de production. Il ne constitue ni une autorisation de lancement ni une dérogation à STOP. Le propriétaire conserve le contrôle de chaque décision. La clé reste hors périmètre : ne pas lire, copier, exporter, utiliser, remplacer ou modifier de clé. Ne pas altérer les magasins de confiance. Préserver l'installation et les données de production, sans lancer MAX, modifier le contrôle, ni activer un modèle, un agent ou un adaptateur. Les autorisations/certifications de signature existantes ne sont pas rejouées.

### Admission et critères d'acceptation

1. **Identifier** le seul objectif concerné, le SHA exact du composant examiné, le contexte de preuve (production réelle, laboratoire isolé, CI ou historique), les autorisations déjà applicables et le reçu attendu du contrat existant. Une preuve valide déjà disponible n'est pas rejouée. Une incompatibilité de provenance, une autorisation absente, une confiance refusée ou un état de sécurité incompatible donnent BLOCKED, jamais PASS.
2. **Observer sous STOP** uniquement les reçus en lecture seule et les résultats antérieurs qui correspondent à l'objet du contrôle. Si une vérification impose une action réelle non admise par les protections existantes, ne pas la lancer. Les observations dans un environnement isolé ne sont permises que dans son périmètre de qualification autorisé, sans accès ni effet sur l'installation productive, les comptes, les données privées ou les systèmes tiers. Aucune action native, transfert externe ou commande autonome n'est implicite.
3. **Consigner** pour chaque contrôle dans ce suivi : identifiant, périmètre prévu, SHA, horodatage, source exacte (run/job/artefact ou audit existant), constat observable, limite, autorisation applicable et résultat indépendant. Utiliser uniquement des reçus authentiques expurgés ; ne jamais écrire ni accepter une preuve synthétique comme preuve de production. N'inclure ni clé ni jeton ni donnée personnelle.
4. **Réconcilier** avec le contrôle canonique de la roadmap. Un succès sur un autre SHA, un autre appareil, une simulation, un contrat CI ou un ancien état de production ne vaut pas une nouvelle preuve de fonctionnement. Seul le reçu canonique admis et récent permet DONE_VERIFIED. Ne pas modifier D1, la roadmap ou le compteur au titre de ce document. Garder les catégories séparées : PASS_DOCUMENTARY, PASS_ISOLATED, PASS_LIVE_CANONICAL, BLOCKED, RETIRED_HISTORY ; les deux premiers ne signifient pas DONE_VERIFIED.
5. **Clôture supervisée** : un contrôleur humain relit la preuve et son périmètre, conserve le lien et ferme uniquement la case effectivement prouvée selon le processus existant. Une décision ultérieure de mise en service demeure indépendante. Aucun mécanisme alternatif ne peut fabriquer, injecter ou accepter un reçu au nom d'un agent autonome.

### VIA / Firefox : preuves déjà acquises, aucune répétition

- [Diagnostic certificat 52930228898](https://github.com/adrienlopezcarreras-pixel/gamedev-private-builds/actions/runs/52930228898/job/163870970895) : exact hôte signé `63c77025d605603a50cd19b6dd12b77a3a36bbea6986adc0f46e52a2e8a769af`, signataire conforme, motif UntrustedRoot sur VM, aucun timestamp. Le diagnostic est clos, pas la décision de confiance indépendante. Aucun import de racine ni utilisation de clé. La question de provenance de l'autorisation reste indépendante.
- [Defender 52867600799](https://github.com/adrienlopezcarreras-pixel/gamedev-private-builds/actions/runs/52867600799) : scan indépendant du binaire exact réussi, distinct de la confiance du certificat. Ne pas relancer.
- [Firefox réel 51999116862](https://github.com/adrienlopezcarreras-pixel/gamedev-private-builds/actions/runs/51999116862/job/160774909900) : XPI 4.2.8 `b24dcf1c2cdd7f20053d7b4f76d0e096fd94c29d0047ec516c8e2ee69e49f37e`, signéState=2, installé, actif après redémarrage, sans registre natif ni envoi réel. Ne pas refaire l'installation isolée.
- 39 tests Windows et 33 ressources : résultats déjà consignés dans #4413/#4415. Ne pas relancer par défaut.
- **Reste seulement** : qualification de l'association native du candidat définitif avec Firefox dans un environnement de recette déjà approuvé, par observation de l'identité exacte des deux composants, de leur état de connexion et du maintien des refus prévus sous STOP. Une observation de Firefox ou de l'ancien moteur 1.5.50 n'est pas une preuve du moteur 1.5.53. Ne pas exécuter un candidat tant que les conditions de confiance, provenance et admission applicables à cet environnement ne sont pas établies. Ne pas envoyer de commande réelle ni activer le contrôle du PC sous prétexte de recette. Résultat actuel : BLOCKED, non exécuté.

### Inventaire exhaustif des 71 objectifs du relevé officiel

Source de vérité : [mesure production du 30 décembre, 52774927326](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/actions/runs/52774927326/job/163349073459), SHA déployé `ec2306111599f28a14b69779385154e8c58b116c`, 99/170. Population restante : 37 sans preuve, 27 déclarées, 6 partielles, 1 échec. La liste ci-dessous contient 71 IDs uniques ; les catégories décrivent les types de preuve nécessaires, pas l'état DONE.

| Lot | Nombre | Traitement autorisé sous STOP |
| --- | ---: | --- |
| Diagnostics existants | 9 | Relecture des audits réels et blocages. Le récertificateur canonique refuse son exécution sous STOP ; aucun appel forcé. |
| Recettes manquantes | 31 | Rapprocher uniquement les preuves existantes avec les contrats. Une recette non implémentée ou dépendante d'une action non admise reste ouverte. |
| Contrats logiciels | 28 | Rapprocher livraison et CI exacte, distinguer la recette physique, modèle ou externe ; aucun statut de production extrapolé. |
| Historique retiré | 3 | Conserver hors file active ; aucun réveil Council, aucune suppression historique ou changement du dénominateur. |

**Diagnostics (9)** : `GEN2-22`, `GEN2-28`, `GEN2-53`, `MEL-AUG-02`, `MEL-COUNCIL-03`, `MEL-EVOL-03`, `MEL-MEM-06`, `MEL-SEC-04`, `GEN2-10`.

**Recettes manquantes (31)** : `GEN2-06`, `GEN2-16`, `GEN2-17`, `GEN2-29`, `GEN2-30`, `MEL-AUG-01`, `MEL-CODE-03`, `MEL-MEDIA-02`, `MEL-MEM-07`, `MEL-MEM-08`, `MEL-REL-02`, `MEL-RES-01`, `MEL-SOV-02`, `MEL-UI-05`, `MEL-VOICE-02`, `GEN2-08`, `GEN2-21`, `GEN2-23`, `GEN2-24`, `GEN2-33`, `GEN2-35`, `GEN2-39`, `GEN2-47`, `GEN2-63`, `MEL-CONN-03`, `MEL-DEVICE-01`, `MEL-DREAMINA-01`, `MEL-SEC-03`, `GEN2-34`, `GEN2-41`, `MEL-RES-04`.

**Contrats logiciels (28)** : `MEL-FOUNDER-01`, `MEL-FOUNDER-03`, `MEL-UI-AUDIT-01`, `MEL-UI-AUDIT-02`, `MEL-UI-AUDIT-03`, `MEL-UI-AUDIT-04`, `MEL-UI-AUDIT-06`, `MEL-CHAT-01`, `MEL-CHAT-02`, `MEL-CHAT-03`, `MEL-CHAT-04`, `MEL-CHAT-05`, `MEL-CHAT-06`, `MEL-CHAT-07`, `MEL-CHAT-08`, `MEL-FOUNDER-05`, `MEL-FOUNDER-06`, `MEL-FOUNDER-08`, `MEL-MANIFEST-05`, `MEL-MANIFEST-06`, `MEL-MANIFEST-07`, `MEL-MANIFEST-08`, `MEL-UI-AUDIT-05`, `MEL-LORA-CHAT-01`, `MEL-LORA-MODE-01`, `MEL-MANIFEST-01`, `MEL-MANIFEST-04`, `MEL-UI-AUDIT-07`.

**Historique retiré (3)** : `GEN2-05`, `MEL-COUNCIL-01`, `MEL-COUNCIL-02`.

### Reçus disponibles et blocages résiduels

- GEN2-33 : [preuve connexions 52770299724](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/actions/runs/52770299724/job/163339804025) Gmail, Calendar, Tasks, Drive 4/4 réels sur SHA servi. Référence à rapprocher selon contrat, sans mutation de registre. GEN2-34, GEN2-35, MEL-CONN-03 : Outlook, OneDrive, Yahoo false ; SharePoint exclu de la qualification zéro euro. Ne pas utiliser de compte tiers ou d'autorisation non fournie.
- GEN2-47 et MEL-SEC-04 : [preuve de sauvegarde/restauration liée à la release, contrôle final PAUSED/MAX false](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/actions/runs/52770299724/job/163333104467). Ni export mémoire distinct ni contrôle canonique d'arrêt complet ne sont déduits.
- MEL-REL-02 et MEL-SEC-03 : [CI exacte 1450/1450 fichiers](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/actions/runs/52867149763/job/163663177618) du candidat `dec7e1837a6b25389a72a4a378016ecdc54bbf93`, candidat non promu ; preuve logicielle et non activité du bus productif.
- MEL-AUG-01 et GEN2-22 : #4442 et #4443 fusionnées, preuves de correction exactes déjà acquises ; conserver les résultats historiques. Le résultat de production du candidat n'est pas attesté.
- [Garde du récertificateur sur production](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/ec2306111599f28a14b69779385154e8c58b116c/src/roadmap/runtime-recertification.js#L154-L159) : `ROADMAP_RECERTIFICATION_OWNER_CONTROL` en PAUSED/STOP ou MAX désactivé. Même blob sur le candidat. [Contrat d'audit et preuve](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/ec2306111599f28a14b69779385154e8c58b116c/src/roadmap/runtime-recertification.js#L184-L195) exige un audit réel. Les 9 diagnostics et MEL-CHAT-04 ne peuvent être certifiés en passant outre le refus. Aucun changement de ce garde, aucune voie parallèle d'admission.

**Résultat du cadre : 71/71 objectifs inventoriés, 0 nouvel objectif de production certifié.** Toute preuve non disponible reste BLOCKED ou IN_PROGRESS dans son périmètre. Une recette supervisée ne peut pas apporter une preuve réelle si les autorisations, la provenance, l'environnement ou le reçu déclenchant la vérification manquent. Cette procédure ne libère ni le candidat, ni la production, ni l'autonomie. XP MEL : NON (règles de preuve, isolement, STOP et convergence déjà existantes).
