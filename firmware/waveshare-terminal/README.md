# MEL MINI — Waveshare ESP32-S3 Touch LCD 3.5-C

Firmware candidat `0.6.20-link-recovery`, ESP-IDF 5.4.2, base officielle
Waveshare commit `283ec84c566c096f8c30493b93dcd4b0bb608de7`.
Caméra OV5640, écran/tactile, AXP2101, ES8311 et stockage interne FAT.
Le candidat conserve les exigences d’appairage de la base `0.6.15-secure-passkey`.

## Protocole

La MINI est **périphérique/serveur BLE Link V2**. L'APK doit être
central/client BLE pour ABF0/ABF1/ABF2/ABF3, MTU négocié et flux
audio ADPCM avec CRC, séquences et crédits. Le candidat de correction
impose une liaison chiffrée avec appairage/bonding BLE pour les
caractéristiques d'écriture, une SESSION horodatée valide et une
MEDIA_CONFIG uniquement après session sécurisée.
Une réception HELLO n'est **jamais** suffisante pour annoncer la
session opérationnelle. La MINI émet `ACK / SESSION_OK` uniquement
après validation de la SESSION et de l'horloge, hors du callback NimBLE.

### Appairage sécurisé — candidat non encore validé sur matériel

Le candidat active LE Secure Connections, bonding et l'exigence MITM dans NimBLE.
La MINI génère un passkey temporaire à six chiffres lors du nouvel appairage,
l'affiche sur son écran et attend sa saisie dans la fenêtre système Android.
Le passkey n'est ni journalisé ni transporté dans les trames Link V2; il est
effacé de l'état visible après chiffrement confirmé ou déconnexion. La session
n'est marquée prête que si le lien est chiffré, authentifié et bondé.

Les anciens bonds établis en mode Just Works ne sont **pas** convertis en bonds
MITM par magie : le candidat les refuse s'ils ne possèdent pas l'attribut
d'authentification requis. Leur migration doit être qualifiée sur le téléphone
réel; elle peut demander de retirer uniquement l'ancien appairage Bluetooth
dans les paramètres Android puis de refaire le jumelage avec la MINI en main.
Ne pas effacer les données MEL/NVS, et ne pas flasher pour effectuer cette
migration.

Le passkey et le parcours de migration restent **candidats** jusqu'à validation
sur l'ESP32-S3 physique et le téléphone Android réel. Les CI ne prouvent ni
l'affichage réel du code, ni la fenêtre Android de saisie, ni la résistance MITM.

## Reprise du lien et protection des données

La MINI attend une confirmation ATT pour les indications. Une pénurie
de mémoire avant acceptation autorise au plus quatre tentatives. Chaque
tentative vérifie à nouveau la connexion et la MTU. En cas de confirmation
manquante, la MINI exige une nouvelle connexion avant la prochaine indication.
Une notification reste soumise aux crédits du protocole.

Au démarrage et après une coupure, la MINI recherche le téléphone en
Bluetooth. La connexion à un réseau Wi-Fi se lance depuis les réglages.
Une configuration média n’est acceptée que pour la demande en cours et
la session authentifiée. Les paramètres sont effacés à la fin de l’échange.
Un appui court ouvre les réglages. Un appui long demande une seule capture
USB au format MELCAP. Le diagnostic reste bloqué pendant l’appairage,
hors de la vue principale ou au cours d’un changement de vue.

La partition FAT ne peut être initialisée automatiquement que si elle est
entièrement lisible et effacée. En cas d’échec de montage avec des données
existantes, conserver la partition pour récupération. Le contrôle 8.3 crée
un fichier exclusif et ne tronque aucun fichier existant.

## Validation

Avec Node et g++ depuis la racine, `node --test tests/mini-link-recovery.test.mjs`
compile les fonctions d’émission et de confirmation du firmware avec des
interfaces radio et système de test. Chaque série couvre neuf situations
d’indication et une notification. Les 1 000 séries vérifient les erreurs,
la reconnexion, les confirmations tardives et la pression mémoire.
Le test de stockage vérifie aussi la dernière page partielle de la partition.


Les suites C++ sur GitHub Actions testent 10 000 trames aléatoires,
près de 50 000 corruptions/troncatures et 1 000 blocs ADPCM.
Ce ne sont PAS des tests micro ou haut-parleur sur carte réelle.

Le flash USB et la mise à jour OTA ne s'exécutent pas automatiquement.
Aucun reset ne peut venir de la routine planifiée GitHub.
Sur la carte réelle, vérifier micro, sortie vocale, caméra, Wi-Fi/BLE,
appairage, 30 reconnexions, 10 STT/TTS, mémoire et redémarrage.
La sauvegarde des paramètres/NVS précède toute installation physique.
Voir `docs/mini-firmware-safe-update-rollback.md`.

**Aucune déclaration DONE_VERIFIED sans preuve matérielle sur le SHA exact.**
