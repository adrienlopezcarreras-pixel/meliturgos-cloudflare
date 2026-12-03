# MAX 2.0 — contrat de laboratoire (phase 1)
Référence : #3514. Base : 872d8caff8c4b0df2ccf5fc627ec5ef7ed5b47b7.
## Objectif
Maximiser les livraisons qualifiées par quota neuronal, non le nombre de missions préparées. Pas de second orchestrateur actif, pas de migration, pas de changement de mission ou de permission.
## Première brique
decideMax2Step est une fonction pure sans accès réseau, stockage, IA ou exécution. Elle reçoit un instantané normalisé de l'autorité existante, l'identité canonique de la mission active, sa révision, sa phase, le mode d'exécution prévu et les ressources disponibles. Elle renvoie une proposition non exécutable ou WAIT avec motif. Les champs sont un contrat de laboratoire, pas les champs D1 existants. L'admission est volontairement hors périmètre. Aucun appel de production n'est ajouté.
## Invariants
- STOP inconnu ou actif, SHA non autorisé, lease indisponible, scope ou identité incohérents : attente sans effet.
- Une proposition est liée à l'identité canonique, sa révision et au SHA exact. Le futur exécuteur doit relire les autorisations et acquérir le lease réel, puis vérifier CAS et preuve avant tout effet. Cette fonction n'accorde aucun droit.
- Un coût cloud positif et une réserve de fin connus sont nécessaires avant une proposition cloud. Le futur ledger doit réserver atomiquement et mesurer le coût réel; aucun quota ou prix fictif. La réserve représente les phases restantes, hors étape proposée.
- Local seulement si autorisé et disponible; jamais de contournement de LOCAL_COMPUTE_DISABLED. Réconciliation déterministe uniquement. Les exigences Teacher/Council/Mentor et preuves existantes ne sont ni remplacées ni assouplies.
- Ne pas modifier MEL-MANIFEST-06, STOP, mission active, packages, scopes ou production. Zéro dépense additionnelle.
## Séquence de réalisation
1. Politique pure et tests de décision; aucune activation.
2. Adaptateur en lecture seule des contrats existants : cartographier phases, preuves, révisions et autorisations sans créer de registre concurrent. Rejouer des snapshots assainis.
3. Ledger persistant de réservation et reçus idempotents, réutilisant le stockage canonique et les protections CAS; budget inconnu = abstention IA.
4. Exécuteur de laboratoire avec dépendances simulées, reprise après interruption, preuves exact SHA, annulation et refus bornés. Aucun accès aux missions réelles.
5. Qualification comparative à entrées et budget égaux : missions finies, coût par livraison, appels par phase, refus, reprises, latence, aucune preuve falsifiée. Si zéro livraison, coût par livraison non défini, ne pas afficher zéro.
6. Revue des invariants et décision propriétaire explicite de migration, avec rollback et un seul ordonnanceur autorisé. Aucun déploiement forcé.
## Tests
node --test tests/gen2/max2-policy.test.mjs
Les 26 cas couvrent notamment STOP, SHA, verrou, scope, identité et réserve. Ils vérifient la décision pure, pas le moteur réel ni l'atomicité D1. Aucune conclusion de performance production.

## Phase 3a — protocole de réservation simulé
`max2-reservation-lab.js` définit des transitions pures versionnées : RESERVED → STARTED → SETTLED, ou RELEASED avant départ. Une reprise STARTED ne réémet jamais l'appel. Une proposition de départ n'autorise aucun effet sans CAS persistant réussi et revalidation du contrôle, du SHA, du lease canonique et de la révision du job. L'identité stable de l'opération lie job, SHA, phase et digest du modèle, des entrées et du contexte; une nouvelle révision ne peut pas réémettre silencieusement le même appel. Une issue ambiguë conserve la réservation; preuve externe nécessaire avant règlement. Coût réel supérieur à l'estimation conservé sans écrêtage. Une seule réservation ouverte, reçus bornés à 256 par journée; en cas de saturation abstention, aucun effacement automatique. Minuit bloque tout nouvel envoi dans l'ancien ledger mais les règlements tardifs y restent attachés. Ce ledger n'est qu'un modèle sérialisable de laboratoire : le CAS est simulé, l'intégration D1 canonique, les autres consommateurs du quota et les preuves fournisseur sont encore à qualifier. Ne pas l'utiliser comme second compteur de production. Tests : `node --test tests/gen2/max2-reservation-lab.test.mjs`.

## Phase 3b — stockage SQL de laboratoire
`max2-reservation-d1-lab.js` utilise la forme existante de `dev_bridge_state` dans une base jetable, sous une clé isolée fixe. Pas de migration automatique, aucune route ni liaison runtime, aucun accès D1 de production. Une écriture conditionne le changement à l'ancienne valeur exacte de JSON, au statut et à l'horloge de ligne; seule une confirmation d'une ligne modifiée produit COMMITTED. Un accusé perdu, un échec de stockage ou une concurrence ne produit jamais de permission d'envoi. Le jour UTC est dérivé de l'horloge fournie au laboratoire; aucune réinitialisation automatique ni suppression du reçu au passage de minuit. La reprise relit le reçu durable. Les tests Node utilisent le vrai SQLite en mémoire via `tests/helpers/sqlite-d1.mjs`, y compris concurrence et accusé de réception perdu. La coordination atomique avec le budget global, les leases et CAS métier de production reste non réalisée. La clé de laboratoire ne doit jamais être créée dans la base de production.
