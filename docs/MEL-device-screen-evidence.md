# Contrôle visuel local de MEL MINI et Android

Avant un essai, relever la version du logiciel, la liaison active et le résultat attendu. Garder les captures sur la machine autorisée. Elles peuvent contenir le texte du chat. Fermer les autres applications visibles et masquer toute information personnelle. L’option `--owner-consent` confirme l’accord préalable du propriétaire pour une seule capture.

## MEL MINI

Avec Python et pyserial, ouvrir le lecteur sur le port USB de la carte. Vérifier le port avant exécution. L’ouverture peut provoquer une réinitialisation selon le matériel.

```sh
python tools/mel-device-screen-evidence.py --owner-consent --out mini-avant.png mini --port COM3
```

Pour la version candidate 0.6.20, maintenir le bouton des réglages depuis l’écran principal. La capture reste bloquée en cours d’appairage. Éviter les écrans de configuration et ne jamais capturer un code de jumelage.

Le lecteur vérifie l’identité USB Espressif. Le format `MELCAP` actuel transporte 320 × 480 pixels RGB565 avec les octets permutés par LVGL. Le lecteur vérifie les positions des blocs de 32 octets et la taille finale. Ce format ne transmet pas de somme de contrôle du contenu. Le format historique `MELSCREEN` transporte des blocs RGB888 numérotés et une somme FNV-1a. Le lecteur attend une nouvelle trame complète et refuse tout mélange des formats. Les outils de réception PowerShell existants restent utilisables.

## Android

Utiliser un téléphone déjà autorisé pour ADB et l’identifiant exact donné par `adb devices -l`. Garder MEL seule au premier plan sur tout l’écran. Masquer les notifications et éviter le mode écran partagé. La capture ADB englobe l’affichage du téléphone, y compris les éléments système.

```sh
python tools/mel-device-screen-evidence.py --owner-consent --out android-avant.png android --serial SERIAL
```

Le lecteur vérifie la fenêtre MEL avant et après la capture. Il abandonne en cas de changement, d’ambiguïté ou de dépassement du délai global de 30 secondes. Il respecte les restrictions Android sur les fenêtres protégées.

## Interprétation et vérification

Le lecteur produit un PNG local sans écraser un fichier existant et affiche son empreinte SHA-256. Le rendu logiciel et l’état optique de la dalle doivent être vérifiés séparément. Pour une erreur de chat, conserver le code HTTP et tester à nouveau après reconnexion avec un nom de fichier différent. Appliquer la [procédure MINI](mini-firmware-safe-update-rollback.md) avant toute installation.

```sh
python3 -m unittest discover -s tests -p test_mel_device_screen_evidence.py
```

Les essais isolés utilisent des trames déterministes et des réponses ADB de test. L’identification du port, la qualité de l’affichage réel et les délais sur USB et Wi-Fi restent à vérifier sur appareil.
