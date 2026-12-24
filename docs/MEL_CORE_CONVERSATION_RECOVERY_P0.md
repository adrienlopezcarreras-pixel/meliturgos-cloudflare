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
