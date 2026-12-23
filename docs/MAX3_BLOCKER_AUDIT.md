# MAX3 — audit initial des blocages hérités

Cet audit décrit les choix pour MAX3, sans modifier ni désactiver MAX2.
Le journal MAX3 est un premier composant isolé : aucune mission réelle n'est
encore reliée à MEL, Companion, Ollama ou GPT. Les décisions indiquées ne
prouvent pas que le parcours final est implémenté.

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
