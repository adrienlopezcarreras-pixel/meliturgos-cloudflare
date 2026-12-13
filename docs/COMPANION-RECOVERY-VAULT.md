# COMPANION — secours indépendant (candidat V1)
 
## Objectif et limites
La version Grok, son moteur, son EXE, ses règles de contrôle et son updater restent inchangés. Le coffre de secours fonctionne dans GitHub, même si la file Windows est bloquée. Il conserve les quatre actifs d'une publication signée exacte, et un reçu de vérification. Il n'est ni un second agent de prise de contrôle, ni un mécanisme d'installation automatique.
 
## Préparation propriétaire avant le prochain départ
1. Télécharger l'étape de signature externe du commit Grok c66da96ed995297386ae9148e8597613dd3f83b6 (Actions, run 48953088336, artifact 16607941865).
2. Sur Windows, appliquer la procédure de signature existante, sans changer les sources ni le script d'update. Contrôler Authenticode Valid, empreinte du signataire, SHA-256 du moteur signé et du ZIP final. Conserver les valeurs vérifiées séparément et utiliser la procédure de publication signée existante. Ne jamais déposer la clé privée dans GitHub, les journaux ou le coffre.
3. Après publication autorisée des actifs, lancer le workflow companion-recovery-vault sur main avec le SHA exact, la version, l'empreinte approuvée et les deux SHA-256 obtenus indépendamment. Télécharger également une copie locale du coffre vérifié. Conservation de l'artifact GitHub : 90 jours, sous réserve de la politique du dépôt.
4. Qualifier la mise à jour normale du superviseur et vérifier séparément que la file reçoit une observation autorisée, sans action mutante. Une présence heartbeat seule ne prouve pas la disponibilité.
 
## Incident à distance
- Si le superviseur est connecté mais que le moteur ne réclame plus les commandes, consulter son état et le statut de mise à jour. Ne pas envoyer de commandes répétitives.
- Si une version signée est nécessaire, utiliser le coffre et le circuit existant de préparation/promotion du moteur signé, sous approbation explicite. Le coffre ne modifie pas la production et ne confère pas d'autorisation d'activation. Vérifier la compatibilité avec le commit cible et l'anti-retour.
- Si SIGNATURE_REJECTED persiste, contrôler les empreintes exactes et le signataire installé. Ne pas modifier le contrôle de signature. Si aucun paquet signé compatible n'est disponible, la maintenance locale reste requise.
- Si le superviseur est hors ligne, ni ce coffre ni MEL ne peuvent rétablir sa connexion. Une maintenance distante indépendante nécessiterait un canal officiellement provisionné, testé et approuvé avant l'incident.
 
## Qualification requise
Tests synthétiques des pins, refus d'un faux reçu et absence d'autorité d'activation; vérification intégrale d'une publication signée réelle; essai de récupération après panne simulée de la file; vérification du contrôle local et du STOP. Aucune signature, installation, promotion ni action sur le PC pendant le développement de cette branche. Ne pas présenter le coffre comme un secours opérationnel complet avant recette Windows.
