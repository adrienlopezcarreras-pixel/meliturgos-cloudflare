# Copilot Companion — qualification progressive proposée

**Brouillon : aucune activation ni qualification Windows en production.**
Ce document ne modifie ni les droits, ni les secrets, ni la configuration MCP
effective. Les sondes décrites ci-dessous sont distinctes des outils complets.

## Contrat à implémenter avant activation

- Conserver l'authentification dédiée Copilot, son audience exacte, son
  expiration et sa révocation, sans modifier l'OAuth ChatGPT.
- Ajouter un contrôle serveur indépendant pour chaque outil et chaque appareil,
  avec révocation et expiration. L'approbation propriétaire doit identifier
  l'outil, le PC exact, le SHA déployé et la preuve de qualification
  correspondante. Une entrée absente, périmée ou invérifiable refuse l'appel.
  Une liste `tools` côté client n'est pas une autorisation.
- Prévoir un mode de qualification borné aux sondes ci-dessous, distinct de
  l'approbation des opérations sensibles. Aucun résultat de test simulé, ni
  simple accusé de mise en file, ne vaut preuve d'exécution sur le PC.
- Préserver les consentements et allowlists locaux, le Broker et ses contrôles
  au dépôt, au claim et à l'exécution, l'arrêt propriétaire, les propositions
  signées, l'anti-rejeu et l'audit. Le serveur ne doit pas fournir de principal
  PowerShell à partir d'un paramètre transmis par le client.
- Tester chaque refus directement par `tools/call`, y compris un outil caché,
  mauvais PC, mauvais SHA, absence de preuve, STOP, révocation, expiration,
  refus local et révocation Broker. Rejouer les tests OAuth ChatGPT.

Le transport MCP sait désormais appliquer une liste interne d'outils aussi bien
à la découverte qu'aux appels directs ; cela ne constitue pas un droit Copilot.
Une sonde de lecture `mel_companion_powershell_wait` dispose d'un droit Broker
distinct, lié au PC et au SHA exact, limité à une heure et révocable. Elle est
désactivée par défaut ; elle ne lit que le reçu d'une commande préexistante
`Write-Output MEL_COPILOT_PROBE`, sans retourner sa sortie brute. Un grant
PowerShell existant, le consentement local et STOP restent contrôlés. Cette
sonde ne permet pas la lecture générale des résultats. Une seconde sonde
`mel_companion_powershell_exec`, désactivée par défaut, ne peut soumettre que
la commande exacte `Write-Output MEL_COPILOT_PROBE`, avec succès obligatoire et
délai maximal de 30 secondes. Son grant Broker distinct est recontrôlé au
claim, au contrôle d'exécution et à l'enregistrement du résultat ; une
révocation refuse également les résultats en échec. La sonde exige un
identifiant Copilot doté d'un `credential_id` ; les anciens identifiants
restent valides pour les fonctions précédemment autorisées mais pas pour cette
exécution. Une mise en file ne prouve pas une exécution physique.
Les autres outils ne possèdent pas encore ce garde persistant. Les
adaptateurs PowerShell complets revérifient le jeton OAuth : leur donner
simplement le scope Copilot ne suffit pas et contourner cette vérification sans
remplacement équivalent est interdit. La découverte actuelle regroupe également
plusieurs outils desktop sous un même scope ; elle doit devenir granulaire sans
affaiblir les droits ChatGPT ni exposer d'outil non approuvé.

Pour une qualification de la seule lecture après release explicitement
approuvée, activer séparément `COPILOT_MCP_GUARDED_WAIT_ENABLED=true` et créer
par le Broker un grant owner `companion:copilot:wait-probe:<SHA_DEPLOYE>` avec
`resource` et `device_id` égaux à l'identifiant exact du PC et `ttl_seconds`
entre 60 et 3600. Un SHA différent, une durée permanente, un wildcard ou une
configuration absente est refusé. Le SHA doit être compilé dans le Worker ;
une variable d'environnement seule ne suffit pas. Cette activation limitée ne constitue pas
une approbation des opérations sensibles ni une preuve physique.

Pour la seule sonde d'exécution, après les mêmes approbations, activer
séparément `COPILOT_MCP_GUARDED_EXEC_ENABLED=true` et créer un grant
`companion:copilot:exec-probe:<SHA_DEPLOYE>` pour le même PC exact, borné à
60–3600 secondes. Enregistrer aussi une seule fois dans le Broker, avec
l'identité propriétaire primaire, un grant `companion:copilot:credential` dont
`resource` et `device_id` sont tous deux le `credential_id` exact de
l'identifiant Copilot actif, statique ou D1. Sa durée est bornée à 30 jours et ne confère pas d'accès à un
PC : elle rend la révocation de cet identifiant commune aux instances via D1.
Sa révocation est définitive pour cet identifiant, même avec une nouvelle clé
d'idempotence ; une nouvelle identité est nécessaire. Le grant PowerShell
existant et les consentements locaux restent obligatoires. La lecture exige en
outre son propre grant wait ; la
révocation du grant exec interdit aussi la lecture de cette sonde. Un nouvel
identifiant dédié avec `credential_id` nécessite un provisionnement autorisé ;
ne pas publier ni communiquer son secret. Aucun de ces grants n'autorise une
commande PowerShell générale.

Le registre D1 ci-dessus protège uniquement les sondes d'exécution Copilot
portant un `credential_id` et leur lecture. Les anciens identifiants de statut
et la lecture de sonde OAuth préexistante gardent leur fonctionnement initial ;
leur révocation dépend encore de la configuration du secret. Les autorisations
opérationnelles et les autres outils restent à implémenter. Le PC recontrôle le droit avant lancement et pendant l'exécution :
une révocation ne peut annuler rétroactivement une action déjà commencée.
Les Workers exécutant une ancienne version sans ces contrôles ne sont pas
protégés par ce registre : leur drainage et une validation de release restent
indispensables avant toute activation.

## Identifiant D1 renouvelable

Après release et approbation explicites, `COPILOT_MCP_D1_CREDENTIALS_ENABLED=true`
autorise le propriétaire primaire à appeler `POST
/api/permissions/v1/copilot-credentials/rotate` avec `ttl_seconds` entre 60 et
2 592 000. La réponse `no-store` contient une seule fois le nouveau jeton ;
le stocker uniquement dans le gestionnaire de secrets autorisé, sans journal,
fichier partagé ni dépôt. D1 conserve son empreinte et ses métadonnées, pas le
jeton, et révoque
atomiquement le précédent identifiant D1 du même propriétaire. En cas de
réponse perdue, effectuer une nouvelle rotation plutôt que supposer que le
jeton précédent reste actif. `POST
/api/permissions/v1/copilot-credentials/<credential_id>/revoke` révoque
explicitement l'identifiant ; la révocation reste possible si le flag est
ensuite désactivé.

Ces jetons disposent de `mel_companion_status` et peuvent aussi utiliser les
sondes PowerShell uniquement si leurs flags et grants distincts sont
explicitement activés. La rotation D1 invalide les demandes en attente et les
contrôles ultérieurs des sondes liées à l'ancien identifiant ; elle ne confère
aucun droit opérationnel. Leur rotation ne révoque pas l'ancien secret statique :
il doit être retiré séparément par le parcours autorisé. Une fois la release
initiale déployée et le flag approuvé, les rotations D1 ne demandent pas de
nouvelle release.

## JSON MCP cible — ne pas installer avant qualification

Après implémentation, release approuvée et validation de chaque outil, ce bloc
sera à intégrer à `mcpServers` sans écraser les autres serveurs. Le secret
Agents existant reste externe au JSON ; ne jamais y coller sa valeur.

```json
{
  "mcpServers": {
    "mel-companion-production": {
      "type": "http",
      "url": "https://meliturgos.adrien-lopezcarreras.workers.dev/mcp",
      "headers": {
        "Authorization": "$COPILOT_MCP_AUTHORIZATION"
      },
      "tools": [
        "mel_companion_status",
        "mel_companion_powershell_exec",
        "mel_companion_powershell_wait",
        "mel_observe",
        "mel_act"
      ]
    }
  }
}
```

Le JSON ci-dessus est une **cible**, pas une preuve d'accès ni une permission.
Avant chaque étape, n'exposer que les outils effectivement autorisés par le
serveur et nécessaires à la sonde en cours.

## Qualification sur le PC physique

Prérequis : code et tests sur SHA exact, revue indépendante, gates de release et
autorisation propriétaire ; statut Companion en ligne, session interactive
validée, consentements locaux et Broker actifs sur le PC concerné. Suivre aussi
`docs/WORKERS_AI_DEPRECATION_20261106.md`. Ne pas démarrer MAX3 ni désactiver
un contrôle pour réussir une sonde. Si l'état est inconnu ou hors ligne, arrêter.

1. `mel_observe` : sur le PC approuvé, demander une observation texte avec
   `include_screenshot: false`. Vérifier l'identité de l'appareil et l'état
   observé sans publier de contenu privé. Refus attendu pour un autre PC ou
   après STOP/révocation.
2. `mel_companion_powershell_exec` : demander uniquement
   `Write-Output MEL_COPILOT_PROBE` avec `require_success_exit: true`,
   `timeout_ms: 30000` et une clé d'idempotence unique et stable. L'acceptation
   en file n'est pas une preuve d'exécution.
3. `mel_companion_powershell_wait` : consulter la même clé, sans soumettre une
   nouvelle commande. Vérifier le reçu terminal et `probe_matched: true` ;
   aucune sortie brute n'est retournée. Tester
   aussi la non-divulgation après révocation du Broker ou STOP. Une absence de
   reçu n'autorise jamais une nouvelle clé ni une relance.
4. `mel_act` : avec l'accord local, activer une fenêtre de test déjà ouverte,
   sans données sensibles, à partir de son handle et de son processus relevés
   par une observation fraîche. Cette action change le focus mais ne modifie
   pas de données. Conserver l'identifiant de proposition et vérifier le reçu
   puis le résultat visible ; ne pas rejouer une action incertaine.

Pour chaque outil, conserver séparément SHA déployé, identité de l'appareil,
résultat attendu et observé, reçu non sensible, date et approbation explicite du
propriétaire. Les droits sensibles ne peuvent être attribués qu'après la preuve
et l'approbation **de cet outil et de cet appareil**. Une nouvelle version doit
être requalifiée selon le garde SHA. Les étapes 2 et 3 sont corrélées mais leurs
résultats et approbations restent distincts.

## Signature Windows : clé locale non exportable

Réutiliser le parcours existant `scripts/sign-windows-release.ps1
-UseCurrentUserCertificate` et les vérifications de
`scripts/verify-windows-release.ps1`, sans créer de seconde chaîne de release.
La PR #4403 propose une signature de qualification distincte, non qualifiée ;
elle utilise actuellement un PFX sur runner et ne satisfait pas, à elle seule,
le choix d'une clé non exportable sur le PC.

Avant toute signature, le propriétaire doit vérifier localement l'identité du
certificat autorisé, sa validité et le caractère non exportable de sa clé auprès
du fournisseur Windows ou matériel ; la seule présence dans le magasin ne
prouve pas ce caractère. Exiger une approbation locale explicite pour les octets,
le SHA source, le manifeste de stage et l'empreinte du signataire, puis utiliser
le parcours existant et ses contrôles d'inventaire. Ne transmettre ni clé privée,
ni PFX, ni mot de passe à Copilot, au dépôt ou à la CI.

Vérifier ensuite Authenticode, identité du signataire, horodatage si exigé,
empreintes recalculées après signature, inventaire et correspondance du moteur
embarqué. Une signature ou une preuve manquante bloque la qualification : aucun
fallback non signé et aucun déploiement. Ce protocole ne reconstruit pas
Companion et n'autorise pas son installation.
