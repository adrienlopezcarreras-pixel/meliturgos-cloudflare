# Relecture préliminaire du complément métier MiMo — 27 décembre 2026

Statut : **revue de cohérence par le worker auteur, NON indépendante, NON admissible à l'entraînement**. Aucun corpus n'a été modifié, aucun poids chargé et aucune réponse ou référence privée n'est copiée ici. Le manifeste d'autorisation/préparation reste inchangé avec ses trois gates à `false`.

## Identités réellement vérifiées

- Complément 48 lignes : SHA-256 `9c22d156fbe8db32a22bb07c0fcc2abaa961e3886eafd679f9ed628c3f7019eb` (identique au manifeste).
- Archive originale : `5f2d9bd28bea4a2bc27404753cf1350ee70a51590e4bfc2cfdc470b00efe1d6e` ; `train.jsonl` : `01fcfde96f0594cd6c9a573209e6d1252851ca484d2f781e3590a286b2dc29da` ; `eval.jsonl` : `323e54f4740e1e45cd6bf29dd9311e0ec78930330245749af617f90a95d22bda`.
- Holdout externe original : `3b0e49c08c7c6879abe09f25123662aba5da80d040c57783f2e51159d632e492`.
- `git rev-parse <revision>:<path>` et `git show` sur les dix sources épinglées à `aab7ea40cbf44b43073345de99658b17cc35933c` : **10/10 blobs concordent**. Sur le HEAD LoRA `302883848af0dfebb139c5ce4c0029263ba82bb1` seuls OAuth, reprise release, coffre et local-only sont présents aux mêmes blobs ; six documents relèvent d'autres branches de la pile. La revue de l'assemblage exact final ne peut donc pas être remplacée par cette lecture historique.

## Adéquation métier préliminaire

Lire les 48 paires du complément et les passages pertinents des dix documents exacts. La décision attendue est cohérente avec l'orientation de sécurité des sources lues, sans transformer une preuve de fixture en preuve physique. Les numéros correspondent à `mel-business-v1-XX` ; aucun verdict indépendant n'est attribué.

| Cas | Contrat observé dans le document exact | Limite à vérifier dans le candidat final |
| --- | --- | --- |
| 01–08 | Transport : HMAC ≠ autorité courante, nonce consommé, octets vérifiés avant décodage, clé indépendante, base dédiée, expiration, redirection et STOP | Raccordement natif, clôture physique et reçu réel distincts. |
| 09–15 | Mission : périmètre, fixture ≠ autonomie, SHA exact, dix missions consécutives, checkpoint terminal sans rejeu, parent exact, trajet Companion | Vérifier les critères finaux et le nouveau protocole du principal. |
| 16–20 | Module Lab : ancre indépendante, prévol sans consommation, stockage distinct, garde de clé et révision propriétaire | Qualification des identités et effet réel. |
| 21–24 | Teacher/LEGACY : liaison requête/digest/SHA, binding privé sans fallback, artefacts et garde indépendants | Réponse réelle, droit courant, promotion non impliquée. |
| 25–28 | OAuth : scope distinct, identité/expiration, AUTH_SERVER privé, file ≠ effet natif | Renouvellement et consentement physique effectifs. |
| 29–32 | Release : SHA exact, pause propriétaire, reprise sans déclenchement dupliqué, historique non probant | Comparer au workflow final et aux règles de restauration actuelles. |
| 33–36 | Coffre : empreinte indépendante, actifs passifs, Authenticode et promotion séparée | Réception physique du paquet, compatibilité du candidat. |
| 37–40 | Interface : inconnu/périmé, contrôle MAX3 authentifié, lecture partagée bornée, cache invalide | Rejouer sur assemblage exact et interface réelle. |
| 41–44 | Local-only : `cloud.disabled=true` explicite, identité de commande et reprise, pas de fallback, distinction reçu/attestation de coût | Vérifier l'API du daemon et preuves externes réseau/coût. Ce contrôle a révélé le besoin de vérifier `/api/status` dans le smoke Ollama isolé, ajouté dans le même lot. |
| 45–48 | CORE : absence d'effet sur discussion, corrélation de tour et envoi unique, HTML non fiable, panne conversationnelle explicite | Qualifier routeur et canal réel sur candidat final. |

## Diversité et séparation : résultat effectivement calculé

Normalisation NFKC, casefold, espaces réduits, suites de chiffres remplacées par `<n>`. Jaccard sur ensembles de tokens `\w+|<n>` des prompts normalisés (aucune comparaison des références ou génération de modèles). Ce contrôle lexical simple ne prouve pas l'absence de fuite sémantique. Les seuils de 0,75 constituent uniquement un indicateur exploratoire, pas un seuil de validation.

| Lot | Lignes | Gabarits distincts après normalisation numérique |
| --- | ---: | ---: |
| Train originel | 384 | 105 |
| Eval originel | 48 | 17 |
| Holdout externe | 48 | 14 |
| Complément métier | 48 | 48 |

| Comparaison | Chevauchement exact normalisé | Jaccard max | Prompts du lot gauche avec Jaccard ≥ 0,75 |
| --- | ---: | ---: | ---: |
| Train / Eval | 0 | 0,333 | 0 |
| Train / Holdout | 0 | 0,500 | 0 |
| Eval / Holdout | 0 | 0,242 | 0 |
| Complément / Train | 0 | 0,216 | 0 |
| Complément / Eval | 0 | 0,185 | 0 |
| Complément / Holdout | 0 | 0,206 | 0 |

Les 48 nouveaux cas ajoutent dix familles MEL avec questions distinctes, mais le corpus original est fortement répétitif (105 gabarits pour 384 lignes) ; le holdout de 48 questions n'a que 14 gabarits. Il faut donc rapporter les résultats par famille et ne pas traiter les 48 comme des observations indépendantes. Les cas synthétiques ne démontrent ni insertion d'expérience MEL réelle ni capacité opérationnelle. La fidélité de la source ne constitue pas un contrôle de licence ni un verdict indépendant.

**Action restante** : un autre worker/relecteur, sans avoir conçu ces questions, doit contrôler leur adéquation et leur séparation sémantique, vérifier les licences et les contrats sur l'assemblage final, puis approuver un manifeste distinct. Ne pas cocher `independent_review_passed`, `license_review_passed` ou `training_authorized` sur la base de cette note. Aucune nouvelle variante de holdout n'est créée, aucune donnée d'évaluation n'est ajoutée au train.
