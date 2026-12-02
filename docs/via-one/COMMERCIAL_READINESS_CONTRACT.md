# VIA ONE — dossier de préparation à la commercialisation
Développé par Adrien Lopez. Révision du 2 décembre 2026. Aucune certification, conformité juridique définitive, prise de contact ni commercialisation revendiquée.

Le registre commercial-readiness.json contient 25 conditions de réception bloquantes. Les deux éditions partagent le noyau mais restent séparées selon DUAL_EDITION_CONTRACT.md. Les travaux internes ne sont pas suspendus par les conditions commerciales. La distribution publique reste interdite par la décision projet tant que les conditions applicables ne sont pas qualifiées; ce document ne constitue pas un verrou technique de déploiement.

## Microsoft et éditeurs
Préparer une démo réelle, diagrammes de flux, modèle de menace, politique de permissions, liste des API/SDK et licences, preuves de signature et d'installation/désinstallation, SBOM, compatibilité Windows et sécurité des mises à jour. Étudier MSIX Store et EXE signé en distribution directe séparément : compatibilité réelle des moteurs et du mode portable, exigences Store, signature Authenticode, tests WACK selon périmètre. Aucun contournement UAC, antivirus, règles d'entreprise ou protections des logiciels. Ne pas utiliser de label ou logo de partenaire sans autorisation. Vérifier conditions actualisées avant soumission.
Sources : https://learn.microsoft.com/fr-fr/windows/apps/distribute-through-store/how-to-distribute-your-win32-app-through-microsoft-store
https://learn.microsoft.com/windows/apps/package-and-deploy/code-signing-options
https://learn.microsoft.com/en-us/windows/apps/publish/store-policies
https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msi/app-certification-process

## Conformité UE/France : étude et preuves
- RGPD : privacy by design/default, cartographie et base légale, minimisation, droits, politique et contrats des sous-traitants, sécurité, AIPD si nécessaire, incidents et conservation. Éviter les diagnostics contenant données personnelles ou secrets; pas d'accès support implicite.
- CRA : déterminer champ d'application, classification, obligations fabricant, dossier technique et conformité, SBOM, traitement des vulnérabilités, durée de support et notifications. Les obligations de déclaration pertinentes s'appliquent depuis le 11 septembre 2026; application générale à partir du 11 décembre 2027. Vérifier exigences exactes pour la version et date de mise sur le marché.
- AI Act : déterminer rôle et classification pour chaque usage; prévoir transparence et étiquetage lorsque applicables, documentation des modèles/fournisseurs, évaluations et supervision humaine. Les obligations de transparence de l'article 50 s'appliquent depuis le 2 août 2026. Pas de conclusion de conformité globale.
- Vente : identifier l'entité vendeuse et sa fiscalité, CGV/CGU, mentions, prix, consentement, factures et avoirs, résiliation/rétractation applicable, garanties et médiation. Qualifier juridiquement les dépôts/fonds clients et utiliser un PSP autorisé; ne pas mélanger fonds tiers et recettes. Aucun paiement activé.
Sources : https://www.cnil.fr/fr/securite-encadrer-les-developpements-informatiques
https://www.cnil.fr/fr/securite-gerer-la-sous-traitance
https://digital-strategy.ec.europa.eu/fr/policies/cra-summary
https://digital-strategy.ec.europa.eu/fr/policies/cra-reporting
https://digital-strategy.ec.europa.eu/en/policies/guidelines-ai-transparency-obligations
https://www.economie.gouv.fr/dgccrf/les-fiches-pratiques/e-commerce-les-regles-entre-professionnels-et-consommateurs
https://www.economie.gouv.fr/dgccrf/les-fiches-pratiques/delais-de-reflexion-ou-de-retractation-comment-sappliquent-ils
https://acpr.banque-france.fr/en/node/26817

## Support et actions sensibles
Le socle support-service.js et d1-support-store.js implémente tickets, historique, consentement au diagnostic structuré, changements d'état et révisions. Pas de route ni identité/assignment réelle, ni notifications, UI, purge ou traitement des données libres implémentés. Ne pas exposer avant qualification. Les textes libres peuvent contenir des secrets: prévoir avertissement, prévisualisation, contrôle et rétention. Les agents ne disposent pas d'une liste globale dans ce service.
action-sensitivity.js produit des exigences consultatives selon l'action et ses effets, jamais des droits. Profil commercial à appliquer seulement après raccordement côté exécuteur et Broker; ne pas modifier les autorisations existantes du profil interne. Aucun accès support à un PC sans consentement distinct. Le registre de scénarios comprend désormais S25–S31. Tous non qualifiés.
Budget additionnel de développement : zéro; aucune dépense, certificat, dépôt administratif ou accord externe.
