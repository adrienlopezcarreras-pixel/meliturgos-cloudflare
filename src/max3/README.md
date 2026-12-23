# MAX3

Ce répertoire est indépendant de MAX2. `mission-journal.js` stocke l'état
et l'historique d'une mission dans D1,
avec version compare-and-swap et identifiants d'événements rejouables.
Une interruption pendant la consultation ou un blocage conserve l'étape de
reprise. Les états terminaux ne sont pas relancés.

`roadmap-task.js` prépare en lecture seule une liste de fichiers à partir d'un
job MEL existant et du contrat de la roadmap courante ; il refuse un contrat
modifié ou périmé. Ce n'est ni une attribution à MAX3, ni une autorisation, ni
une décomposition sémantique. Il n'est pas encore appelé par le runtime.

Le journal **ne vérifie pas l'autorité**, n'exécute aucune action et ne valide
pas les preuves qu'il enregistre. Il n'est pas encore raccordé à MEL. Aucun
codeur, exécuteur, commit, dialogue GPT ou sélecteur runtime MAX3 n'est livré
par ce lot. La mission réelle, les dix missions consécutives et la
qualification Windows restent à réaliser.
