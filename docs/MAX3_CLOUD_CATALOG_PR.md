# MAX3 Cloud — proposition de correction du catalogue

La mission MEL-AUDIT-06 peut proposer une correction de la lecture des champs
authorized et enabled dans le catalogue hors ligne. Le générateur exige le
contrat de la roadmap, une cible unique et le test canonique. Il écrit le
changement et son test de non-régression. Toute autre mission conserve son
parcours existant. Une fois la correction intégrée, le générateur s'abstient.

Le job test reste en lecture seule sur le dépôt. La sortie TAP doit contenir
le test de régression réussi et aucune annulation ou omission. Le rapport
et le reçu associent l'empreinte des deux fichiers à la mission, au SHA, au
run et à la version propriétaire. Un test de base ne donne aucun droit de PR.

Après enregistrement, le job propose ne fonctionne que sur main. Il reconstruit
les fichiers depuis le commit de référence sans exécuter de code proposé ni
installer de dépendance. Il vérifie la même empreinte, le contrôle propriétaire,
la version courante de main et le reçu D1 encore valide avant de créer la
branche et la PR. Il ne force aucune référence. La branche déterministe permet
de retrouver une PR existante ou une création de branche interrompue.

La permission de création de PR de GitHub Actions doit être active. Une PR
créée avec le jeton du workflow peut demander une approbation des workflows.
Une erreur après le reçu PROPOSAL_TESTED demeure visible dans le job propose.
Vérifier la branche et les PR ouvertes ou fermées avant toute reprise.
Aucune fusion directe, modification du STOP ou promotion de release dans ce job.
La CI candidate, la publication autorisée et la preuve métier sur la version
servie restent indispensables pour confirmer la livraison.
