# MEL · inventaire W2

[Protocole, sources, limites et scénarios](W2-audit.md)

Mode | Vue | Commande | Libellé | Lien ou événements directs | 1366 | 390 | Preuve
---|---|---|---|---|---|---|---
normal | global | themeTrigger | ⚡ Thèmes | click | visible | visible | Thème activé
normal | global | BUTTON classic Bibliothèque | Bibliothèque | click | visible | visible | Thème activé
normal | global | BUTTON granada Granada · Cathédrale | Granada · Cathédrale | click | visible | visible | Thème activé
normal | global | BUTTON guadix Guadix · Virgen de Gracia | Guadix · Virgen de Gracia | click | visible | visible | Thème activé
normal | global | BUTTON crusade Croisés · Jérusalem | Croisés · Jérusalem | click | visible | visible | Thème activé
normal | global | BUTTON aviation Aviation · 1940 | Aviation · 1940 | click | visible | visible | Thème activé
normal | global | BUTTON amazon Diablo · Amazone · Acte I | Diablo · Amazone · Acte I | click | visible | visible | Thème activé
normal | global | BUTTON paladin Diablo · Paladin · Acte IV | Diablo · Paladin · Acte IV | click | visible | visible | Thème activé
normal | global | BUTTON futuristic Futuriste | Futuriste | click | visible | visible | Thème activé
normal | global | melAvatar | Parler à MEL au micro | click,keydown | visible | visible | DOM
normal | global | promptInput | Message à MEL | input,keydown,paste | visible | visible | DOM
normal | global | previousMessage | ↩ Reprendre le dernier échange | click,keydown | visible | visible | Parcours isolé
normal | global | melLocalChat | — | change | visible | visible | DOM
normal | global | drop | Ajouter des fichiers | click,dragleave,dragover,drop,keydown | visible | visible | DOM
normal | global | fileInput | Ajouter des fichiers | change | masqué | masqué | Condition à qualifier
normal | global | interrupt | Interrompre | click | visible | visible | DOM
normal | global | uncensored | UNCENSORED | click | visible | visible | DOM
normal | global | send | Envoyer | click | visible | visible | DOM
normal | global | full | Mode complet | click | visible | visible | Parcours isolé
normal | historique | Limite de lecture | Afficher les 20 messages précédents Historique limité a | — | visible | visible | 80 messages
normal | historique | BUTTON Afficher les 20 messages précédents | Afficher les 20 messages précédents | click | visible | visible | 80 messages
complet | mel-mode-switch | DETAILS Mode completCentre de contrôle⌄ | Mode completCentre de contrôle⌄ | keydown | visible | masqué | DOM
complet | mel-mode-switch | melModeSwitcher | Changer de mode MEL | — | visible | masqué | DOM
complet | mel-mode-switch | A / Mode normal | Mode normal | / | visible | masqué | DOM
complet | mel-mode-switch | A /professor?mode=workshop Mode Workshop | Mode Workshop | /professor?mode=workshop | visible | masqué | DOM
complet | global | BUTTON overview ⌂Vue d’ensemble | ⌂Vue d’ensemble | click | visible | — | DOM
complet | global | BUTTON chat ◌Conversation | ◌Conversation | click | visible | visible | DOM
complet | global | A /revenus ¤TravailMEL WORK | ¤TravailMEL WORK | /revenus | visible | visible | DOM
complet | global | A /test/contingence ↯Contingence | ↯Contingence | /test/contingence | visible | visible | DOM
complet | global | BUTTON lora ◈Entraînement | ◈Entraînement | click | masqué | masqué | Condition à qualifier
complet | global | BUTTON computer ▤Ordinateur | ▤Ordinateur | click | visible | visible | DOM
complet | global | BUTTON terminal ▥MINI & téléphone | ▥MINI & téléphone | click | visible | visible | DOM
complet | global | BUTTON memory ◎Mémoire | ◎Mémoire | click | visible | visible | DOM
complet | global | mobileMoreNav | •••Plus | click,keydown | visible | visible | DOM
complet | mobileMoreMenu | A / Mode normal | Mode normal | / | masqué | visible | DOM
complet | mobileMoreMenu | A /professor?mode=workshop Mode Workshop | Mode Workshop | /professor?mode=workshop | masqué | visible | DOM
complet | mobileMoreMenu | BUTTON meeting Consultation multi-IA | Consultation multi-IA | click | visible | visible | DOM
complet | mobileMoreMenu | BUTTON development Développement | Développement | click | visible | visible | DOM
complet | mobileMoreMenu | BUTTON connections Connexions | Connexions | click | visible | visible | DOM
complet | mobileMoreMenu | BUTTON skills Compétences | Compétences | click | visible | visible | DOM
complet | mobileMoreMenu | BUTTON diagnostics Diagnostic | Diagnostic | click | visible | visible | DOM
complet | mobileMoreMenu | BUTTON roadmap Feuille de route | Feuille de route | click | visible | visible | DOM
complet | mobileMoreMenu | BUTTON lora Entraînement | Entraînement | click | visible | visible | DOM
complet | global | A / Retour à l’accueil | Retour à l’accueil | / | visible | masqué | DOM
complet | global | pcMode | État de Companion en attente. | click | visible | visible | DOM
complet | global | melFullCycle | État autonomie non confirmé : aucun cycle ne peut être demandé. | click | bloqué | masqué | DOM
complet | global | melFullMax | MAX indisponible : moteur non confirmé. | click | bloqué | masqué | DOM
complet | global | melFullStop | Demander l’arrêt de tout développement autonome. | click | visible | masqué | DOM
complet | global | melFullActivity | Tout ce que MEL fait : travaux, étapes, journal, pont cloud, MEL WORK. | click | visible | masqué | DOM
complet | global | A /veille Ce que la veille a trouvé et ce qu’elle propose de développer. | Ce que la veille a trouvé et ce qu’elle propose de développer. | /veille | visible | masqué | DOM
complet | advanced-controls | DETAILS Avancé | Avancé | toggle | visible | visible | DOM
complet | advanced-controls | SUMMARY Avancé | Avancé | — | visible | visible | DOM
complet | advanced-controls | neuronAddDay | Autorise un jour supplémentaire de neurones cloud, valable 7 jours ; inutile pour le moteur local | click | masqué | masqué | Condition à qualifier
complet | global | melFullNextMission | Met en attente la mission actuelle si possible, ou demande un cycle si aucune mission ne travaille. | click | masqué | — | DOM
complet | global | melFullDeleteMission | Annule la mission et la retire de la file sans effacer sa trace d’audit. | click | masqué | — | DOM
complet | global | melClearActivity | Annuler les travaux ouverts | click | masqué | masqué | Condition à qualifier
complet | global | desktopActivityClose | Fermer le panneau d’activité | click | visible | masqué | DOM
complet | overview | mobileStartCycle | État autonomie non confirmé : aucun cycle ne peut être demandé. | click | masqué | bloqué | DOM
complet | overview | mobileMax | MAX indisponible : moteur non confirmé. | click | masqué | bloqué | DOM
complet | overview | mobilePauseAutonomy | Demander l’arrêt de tout développement autonome. | click | masqué | visible | DOM
complet | overview | mobileActivityAutonomy | Activité | click | masqué | visible | DOM
complet | overview | A /veille Veille des capacités | Veille des capacités | /veille | masqué | visible | DOM
complet | overview | mobileClearActivity | Annuler les travaux ouverts | click | masqué | masqué | Condition à qualifier
complet | overview | learningChip | Cliquer pour afficher les détails | click,keydown | visible | visible | Parcours isolé
complet | overview | melRunBenchmark | Lancer benchmark | click | visible | visible | DOM
complet | overview | melPrepareLora | Préparer LoRA | click | visible | visible | DOM
complet | overview | BUTTON chat Parler à MEL | Parler à MEL | click | visible | visible | DOM
complet | overview | BUTTON roadmap Voir la feuille de route | Voir la feuille de route | click | visible | visible | DOM
complet | overview | BUTTON diagnostics Tester le système | Tester le système | click | visible | visible | DOM
complet | chat | TEXTAREA Réponse ? | Réponse ? | — | visible | visible | DOM
complet | chat | ownerRequestSend-w2 | Envoyer à MEL | click | visible | visible | Parcours isolé
complet | chat | BUTTON MEL 0 | MEL 0 | click | visible | visible | DOM
complet | chat | BUTTON Chat 0 | Chat 0 | click | visible | visible | DOM
complet | chat | BUTTON Tous | Tous | click | visible | visible | DOM
complet | chat | coreJump | Rejoindre le message de MEL | #chatlog | masqué | masqué | Condition à qualifier
complet | chat | newCleanChat | Nouvelle conversation | click | visible | visible | DOM
complet | chat | resumeLatestChat | Reprendre | click | visible | visible | Parcours isolé
complet | chat | melRoleAssistant | Conversation | click | visible | visible | DOM
complet | chat | melRoleCode | Code | click | visible | visible | DOM
complet | chat | chatLoraMode | UNCENSORED | click | masqué | masqué | Condition à qualifier
complet | chat | melLocalChat | — | change | masqué | masqué | Condition à qualifier
complet | chat | chatInput | Message à MEL | paste | visible | visible | DOM
complet | chat | chatFileInput | Joindre des fichiers au chat | change | masqué | masqué | Condition à qualifier
complet | chat | chatAttach | Joindre | click | visible | visible | DOM
complet | chat | chatSend | Envoyer | — | visible | visible | DOM
complet | chat | chatSendAfter | Mettre le message en attente jusqu’à la fin de la réponse | click | bloqué | bloqué | DOM
complet | chat | melCodeContinue | Continuer | click | bloqué | bloqué | DOM
complet | chat | melCodeAutoContinue | — | change | visible | visible | DOM
complet | chat | chatInterrupt | Interrompt seulement la réponse du chat en cours ; les cycles de MEL continuent | click | visible | visible | DOM
complet | chat | melCodeLiveClear | Effacer | click | masqué | masqué | Condition à qualifier
complet | chat | melCodeLiveCollapse | Afficher | click | visible | visible | DOM
complet | chat | DETAILS Lecture de l’état de MAX… | Lecture de l’état de MAX… | toggle | masqué | masqué | Condition à qualifier
complet | chat | melCodeMax | Lecture de l’état de MAX… | — | masqué | masqué | Condition à qualifier
complet | skills | refreshSkills | Actualiser la santé | click | visible | visible | DOM
complet | roadmap | rmRefresh | Actualiser les preuves | click | visible | visible | DOM
complet | roadmap | rmStatus | Filtrer la feuille de route par statut | change | visible | visible | DOM
complet | roadmap | rmPriority | Filtrer la feuille de route par priorité | change | visible | visible | DOM
complet | multi | melUnifiedMeetingTab | Consultation IA | click,keydown | visible | visible | Parcours isolé
complet | multi | melUnifiedDevelopmentTab | Développement | click,keydown | visible | visible | Parcours isolé
complet | meeting | multiInput | Question à consulter auprès de plusieurs modèles | — | visible | visible | DOM
complet | meeting | multiN | Nombre de modèles à consulter | — | visible | visible | DOM
complet | meeting | multiTeacher | Modèle professeur | — | visible | visible | DOM
complet | meeting | multiRun | Consulter les modèles | click | visible | visible | DOM
complet | development | workGoal | Objectif de développement | input | visible | visible | DOM
complet | development | workCreate | Préparer | click | visible | visible | DOM
complet | development | workRefresh | Rafraîchir | click | visible | visible | DOM
complet | development | workComputerOpen | Ouvrir le contrôle complet | /professor?view=computer | visible | visible | DOM
complet | development | workComputerState | Actualiser l’état du Companion | click | visible | visible | DOM
complet | development | workComputerSelect | Ordinateur Windows pour MEL Work | change | visible | visible | DOM
complet | development | workComputerView | Observer l’écran | click | visible | visible | DOM
complet | development | workComputerAnalyze | Faire analyser la capture par MEL | click | bloqué | bloqué | DOM
complet | development | workComputerRevokeConsent | Révoquer le consentement et supprimer la capture | click | visible | visible | DOM
complet | development | workComputerControlConsent | — | change | bloqué | bloqué | DOM
complet | development | workComputerRefreshScreen | Actualiser l’écran | click | bloqué | bloqué | DOM
complet | development | workComputerStop | Arrêt immédiat | click | visible | visible | DOM
complet | development | workComputerControlText | Texte à taper sur le PC | — | bloqué | bloqué | DOM
complet | development | workComputerControlKey | EntréeTabulationÉchapRetour arrièreSupprimerFlèche haut | — | bloqué | bloqué | DOM
complet | development | workComputerSendText | Saisir le texte | click | bloqué | bloqué | DOM
complet | development | workComputerSendKey | Envoyer la touche | click | bloqué | bloqué | DOM
complet | development | workComputerInterpretConsent | — | — | bloqué | bloqué | DOM
complet | memory | memoryRefresh | Actualiser | click | visible | visible | DOM
complet | memory | A /api/export Télécharger l’export | Télécharger l’export | /api/export | visible | visible | DOM
complet | memory | shardVaultSnapshot | Sauvegarder maintenant | click | visible | visible | Parcours isolé
complet | memory | shardVaultRefresh | Actualiser | click | visible | visible | DOM
complet | memory | A /shardvault Explorer les sauvegardes et Internet | Explorer les sauvegardes et Internet | /shardvault | visible | visible | DOM
complet | memory | chatgptStatusRefresh | Actualiser l’archive | click | visible | visible | DOM
complet | memory | chatgptFile | Importer une archive ChatGPT | change | visible | visible | DOM
complet | memory | chatgptPreaudit | 1. Pré-auditer | click | visible | visible | DOM
complet | memory | chatgptImport | 2. Importer et finaliser | click | bloqué | bloqué | DOM
complet | terminal | terminalPairCreate | Créer un code d’appairage | click | visible | visible | DOM
complet | terminal | terminalRefresh | Actualiser | click | visible | visible | DOM
complet | terminal | miniFlashCompanion | Mettre à jour MINI par le Companion | click | visible | visible | DOM
complet | terminal | androidPairHost | Adresse IP et port d’association Android | — | visible | visible | DOM
complet | terminal | androidPairCode | Code d’association Android à six chiffres | — | visible | visible | DOM
complet | terminal | androidConnectHost | Adresse IP et port de connexion Android | — | visible | visible | DOM
complet | terminal | androidUpdateCompanion | Mettre à jour l’APK par le Companion | click | visible | visible | DOM
complet | lora | freeLoraRefresh | Actualiser l’état | click | visible | visible | DOM
complet | lora | legacyLoraDetails | Détails techniques — étapes, fichiers, workflows et preuves | — | masqué | masqué | Condition à qualifier
complet | lora | SUMMARY Détails techniques — étapes, fichiers, workflows et pre | Détails techniques — étapes, fichiers, workflows et pre | — | masqué | masqué | Condition à qualifier
complet | lora | freeLoraColab | Voir Kaggle | https://www.kaggle.com/code/adrienlopezcarreras/mel-lora-uncensored-notebook-t4 | masqué | masqué | Condition à qualifier
complet | lora | freeLoraHf | Voir le bundle | https://huggingface.co/Meliturgos/mel-lora-uncensored | masqué | masqué | Condition à qualifier
complet | lora | freeLoraTrain | Lancer un entraînement | click | masqué | masqué | Condition à qualifier
complet | lora | freeLoraActiveRun | Voir le run GitHub | https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/actions/workflows/lora-kaggle-free-gpu.yml | masqué | masqué | Condition à qualifier
complet | lora | DETAILS Parcours expérimental (5 jalons) | Parcours expérimental (5 jalons) | — | masqué | masqué | Condition à qualifier
complet | lora | SUMMARY Parcours expérimental (5 jalons) | Parcours expérimental (5 jalons) | — | masqué | masqué | Condition à qualifier
complet | lora | abliterationPreflight | Lancer la prévalidation Abliteration | click | masqué | masqué | Condition à qualifier
complet | lora | abliterationRefresh | Actualiser le dernier run | click | masqué | masqué | Condition à qualifier
complet | lora | A https://colab.research.google.com/drive/1VYm3hOcvCpbGiqKZb141gJwjdmmCcVpR?usp=sharing Ouvrir le notebook d'abliteration | Ouvrir le notebook d'abliteration | https://colab.research.google.com/drive/1VYm3hOcvCpbGiqKZb141gJwjdmmCcVpR?usp=sharing | masqué | masqué | Condition à qualifier
complet | lora | A https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/actions Consulter les preuves GitHub | Consulter les preuves GitHub | https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/actions | masqué | masqué | Condition à qualifier
complet | lora | qwenGpuRefresh | Suivre Qwen3 GPU | click | masqué | masqué | Condition à qualifier
complet | lora | qwenGpuTrain | Lancer Qwen3 GPU Kaggle (si corpus validé) | click | masqué | masqué | Condition à qualifier
complet | lora | qwenPreflight | Lancer la prévalidation Qwen3 | click | masqué | masqué | Condition à qualifier
complet | lora | qwenRefresh | Actualiser le dernier run | click | masqué | masqué | Condition à qualifier
complet | lora | A https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/main/scripts/train-qwen3-lora.py Consulter le trainer Qwen | Consulter le trainer Qwen | https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/blob/main/scripts/train-qwen3-lora.py | masqué | masqué | Condition à qualifier
complet | lora | DETAILS Plan de travail du nouveau Qwen3-14B (7 jalons) | Plan de travail du nouveau Qwen3-14B (7 jalons) | — | masqué | masqué | Condition à qualifier
complet | lora | SUMMARY Plan de travail du nouveau Qwen3-14B (7 jalons) | Plan de travail du nouveau Qwen3-14B (7 jalons) | — | masqué | masqué | Condition à qualifier
complet | lora | DETAILS Recette QLoRA et paramètres proposés | Recette QLoRA et paramètres proposés | — | masqué | masqué | Condition à qualifier
complet | lora | SUMMARY Recette QLoRA et paramètres proposés | Recette QLoRA et paramètres proposés | — | masqué | masqué | Condition à qualifier
complet | lora | DETAILS Sources et notebooks à intégrer (12 ressources) | Sources et notebooks à intégrer (12 ressources) | — | masqué | masqué | Condition à qualifier
complet | lora | SUMMARY Sources et notebooks à intégrer (12 ressources) | Sources et notebooks à intégrer (12 ressources) | — | masqué | masqué | Condition à qualifier
complet | lora | A https://huggingface.co/nicoboss/Qwen3-14B-Uncensored-Lora Adaptateur Qwen3-14B Uncensored (nicoboss) | Adaptateur Qwen3-14B Uncensored (nicoboss) | https://huggingface.co/nicoboss/Qwen3-14B-Uncensored-Lora | masqué | masqué | Condition à qualifier
complet | lora | A https://colab.research.google.com/drive/1VYm3hOcvCpbGiqKZb141gJwjdmmCcVpR?usp=sharing Notebook Colab communiqué | Notebook Colab communiqué | https://colab.research.google.com/drive/1VYm3hOcvCpbGiqKZb141gJwjdmmCcVpR?usp=sharing | masqué | masqué | Condition à qualifier
complet | lora | A https://erichartford.com/uncensored-models Eric Hartford — Uncensored Models | Eric Hartford — Uncensored Models | https://erichartford.com/uncensored-models | masqué | masqué | Condition à qualifier
complet | lora | A https://medium.com/@mlabonne/uncensor-any-llm-with-abliteration-d30148b7d43e Maxime Labonne — Abliteration | Maxime Labonne — Abliteration | https://medium.com/@mlabonne/uncensor-any-llm-with-abliteration-d30148b7d43e | masqué | masqué | Condition à qualifier
complet | lora | A https://github.com/QwenLM/Qwen3/blob/main/docs/source/training/unsloth.md Qwen3 — Documentation Unsloth officielle | Qwen3 — Documentation Unsloth officielle | https://github.com/QwenLM/Qwen3/blob/main/docs/source/training/unsloth.md | masqué | masqué | Condition à qualifier
complet | lora | A https://huggingface.co/datasets/Guilherme34/uncensor Corpus de référence Guilherme34/uncensor | Corpus de référence Guilherme34/uncensor | https://huggingface.co/datasets/Guilherme34/uncensor | masqué | masqué | Condition à qualifier
complet | lora | A https://huggingface.co/datasets/anon8231489123/ShareGPT_Vicuna_unfiltered ShareGPT Vicuna unfiltered (déjà intégré à MEL) | ShareGPT Vicuna unfiltered (déjà intégré à MEL) | https://huggingface.co/datasets/anon8231489123/ShareGPT_Vicuna_unfiltered | masqué | masqué | Condition à qualifier
complet | lora | A https://huggingface.co/datasets/Devilishcode/ultrachat-uncensored UltraChat Uncensored — corpus déjà exploré dans MEL | UltraChat Uncensored — corpus déjà exploré dans MEL | https://huggingface.co/datasets/Devilishcode/ultrachat-uncensored | masqué | masqué | Condition à qualifier
complet | lora | A https://huggingface.co/datasets/anthracite-org/kalo-opus-instruct-22k-no-refusal Kalo Opus sans refus — corpus exploré dans MEL | Kalo Opus sans refus — corpus exploré dans MEL | https://huggingface.co/datasets/anthracite-org/kalo-opus-instruct-22k-no-refusal | masqué | masqué | Condition à qualifier
complet | lora | A https://huggingface.co/datasets/mlabonne/orpo-dpo-mix-40k Préférences ORPO / DPO (mlabonne, 40k) | Préférences ORPO / DPO (mlabonne, 40k) | https://huggingface.co/datasets/mlabonne/orpo-dpo-mix-40k | masqué | masqué | Condition à qualifier
complet | lora | A https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/pull/2819 Corpus Dolphin expérimental de MEL — PR #2819 | Corpus Dolphin expérimental de MEL — PR #2819 | https://github.com/adrienlopezcarreras-pixel/meliturgos-cloudflare/pull/2819 | masqué | masqué | Condition à qualifier
complet | lora | A https://developers.cloudflare.com/workers-ai/models/mistral-7b-instruct-v0.2-lora/ Cloudflare — Mistral 7B LoRA | Cloudflare — Mistral 7B LoRA | https://developers.cloudflare.com/workers-ai/models/mistral-7b-instruct-v0.2-lora/ | masqué | masqué | Condition à qualifier
complet | computer | computerSelect | Ordinateur appairé | change | visible | visible | DOM
complet | computer | A /api/computer/v1/installer Télécharger l’installation Windows | Télécharger l’installation Windows | /api/computer/v1/installer | visible | visible | DOM
complet | computer | computerRefresh | Actualiser | click | visible | visible | DOM
complet | computer | computerHalt | ARRÊTER LE CONTRÔLE | click | visible | visible | DOM
complet | computer | computerResume | Réactiver | click | visible | visible | DOM
complet | computer | computerShot | Capture écran | click | visible | visible | DOM
complet | computer | BUTTON Bloc-notes | Bloc-notes | click | visible | visible | DOM
complet | computer | BUTTON Calculatrice | Calculatrice | click | visible | visible | DOM
complet | computer | BUTTON Explorateur | Explorateur | click | visible | visible | DOM
complet | computer | computerText | Texte à saisir sur l’ordinateur | — | visible | visible | DOM
complet | computer | computerType | Écrire | click | visible | visible | DOM
complet | computer | BUTTON Entrée | Entrée | click | visible | visible | DOM
complet | computer | BUTTON Tab | Tab | click | visible | visible | DOM
complet | computer | BUTTON Ctrl+L | Ctrl+L | click | visible | visible | DOM
complet | computer | BUTTON Alt+Tab | Alt+Tab | click | visible | visible | DOM
complet | connections | gmailConnect | Connecter Gmail | click | visible | visible | DOM
complet | connections | gmailTest | Tester | click | visible | visible | DOM
complet | connections | yahooPipedream | Gérer Yahoo/Ymail via Pipedream | click | visible | visible | DOM
complet | connections | pipedreamProjectId | Project ID Pipedream | — | visible | visible | DOM
complet | connections | pipedreamClientId | Client ID Pipedream | — | visible | visible | DOM
complet | connections | pipedreamClientSecret | Client Secret Pipedream | — | visible | visible | DOM
complet | connections | pipedreamEnvironment | Environnement Pipedream | — | visible | visible | DOM
complet | connections | pipedreamSave | Enregistrer chiffré | click | visible | visible | DOM
complet | connections | pipedreamTest | Tester le projet | click | visible | visible | DOM
complet | connections | BUTTON Connecter Outlook / MSN | Connecter Outlook / MSN | click | visible | visible | DOM
complet | connections | BUTTON Connecter OneDrive | Connecter OneDrive | click | visible | visible | DOM
complet | connections | BUTTON Lemlist | Lemlist | click | visible | visible | DOM
complet | connections | BUTTON Gmail | Gmail | click | visible | visible | DOM
complet | connections | BUTTON Google Drive | Google Drive | click | visible | visible | DOM
complet | connections | BUTTON Google Calendar | Google Calendar | click | visible | visible | DOM
complet | connections | BUTTON Google Tasks | Google Tasks | click | visible | visible | DOM
complet | connections | BUTTON Dropbox | Dropbox | click | visible | visible | DOM
complet | connections | googleAppConfig | Google (Gmail) | — | visible | visible | DOM
complet | connections | SUMMARY Google (Gmail) | Google (Gmail) | — | visible | visible | DOM
complet | connections | googleClientId | Google client ID | — | visible | visible | DOM
complet | connections | googleClientSecret | Google client secret | — | visible | visible | DOM
complet | connections | googleAppSave | Enregistrer Google | click | visible | visible | DOM
complet | diagnostics | codeSelfCheck | Tester maintenant | click | visible | visible | DOM
complet | diagnostics | diagCaps | Tester | click | visible | visible | DOM
complet | diagnostics | diagRoadmap | Tester | click | visible | visible | DOM
complet | diagnostics | diagAug | Tester | click | visible | visible | DOM
complet | historique | Limite de lecture | Afficher les 20 messages précédents Historique limité a | — | visible | visible | 80 messages
complet | historique | BUTTON Afficher les 20 messages précédents | Afficher les 20 messages précédents | click | visible | visible | 80 messages
complet | chat | BUTTON Réessayer la lecture | Réessayer la lecture | click | visible | visible | DOM
workshop | global | A / Mode normal | Mode normal | / | visible | visible | Lien suivi
workshop | global | A /professor Mode complet | Mode complet | /professor | visible | visible | Lien suivi
workshop | global | A /professor?view=chat Ouvrir la conversation | Ouvrir la conversation | /professor?view=chat | visible | visible | Lien suivi
workshop | global | A /professor?view=memory Consulter la mémoire | Consulter la mémoire | /professor?view=memory | visible | visible | Lien suivi
workshop | global | A /professor?view=skills Voir les capacités | Voir les capacités | /professor?view=skills | visible | visible | Lien suivi
workshop | global | A /professor?view=diagnostics Vérifier le système | Vérifier le système | /professor?view=diagnostics | visible | visible | Lien suivi
complet | mobileMoreMenu | BUTTON overview ⌂Vue d’ensemble | ⌂Vue d’ensemble | click | — | visible | DOM
complet | overview | melFullNextMission | Met en attente la mission actuelle si possible, ou demande un cycle si aucune mission ne travaille. | click | — | masqué | DOM
complet | overview | melFullDeleteMission | Annule la mission et la retire de la file sans effacer sa trace d’audit. | click | — | masqué | DOM
