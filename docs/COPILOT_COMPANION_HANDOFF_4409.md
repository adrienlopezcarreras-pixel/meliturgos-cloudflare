# Transmission technique — PR #4409

## État de reprise

- Branche : `feat/copilot-companion-permissions-continuation`
- Au début de ce lot, le head publié de la PR #4409 était `d7bbaad15fa7ba11cc0942fdab96f685b97f42cf` ; les quatre workflows CI de ce SHA ont réussi. L'état courant de la PR doit être relu sur GitHub. Aucun merge ni déploiement dans ce passage.
- Pour `ae19ac0ae2329a19e552c1a1d7dc6753e9567e70`, Windows CI `51569686369` et le rerun Linux attempt 2 `51569686419` ont réussi. Les jobs Linux evidence-R2, evidence-roadmap, exact-bridge-windows et evidence-binder ont été ignorés.
- Pour le head documentaire `db3ddb4e37a1ac8e85c140cd50f36b0f4c455315`, Windows CI `51571030693` a réussi ; stress du paquet Windows Companion et publication signée ont été ignorés. Linux `51571030640` a été annulé par concurrence pendant le rerun exact de `ae19ac0`, sans échec de test.
- Au SHA `d7bbaad`, 194 tests ciblés et les quatre workflows ont réussi, mais le raccordement réel de rotation n'était pas testé : le Broker renvoie `expires_at` en millisecondes tandis que le script le validait en secondes. Le présent lot corrige le contrat et le teste contre le vrai Broker simulé en SQLite ; aucune rotation réelle n'a été effectuée.
- Adrien rapporte VIA ONE 6.0.12, `VIA-6.0.12.exe` parent du moteur PowerShell en session 1 et une signature Authenticode locale effective avec certificat non exportable utilisable par le compte interactif. Ces faits ne qualifient ni l'isolation, ni une signature EXE de release. Aucun secret réel, grant de production ou flag n'a été modifié ici.

## Capacités et niveau de preuve

| Capacité | État exact |
|---|---|
| Authentification Copilot | Implémentée comme identité distincte, audience exacte, expiration et révocation D1 ; OAuth ChatGPT reste séparé. |
| Sondes PowerShell | Les sondes existantes restent bornées aux commandes de qualification et aux résultats sans sortie brute. Elles ne prouvent pas une exécution générale. |
| `mel_observe` Copilot | **Partielle** : lit seulement les événements foreground/focus déjà signalés par le heartbeat Express. Aucun contenu UIA, titre ou screenshot ; aucun travail n’est mis en file. |
| Grants de heartbeat | Broker/D1, scope et SHA compilé exacts, appareil exact, identité Copilot distincte, durée maximale de 30 jours, révocation/expiration/STOP/remote-access vérifiés lors de la lecture. Flag `COPILOT_MCP_GUARDED_OBSERVE_ENABLED` absent/désactivé par défaut. |
| Observation générale / capture | **Bloquée dans ce passage** : aucun droit Copilot pour fenêtres, contenu UIA ou images. Les contrôles OAuth existants ne sont pas remplacés. |
| `mel_act` Copilot | **Bloquée** : aucun droit de pilotage Copilot n’est activé. L’interface OAuth existante à propositions signées est préservée. |
| PowerShell opérationnel général | **Bloqué** : la vérification physique rapporte le même compte Windows interactif pour PowerShell et la clé privée du certificat ; l'absence d'élévation administrateur ne prouve pas l'isolation. Les descendants, accès aux clés, profils, IPC et contrôles locaux restent à isoler et qualifier. |
| Primitive de jeton Windows | **Partielle, non raccordée** : `windows-companion/ViaRestrictedIdentity.cs` duplique et contrôle un jeton primaire d'identité distincte puis crée un jeton restreint ; aucun processus n'est démarré par cette primitive. La fixture vérifie sous impersonation la lecture autorisée et refusée de fichiers factices ; la qualification avec une identité factice distincte reste à effectuer dans une VM autorisée. Ce test n'établit pas l'isolation des processus ou des secrets réels. |
| Lanceur Windows | **Candidat non raccordé** : `windows-companion/ViaIsolatedProcess.cs` crée un processus suspendu avec le job attribué dès la création, sans environnement ou handles hérités. Des tests de cycle de vie utilisent un jeton factice du compte courant ; aucun résultat ne qualifie encore le lancement distinct, les canaux IPC, les accès indirects, la capture des sorties ni les courses STOP/révocation. |
| Barrière locale de révocation | **Candidate, raccordée au lanceur non actif uniquement** : `windows-companion/ViaLocalRevocationFence.cs` sérialise admission et révocation et remonte les échecs d'arrêt ; le lanceur vérifie que le job ne contient plus de processus actifs. Les tests de concurrence n'établissent ni livraison D1 atomique ni terminaison effective de processus. |
| Signature contrôlée | **Hors périmètre #4409** : la chaîne reste dans #4403, qui propose un workflow manuel sur SHA exact et n'est pas encore qualifié. Aucun deuxième système ni accès à la clé privée n'est ajouté ici. |
| Renouvellement Agents et secret statique | **Implémenté et testé localement**, pas qualifié en production : la rotation D1 est maintenant testée de bout en bout avec le vrai Broker et son expiration en millisecondes. Le retrait statique dispose d'un flag explicite et d'un `revoke` qui ne touche pas au secret Agents partagé. L'activation du flag et la suppression du secret restent des opérations propriétaire après validation et release. |
| Autorisations durables | Les grants D1 existants restent bornés et révocables. Il n’existe pas de grant opérationnel Copilot général pour `mel_act`, l’observation complète ou PowerShell général. |

## Fichiers de référence

### Déjà modifiés et publiés

- `src/security/permission-broker.js` — scopes Copilot SHA-liés et exact-device ; le scope observe reste opt-in et non permanent.
- `src/devices/companion-mcp-integration.js` — identité Copilot reliée au Broker pour l’observation bornée ; un jeton Copilot ne reçoit pas les scopes OAuth `companion:control` ou PowerShell.
- `src/devices/companion-mcp-readonly.js` — schéma MCP limité et validation d’appel directe pour le heartbeat, sans élargir l’interface OAuth.
- `src/devices/companion-mcp-control.js` — lecteur heartbeat D1 avec fences de grant, identité, appareil, état STOP et accès distant.
- `tests/companion-mcp-copilot-auth.test.mjs` — tests de fermeture par défaut, exact device/SHA, refus screenshot, STOP et révocation.
- `docs/COPILOT_COMPANION_MCP_AUTH.md` et `docs/COPILOT_COMPANION_GUARDED_QUALIFICATION.md` — limites et procédure.
- `scripts/renew-copilot-agents-secret.mjs` et `tests/renew-copilot-agents-secret.test.mjs` — rotation D1 du secret Agents ; le secret statique historique demeure séparé.
- `src/devices/companion-mcp-copilot-auth.js` — le flag explicite `COPILOT_MCP_LEGACY_CREDENTIAL_ENABLED=false` coupe uniquement l'auth statique ; les vérifications D1 restent indépendantes.
- `scripts/provision-copilot-mcp.mjs` et `tests/companion-mcp-provision.test.mjs` — la révocation préparatoire ne remplace plus `COPILOT_MCP_AUTHORIZATION`, partagé avec l'identité D1.

### Points d’entrée pour les chantiers bloqués

- Exécution Windows, admission, claims et résultats : `src/devices/computer-companion-api.js`, `src/devices/computer-agent.js`, `assets/MEL-Computer-Companion.ps1`.
- Primitive de jeton candidate et test physique : `windows-companion/ViaRestrictedIdentity.cs`, `tests/windows/companion-restricted-identity-*.ps1`. Aucun raccordement au moteur actif.
- Lanceur candidat : `windows-companion/ViaIsolatedProcess.cs`. Les SID et chemins proviennent uniquement d'une politique locale fiable ; ne pas raccorder avant les qualifications multi-identités et les contrôles manquants.
- Pilotage, validation d’applications et chemins UI indirects : `src/devices/companion-mcp-control.js`, `src/devices/companion-universal-pilotage.js`, `src/devices/companion-app-name.js`.
- Signature et vérification existantes : `scripts/sign-windows-release.ps1`, `scripts/verify-windows-release.ps1`, en coordination obligatoire avec #4403.
- Contrats et tests pertinents : `tests/computer-companion-api.test.mjs`, `tests/companion-mcp-readonly.test.mjs`, `tests/companion-mcp-control-session.test.mjs`, `tests/companion-mcp-integration.test.mjs`, `tests/companion-mcp-copilot-workerd.test.mjs`, `tests/security/permission-broker.test.mjs`.

## Blocages et prérequis de reprise

Le laboratoire `tests/windows/companion-isolation-lab-*.ps1` prépare et nettoie
des fichiers factices dans une VM jetable attestée par l'opérateur ; il teste
ACL et descendants ainsi que la révocation simulée avec le moteur existant.
Il ne crée pas d'identité dédiée et ne constitue pas une preuve d'isolation
Windows ou de contrôle Broker/D1 physique. Procédure et limites :
`docs/COPILOT_COMPANION_GUARDED_QUALIFICATION.md`.

1. **Isolation PowerShell** — ne pas activer les commandes générales avant d’avoir un exécuteur sous une identité Windows dédiée non administrateur, sans accès aux clés de signature, profils/contrôles Companion ou IPC privilégiée. Prouver l’identité restreinte des enfants/petits-enfants et la révocation/STOP à l’admission, avant démarrage et avant restitution. Toute modification du runner natif exige une qualification physique sur PC approuvé.
2. **Pilotage indirect** — avant tout droit `mel_act` Copilot, interdire côté serveur les consoles/interpréteurs et les chemins graphiques équivalents ; les restrictions ne peuvent dépendre uniquement de `tools/list` ou d’une liste d’applications fournie par le client. Préserver les propositions signées, les contrôles locaux, l’anti-rejeu et STOP.
3. **Observation complète** — intégrer une permission distincte, exacte appareil/SHA et révocable aux frontières d’admission et de restitution. La capture doit rester soumise aux contrôles de contenu sensible, à la liaison appareil/commande/R2 et à l’approbation locale. Les tests actuels ne qualifient pas les captures.
4. **Signature** — approbation locale effective pour chaque artefact, certificat autorisé avec clé non exportable, processus de signature distinct et vérification Authenticode/SHA-256. Ne jamais transmettre PFX, mot de passe ou clé privée. La qualification de #4403 ne remplace pas ces preuves.
5. **Bascule des identifiants** — conserver l'auth statique jusqu'à activation D1 approuvée, renouveler puis vérifier le jeton D1, ensuite désactiver l'ancien chemin avec `COPILOT_MCP_LEGACY_CREDENTIAL_ENABLED=false` dans une release approuvée. Le `revoke` préparatoire n'écrase pas le secret Agents. Ne supprimer aucun secret ni binding sans vérifier le runtime, les consommateurs et le drainage des anciennes versions.
6. **Qualification et publication** — les nouveaux droits doivent rester désactivés tant que tests exact-SHA, revue, CI, essais non destructifs appareil par appareil et approbation propriétaire ne sont pas acquis. Fusion et déploiement exigent une instruction explicite distincte.

## Reprise vérifiable

```sh
git checkout feat/copilot-companion-permissions-continuation
git rev-parse HEAD
node --test tests/companion-mcp-copilot-auth.test.mjs tests/companion-mcp-readonly.test.mjs tests/companion-mcp-control-session.test.mjs tests/companion-mcp-integration.test.mjs tests/companion-mcp-copilot-workerd.test.mjs tests/security/permission-broker.test.mjs
npm run check
gh run view 51569686419 --json status,conclusion,headSha,jobs
gh run view 51569686369 --json status,conclusion,headSha,jobs
```

Le SHA courant doit être contrôlé avant de réutiliser les résultats CI ci-dessus. Après toute modification de code, refaire les tests concernés et attendre les validations du nouveau SHA ; les résultats de `ae19ac0` ne certifient pas un commit ultérieur.
