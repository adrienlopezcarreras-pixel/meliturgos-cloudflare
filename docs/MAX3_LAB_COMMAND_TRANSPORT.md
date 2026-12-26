# MAX3 — Contrat de transport authentifié des missions du laboratoire

Statut : primitives du protocole et du rejeu implémentées/testées. **Le listener de missions et l'activation du moteur isolé ne sont pas raccordés.** Le listener d'appairage reste HALTED et ne doit pas recevoir ces routes.

- `src/max3/lab-command-auth.js` : HMAC SHA-256 directionnel, identité laboratoire/appairage/appareil/SHA source/génération de clé, méthode et chemin exacts, nonce et horodatage (30 s), empreinte SHA-256 des octets UTF-8 réellement expédiés et reçus. Une réponse est liée à la preuve de sa requête, à son statut HTTP et à ses octets. Pas de redirection, ni de jeton brut sur le réseau dans ce protocole.
- `scripts/max3-lab-command-auth.ps1` : primitives compatibles Windows PowerShell 5.1. Elles n'ouvrent ni fichier de secrets ni connexion, et ne démarrent aucune mission.
- `createLabCommandNonceClaim` : réservation atomique et persistante du nonce via une base de commandes déjà admise ; l'INSERT exige le marqueur laboratoire de commande (`MAX3_LAB_COMMAND_ONLY`) et le SHA exact. Une base d'appairage ou une base de production n'est pas admissible. Le nonce reste consommé même si l'effet d'une commande est incertain. Aucun DDL implicite, aucun fallback.
- Les fixtures n'utilisent que des clés synthétiques et une base SQLite temporaire. Aucun test ne donne de droit au codeur.

## Raccordement restant (ne pas activer prématurément)

1. Provisionner et vérifier indépendamment, sous les identités isolées, une clé de transport distincte de l'enrôlement, de la clé de statut, et du signataire ; prévoir rotation/révocation et magasin protégé. Ne jamais utiliser un secret de production ni exposer la clé sur le réseau.
2. Provisionner une base de commandes isolée avec inventaire DDL exact et identité attestée ; conserver l'inventaire HALTED actuel intact. N'ouvrir le listener de commandes que sous le superviseur qualifié. Aucun routage vers la production.
3. Remplacer le bearer loopback actuel du moteur laboratoire par ces preuves sur les octets réels et vérifier la réponse avant décodage. Raccorder le côté serveur à la réservation persistante, puis au **contrôle canonique MAX3 de l'autorité de mission**, à la prise de commande et à son reçu transactionnel ; un HMAC valide ne prouve pas l'autorisation propriétaire. Ne pas rejouer un effet incertain. Les contrôles STOP et consentement doivent rester à chaque étape et dans les transactions d'effet.
4. Signer et qualifier le paquet exact, l'admission des comptes/stockages, la coexistence et le démarrage, puis une mission telle que définie par `docs/MAX3_FIRST_MISSION_QUALIFICATION.md`.

Preuve physique partielle : le client PowerShell 5.1 exact a produit le même HMAC que Node pour un résultat UTF-8 synthétique, accepté la preuve de réponse et refusé modification d'octets, expiration et redirection ; reçu appareil `42c8b562-07c4-4b43-b45b-05880eb0c292` (non attesté indépendamment). Aucune signature, installation, activation ou mission réelle.

## Adaptateur HTTP isolé

- `scripts/max3-lab-command-http.mjs` construit un serveur inerte (aucun bind automatique). Les requêtes réelles sont limitées à l'interface et au port de laboratoire, avec quatre en-têtes de preuve, sans Bearer/proxy/redirection, et une réservation atomique du nonce. Le serveur requiert l'admission indépendante du superviseur et un callback transactionnel `dispatchAuthorized` : **le callback doit encore être raccordé au contrôle canonique de l'autorité de mission**, jamais à un dispatch de production.
- `scripts/max3-lab-command-http.ps1` envoie les octets signés et vérifie les octets et le statut réels avant de rendre la réponse au caller. Aucun secret n'est lu par ce module. Le superviseur et la distribution doivent encore lui fournir le module et la clé indépendante.
- La fixture Node en boucle réelle valide le transport et refuse les rejeux, la falsification du corps/route/preuve, les en-têtes Bearer et proxy et le STOP. Elle utilise une base synthétique et une autorité simulée. La CI Windows exécute aussi de véritables requêtes GET et POST avec PowerShell 5.1. Ces tests ne qualifient ni le contrôle produit ni une mission MAX3 réelle. Le listener HALTED et les verrous de démarrage restent inchangés.

## Raccordement côté moteur PowerShell

`Send-CompanionLabHttp` appelle désormais exclusivement `Invoke-Max3LabAuthenticatedHttp` avec l'identité et la clé de commande en mémoire ; l'ancien Bearer est supprimé de la branche laboratoire. Le décodeur JSON ne reçoit que des octets authentifiés, UTF-8 strict ; un contexte incomplet, un module absent, un statut incorrect ou une preuve invalide provoque un refus. Le chemin de production reste inchangé. Le superviseur doit encore fournir les modules épinglés et l'identité/clé isolées, et le serveur doit encore raccorder l'autorité canonique. Le verrou de lancement du laboratoire reste actif.

Preuve physique du trajet moteur extrait → PowerShell 5.1 → HTTP réel : huit requêtes synthétiques, GET/POST réussis, refus redirect/oversize/tableau d'autorité/réponse non signée/altération, vérification sans Bearer/proxy/cookie, port et fichiers temporaires nettoyés. Reçu appareil `7547a00a-b4f7-40f3-9ade-178427f176b2`, exit 0, non attesté indépendamment ; ni démarrage du moteur complet, ni signature, ni mission réelle.
