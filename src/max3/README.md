# MAX3

Ce répertoire est indépendant de MAX2. Le seul composant présent est
`mission-journal.js` : il stocke l'état et l'historique d'une mission dans D1,
avec version compare-and-swap et identifiants d'événements rejouables.
Une interruption pendant la consultation ou un blocage conserve l'étape de
reprise. Les états terminaux ne sont pas relancés.

Le journal **ne vérifie pas l'autorité**, n'exécute aucune action et ne valide
pas les preuves qu'il enregistre. Il n'est pas encore raccordé à MEL. Aucun
codeur, exécuteur, commit, dialogue GPT ou sélecteur runtime MAX3 n'est livré
par ce lot. La mission réelle, les dix missions consécutives et la
qualification Windows restent à réaliser.
