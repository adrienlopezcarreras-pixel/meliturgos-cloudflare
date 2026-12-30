# Qualification Git MAX3 en laboratoire

Chaque édition nécessite une nouvelle commande. Le dossier de revue reprend les entrées de `prepareLabMissionDraft` et ajoute ensemble `reviewedProposal` (les cinq champs de la proposition validée par l’intégrateur) et `signerFingerprint` (empreinte SSH SHA256). Les deux signatures Ed25519 existantes couvrent respectivement le plan et le provisionnement du dossier exact. Une approbation MiMo antérieure ne permet aucune signature Git. Le champ `max3_coder_result.source` indique la revue du dossier. Il ne prouve aucune inférence physique.

## Préparation par l’intégrateur

- Reconstituer le paquet depuis le SHA intégré. Renouveler la signature Authenticode du moteur, les inventaires, les empreintes des scripts et les contrôles Defender. Inclure les deux nouveaux modules JS et Acorn 8.15.0 dans les dépendances épinglées.
- Conserver les identités distinctes exigées par le lanceur. Le worker de signature doit être un compte standard isolé et qualifié pour le lancement, la base privée et la signature SSH. Ne jamais donner au compte des tests un accès à sa clé, à son agent, à son profil ou au dépôt privé. Si MEL-Signature ne satisfait pas ces conditions, bloquer la qualification.
- Le compte Companion utilise le dépôt en lecture seule `C:\Program Files\MEL-MAX3\audit-runner`. Vérifier les ACL, les exécutables Node et Git, la dépendance Acorn et les fichiers bruts sans conversion CRLF. HEAD correspond au SHA worker. La branche locale candidate pointe vers la base approuvée. Le répertoire temporaire du laboratoire doit permettre une copie jetable. Les tests s’exécutent sous le compte Companion. Ce dispositif n’assure pas une isolation réseau ou une séparation supplémentaire entre les tests et ce compte.
- Le compte worker utilise exclusivement `audit.git`, dépôt nu privé voisin de la base SQLite, sans alternates, scripts auxiliaires ni configuration externe. Vérifier la provenance et les ACL du dépôt et des outils Git pour Windows. Préparer la même branche locale et le même objet de base. La configuration locale doit contenir `remote.origin.url` au format HTTPS GitHub avec suffixe .git, `max3.signerFingerprint`, `user.signingkey` absolu hors dépôt et `gpg.ssh.allowedSignersFile` privé. La signature doit fonctionner sans interaction. Aucune actualisation distante ou publication n’est effectuée. Revalider la tête distante avant intégration.

## Preuve des tests

Companion demande un rapport TAP pour chaque commande de test. Il refuse un rapport vide, incomplet ou comportant des échecs, annulations, tests ignorés ou TODO. Pour chaque suite, le reçu contient son nom, son nombre de tests réussis et le SHA-256 du rapport TAP décodé en UTF-8 et sans espace final. Le message signé contient le champ `MAX3-Tests-SHA256` calculé sur ces triplets ordonnés. Le worker vérifie le contrat et la liaison au commit sans exécuter le code candidat. Cette preuve repose sur le processus Companion authentifié et son environnement de confiance. Elle ne constitue pas une attestation matérielle. Un reçu ancien sans ces données est refusé.

## Reprise

Le serveur contrôle la connexion HTTP du résultat et sa limite de 20 secondes en plus des échéances du propriétaire. Une déconnexion constatée avant signature bloque celle-ci. Une interruption pendant la signature peut laisser un objet en attente. Aucun succès SQLite ne doit être déduit de sa présence. La vérification terminale lit les objets existants, compare le changement exact et refuse tout objet manquant sans le recréer.

Le worker reconstruit l’arbre autorisé sans checkout. Le reçu Companion authentifié lie les tests au même arbre. La référence privée `refs/max3-pending/<commande>` réserve la signature. Si elle pointe encore sur la base, le résultat de la signature reste incertain et exige une inspection. Ne pas supprimer la réservation ni rejouer le lancement. Un objet signé en attente peut être revérifié sous autorité encore valide. Seule la référence `refs/max3/<commande>` vérifiée avec le reçu SQLite SUCCEEDED confirme la réussite. Un ACK perdu ne permet pas une seconde prise de commande. Après expiration ou arrêt, conserver les journaux et examiner les preuves hors ligne.

## Vérification de Git dans le profil Windows isolé

Le processus PowerShell 5.1 du laboratoire reçoit uniquement `PATHEXT=.EXE` et un `PATH` limité au répertoire système. Vérifier la sortie standard et le code de retour de Git dans cet environnement. Une sortie absente peut déclencher `MAX3_EXECUTOR_SHA_MISMATCH` avant la signature, même si le SHA demandé est correct.

Si Git refuse la propriété du dépôt de tests, vérifier le propriétaire administrateur, les ACL en lecture seule et la révision du dépôt. Déclarer uniquement le chemin exact `C:/Program Files/MEL-MAX3/audit-runner` dans le fichier `profile/.gitconfig` du laboratoire. Le profil Windows ordinaire ne sert pas au moteur. Conserver les contrôles des six fichiers et ne jamais autoriser tous les dépôts.

## Essais isolés

Exécuter en série sous Bash, port de boucle locale 17693 libre, avec Node 24, Git et OpenSSH.

```sh
MAX3_LAB_HTTP_AUTHORITY_FIXTURE=1 node --test --test-concurrency=1 tests/max3-lab-command-{auth,database,dispatch,worker}.test.mjs tests/max3-lab-{mission-draft,git}.test.mjs tests/domain-audit.test.mjs tests/outcome-loop.test.mjs tests/architecture-audit.test.mjs tests/ui-production-audit.test.mjs tests/development-audit.test.mjs tests/workers-ai-catalog-proposals.test.mjs tests/life-contingency.test.mjs tests/predeploy-d1-restore-proof.test.mjs tests/self-audit-deep.test.mjs tests/autonomy-readiness.test.mjs
```

Pour chacun des dix contrats, le test ferme SQLite et lance un second processus Node. Celui-ci relit le plan et le reçu sur disque et vérifie la signature Git. Le test compare les octets de la base avant et après lecture et vérifie que la même approbation encore valide ne peut pas être réservée une seconde fois.

Les identités de test sont éphémères. Les mesures et le superviseur y sont simulés. La vérification Windows des comptes, du job natif, des ACL, de STOP et des dix missions appartient à l’intégrateur.
