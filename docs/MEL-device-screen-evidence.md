# MEL MINI / Android — evidence visuelle de qualification

## Diagnostic à reproduire
Le propriétaire signale « échec chat 503 » sur le MINI. Ce symptôme n'est pas une preuve de cause réseau ni une validation physique. Relever l'heure, la version, l'état BT/Wi-Fi, la capture et la réponse HTTP diagnostique avant de modifier le traitement du chat.

## MINI
- Firmware candidat 0.6.19-screen-evidence, LVGL 8.4 : bouton CAP USB sur avatar et chat. Appui court = une image; appui long = session locale de cinq minutes, CAP ON visible, appui long à nouveau = révocation. Expiration automatique, pas d'activation distante.
- Les vues Wi-Fi, appairage, paramètres et le code BLE affiché sont exclues. Une capture est un rendu LVGL, pas une mesure optique de la dalle. Pas de second pilote USB/JTAG, pas d'écriture flash pendant la capture.
- Sur Windows, installer pyserial dans l'environnement Python de qualification. Ouvrir le lecteur avant l'appui ou pendant la session :
  `python tools/mel-device-screen-evidence.py --owner-consent --out mini-before.png mini --port COM3`
- Le lecteur exige le VID/PID Espressif, des trames séquencées et un checksum FNV-1a, puis produit un PNG local et son SHA-256. Ne conserve pas les logs série. L'ouverture du port peut dépendre du pilote; vérifier l'absence de reset sur matériel. Ne pas utiliser esptool pour la capture.

## Android
- Remettre ADB en service via l'appairage local déjà prévu. Choisir le numéro de série exact obtenu par `adb devices -l`; MEL doit être au premier plan sur un écran non sensible.
- `python tools/mel-device-screen-evidence.py --owner-consent --out android-before.png android --adb adb --serial SERIAL`
- Capture PNG binaire avec `adb exec-out screencap -p`, vérification du package au premier plan avant et après. Ne contourne pas FLAG_SECURE. Ne pas capturer les écrans de saisie de secrets; autorisation explicite pour chaque capture. Aucun envoi automatique de l'image.

## Cycle de mise à jour
1. Conserver preuves avant, version installée et état du chat.
2. Corriger sur branche MEL, qualifier SHA exact, construire les artefacts candidats. Ne jamais présenter une image synthétique comme preuve matérielle.
3. MINI : respecter docs/mini-firmware-safe-update-rollback.md (sauvegarde, vérification manifeste/SHA, intervention locale supervisée, OTA sur slot inactif). Android : réutiliser les actions existantes de maintenance assess/stage/install; APK signé, certificat identique, version croissante, sauvegarde base.apk. Aucune réinitialisation de données.
4. Capturer après, rejouer chat/503, STOP, voix, BLE/Wi-Fi, caméra et reconnexion. Comparer les preuves et les versions; ne déclarer la qualification physique acquise qu'après exécution réelle.

## Qualification logicielle
`python -m unittest discover -s tests -p test_mel_device_screen_evidence.py`
Le workflow firmware doit compiler avec CONFIG_LV_USE_SNAPSHOT=y effectivement appliqué. La réception USB, les couleurs/dimensions, la charge mémoire/audio et la session locale doivent être qualifiées sur le MINI réel. Aucune capture réelle ni mise à jour automatique n'est revendiquée avant ces preuves.

La version 0.6.19-screen-evidence distingue les nouvelles images des binaires 0.6.18-tts-reserved. Ne pas promouvoir l'archive historique de la PR #4084 comme mise à jour OTA : son numéro de version était encore inchangé. Requalifier les binaires du nouveau SHA et leur manifeste avant installation.
