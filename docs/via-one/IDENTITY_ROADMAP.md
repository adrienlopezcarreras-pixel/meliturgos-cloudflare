# VIA ONE — identité et connexion (à intégrer après le socle)
Développé par Adrien Lopez.

Décision du propriétaire : inscrire ces fonctionnalités dans la feuille de route, sans interrompre le développement de l’infrastructure.

- Clés d’accès WebAuthn/FIDO2 avec vérification utilisateur : empreinte ou reconnaissance faciale via Windows Hello sur appareil compatible, Face ID via appareil Apple compatible, ou authentification interappareils par téléphone. Ne pas collecter ni stocker les données biométriques.
- Mot de passe avec second facteur TOTP (applications Authenticator), codes de récupération à usage unique et procédure de récupération sécurisée. Ne pas traiter TOTP seul comme un facteur primaire.
- Session temporaire par défaut sur appareil emprunté : authentification via navigateur système, échange de code lié au client, révocation, expiration courte, pas de persistance des secrets par défaut. Ne pas présenter un appareil inconnu comme de confiance.
- Identité unique MEL Web / VIA ONE, scopes propriétaire / espace / appareil, contrôle des droits indépendant de l’abonnement et de l’identité commerciale du fondateur. Le Permission Broker reste le point de contrôle des opérations sensibles.
- Utiliser des bibliothèques et services d’identité qualifiés; ne pas inventer un protocole biométrique ou cryptographique. Vérifier les standards actuels au moment de l’implémentation.
- Tests de réception : appareil sans capteur, téléphone disponible ou absent, appareil emprunté, identifiants erronés, rejeu, révocation, récupération et isolation entre comptes. Aucun accès aux données avant authentification et autorisation réelles.

Statut : exigences enregistrées, non implémentées. Aucun nouveau fournisseur, coût ou changement d’autorisation.
