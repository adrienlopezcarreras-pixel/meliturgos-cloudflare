# MAX2 — acquisition et reprise sur contention

Cette règle est normative pour les opérations MAX2 exécutées sur le PC via Companion.

## Pas de créneau réservé

Ne pas créer de calendrier, de créneau horaire ni de réservation inter-conversations. Chaque opération MAX2 demande le verrou natif atomique au moment où elle doit réellement commencer. Le verrou est libéré à la fin de l'opération, y compris en cas d'échec.

## Reprise obligatoire sur contention certaine

Si et seulement si le broker renvoie un refus explicite **avant admission** (par exemple `CONTENDED_BEFORE_ADMISSION` ou `BUSY_NOT_ADMITTED`) et fournit une preuve exploitable équivalente à `executed=false`, `device_reported=false`, aucune admission ni effet, MAX2 réessaie l'acquisition automatiquement :

- 5 tentatives maximum par opération (première tentative incluse) ;
- temporisations progressives entre les tentatives : 250 ms, 500 ms, 1 000 ms, puis 2 000 ms ;
- chaque tentative est une nouvelle demande d'acquisition, avec un identifiant d'essai distinct et un identifiant logique d'opération conservé ;
- chaque nouvelle tentative réobserve l'état du verrou ; elle ne suppose jamais que le précédent détenteur a libéré ;
- à épuisement : retourner `MAX2_CONTENTION_RETRY_EXHAUSTED`, journaliser le nombre d'essais et libérer toute ressource détenue.

## Interdiction de rejeu sur résultat incertain

Ne jamais appliquer ce retry à un timeout, une perte de reçu, un résultat `executed=null`, un état de file contradictoire, une erreur survenue après admission, un résultat terminal ambigu ou une opération dont l'effet a pu commencer. Dans ces cas, interroger le reçu exact avec sa clé d'idempotence d'origine et réconcilier ; ne créer aucune nouvelle tentative tant que l'absence d'effet n'est pas prouvée.

Un résultat `BUSY` après admission, ou une réponse terminale, n'est pas une contention d'acquisition et n'autorise aucun retry.

## Périmètre

Cette règle concerne uniquement l'acquisition du verrou Companion pour les opérations MAX2. Elle ne modifie ni STOP/HALT, ni les grants, ni le consentement Owner/Teacher, ni les gardes LOCAL_ONLY, ni l'authentification, ni la validation du reçu terminal. Le retry d'acquisition n'est jamais une autorisation d'exécuter l'opération.

## Branchement runtime — état au 14 décembre 2026

### CAS du reçu partagé côté Worker

Le retry borné est raccordé au point de réservation atomique du broker de reçus Companion utilisé par les deux chemins MAX2 :
- `src/evolution/max2-local-step.js`
- `src/evolution/max2-local-teacher-review.js`

Ils activent explicitement `retryPreAdmissionContention`. Le broker `src/portability/periodic-companion-receipt-store.js` effectue cinq CAS d'acquisition au maximum, chaque tentative ayant un identifiant UUID distinct tandis que `command_id` reste l'identité logique stable. Les temporisations sont 250, 500, 1 000 et 2 000 ms. Seul un échec du CAS de réservation, avant toute écriture dans `computer_commands`, est réessayé. L'épuisement retourne `MAX2_CONTENTION_RETRY_EXHAUSTED` avec `executed=false`, `device_reported=false`, `admitted=false`, `execution_outcome=NOT_SUBMITTED` et les cinq identifiants d'essai.

### Verrou natif du cycle Companion — nouveau branchement source

Le moteur réel est `assets/MEL-Computer-Companion.ps1`, répliqué à l'identique dans `dist/MEL-Computer-Companion.ps1`. Le cycle principal acquiert le handle exclusif `ResultJournal.lane-lock` via `Enter-ViaExecutionCycle` **avant** de lire `GET /api/computer/v1/commands`. L'acquisition du handle précède donc l'admission/claim local de la commande ; tant que le handle manque, la file n'est pas lue ni claimée par ce cycle.

Le code distingue maintenant :
- contention certaine : uniquement `IOException` dont le code Win32 est 32 (`ERROR_SHARING_VIOLATION`) ou 33 (`ERROR_LOCK_VIOLATION`) ;
- erreurs de chemin, accès refusé, I/O ou état ambigu : `NATIVE_LOCK_UNAVAILABLE` ou `NATIVE_LOCK_PATH_INVALID`, sans retry.

`Enter-ViaExecutionCycleWithRetry` effectue cinq acquisitions directes maximum par cycle de polling, avec les délais 250, 500, 1 000 et 2 000 ms entre tentatives. Chaque tentative a un UUID propre ; le même `logical_operation_id` (identité du cycle) est conservé pendant les cinq essais. Sur succès, le même `FileStream` exclusif reste ouvert pendant toute la lecture/claim/dispatch et est libéré dans le `finally` existant. Sur épuisement, le helper retourne `MAX2_CONTENTION_RETRY_EXHAUSTED` et le cycle n'appelle pas le GET/claim des commandes. Les résultats d'acquisition (code, cycle ID, nombre d'essais et IDs de tentative) sont retenus dans le diagnostic local `LastExecutionCycleAcquisition`. En cas d'épuisement, le heartbeat annonce l'état distinct `execution_cycle_contention_retry_exhausted` ; l'API l'enregistre comme diagnostic de file valide et la supervision commune le classe comme bloquant (`DEGRADED`), jamais comme une permission ou une admission. Une erreur de verrou non liée à une contention reste `execution_cycle_unavailable`.

La limite d'identité est explicite : le Companion doit acquérir le verrou avant de demander au serveur la commande qui sera claimée ; le `command_id` n'est donc pas encore connu au moment des tentatives natives. L'identité logique stable de ces tentatives est le cycle de polling, pas un ID de commande inventé. Un cycle de polling ultérieur est une nouvelle demande d'acquisition ; aucun second POST/commande n'est créé par ces retries. Une commande déjà en file reste la même ligne D1 en attente jusqu'à son claim par un cycle ayant acquis le verrou.

Le nouveau contrat Windows `tests/windows/companion-execution-cycle-retry.ps1` :
- provoque une vraie contention avec un handle `FileShare.None` détenu ;
- vérifie que seuls les codes Win32 32/33 sont classés comme contention ;
- vérifie les cinq tentatives, les UUID uniques et les temporisations exactes ;
- vérifie la reprise après libération du handle ;
- vérifie qu'une erreur non-contention ne déclenche aucune répétition.

Le workflow `.github/workflows/companion-windows-runtime-ci.yml` exécute ce test sur Windows lorsque les sources moteur sont modifiées. Les sources `assets` et `dist` doivent rester strictement identiques.

### Limites inchangées

Le retry ne couvre pas les erreurs de lecture, les reçus incohérents, les refus de garde, les refus postérieurs à l'admission ni les réponses incertaines. Aucun timeout, `executed=null`, reçu absent ou contradictoire ne déclenche de rejeu. Une fois la réservation D1 acquise, le comportement existant de corrélation et de réconciliation du reçu reste inchangé.

Le retry natif concerne le verrou de cycle partagé du Companion ; il n'ajoute pas de deuxième mutex, ne réserve aucun créneau et ne modifie ni STOP/HALT, ni les grants, ni le consentement Owner/Teacher, ni les gardes LOCAL_ONLY, ni l'authentification, ni la validation du reçu terminal. Le test CI Windows est une qualification du code source sur runner ; il ne constitue pas à lui seul une qualification physique du Companion installé ni une release signée/déployée.

## Inférence locale isolée après preuve d’arrêt

Une inférence déjà prise en charge peut perdre son résultat et occuper le créneau de toutes les missions. Le délai, un compteur à zéro, une file libre ou le succès d’une autre commande ne prouvent pas son arrêt.

Pour cette situation, MEL peut examiner une observation Windows indépendante, effectuée depuis le canal du propriétaire déjà autorisé. Le diagnostic utilise la clé retournée par `localDrainKey` et la lecture exacte définie par `expectedDrainProbe`. L’exécution de ce diagnostic exige l’autorisation PowerShell du poste. Le heartbeat ne lance aucune commande PowerShell. Le vérificateur accepte uniquement un redémarrage postérieur à l’échéance ou l’absence de processus Ollama antérieurs, après cinq minutes de marge. Une simple absence de modèle chargé ne suffit pas.

Le cycle MAX2 d’une nouvelle version vérifie le mandat courant, le bail, le poste, le modèle local épinglé, la commande, la session, l’empreinte du plan et la preuve du poste. Il déplace le seul reçu concerné dans le même registre par une écriture conditionnelle. Il ne modifie ni la commande, ni les missions, ni le verdict Teacher. L’état au moment de l’isolement reste UNKNOWN. Le canal du résultat original reste ouvert. Une arrivée avant l’écriture annule l’isolement. Après l’écriture le reçu conservé décrit la situation à cette date, sans anticiper une réponse tardive.

Le cycle se termine sans progression métier. Au cycle suivant, une demande différente doit satisfaire l’admission complète. La même suite de messages reste bloquée même avec de nouveaux identifiants. Le retour arrière logiciel ne supprime pas les preuves. Une restauration doit préserver le contrôle de non-rejeu des demandes isolées.
