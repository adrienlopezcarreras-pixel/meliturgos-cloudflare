# Qualification du moteur MAX2 intégré 1.5.50

Ce contrôle prépare une source non signée pour examen. Le gel de publication [du 11 décembre](COMPANION-WINDOWS-SECURITY-INCIDENT-2026-12-11.md) reste en vigueur. Aucun hôte, moteur ou installateur candidat n’est lancé. La CI conserve uniquement les rapports de contrôle et le diff.

## Périmètre

Le moteur amont est le blob commun à `assets` et `dist` de [d9adc28](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/commit/d9adc28db73a275d89596a99ceee67e4eb2a6202). La [qualification amont](https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/actions/runs/50683642493) concerne le moteur autonome. La variante intégrée déplace trois chemins relatifs à la racine locale.

| Ligne amont | Usage | Ancien chemin | Chemin intégré |
| --- | --- | --- | --- |
| 11 | Configuration | `MEL` | `VIA ONE\Companion` |
| 2900 | Souveraineté | `MEL\Sovereignty` | `VIA ONE\Companion\Sovereignty` |
| 6166 | Journal des résultats | `MEL` | `VIA ONE\Companion` |

Le journal des commandes reste celui de l’hôte intégré. Avant toute future migration, rapprocher les reçus de la file active. Une exécution incertaine reste en attente de preuve. Ne jamais la rejouer pour tester la nouvelle version.

| Entrée de contrôle | SHA-256 |
| --- | --- |
| Source amont | `7447b769f3c82ff1822b4d9e8e8da70bac5f1f5e2c04a81b96b81323ad8bacaa` |
| Source intégrée non signée | `aa2efe79a8596473e1d16a2c90c1e00553b955571206cb07f535362572c7de88` |
| Diff des trois lignes | `ac4a000e4e5d00325f7497a4a922cc60f4ec013e730de7e4b3f54167fc0acaa3` |
| Manifeste de préparation intégré | `152e1ff77fbafd00f7abb01a50fb5e2f16611be96356d02ef8d666c3bf0520d8` |
| Archive temporaire de contrôle | `94c1db03b050526f300af5d4a29a8d5f5c754f215fbd6ba4786718db34105e20` |

## Reproduire en isolation

Employer un dépôt contenant la révision amont et un répertoire de travail privé vide sur disque local. Le paramètre `--root` désigne un nouveau dossier absolu sous ce répertoire. Ne placer aucun de ces fichiers dans une installation.

```text
python -IB scripts/windows/prepare_integrated_max2.py prepare --repo . --root <dossier-absolu-inexistant>
python -IB scripts/windows/prepare_integrated_max2.py verify --repo . --root <même-dossier>
```

Le manifeste `external-signing-stage.json` inventorie l’unique fichier du sous-dossier `stage`. Son champ `source_sha` désigne la source amont. Le rapport Windows `review.json` identifie séparément le commit exact de la recette et l’exécution. Le contrôle Windows reconstruit les octets en PowerShell, vérifie la syntaxe et demande au script Defender amont d’analyser le dossier et son archive. Il vérifie ensuite toutes les entrées. Un résultat manquant ou une différence bloque le contrôle.

## Conditions restantes

Faire examiner indépendamment la provenance de l’hôte et de la variante, les dépendances, les actions privilégiées et les reçus de sécurité. Identifier le processus parent réellement lancé. Exiger un exécutable local régulier, une signature valide de l’éditeur approuvé et une empreinte de manifeste approuvée indépendamment avant toute utilisation du chemin officiel de signature locale du moteur seul. Le nom de version déclaré par un autre composant ne suffit pas.

La signature change les octets. Vérifier de nouveau Authenticode, l’identité, les empreintes, le paquet assemblé et Defender sur le résultat final. Exiger la levée du gel, le mécanisme de mise à jour officiel de l’hôte et une restauration testée en isolation. Confirmer ensuite le processus, les chemins, la version, le contrat v3, les trois profils, le consentement, le seuil CPU, la mémoire et l’absence de double exécution sur le poste concerné.
