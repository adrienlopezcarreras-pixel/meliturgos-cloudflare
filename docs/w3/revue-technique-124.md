# MEL · Repères et mesures du 2 janvier 2027

## Entrées actives

Le champ `main` de [wrangler.jsonc](../../wrangler.jsonc) désigne le premier de ces cinq modules, dans l’ordre des imports.

1. [visual-final-entry.js](../../src/visual-final-entry.js) applique la couche visuelle finale et les contrôles de requête.
2. [preview-auth-entry.js](../../src/preview-auth-entry.js) porte le traitement de prévisualisation.
3. [professor-live-learning-entry.js](../../src/professor-live-learning-entry.js) relaie les lectures d’apprentissage.
4. [ui-entry.js](../../src/ui-entry.js) traite notamment les conversations et l’activité.
5. [learning-entry.js](../../src/learning-entry.js) rejoint [index.js](../../src/index.js) et le [routeur](../../src/router.js).

Le mode normal utilise [mvp-interface-v3.js](../../src/pages/mvp-interface-v3.js). Le mode complet utilise [full-interface-v2.js](../../src/pages/full-interface-v2.js), qui charge encore [professor-activity-runtime.js](../../src/pages/professor-activity-runtime.js).

## Pilotage et preuves

Lire [AGENTS.md](../../AGENTS.md), la [directive Workers AI](../WORKERS_AI_DEPRECATION_20261106.md) et les [règles de déploiement](../../.agents/DEPLOYMENT_UNICITY.md). Le [registre](../../src/roadmap/master-roadmap.js) et le [manifeste](../../src/roadmap/founding-manifest.js) donnent le périmètre. La [qualification](../../src/roadmap/roadmap-truth.js) lit notamment les actions du bus dans `audit_logs` et les livraisons dans `dev_jobs`. Vérifier version, date et périmètre de la preuve. Le journal [MAX3](../../src/max3/mission-journal.js) utilise `max3_missions`. Le [runtime](../../src/max3/runtime.js) gère les autorisations. Une page historique ou un test terminé ne confirme pas une livraison.

## Relevé reproductible

Lancer `node scripts/audit-124-inventory.mjs --details` après installation des dépendances. Les chiffres ci-dessous décrivent une compilation locale esbuild sans minification et les réponses HTML avant transformation finale. Les mesures excluent le réseau, le démarrage du Worker en production et les factures fournisseurs.

| Objet | Octets | Octets gzip | Cache HTML |
|---|---:|---:|---|
| Normal | 21 843 | 6 581 | no-store |
| Complet | 468 155 | 129 193 | no-store |
| Worker local | 8 220 014 | 1 981 014 | Sans objet |

Le graphe de compilation laisse 179 modules sur 868 en dehors du bundle. Les mentions de nom de fichier se recoupent entre 156 modules cités dans les tests, 38 dans les scripts, 88 dans les sources et 57 dans les workflows. Seul `src/evolution/max2-validation-recovery.js` n’a aucune mention par nom de fichier dans ce relevé. Un import construit ou une distribution externe peut échapper au relevé. Aucun retrait de module sur cette seule base.

Trois fonctions codeConfig subsistent, dont celle du préparateur qui accepte aussi une proposition. Les sept saveState de portabilité se distinguent de celle de surveillance des évaluations. Vérifier les clés de stockage et les distributions avant mutualisation.

Les scripts w2-navigation et w2-interface-audit ont parcouru 11 vues aux largeurs de 320, 390 et 1 366 pixels pour la navigation et recensé 227 éléments aux deux dernières largeurs. Les appels sont simulés. Le relevé SQL w2-interface-sql retrouve un document récent, mais pas le document ancien sans recouvrement lexical parmi les 12 candidats. Le plan SQLite indique un balayage de memories et un tri temporaire. Pour 100, 512 et 1 025 lignes, la confirmation a lu respectivement 1, 2 et 3 pages.

## Classement historique proposé

Les 18 fichiers de reprise à la racine restent sur place. Les 14 fichiers CHECKPOINT-*.md, le compte rendu du matin et le relevé des correctifs en attente sont datés de septembre 2026. RESUME-CHECKPOINT-SESSION.md pointe sur CHECKPOINT-2026-09-08-18-08.md. Conserver ce lien en cas de déplacement groupé vers `archive/checkpoints-2026-09/`. MEL_CLEAN_AUTONOMY_CHECKPOINT.md désigne une candidate figée et nécessite une vérification séparée. Le relevé des références par nom ne couvre pas les liens externes. Aucun changement de .gitignore.

## M11 · Mémoire du processus Node

Exécuter séparément `node --expose-gc scripts/audit-124-memory.mjs legacy`, puis les modes `voice` et `file`. Seuls des octets fictifs sont utilisés. La mesure porte sur le processus entier, sans inférence ni envoi. Le maximum RSS est en Kio sous Linux.

| Scénario | Avant formulaire | Après analyse | Après lecture binaire | Après conversion |
|---|---:|---:|---:|---:|
| Voix 5 Mo, Array.from | 46 408 | 65 848 | 75 704 | 268 284 |
| Voix 5 Mo, tableau préalloué | 45 896 | 65 608 | 75 464 | 118 088 |
| Fichier 25 Mo | 65 356 | 163 276 | 187 596 | Sans objet |

Le coût d’un gros fichier reste élevé. Le refus anticipé utilise la taille annoncée avec une marge de 1 Mio pour le formulaire. Sans longueur annoncée, le contrôle du fichier intervient après analyse. Le pic sur le Worker, la sérialisation fournisseur et les lectures simultanées restent à mesurer.
