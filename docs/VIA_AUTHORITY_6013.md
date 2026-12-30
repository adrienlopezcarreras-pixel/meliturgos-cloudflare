# VIA ONE 6.0.13 · Autorité de décision

Le service conserve un mandat et la décision correspondante pour un seul dossier de qualification. Son opérateur doit pouvoir refuser, ajourner ou faire révoquer ce mandat indépendamment de la préparation du lot et de MEL-Signature. La création du registre laisse les trois autorisations de signature, d’activation et de publication à `false`. Elles le restent même après un avis favorable.

## Ouverture du dossier

Le [parcours de revue](WINDOWS_SIGNING_QUALIFICATION_4403.md#parcours-de-la-demande-de-signature-de-qualification) fournit les 52 pièces, l’EXE avant signature et le rapport final au format JSON compact produit par le mode `--worker`. Conserver uniquement la seconde ligne JSON, en UTF-8 sans BOM, avec au plus une fin de ligne LF ou CRLF. Le service exige la lecture de l’EXE et des 33 ressources. Il reconstitue le rapport à partir des pièces et des priorités en utilisant le lecteur de #4432. Il ne garantit pas l’identité du modèle ayant classé les réserves.

Un fichier facultatif de compléments peut contenir des observations plus récentes. Le journal en conserve l’empreinte. L’opérateur examine les originaux séparément. Un contrôle sur VM et un résultat déclaré par le propriétaire ne valent pas une attestation du poste.

Avec Node 22.13 ou supérieur et des chemins locaux absolus, dans une zone privée isolée des répertoires d’entrée, le responsable du dossier peut préparer un registre en attente. L’exemple suppose que les variables contiennent les chemins vérifiés par cet opérateur.

```powershell
node .\tools\via-one\via-decision-authority.mjs init "$registre" "$dossier" "$exe" "$rapport" "$complements"
node .\tools\via-one\via-decision-authority.mjs inspect "$registre" "$dossier" "$exe" "$rapport" "$complements"
```

Omettre le dernier argument si aucun complément n’est fourni. Le fichier du registre doit être nouveau lors de l’initialisation. `inspect` vérifie la correspondance avec le dossier. La console ne reçoit ni annuaire d’autorité ni identité à enregistrer. Elle indique donc `AWAITING_AUTHORITY`, même si des événements existent déjà. Pour lire la décision courante, seul le service de l’opérateur disposant de son annuaire fait foi. Une erreur de lecture impose l’arrêt.

## Service administré séparément

L’opérateur utilise [openViaAuthority](../tools/via-one/via-decision-authority.mjs) dans son processus de confiance. Il contrôle les chemins, l’horloge, l’accès aux pièces, le stockage et le transport. Le processus du préparateur, le worker documentaire, le propriétaire de l’autorisation ponctuelle et le signataire ne disposent d’aucun droit d’écriture dans cette zone. Un registre préparatoire transmis par un autre poste reste une pièce de travail. L’opérateur recrée et compare le dossier à partir des originaux puis initialise son propre registre unique.

La fonction prend `directory`, `hostPath`, `reportPath`, `supplementPath` facultatif, `path` pour la base, `create` et le lecteur synchrone `currentPolicy` de l’opérateur. Les paramètres de confiance sont fixés par son application, hors de toute requête. Le résultat expose `dossier`, `status()`, `submit(line, record)` et `close()`. La soumission reçoit le message signé et un tampon contenant la pièce d’origine de 1 à 65 536 octets. Le service vérifie son empreinte lors de la soumission. L’opérateur archive et contrôle ensuite les originaux dans son propre système protégé. Les lectures ultérieures vérifient les événements signés et le dossier documentaire, sans rouvrir ces originaux.

Le lecteur retourne `null` en l’absence d’habilitation. Sinon il fournit les éléments suivants.

- Le périmètre `VIA_ONE_6013_HOST_REVIEW`, sa révision entière positive, les bornes `validFrom` et `validUntil` en millisecondes UTC, la séparation vérifiée et l’état de retrait.
- Les identités distinctes de l’autorité de mandat et du réviseur, leurs clés **publiques** Ed25519 au format KeyObject et les empreintes SHA-256 SPKI DER épinglées hors requête. Le réviseur est une personne ou un service GPT administré indépendamment.
- Les identifiants stables du préparateur, du signataire, de l’approbateur propriétaire et du worker documentaire, ainsi que l’empreinte de la clé publique du propriétaire. La séparation des comptes, des administrateurs et des moyens de révocation doit être vérifiée hors du logiciel. Un nom différent ou une autre conversation GPT ne la prouve pas.

Le [registre](../tools/via-one/via-decision-register.mjs) fixe les champs, la représentation et les rôles. Chaque événement signé engage le dossier, la politique, l’empreinte précédente, l’action, la référence et l’empreinte de sa pièce, ainsi que ses bornes de temps. L’annuaire et les événements antérieurs sont relus dans une transaction. Une identité retirée, une pièce modifiée ou une confirmation incohérente ferme le traitement. Les identifiants et références sont publics et non sensibles dans le périmètre de l’opérateur. Les événements réels restent privés.

| État ou opération | Signification |
|---|---|
| AWAITING_AUTHORITY | Aucun annuaire indépendant utilisable dans cette session |
| PENDING | L’annuaire est présent et le mandat reste à recevoir |
| MANDATE | L’autorité affecte le dossier au réviseur indépendant. L’état devient MANDATED |
| FAVOURABLE, DECLINED, DEFERRED | Une seule décision du réviseur, dans la fenêtre du mandat |
| REVOKE | L’autorité révoque le mandat avant ou après décision. L’état REVOKED est terminal |
| EXPIRED | Le mandat ou la décision a expiré dans un annuaire encore valide |

Un annuaire hors période bloque la lecture avec `VIA_AUTHORITY_EXPIRED`. Une décision ajournée ou refusée ne peut pas être écrasée. Toute nouvelle instruction est un nouveau dossier dont l’autorité contrôle la filiation. En cas d’indisponibilité ou de retrait, l’opérateur bloque l’utilisation des avis et révoque séparément toute attestation Windows concernée. Les accès au stockage et la détection d’une restauration d’un ancien journal relèvent du système de l’opérateur. SQLite seul ne prouve pas ces propriétés.

## Annuaire externe sur volume protégé

Le [lecteur d’annuaire](../tools/via-one/via-decision-directory.mjs) fournit une implémentation du lecteur `currentPolicy` pour un opérateur disposant d’un volume privé administré séparément. Le service appelle `openViaOperator(chemins, racine)`. Il fixe tous les chemins lui-même. Le journal et les entrées restent dans des répertoires disjoints de la racine de confiance. La fonction déduit l’empreinte du dossier des pièces relues. Elle ignore toute propriété `currentPolicy` passée avec les chemins. Elle ne modifie aucun fichier d’annuaire.

L’opérateur contrôle les droits, la protection contre la restauration d’une ancienne version, la révocation et la prise en compte immédiate des retraits. Il confronte les rôles, les trois empreintes de clés publiques et le contenu du document aux enregistrements de son organisation avant de publier une révision. La vérification logicielle ne démontre ni l’indépendance des administrateurs ni la fraîcheur d’un volume restauré. Une branche administrée par le préparateur ne peut pas servir de référence de confiance.

### Format lu

Le volume contient une révision courante par dossier. Les deux fichiers sont des objets JSON compacts en UTF-8, sans BOM ni fin de ligne, de 8 192 octets maximum. L’ordre des champs est fixé par les listes suivantes. Les empreintes SHA-256 sont en hexadécimal minuscule.

- `current.json` contient dans l’ordre `schema` (`via.authority.head.v1`), `case_sha256`, `revision`, `document_sha256`, `issuer_sha256`, `reviewer_sha256`, `owner_sha256`, `separationVerified`, `revoked`. Ce fichier est la référence protégée, indépendante des données que soumet le demandeur.
- `<document_sha256>.json` contient dans l’ordre `schema` (`via.authority.directory.v1`), `scope`, `case_sha256`, `revision`, `validFrom`, `validUntil`, `issuerId`, `issuerSpki`, `reviewerId`, `reviewerSpki`, `reviewerKind`, `preparerId`, `signerId`, `ownerId`, `ownerKeySha256`, `documentaryWorkerId`, `signature`. Les deux clés Ed25519 sont publiques, au format SPKI DER encodé en base64 standard avec padding. Leurs empreintes portent sur le DER brut. La signature de l’autorité de mandat, en hexadécimal minuscule, porte sur les octets UTF-8 de `JSON.stringify` de l’objet sans le champ final `signature`. L’empreinte du document couvre le fichier entier avec cette signature.

L’opérateur expose le document avant de remplacer atomiquement la référence protégée. La valeur JSON littérale `null` dans `current.json` ou l’absence explicite d’opérateur (`racine === null`) conserve l’état `AWAITING_AUTHORITY`. Une panne de lecture, un document non conforme ou un retrait entraîne un arrêt. Le registre contrôle les périodes, les rôles et les événements, puis relit la politique avant de valider la transaction. Un changement de politique ne transfère aucun mandat antérieur.

Un annuaire vérifié sans mandat donne `PENDING`. Il ne permet aucune signature. Le contrat de Windows et la responsabilité d’attester la décision restent ceux de #4431.

## Limites de l’intégration

Le registre ne possède aucune clé privée. Il ne produit pas de reçu `via.one.host-only-review.v1`, ne change pas HKLM et n’active aucun exécutable. L’autorité habilitée contrôle séparément le document original du réviseur et son attestation protégée conformément à #4431. Aucun hash de dossier, d’événement ou de rapport ne doit être utilisé à la place de celui de l’avis original. La décision, la signature à usage unique du propriétaire, la signature Authenticode de l’hôte, les contrôles du fichier définitif et la publication restent des opérations distinctes.

## Vérification

Les matrices Windows et Linux de `via-review-ci.yml` exercent le registre avec des identités jetables sur des cas fictifs. L’horloge des tests de mandat est fixée en 2000. Le contrôle des véritables pièces privées doit rester hors du dépôt et de la CI publique.
