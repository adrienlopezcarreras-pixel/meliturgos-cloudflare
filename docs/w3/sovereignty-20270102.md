# MEL-SOV-01 · portée de la preuve au 2 janvier 2027

Le relevé historique des [170 objectifs](roadmap-20270101.md) et le [rapprochement des tests](tests-20270101.md) restent datés du 1er janvier. Les 170 identifiants, leurs déclarations et les 57 liens de dépendance concordent avec le registre d7d983b2514e631a3c8892784ef665d96767ffb0. Aucun nouveau total de production ne découle de cette comparaison.

- [Publication #1741](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/actions/runs/53221255790/job/164812190769), 00 h 21 UTC. Le rapport technique compte 5 couches prêtes sur 10. Les preuves runtime, database, source_control, ci_cd et backup_restore ont expiré (PROOF_EXPIRED).
- [Contrôle de 03 h 23 UTC](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/actions/runs/53241637031/job/164878058344). Les mêmes couches manquent, HTTP 409 MEL_SOV_01_INCOMPLETE. Ce constat concerne les preuves de remplacement des fournisseurs. Il ne démontre ni une panne de ces services ni la répartition du trafic.
- En isolation, le contrôle logiciel sovereignty.regeneration.verify valide un exemple de bundle. Le classificateur acceptait ce seul succès même si le registre était absent. L'état actuel du snapshot propriétaire reste à vérifier.

La lecture de MEL-SOV-01 conserve le test du bundle et demande aussi les dix couches indépendantes du registre existant. Chaque preuve doit correspondre au SHA servi et aux sept jours observés, rester valide, sans coût ajouté, et satisfaire les contrôles de couverture et d'architecture. Le critère de SHA sur chaque couche est propre à la certification de la roadmap. Le statut de publication historique reste inchangé.

Un seul SELECT supplémentaire, sans initialisation de table, sans lancement de contrôle fournisseur et sans exposition des paramètres. Avec seulement le test logiciel réussi, le résultat est PARTIAL_LIVE. La revalidation des fournisseurs appartient à W1. Le registre déclaratif reste intact.

Recette isolée sous Node 24, avec SQLite mémoire et réseau bloqué, dans tests/roadmap-sovereignty.test.mjs. Vérifier aussi tests/declared-roadmap-proofs.test.mjs, tests/roadmap-truth.test.mjs et tests/roadmap-complete-evidence-ledger.test.mjs. Après publication autorisée par W1, utiliser exclusivement la lecture authentifiée /api/v1/roadmap?snapshot=1 pour le rapprochement.
