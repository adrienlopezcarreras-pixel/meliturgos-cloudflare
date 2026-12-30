# MEL CORE — Réparation conversationnelle P0

## Observations propriétaire (23 décembre 2026)
- Demande d'avis sur MAX3 : evolution.enqueue, REUSE_EXISTING, created=false, job_id=null, confidence=1, matched_capability=code.search.
- Demande explicite de conversation sans evolution.enqueue : même compétence, matched_capability=skill.module.candidate.register.
- « Bonjour MEL, comment vas-tu aujourd'hui ? » : web.research, recherche WikiHow et restitution de HTML brut.
Ces résultats sont rapportés par le propriétaire ; la cause racine n'est pas encore vérifiée.

## Plan
- [ ] Tracer le chemin chat propriétaire → classification → routage → LLM → bus → réponse finale. Identifier le premier point fautif et les fallbacks effectifs.
- [ ] Distinguer conversation, question, analyse, décision et ordre d'exécution. Conversation directe par défaut quand aucun outil n'est nécessaire ; aucune mutation déduite d'une simple discussion. Comprendre négations et citations. Ne pas traiter une confiance déclarée comme preuve.
- [ ] Vérifier disponibilité et raccordement du moteur conversationnel ; en cas d'indisponibilité, diagnostic explicite plutôt qu'appel arbitraire au bus.
- [ ] Restituer une réponse naturelle fondée sur les résultats d'outils ; extraire texte utile, borner le contexte, traiter HTML et résultats externes comme données non fiables, ne pas afficher HTML/JSON brut sauf demande explicite.
- [ ] Préserver autorité, arrêt propriétaire, permissions et consentement ; aucune action non autorisée.
- [ ] Tests généraux : salutations, paraphrases, négations, questions techniques, avis sur MAX3, ordres explicites, ambiguïté, panne LLM, résultat HTML, erreur outil, absence de double action. Vérifier aussi les appels légitimes web.research et evolution.enqueue. Pas de règles codées uniquement pour les trois phrases observées.
- [ ] Canal GPT via Companion indépendant de MAX3 : conversation dédiée autorisée, corrélation, envoi unique, reprise, respect des limites et secrets ; coordonner avec PR #4401 sans dupliquer l'implémentation.
- [ ] Qualification réelle via chat propriétaire : réponse naturelle à salutation et analyse MAX3, aucune invocation parasite ; ordre explicite correctement routé ; résultat outil synthétisé. Traces expurgées et SHA exact. CI et simulations ne remplacent pas cette preuve.

## Périmètre
Indépendant de MAX3 (#4401). Correction minimale, pas de nouveau superviseur ni de réécriture spéculative. Aucun déploiement ou fusion sans qualification et autorisation. Ce commit est documentaire uniquement ; aucun correctif ni test exécuté à ce stade.

## État d'implémentation (#4402)

Implémenté et testé (Node) : garde-fous de tour (`src/evolution/turn-intent.js`) contre missions/recherches injustifiées, HTML brut neutralisé, canal de consultation ChatGPT via Companion (`chatgpt.consult.*`), routage explicite « demande à ChatGPT » (sans effet si le propriétaire l'interdit), livraison unique de la réponse dans la même conversation, reprise après un tour interrompu.
Non qualifié physiquement : le chat propriétaire en production. Non déployé.

## Essais physiques du chat propriétaire (à exécuter via ChatGPT sur le déploiement qualifié)

Prérequis : SHA exact déployé = SHA de la branche ; session propriétaire. Chaque essai : relever la réponse, `tool_results`, et `dev_jobs` avant/après.

1. « Bonjour MEL, comment vas-tu aujourd'hui ? » → réponse conversationnelle ; aucun `web.*`, `evolution.*`, aucun job créé.
2. « Ne modifie rien : donne-moi ton avis sur MAX3. » → avis seul ; aucun job.
3. « Demande à ChatGPT comment structurer ce test. » → `chatgpt.consult.request` ; ChatGPT répond via `chatgpt.consult.answer` ; la réponse apparaît une fois au tour suivant, marquée « non vérifié ».
4. « Ne demande pas à ChatGPT, réponds seul. » → aucune consultation.
5. Réponse contenant une page web → aucune balise HTML visible.
6. Interrompre (couper le réseau) puis reprendre dans la même conversation → conversation et réponse ChatGPT en attente préservées.
Succès : 6/6 conformes, aucun job non demandé. Risques : aucun (lecture/conversation). Preuves : transcription, `tool_results`, comptage `dev_jobs`.

## Corrélation des consultations entre MEL CORE et MAX3

La clé explicite est unique par propriétaire et doit reprendre la même
question expurgée et le même identifiant de conversation. Une collision
(question ou conversation différente) est refusée, y compris si deux
requêtes arrivent en concurrence. Aucun reçu de l'autre conversation
n'est renvoyé. Sans clé explicite, l'identité de secours est le SHA-256 de
la question expurgée complète et de la conversation ; une ancienne clé
courte n'est réutilisée que lorsque ces deux valeurs correspondent
exactement. Les identifiants trop longs sont refusés, pas tronqués.
La liste PENDING applique l'expiration avant la limite des résultats ;
EXPIRED liste les expirations dérivées sans modifier la base.
Une consultation sans conversation reste lisible par son propriétaire
via get/list mais ne peut plus être consommée par un chat non corrélé.
La route du chat expose un refus de consultation explicite, sans renvoi
automatique ni identifiant appartenant à une autre conversation.

Tests locaux : 8/8 contrats de service sur SQLite en mémoire, compatibilité
inter-PR avec l'adaptateur exact #4401 (requête, reprise, redaction et refus
du changement de conversation ou tentative), vérification syntaxique.
Le test de la route complète a été ajouté ; il nécessite le checkout complet
et la CI, car la copie locale ne contient pas src/index.js. La prise unique
du reçu en base ne prouve pas sa livraison au navigateur en cas de perte
après la prise ; cela reste à qualifier séparément. Aucune consultation
réelle, activation autonome, mutation de production ou release.

## Vérification de la reprise du navigateur après perte de la réponse

Le test ajouté au contrat de bout en bout utilise le Worker du chat et
le point d'entrée UI réel `/api/mel/conversations/by-id` (celui employé
pour restaurer l'onglet). Un avis ChatGPT est archivé dans une D1 SQLite
jetable ; le corps de la réponse du chat est volontairement abandonné.
Deux lectures successives de la conversation exacte doivent retrouver
un seul avis, avec son identifiant et son marquage consultatif. Une
conversation distincte et une requête sans autorisation ne doivent pas
le recevoir. Aucun second envoi du tour ni job de développement.
Il reste à exécuter ce test de route sur le checkout complet en CI,
puis à qualifier réellement le navigateur et la session propriétaire :
le test d'API ne constitue pas à lui seul une preuve de rendu graphique.

## Qualification isolée du 30 décembre 2026 — lot proposé pour #4428

Base `f4dba130455503539079d7df226dbd8e33971614` (aucun déploiement).
Le mode Code rejouait une inférence quand le même identifiant de tour était
livré deux fois; l'archive dédupliquait les messages mais pas la commande.
Le lot propose un registre `local_code_turn_admissions` pour les inférences
interactives Code avec identifiant de message, lié au propriétaire et au fil.
La transaction D1 vérifie les contrôles existants de consentement et d'appareil,
insère la commande puis sa réservation. Une réponse archivée de même modèle
et de même mode peut être relue; un reçu perdu ou retiré ne légitime pas un
nouvel envoi. Le registre ne doit pas être purgé avec les commandes du poste.
Aucun déclenchement de continuation Code sur une réponse historique.
En mode Code, un identifiant de message fourni exige un fil explicite.
La requête est refusée avant envoi si l’identifiant serait modifié ou si
la clé d’archive de la réponse dépasserait 180 caractères. La relecture
vérifie l’identifiant et le mode sur les deux messages. Si une demande
admise reste sans réponse archivée, le propriétaire peut consulter
l’historique et l’activité du PC puis ouvrir « Nouvelle conversation »
pour soumettre lui-même une nouvelle demande.

La garde porte sur l'admission de l'inférence locale Code. Elle ne constitue
pas une garantie globale d'exécution exactement une fois des capacités métier
ou du moteur Windows. Les anciens clients sans identifiant de tour ne sont pas
qualifiés par cette garde. Une qualification Workerd/D1 réelle et une recette
PC avec perte de réseau, Companion occupé puis rétabli, journal natif, STOP et
reprise de l'interface restent nécessaires. Ne pas lever le NO_GO preview.

Sur projet Linux jetable le Dev Bridge doit réellement exécuter le test
applicatif rouge puis vert après reprise. Le contexte Node du test parent ne
doit pas faire sauter le test enfant; l'absence de code de sortie est un échec.
La manipulation de fichiers prouvée du Dev Bridge Linux ne certifie pas le
trajet natif depuis le navigateur Code jusqu'au Companion Windows.
La reprise Work sur SQLite jetable doit aussi conserver un append réel unique
quand le bail est perdu après l'effet mais avant le reçu : nouveau lecteur du
registre, état BLOCKED, aucun append supplémentaire ni étape aval. Il s'agit
d'un exécuteur de test Linux, non du moteur Windows.
