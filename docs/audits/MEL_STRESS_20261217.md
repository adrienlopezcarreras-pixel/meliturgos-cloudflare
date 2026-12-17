# MEL · État des contrôles du 17 décembre 2026

Photographie du registre source à la révision `3df439f02d8b8baa26f491766a8a8b3b3a20598b`. La [spécification maître](../MELITURGOS-MASTER-SPEC.md), la [checklist](../MELITURGOS-MASTER-CHECKLIST.md), la [roadmap de développement](../MEL-DEVELOPMENT-ROADMAP.md) et les [dix contrôles MINI](../MINI-ROADMAP.md) gardent leur portée. Les identifiants et priorités viennent du [registre canonique](../../src/roadmap/master-roadmap.js).

## Couverture déclarée dans le code

| Phase | Total | DONE_VERIFIED | IN_PROGRESS | PLANNED |
|---|---:|---:|---:|---:|
| P01 · Fondations, identité et contrats | 6 | 6 | 0 | 0 |
| P02 · Conversation, contexte et continuité | 6 | 6 | 0 | 0 |
| P03 · Mémoire personnelle et connaissance | 17 | 17 | 0 | 0 |
| P04 · Capability Bus, outils et accès au code | 6 | 6 | 0 | 0 |
| P05 · Multi-IA, .augmentio et Council | 8 | 8 | 0 | 0 |
| P06 · Module Lab, évolution et apprentissage | 10 | 10 | 0 | 0 |
| P07 · Work, agents et automatisations | 7 | 7 | 0 | 0 |
| P08 · Connecteurs et web | 9 | 9 | 0 | 0 |
| P09 · Voix, avatar et multimodal | 11 | 11 | 0 | 0 |
| P10 · Téléphone, PC et appareils | 12 | 12 | 0 | 0 |
| P11 · Sécurité, audit et gouvernance | 8 | 8 | 0 | 0 |
| P12 · Résilience, sauvegarde et indépendance | 11 | 10 | 1 | 0 |
| P13 · Évaluation et amélioration continue | 12 | 6 | 6 | 0 |
| P14 · Interface et expérience | 7 | 7 | 0 | 0 |
| P15 · Release, migration et maturité finale | 10 | 10 | 0 | 0 |
| P16 · Autonomie durable, livraison et preuves métier | 8 | 0 | 2 | 6 |
| P17 · Contrôles du manifeste et critères de livraison | 6 | 0 | 0 | 6 |
| P18 · Audit interface et fonctionnalités — acceptation réelle | 7 | 0 | 1 | 6 |
| P19 · Chat professionnel : compréhension, médias et diagnostics prouvés | 12 | 0 | 8 | 4 |
| **Ensemble** | **173** | **133** | **18** | **22** |

Les anciennes entrées du manifeste 02, 03, 09 et 10 ont respectivement pour cibles MEL-FOUNDER-02, MEL-FOUNDER-03, MEL-FOUNDER-03 et MEL-MANIFEST-01. Le [contrat des identifiants](../../src/roadmap/roadmap-code-contracts.js) évite de les compter deux fois.

## Contrôle reproductible sans compte externe

Exécuter depuis la racine avec une version de Node compatible avec node:sqlite.

```sh
node scripts/roadmap-complete-evidence-ledger.mjs
node --test tests/gen2/offline-capability-stress.test.mjs tests/gen2/persistent-capability-stress.test.mjs tests/capability-truth-audit.test.mjs
```

Le premier outil énumère les sources de preuve. Le deuxième crée une base SQLite jetable avec les migrations générales et le schéma Gen2. Il amorce la mémoire, recrée le runtime à chaque reprise, inverse l’ordre du registre et refuse le réseau. Les tests injectent aussi une cible disparue, des reçus incomplets, une panne transitoire et une panne persistante.

Le passage local sur 245 capacités MEL en 41 lots a contrôlé 245 contrats. Les 66 exécutions autorisées ont réussi, avec zéro tentative de sortie réseau. Le rapport distingue 108 refus, 41 capacités partielles et 30 blocages externes. Le verdict strict concerne les échecs et les lignes exécutables sans test. Il ne valide ni les refus ni les blocages. La présence d’un contrat ne prouve aucune interaction physique.

## Interprétation et reprise

Une reprise conserve les positions déjà prouvées. Si une cible restante disparaît, le travail passe en échec avec les reçus précédents. Vérifier la révision du registre et conserver les preuves avant de lancer un nouveau contrôle. Ne jamais modifier à la main le curseur pour obtenir une réussite.

Le mode strict ne donne aucune autorisation de coût supplémentaire. La découverte d’un identifiant et les lectures internes à une observation ont leurs propres dépendances. Les essais cloud, matériels et de bout en bout nécessitent leurs preuves indépendantes. Les résultats locaux ne modifient aucun statut de production. Une restauration du code utilise le retour du lot par Git dans la filière revue et CI existante. Aucune migration destructive ni modification du format des tables n’est requise.
