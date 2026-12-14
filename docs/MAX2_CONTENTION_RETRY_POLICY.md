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

Le retry borné est maintenant raccordé au point de réservation atomique du broker de reçus Companion utilisé par les deux chemins MAX2 :
- `src/evolution/max2-local-step.js`
- `src/evolution/max2-local-teacher-review.js`

Ils activent explicitement `retryPreAdmissionContention`. Le broker `src/portability/periodic-companion-receipt-store.js` effectue cinq CAS d'acquisition au maximum, chaque tentative ayant un identifiant UUID distinct tandis que `command_id` reste l'identité logique stable. Les temporisations sont 250, 500, 1 000 et 2 000 ms. Seul un échec du CAS de réservation, avant toute écriture dans `computer_commands`, est réessayé. L'épuisement retourne `MAX2_CONTENTION_RETRY_EXHAUSTED` avec `executed=false`, `device_reported=false`, `admitted=false`, `execution_outcome=NOT_SUBMITTED` et les cinq identifiants d'essai.

Le retry ne couvre pas les erreurs de lecture, les reçus incohérents, les refus de garde, les refus postérieurs à l'admission ni les réponses incertaines. Une fois la réservation acquise, le comportement existant de corrélation et de réconciliation du reçu reste inchangé.

**Limite de portée à ne pas masquer :** ce branchement concerne le CAS du slot de reçu partagé côté broker Worker, avant la création de commande. Il ne modifie pas le verrou local Windows `Enter-ViaExecutionCycle` ni le candidat isolé `ViaLocalExecutionFence`. La qualification native sur le PC reste donc distincte et doit être vérifiée par les tests Companion Windows avant toute affirmation de qualification complète.
