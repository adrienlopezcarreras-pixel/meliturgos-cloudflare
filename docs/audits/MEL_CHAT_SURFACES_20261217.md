# MEL · Utilisabilité du chat et reprise

Référence du code avant correction `3df439f02d8b8baa26f491766a8a8b3b3a20598b`. Les vérifications portent sur MEL-UI-AUDIT-01, MEL-UI-AUDIT-02 et MEL-UI-AUDIT-03. Les critères de production de la [roadmap](../../src/roadmap/master-roadmap.js) restent inchangés.

## Résultats locaux du 17 décembre 2026

Chromium a ouvert les quatre pages sur un Worker local avec des données jetables et des modèles de test. L’arbre de travail associait les correctifs de cette branche aux modifications de chat en cours de revue. Les écrans mesuraient 320 × 680, 390 × 844, 768 × 1 024, 960 × 640, 1 280 × 720, 1 366 × 820 et 1 440 × 900 pixels CSS. Le délai mesure la navigation jusqu’à DOMContentLoaded sur cette machine. Le temps d’inférence et le réseau de production sont exclus.

| Mode | Défaut observé | Contrôle après correction | Délai local |
|---|---|---|---|
| Normal | Envoi hors écran à 320 px, indication vocale superposée | Saisie, envoi, interruption et choix du mode accessibles | 299 à 501 ms |
| Professeur | Objectif devant la conversation, navigation devant l’envoi | Six cibles principales accessibles, ouverture et fermeture de l’objectif, du menu et des commandes avancées | 86 à 193 ms |
| FIDES | Saisie à 1 386 px du haut sur un écran de 390 × 844 | Saisie et envoi visibles, accès aux exemples, brouillon conservé en cas de pause | 92 à 121 ms |
| Workshop | Écran d’attente sans accès direct aux outils MEL | Ouverture effective des vues conversation, mémoire, compétences et diagnostic à 390 et 1 366 px | 41 à 82 ms |

Les 28 ouvertures ont renvoyé HTTP 200 sans débordement horizontal du document ni exception JavaScript observée. Le contrôle de position compare le centre des commandes principales à la cible de `document.elementFromPoint`. Une nouvelle passe doit inclure le passage téléphone → bureau et vérifier que les panneaux ne couvrent plus les actions. Les moteurs externes de Workshop restent soumis à une connexion vérifiée. Ces parcours ne constituent pas une qualification native ou matérielle.

## Scénarios reproductibles

```sh
node --test tests/fides-recovery.test.mjs tests/fides-guest-mode.test.mjs tests/professor-floating-objective.test.mjs tests/workshop-mode-menu.test.mjs tests/prepared-mission-packages.test.mjs
```

FIDES conserve sa séparation entre visiteurs et modèle privé. Le serveur refuse explicitement les questions dépassant 1 200 caractères, la lecture d’un compteur durable invalide et l’usage public d’une liaison locale. Les deux modèles éventuels partagent une échéance de 40 secondes. Le navigateur interrompt aussi une lecture du corps bloquée à 45 secondes. Une annulation ou un refus de budget n’autorise aucune nouvelle tentative automatique du fournisseur. Le brouillon en cours reste prioritaire.

Le test HTTP isolé `tests/local-mvp-http.test.mjs` a également contrôlé l’authentification, une réponse statistique sans modèle et la relecture des deux messages. Il nécessite un Worker jetable sur 127.0.0.1 et ses identifiants de test. Aucune modification du budget, des modèles, des données de production ou des réglages propriétaire n’est requise. Le retour du lot par Git doit inclure le paquet de mission synchronisé.

### Après un échec du modèle

La reprise manuelle a été contrôlée avec une réponse 429 de test, une question initiale et une suite en attente. Après défilement, le bouton des thèmes masquait partiellement la question sur les formats 320 × 568 et 844 × 390. Il suit désormais la page quand la marge est insuffisante. Sur les cinq formats contrôlés, le bouton ne recouvre plus la question, le message d’erreur reste lisible sans débordement horizontal et le sélecteur s’ouvre et se ferme. Le contrôle porte sur le navigateur et la file de messages. Les appels au modèle ont été interceptés pour reproduire exactement la panne.
