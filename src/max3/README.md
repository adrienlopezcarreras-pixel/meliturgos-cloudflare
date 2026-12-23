# MAX3

Ce répertoire est indépendant de MAX2. `mission-journal.js` stocke l'état
et l'historique d'une mission dans D1,
avec version compare-and-swap et identifiants d'événements rejouables.
Une interruption pendant la consultation ou un blocage conserve l'étape de
reprise. Les états terminaux ne sont pas relancés.

`roadmap-task.js` prépare en lecture seule une liste de fichiers à partir d'un
job MEL existant et du contrat de la roadmap courante ; il refuse un contrat
modifié ou périmé. Le runtime utilise ce contrat pour réserver une mission
autorisée par le propriétaire.

Le journal **ne vérifie pas l'autorité** et ne valide pas les preuves qu'il
enregistre. Le runtime peut mettre en file une question de décomposition
Qwen via Companion lorsque `MAX3_CODER_ENABLED=true` et
`MAX3_QWEN_MODEL_DIGEST` contient l'empreinte du modèle local autorisé.
L'admission exacte du contexte n'est pas encore prouvée : la réponse est
indicative, jamais une modification de code ni une mission accomplie.
L'exécuteur de code, les tests, le commit et la qualification Windows restent
à réaliser.
