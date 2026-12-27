# MEL — adaptation du module LoRA au modèle MiMo (lot 1)

**IN_PROGRESS — entraînement et activation non qualifiés.** Directive obligatoire :
[WORKERS_AI_DEPRECATION_20261106.md](WORKERS_AI_DEPRECATION_20261106.md).

## Identité du modèle et transition

- Runtime Windows observé le 26/12/2026 : `mimo-v2.6:9b-q4_K_M`, manifest SHA-256 `cc58eacf0e3e4a96556657fe6f29c80ca38401bf242eec83f4eee074dd02bc86`, format GGUF, famille qwen35. Reçu Companion `d30edd1f-a05d-4169-89e4-1d52c892271f` (déclaré par le poste, non attesté indépendamment).
- Le [tag Ollama](https://ollama.com/library/mimo-v2.6:9b-q4_K_M) indique le [checkpoint source épinglé](https://huggingface.co/XiaomiMiMo/MiMo-V2.6-Distill-Qwen-9B/tree/1f09ddcc1a0ea45751ae0dfe2af20d533168c46f) dans [son blob de licence](https://ollama.com/library/mimo-v2.6:9b-q4_K_M/blobs/607f82dcb20b). Le [modèle Xiaomi](https://huggingface.co/XiaomiMiMo/MiMo-V2.6-Distill-Qwen-9B) est distillé de Qwen3.5-9B (MIT).
- Le GGUF est réservé à l'inférence. Le prochain entraînement utilise les poids safetensors du snapshot source exact, jamais le GGUF ni un ancien adaptateur Mistral/Qwen3-14B. Les anciens corpus et artefacts sont conservés sans transfert de poids.
- Un seul trainer existant : `scripts/train-qwen3-lora.py`, option `--model-profile mimo`; le profil historique reste inchangé pour les workflows anciens. Le plan Cloudflare ne qualifie pas un adaptateur local : aucune activation de ce dernier n'est admise par les gardes historiques.
- Le heartbeat configuré avec `MEL_LORA_TRAINING_PROFILE=mimo` ne lance ni ne reprend Kaggle : état `MIMO_LOCAL_TRAINING_REQUIRED`. Profil inconnu refusé. Le même garde protège les routes expérimentales manuelles Qwen3 (GPU/prévol) et Abliteration (prévol) avant bail D1 ou appel GitHub : les anciens parcours restent réservés au profil historique. Leurs états et preuves historiques demeurent consultables ; aucun raccourci de lancement MiMo n'est ajouté. Ne changer cette configuration lors de la release qu'après réconciliation des autres PR ; pas de changement de configuration de production dans ce lot.

## Prévol sans GPU, sans téléchargement

Constituer un corpus d'au moins 50 exemples uniques, validés et licenciés, provenant du LearningEngine/trainingBundle et des corrections MEL réellement admises. Conserver séparément au moins 5 exemples de test avec réponses de référence, non réutilisés pour l'entraînement. Le corpus de 16 + 8 prompts initial n'atteint pas ce seuil : ne pas le gonfler par duplication. Manifeste : `dataset_sha256`, `sources`, `license_review_passed: true`, `eval_dataset_sha256`, `eval_sources`, `eval_license_review_passed: true`, chaque source portant id/révision/licence exacts.

```powershell
py -3.10 scripts/train-qwen3-lora.py --model-profile mimo --dataset train.jsonl --eval-dataset eval.jsonl --manifest sources.json --output candidate-mimo --dry-run
```

Le prévol retourne `TRAINING_PLAN_VALIDATED_UNTRAINED`; il ne crée ni adaptateur ni répertoire de sortie. Il détecte notamment les mêmes prompts utilisateur entre corpus et holdout.

## Qualification avant un premier gradient réel

1. Vérifier la disponibilité exclusive du GPU et la compatibilité effective ROCm/PyTorch, bitsandbytes NF4, PEFT, Transformers Qwen3.5 avec une version Python supportée ; aucune substitution CPU ni coût cloud.
2. Préparer en cache local le snapshot complet épinglé (environ 18,8 Go). Valider l'intégrité de ses poids, tokenizer et template. Le trainer MiMo n'autorise aucun téléchargement implicite et refuse la mauvaise architecture ou un backend sans BF16 ; seuil conservateur de 10 Gio GPU libres, à qualifier.
3. Vérifier l'encodage du chat template **réel**, les couches d'attention texte q/v ciblées et le gel des autres paramètres, en particulier la vision. Le masquage de labels doit exclure le prompt ; si le préfixe diffère ou la séquence dépasse le budget, refuser au lieu de tronquer.
4. Dans un environnement autorisé et isolé, exécuter le même trainer sans `--dry-run` avec `--max-steps 1 --max-length 512 --rank 8 --alpha 16`, sortie neuve. Exiger une étape, pertes finies, adapter/config et leurs SHA-256. Cette preuve n'est pas une qualification du runtime.
5. Mesurer les benchmarks métier MEL contre la même base et un holdout indépendant. Qualifier la conversion/merge et le runtime candidat Ollama sous un tag distinct à provenance exacte (la compatibilité d'un adaptateur PEFT MiMo avec l'API ADAPTER n'est pas établie). Aucune activation automatique ; préserver base, arrêt, consentements, mécanisme de retour et politique zéro surcoût.
6. Raccorder le dispatch Companion, le registre LearningEngine et l'UI LoRA existante au reçu local vérifié. Réconcilier la chaîne legacy sans effacer son historique. Aucun lancement de MAX3 ni laboratoire, aucune fusion/deploy.

## Vérification du snapshot local avant chargement

Un vrai entraînement MiMo exige maintenant un inventaire **indépendamment revu** et son SHA-256 attendu, obtenus séparément du cache candidat. L'inventaire utilise le schéma `mel-mimo-snapshot-manifest/v1`, avec `source_model`, `source_revision` épinglés ci-dessus et `files` (une entrée par fichier : `path` POSIX relatif, `size` en octets, `sha256` préfixé). Inclure tous les fichiers réellement présents, y compris config, tokenizer, template de chat et index/shards safetensors. Ne jamais fabriquer le manifeste de confiance en hachant uniquement le cache qui doit être contrôlé.

Pour une qualification hors GPU, ajouter au prévol du corpus les paramètres suivants, avec un snapshot local déjà disponible :

```text
--mimo-snapshot-manifest independent/snapshot-inventory.json
--mimo-snapshot-manifest-sha256 sha256:EMPREINTE_INDEPENDANTE
--mimo-local-snapshot local/1f09ddcc1a0ea45751ae0dfe2af20d533168c46f
--dry-run
```

Le prévol compare les octets et tailles de tous les fichiers, refuse les chemins invalides, format de poids alternatif, fichier manquant/supplémentaire, index incomplet, mauvaise architecture et template absent. Seuls les liens fichier du cache Hugging Face vers son propre dossier blobs sont admis. Il contrôle l'empreinte pendant la lecture sans écrire, charger des poids ou joindre un service. Un prévol corpus seul reste possible sans snapshot mais n'autorise aucun entraînement. Le plan du pilote doit contenir l'empreinte de l'inventaire, et le reçu local doit rapporter la vérification exhaustive avant d'être contrôlé par le vérificateur offline d'adaptateur. Cette observation locale ne prouve ni garde indépendante des octets ni impossibilité d'une modification ultérieure ; le stockage isolé/read-only et l'attestation restent nécessaires. Le vrai snapshot de 18,8 Go n'a pas été vérifié dans ce lot ; aucun téléchargement ni action sur le poste.

## Réception locale de l'adaptateur (avant registre)

Le trainer MiMo lie désormais le plan et son reçu à l'empreinte SHA-256 du fichier trainer. Pour les deux profils BF16 et T4 expérimental, un pas d'optimisation non ignoré avec tenseurs LoRA FP32 finis et empreintes avant/après différentes est obligatoire ; un simple compteur de pas ne suffit pas. L'état GPU et les pertes restent des déclarations locales à attester indépendamment.

Sur un checkout exact et indépendant, produire le plan avec les paramètres **identiques** à l'exécution pilote (notamment `--max-steps 1 --max-length 512 --rank 8 --alpha 16`) en ajoutant `--dry-run` ; conserver son JSON et calculer son empreinte SHA-256 hors du répertoire candidat. Vérifier ensuite les fichiers en lecture seule :

```text
python scripts/verify-mimo-local-artifacts.py candidate-mimo --expected-plan independent/plan.json --expected-plan-sha256 sha256:EMPREINTE_DU_PLAN_VERIFIE
```

La commande ne charge aucun modèle, n'exécute pas de code PEFT, ne lance aucun GPU, ne contacte aucun service et ne modifie aucun registre. Elle contrôle identité et provenance du plan, trainer exact, pas d'optimisation déclaré, prévol déclaré, pertes finies, empreintes des fichiers, configuration limitée à LoRA q/v textuels, paires de tenseurs FP32 de rang exact, dimensions, offsets contigus, valeurs finies et absence de modification observée pendant la lecture. Elle ne s'appuie pas sur un booléen `verified` fourni par le candidat.

Un succès indique seulement `MIMO_ARTIFACT_BYTES_MATCH_PLAN_UNATTESTED`. Même un paquet synthétique cohérent ne peut pas prouver l'entraînement physique, la garde de signature, la vérité GPU, un benchmark ou la compatibilité Ollama ; `registry_admitted`, `physical_training_verified`, `gpu_qualified`, `activated` et les autres gates restent false. La qualification des vrais octets PEFT du pilote (notamment noms de clés et config) et l'intégration au canal Companion authentifié et au registre restent requises. Ne pas utiliser le vérificateur Qwen historique pour des artefacts MiMo.

## Benchmark comparatif MiMo — jeu externe figé

Le point d'entrée historique `scripts/run-local-lora-impact.py` conserve le comportement legacy par défaut. Le profil explicite MiMo compare la même base quantifiée et le même tokenizer aux poids + adaptateur, sur les 48 cas du holdout cycle 3 du propriétaire (SHA-256 `3b0e49c08c7c6879abe09f25123662aba5da80d040c57783f2e51159d632e492`, 24 code, 8 logique, 8 arithmétique, 8 opérations). Les fichiers du propriétaire ne sont ni inclus dans Git, ni réécrits. L'inspection réelle observe 48 prompts exacts distincts mais seulement 14 gabarits si les chiffres sont normalisés ; séparation sémantique et revue indépendante restent ouvertes.

Exécuter le prévol sur des fichiers déjà disponibles dans un environnement isolé :

```text
python scripts/run-local-lora-impact.py --model-profile mimo
  --base-model-path local/1f09ddcc1a0ea45751ae0dfe2af20d533168c46f
  --adapter-dir candidate-mimo --output independent-review/paired.json
  --mimo-expected-plan independent/plan.json
  --mimo-expected-plan-sha256 sha256:EMPREINTE_PLAN
  --mimo-snapshot-manifest independent/snapshot-inventory.json
  --mimo-snapshot-manifest-sha256 sha256:EMPREINTE_INVENTAIRE
  --mimo-train-dataset train.jsonl --mimo-eval-dataset eval.jsonl
  --mimo-holdout MEL-MiMo-holdout-cycle3-20261226.json
  --mimo-holdout-sha256 sha256:3b0e49c08c7c6879abe09f25123662aba5da80d040c57783f2e51159d632e492
  --mimo-preflight-only
```

La commande est présentée sur plusieurs lignes pour la lecture ; la saisir sur une seule ligne ou avec le caractère de continuation du shell. Le dossier privé de sortie doit déjà exister. Le prévol vérifie l'adaptateur réel, plan, snapshot local exhaustif, identités des corpus et absence de chevauchement normalisé des prompts. Il ne crée pas de fichier. Le vrai benchmark remplace `--mimo-preflight-only` par `--mimo-gpu-consent ISOLATED_LOCAL_GPU_BENCHMARK` uniquement après consentement et qualification du GPU. Pas de fallback CPU, de téléchargement, ni d'exécution ou d'interprétation automatique des réponses générées. Même modèle, même tokenizer, NF4 et profil du plan, 10 Gio libres minimum, GPU unique ; génération gloutonne et bornée, refus de troncature du prompt. Les références du holdout ne sont jamais transmises au modèle. Aucune note automatique : la sortie est un paquet local de 48 paires d'answers à relire, avec empreintes des réponses, du code et des inputs ; statut `MIMO_PAIRED_ANSWERS_UNREVIEWED`, aucun booléen de qualification/activation vrai. Conserver la sortie privée (réponses brutes, ne pas la publier ni la joindre à Git), faire relire indépendamment le résultat et les limites observées, puis tester séparément la conversion et le runtime Ollama. Le prévol n'est pas une preuve matérielle et les fixtures ne sont pas des réponses MiMo.

## Preuves du lot

- Contrats CPU du trainer historique et MiMo : dry run, hash du holdout, chevauchement, périmètre des cibles et labels, refus de troncature.
- Tests heartbeat : sélection MiMo ou profil inconnu ne lance aucun workflow legacy et ne prend aucun bail d'écriture. Préserve blocage preview et désactivation des entraînements programmés.
- CI intégrée et test GPU sur poste réel encore ouverts. Les fixtures ne sont pas un apprentissage des poids ni une preuve de compatibilité d'activation.
- XP MEL : NON (règles existantes de compatibilité runtime et preuve d'une étape réelle).

## Revue en aveugle et réconciliation du scorecard

Le nouveau point d'entrée privé `scripts/review-mimo-local-benchmark.py` sépare l'opérateur (paquet original, adaptateur, plan, clé de permutation privée) du relecteur (questions, références et réponses A/B seulement). Une clé de 32 octets aléatoires issue d'un générateur cryptographique doit être créée et conservée **hors** du dossier candidat et hors Git ; permissions 0600 sur POSIX, droits équivalents côté Windows. Ne pas transmettre cette clé, le paquet original, ses étiquettes ou le manifeste de l'adaptateur au relecteur. Les réponses peuvent contenir des indices d'identité ; la permutation n'est donc pas une preuve d'indépendance.

1. L'opérateur dispose du vrai paquet `paired.json` et de son SHA-256 conservé séparément, du plan indépendant et des vrais octets de l'adaptateur. Utiliser :
   `python scripts/review-mimo-local-benchmark.py prepare --packet paired.json --packet-sha256 sha256:EMPREINTE_PAQUET --holdout holdout.json --adapter-dir candidate-mimo --expected-plan independent/plan.json --expected-plan-sha256 sha256:EMPREINTE_PLAN --key-file private/blinding.key --output private/blind.json`.
   Le programme revalide les octets de l'adaptateur, le plan, les empreintes des scripts/corpus, l'identité des deux séries de 48 réponses et leurs empreintes internes. Les références ne sont transmises qu'au relecteur, jamais à l'inférence. Aucun résultat de modèle n'est exécuté ; transmettre le fichier privé à un relecteur réellement indépendant.
2. Le relecteur attribue à chaque réponse A et B une note **PASS**, **FAIL** ou **UNSCORABLE**, avec une justification concrète. Rendre un fichier JSON `mel.mimo-blind-scorecard/v1` : champs `schema`, `blind_sha256` (empreinte exacte reçue), `cases` (48 entrées dans le même ordre, chacune avec `id`, `A` et `B`, ces deux derniers objets contenant chacun `grade` et `reason`). Conserver séparément le SHA-256 du scorecard fourni par le relecteur. Le relecteur doit documenter limites, ambiguïtés et séparation sémantique hors du scorecard ; ne pas inventer d'attestation.
3. Reprendre la commande du point 1 avec `summarize` au lieu de `prepare`, une nouvelle sortie privée `--output private/summary.json`, et ajouter `--blind private/blind.json --blind-sha256 sha256:EMPREINTE_BLIND --scorecard private/scorecard.json --scorecard-sha256 sha256:EMPREINTE_SCORECARD`. Le programme reconstruit exactement la permutation privée, refuse paquet modifié, omission, doublon, verdict injecté ou absence de justification. Il restitue les comptes par domaine et au total, améliorations, régressions, égalités et paires non notables sans seuil automatique ni certification. Ne pas masquer les non-notables dans les métriques.

Le seul statut de réussite est `MIMO_BLIND_SCORECARD_CONSISTENT_UNATTESTED`. Même un scorecard complet cohérent ne prouve ni l'indépendance du relecteur, ni l'authenticité des réponses GPU, ni l'amélioration généralisable (14 gabarits numériques observés dans les 48 cas), ni la compatibilité Ollama, ni l'admission registre/activation. Les gates restent false. Les tests utilisent des exemples synthétiques, pas le holdout du propriétaire ni des réponses réelles. Préserver les données privées et ne jamais joindre les paquets bruts au dépôt. Aucune opération GPU, réseau, registre ou activation n'est réalisée par ce script.

## Construction reproductible de l'inventaire à partir de la révision source

Au lieu de hacher le cache candidat pour fabriquer une référence circulaire, obtenir séparément un dépôt Git local du **publisher exact** à la révision `1f09ddcc1a0ea45751ae0dfe2af20d533168c46f`, contenant les objets commit/tree/blob (dont pointeurs Git LFS), sans checkout ni smudge LFS. Le récupérer seulement dans un environnement autorisé et isolé, après contrôle des modalités de transfert ; ne pas télécharger implicitement les poids. Le connecteur Hugging Face actuel expose la famille qwen3_5 et la licence MIT mais pas les objets ou leurs empreintes ; l'API arborescence n'a pas fourni ces données ici.

`python scripts/build-mimo-snapshot-inventory.py --source-git independent/source-git --output independent/snapshot-inventory.json`

Le programme lit la révision immuable, ignore les remplacements Git et les modifications du checkout, recompte les SHA-1 de chaque objet commit/tree/blob, refuse chemins dangereux, symlinks, sous-modules, pointeurs incomplets et poids safetensors non-LFS. Les SHA-256 et tailles des poids sont extraits des pointeurs **du commit** ; chaque fichier Git classique est haché par ses octets de blob épinglé, pas par son rendu web ou les octets du cache candidat. Protocoles Git et lazy fetch désactivés ; un objet absent bloque, sans téléchargement. L'inventaire est revalidé par le véritable parseur du trainer avant écriture exclusive. Aucune exécution de code du modèle, aucun chargement des poids, aucune qualification GPU.

Le succès `MIMO_SOURCE_GIT_INVENTORY_BUILT_UNATTESTED` signifie que les objets Git fournis concordent avec la révision épinglée ; il ne certifie pas la conservation par un tiers, ni la revue indépendante des entrées, ni le vrai cache local. Conserver et transmettre au vérificateur de snapshot le SHA-256 du manifeste par un canal indépendant. Un dépôt Git synthétique permet de vérifier le mécanisme de bout en bout, y compris le parseur et le vérificateur du trainer, mais n'est jamais une preuve des octets du vrai MiMo. Le vrai dépôt source et les poids restent indisponibles dans l'environnement actuel.

## Fusion locale non quantifiée avant conversion Ollama

La fusion d'un adaptateur PEFT MiMo dans la source Safetensors épinglée est maintenant implémentée en CPU, par blocs de lignes (NumPy 2.3.5 testé). Ollama documente l'import de modèles Safetensors et GGUF : https://docs.ollama.com/import ; le script de fusion ne présume pas la prise en charge du modèle MiMo ni du format de son adaptateur dans Ollama. Aucune commande Ollama, téléchargement ou modification du tag actif.

`python scripts/merge-mimo-local-adapter.py --base-model-path local/1f09ddcc1a0ea45751ae0dfe2af20d533168c46f --adapter-dir candidate-mimo --expected-plan independent/plan.json --expected-plan-sha256 sha256:EMPREINTE_PLAN --snapshot-manifest independent/snapshot-inventory.json --snapshot-manifest-sha256 sha256:EMPREINTE_INVENTAIRE --output isolated/merged-mimo --preflight-only`

Le prévol contrôle les octets source/adaptateur avec les véritables vérificateurs, la correspondance exacte des tenseurs q/v textuels et le rang, la disposition contiguë des shards et l'index. Refus de base quantifiée, paramètres de fusion non supportés et dimensions incompatibles. Le prévol ne crée rien. Pour matérialiser le candidat, remplacer `--preflight-only` par `--consent ISOLATED_LOCAL_CPU_MERGE`, **uniquement dans un environnement isolé autorisé** avec suffisamment d'espace (taille du snapshot + 1 Gio libres) et NumPy déjà disponible. Limitation BLAS à deux threads dans le CLI. La fusion calcule pour chaque poids ciblé `W + (alpha/r) B @ A` en FP32, reconvertit au dtype source BF16/F16/F32 (arrondi au plus proche pair pour BF16), refuse les valeurs non finies, la perte de provenance ou l'absence de changement, conserve les offsets et les octets non ciblés.

Le résultat séparé `model/` conserve la structure des shards source ; `merge-evidence.json` lie l'adaptateur, le plan, l'inventaire, les fichiers de sortie et le code exact. Une sortie interrompue garde le marqueur `INCOMPLETE` et n'est jamais réutilisée. Le succès **MIMO_MERGED_SAFETENSORS_UNQUALIFIED** ne prouve ni le GPU, ni l'amélioration, ni la compatibilité Ollama. La matrice BF16/F16 fusionnée sur la base complète n'est pas le runtime NF4 utilisé par le benchmark comparatif ; il faut une nouvelle qualification du vrai modèle fusionné puis du GGUF/du runtime Ollama isolé, sans écrasement du tag de base ni admission automatique. Le test CPU réalise effectivement le calcul sur tenseurs synthétiques, vérifie les valeurs attendues et les octets inchangés ; aucune fusion du vrai MiMo n'a été exécutée.

## Conversion GGUF BF16 du candidat fusionné

Le convertisseur local `scripts/convert-mimo-local-gguf.py` raccorde le candidat Safetensors au point d'entrée officiel `convert_hf_to_gguf.py` de llama.cpp (https://github.com/ggml-org/llama.cpp ; format https://github.com/ggml-org/ggml/blob/master/docs/gguf.md). Il exige un checkout **déjà disponible, revu, propre, sans fichiers ignorés, symlinks ni sous-modules**, le SHA Git complet épinglé et l'empreinte SHA-256 indépendante du script. Tous les blobs suivis sont recalculés, y compris si Git considère un fichier inchangé. Utiliser un environnement Python séparé et préalablement qualifié ; aucune installation ni récupération de dépendance n'est effectuée. La version effective des dépendances Python et l'isolation réseau du système doivent être vérifiées extérieurement, pas déduites du reçu.

`python scripts/convert-mimo-local-gguf.py --merged isolated/merged-mimo --merge-evidence-sha256 sha256:EMPREINTE_FUSION --adapter-dir candidate-mimo --expected-plan independent/plan.json --expected-plan-sha256 sha256:EMPREINTE_PLAN --snapshot-manifest independent/snapshot-inventory.json --snapshot-manifest-sha256 sha256:EMPREINTE_INVENTAIRE --converter-checkout isolated/llama.cpp --converter-commit SHA_GIT_COMPLET_REVU --converter-script-sha256 sha256:EMPREINTE_CONVERTISSEUR --output isolated/gguf-mimo --preflight-only`

Le prévol ne lance pas le convertisseur et ne crée aucun fichier. Pour la conversion, remplacer `--preflight-only` par `--consent ISOLATED_NETWORK_DENIED_CPU_GGUF_CONVERSION` uniquement dans un environnement isolé sans accès réseau, avec espace disponible au minimum taille des fichiers source + 1 Gio. Le script limite les threads, nettoie l'environnement transmis, refuse une sortie préexistante et conserve `INCOMPLETE` en cas d'échec. Le convertisseur reçoit `--outtype bf16` sans quantification. Le GGUF V3 texte est contrôlé structurellement : architecture Qwen3.5 (`qwen35`), type modèle, blocs et taille du vocabulaire cohérents avec la configuration source, identités des tenseurs, offsets, alignement, tailles, présence BF16 et absence de types quantifiés. Un format différent bloque conservativement ; aucun passage forcé. Le journal de conversion et le reçu restent privés. Les empreintes des fichiers source et du convertisseur sont revalidées après exécution.

Le succès `MIMO_GGUF_CONVERTED_UNQUALIFIED` lie les octets du GGUF, le reçu de fusion, l'adaptateur, le plan, le convertisseur et le journal. Ce contrôle structurel n'établit pas l'identité numérique de chaque tenseur ni l'aptitude à l'inférence. Les tests exécutent un petit convertisseur **synthétique** épinglé dans un vrai dépôt Git, pas llama.cpp, et refusent les altérations du modèle/checkout, le mauvais format et les sorties partielles. Les outils et poids réels restent indisponibles ici. Restent la vraie conversion, le benchmark du modèle converti, l'import dans une instance Ollama isolée sous un tag distinct, la comparaison fonctionnelle et la réconciliation indépendante via Companion/registre/interface ; aucune activation ou commande Ollama dans ce script.

## Import et smoke test Ollama isolés avant admission

Le point d'entrée `scripts/qualify-mimo-local-ollama.py` reprend toutes les vérifications du GGUF, du reçu de conversion indépendant (empreinte séparée), de la source, du plan et du code convertisseur. Il exige un exécutable Ollama local absolu, non symbolique, revu, épinglé par SHA-256 et une version exacte attendue. Sources : https://docs.ollama.com/import, https://docs.ollama.com/faq (magasin `OLLAMA_MODELS`), https://docs.ollama.com/api/generate (réponse terminale, compteurs, options et déchargement).

`python scripts/qualify-mimo-local-ollama.py --converted isolated/gguf-mimo --conversion-evidence-sha256 sha256:EMPREINTE_CONVERSION --merged isolated/merged-mimo --merge-evidence-sha256 sha256:EMPREINTE_FUSION --adapter-dir candidate-mimo --expected-plan independent/plan.json --expected-plan-sha256 sha256:EMPREINTE_PLAN --snapshot-manifest independent/snapshot-inventory.json --snapshot-manifest-sha256 sha256:EMPREINTE_INVENTAIRE --converter-checkout isolated/llama.cpp --converter-commit SHA_GIT_COMPLET_REVU --converter-script-sha256 sha256:EMPREINTE_CONVERTISSEUR --ollama-executable /isolated/bin/ollama --ollama-sha256 sha256:EMPREINTE_OLLAMA --ollama-version VERSION_EXACTE --output isolated/ollama-smoke --preflight-only`

Le prévol ne lance pas Ollama et n'écrit rien. Pour exécuter le smoke CPU, remplacer `--preflight-only` par `--consent ISOLATED_LOOPBACK_ONLY_OLLAMA_SMOKE`, **uniquement dans un sandbox Linux jetable, non root, privé, doté d'un namespace réseau ne contenant que `lo`, sans accès au poste ni aux magasins ou aux secrets du propriétaire**. Le contrôle de namespace est conservateur : il ne prouve pas l'absence de services hôtes accessibles par d'autres mécanismes, la revue du binaire ou de ses dépendances et la limitation des ressources restent externes. Prévoir au minimum 2 × taille du GGUF + 1 Gio de disque et taille du GGUF + 4 Gio de RAM libre (vérification cgroup v2 si exposé). Ne pas lancer dans la session Windows du propriétaire, ni désactiver les protections pour le faire fonctionner.

La commande crée une copie locale du GGUF, un Modelfile relatif et un magasin vide privé avec HOME séparé, cloud désactivé et serveur enfant sur loopback à port éphémère, jamais le port 11434. Elle vérifie la version, le magasin initial vide et le booléen réel `cloud.disabled=true` de `/api/status` (contrat `docs/VIA-LOCAL-ONLY-TRANSITION.md`) avant import, avant génération et après celle-ci. Une version ancienne, un champ absent ou une chaîne au lieu du booléen bloque ; le reçu ne constitue pas une attestation indépendante de réseau/coût. Elle importe avec `ollama create` sous un tag distinct `mimo-local-qualification:<préfixe SHA>`, sans pull/quantification ni modèle de base distant. Le manifeste ne doit contenir qu'une couche modèle correspondant exactement au GGUF ; les objets config et couches auxiliaires autorisées sont vérifiés par tailles et SHA-256 sur disque, les adaptateurs/projecteurs additionnels refusés. La liste locale doit présenter ce seul tag et le digest exact du manifeste. Un format différent bloque conservativement. Une requête de génération sans outil, bornée à 32 tokens / contexte 1024 / deux threads / `num_gpu:0`, vérifie fin, compteurs et identité du modèle ; elle enregistre si la réponse est exactement OK sans l'assimiler à un benchmark. Déchargement observé, revalidation des octets, arrêt du serveur enfant et de son groupe de processus. Les sorties privées incomplètes gardent `INCOMPLETE` ; aucune réutilisation, aucune admission ou activation.

`MIMO_OLLAMA_SMOKE_OBSERVED_UNATTESTED` ne constitue ni une preuve indépendante de compatibilité physique, ni un benchmark comparatif, ni le raccordement Companion/registre. `ollama_compatibility_verified` et les autres gates restent false. Les tests exécutent un **faux binaire** et un vrai serveur HTTP de test sur loopback : import de petits octets synthétiques, manifeste, tags, génération fictive, nettoyage des groupes et refus d'altérations ; les contrôles d'isolation/RAM du sandbox sont simulés dans les tests de subprocess, le refus d'une interface non-loopback est testé séparément. Le véritable Ollama, le vrai GGUF MiMo et l'environnement physique qualifié ne sont pas disponibles ici. Le benchmark indépendant du modèle converti et sa réception sécurisée restent requis.

## Réconciliation locale des preuves avant réception

`scripts/reconcile-mimo-local-evidence.py` produit un dossier de transmission minimal, non attesté, pour le futur récepteur indépendant. Reprendre tous les arguments d'entrée du smoke Ollama (sans `--preflight-only`, `--consent` ni son `--output`), ajouter `--ollama-dir isolated/ollama-smoke --ollama-evidence-sha256 sha256:EMPREINTE_SMOKE`, les fichiers épinglés `--packet`, `--packet-sha256`, `--blind`, `--blind-sha256`, `--scorecard`, `--scorecard-sha256`, `--summary`, `--summary-sha256`, `--holdout`, `--key-file`, et une nouvelle destination `--output independent/reconciled.json`. Les empreintes attendues doivent provenir du canal indépendant, jamais du seul candidat. Le fichier privé est créé exclusivement (0600), sans écrasement.

Le rapprochement est hors ligne : il revalide l'adaptateur, le plan, la source, la conversion, les octets GGUF, le manifeste et les blobs Ollama, les journaux, le binaire épinglé sans l'exécuter, et recalcule la grille de notation aveugle depuis les 48 paires d'origine avec la clé privée. La synthèse fournie doit être identique au résultat recalculé. Le paquet ne contient ni clé, ni réponses, ni chemins locaux, ni journaux : uniquement empreintes, compteurs NF4 et résultat du smoke séparé. Le statut `MIMO_CANDIDATE_CONSISTENT_UNATTESTED` ne prouve pas l'authenticité ou l'indépendance du producteur, la performance du GGUF, ni une qualification physique. Toutes les gates de qualification/admission/activation restent strictement false. La réception Companion et le registre doivent vérifier et attester les preuves indépendamment ; ce script ne les appelle pas et n'autorise aucun changement d'état. Les tests utilisent exclusivement des poids, un convertisseur, un Ollama et une notation synthétiques.
