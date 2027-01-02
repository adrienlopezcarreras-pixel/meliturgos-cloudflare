package fr.veriteinterdite.mel

import android.content.Context
import android.os.Build
import android.os.SystemClock
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.CreationExtras
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.net.SocketTimeoutException
import java.net.UnknownHostException

enum class MelMode(val wireValue: String, val label: String) {
    NORMAL("normal", "Normal"),
    COMPLETE("complete", "Complet")
}

enum class SessionStage {
    DISCONNECTED,
    VERIFYING,
    CONNECTED,
    ERROR
}

data class MelChatMessage(
    val role: String,
    val text: String,
    val voice: Boolean = false,
    // Assigned only to archived server messages, never inferred from text.
    val serverId: String? = null,
    val imageUrl: String? = null,
    val pageUrl: String? = null,
    val audioUrl: String? = null,
    val videoUrl: String? = null
)

internal fun httpsMediaUrl(value: String?): String? {
    val url = value?.trim().orEmpty()
    if (!url.startsWith("https://") || url.length > 1200) return null
    return url
}

internal fun messageFromServer(text: String, response: JSONObject): MelChatMessage {
    val items = response.optJSONObject("display")?.optJSONArray("items")
    var image: String? = null
    var page: String? = null
    var audio: String? = null
    var video: String? = null
    if (items != null) {
        for (index in 0 until items.length()) {
            val item = items.optJSONObject(index) ?: continue
            val url = httpsMediaUrl(item.optString("url"))
            val picture = httpsMediaUrl(item.optString("image_url"))
            if (image == null && picture != null) image = picture
            if (page == null && url != null) page = url
            val lower = url?.lowercase().orEmpty()
            if (audio == null && Regex("""\.(mp3|wav|ogg|m4a)(?:\?|$)""").containsMatchIn(lower)) audio = url
            if (video == null && Regex("""\.(mp4|webm|mov)(?:\?|$)""").containsMatchIn(lower)) video = url
            if (image == null && Regex("""\.(jpg|jpeg|png|webp)(?:\?|$)""").containsMatchIn(lower)) image = url
        }
    }
    return MelChatMessage(
        role = "mel",
        text = text,
        imageUrl = image,
        pageUrl = page,
        audioUrl = audio,
        videoUrl = video
    )
}

// Preserve two legitimate identical messages with different server IDs while
// preventing redelivery of one archived message after a failed ACK.
internal fun mergeSyncedMessages(
    existing: List<MelChatMessage>,
    incoming: List<MelChatMessage>
): List<MelChatMessage> {
    val ids = existing.mapNotNull { it.serverId }.toMutableSet()
    return existing + incoming.filter { message ->
        val id = message.serverId
        !id.isNullOrBlank() && ids.add(id)
    }
}

data class MelCompanionDevice(
    val deviceId: String,
    val name: String,
    val model: String,
    val online: Boolean,
    val phase: String?,
    val firmware: String?,
    val battery: Int?,
    val wifiRssi: Int?,
    val camera: Boolean?,
    val microphone: Boolean?,
    val speaker: Boolean?
)

data class MelWindowsPresence(
    val known: Boolean = false,
    val online: Boolean = false,
    val halted: Boolean = false,
    val receivedAtElapsedMs: Long = -1L
)

data class MelUiState(
    val session: SessionStage = SessionStage.DISCONNECTED,
    val mode: MelMode = MelMode.NORMAL,
    val preferCompanionCompute: Boolean = false,
    val busy: Boolean = false,
    val speaking: Boolean = false,
    val status: String = "",
    val error: String? = null,
    val messages: List<MelChatMessage> = emptyList(),
    val companions: List<MelCompanionDevice> = emptyList(),
    val windowsPresence: MelWindowsPresence = MelWindowsPresence(),
    val miniDelegatedPhase: MelMiniDelegatedPhase = MelMiniDelegatedPhase(),
    val companionStatus: String = "",
    val miniPairCode: String? = null,
    val miniPairExpiresAt: Long? = null,
    val miniPairBusy: Boolean = false,
    val miniPairError: String? = null,
    val diagnosticReport: String? = null
)

internal fun shouldPollWindowsPresence(state: MelUiState): Boolean =
    state.session == SessionStage.CONNECTED

class MelViewModel(
    context: Context,
    private val client: MelApiClient,
    private val vault: TokenVault,
    private val conversationId: String
) : ViewModel() {
    private val appContext = context.applicationContext
    private val prefs = appContext.getSharedPreferences("mel_ui", Context.MODE_PRIVATE)
    private val initialMode = runCatching {
        MelMode.valueOf(prefs.getString("mode", MelMode.NORMAL.name) ?: MelMode.NORMAL.name)
    }.getOrDefault(MelMode.NORMAL)

    private val _state = MutableStateFlow(MelUiState(
        mode = initialMode,
        preferCompanionCompute = prefs.getBoolean("prefer_companion_compute", false)
    ))
    val state: StateFlow<MelUiState> = _state.asStateFlow()
    private var companionRefreshLoopStarted = false
    private var windowsPresencePollStarted = false
    private val triadActivityQueue = Channel<String>(Channel.CONFLATED)
    @Volatile private var observedTriadPhase = "UNAVAILABLE"
    @Volatile private var triadActivityVisible = false
    @Volatile private var triadRecordingObserved = false

    init {
        verifyExistingSession()
        startCompanionRefreshLoop()
        startWindowsPresencePoll()
        startTriadActivityPublishing()
    }

    // Only observed Android conversation activity is published, never message
    // contents. The conflated queue serializes I/O so old phases cannot build
    // an unbounded backlog during a slow or temporarily unavailable network.
    fun setTriadActivityVisible(visible: Boolean, recording: Boolean = false) {
        triadActivityVisible = visible
        if (!visible) {
            observedTriadPhase = "UNAVAILABLE"
            triadRecordingObserved = false
        } else {
            reportLocalConversationActivity(recording)
        }
    }

    fun reportLocalConversationActivity(recording: Boolean) {
        if (!triadActivityVisible) {
            observedTriadPhase = "UNAVAILABLE"
            return
        }
        triadRecordingObserved = recording
        val stateNow = _state.value
        val phase = triadConversationActivity(stateNow.session, recording,
            stateNow.busy, stateNow.speaking, stateNow.status, stateNow.error).phase
        if (!canPublishTriadConversationPhase(stateNow.session, phase)) {
            observedTriadPhase = "UNAVAILABLE"
            return
        }
        if (phase != observedTriadPhase) {
            observedTriadPhase = phase
            triadActivityQueue.trySend(phase)
        }
    }

    private fun startTriadActivityPublishing() {
        viewModelScope.launch(Dispatchers.IO) {
            for (phase in triadActivityQueue) {
                if (triadActivityVisible && shouldPollWindowsPresence(_state.value) &&
                    phase == observedTriadPhase &&
                    canPublishTriadConversationPhase(_state.value.session, phase)) {
                    runCatching { client.publishTriadActivity(phase) }
                    // Local availability is independent of publication success:
                    // the server expires missing updates; it never invents ACKs.
                }
            }
        }
        viewModelScope.launch {
            while (true) {
                if (triadActivityVisible) {
                    // Resample the latest actual ViewModel phase while foreground,
                    // even when Compose has not recomposed for a long response.
                    reportLocalConversationActivity(triadRecordingObserved)
                    if (shouldPollWindowsPresence(_state.value) &&
                        canPublishTriadConversationPhase(_state.value.session, observedTriadPhase)) {
                        triadActivityQueue.trySend(observedTriadPhase)
                    }
                }
                delay(10_000)
            }
        }
    }

    private fun startCompanionRefreshLoop() {
        if (companionRefreshLoopStarted) return
        companionRefreshLoopStarted = true
        viewModelScope.launch {
            while (true) {
                if (_state.value.session == SessionStage.CONNECTED && !_state.value.busy) {
                    refreshCompanions()
                }
                delay(10_000)
            }
        }
    }

    // Windows presence must refresh independently of chat/voice busy state.
    // A successful device-token lookup proves a recent heartbeat only, never
    // owner authorization for local Windows commands.
    private fun startWindowsPresencePoll() {
        if (windowsPresencePollStarted) return
        windowsPresencePollStarted = true
        viewModelScope.launch(Dispatchers.IO) {
            while (true) {
                if (shouldPollWindowsPresence(_state.value)) {
                    val payload = runCatching { client.windowsPresence() }.getOrNull()
                        ?.takeIf { it.optBoolean("ok", false) &&
                            it.optString("schema") == "mel.android.windows-presence.v1" }
                    val known = payload?.optBoolean("known", false) == true
                    val halted = payload?.optBoolean("halted", false) == true
                    val online = known && !halted && payload?.optBoolean("online", false) == true
                    val presence = MelWindowsPresence(
                        known = known,
                        online = online,
                        halted = halted,
                        receivedAtElapsedMs = if (payload != null) SystemClock.elapsedRealtime() else -1L
                    )
                    _state.update { current ->
                        if (current.session == SessionStage.CONNECTED) {
                            current.copy(windowsPresence = presence)
                        } else {
                            current.copy(windowsPresence = MelWindowsPresence())
                        }
                    }
                } else {
                    _state.update { current ->
                        if (current.windowsPresence == MelWindowsPresence()) current
                        else current.copy(windowsPresence = MelWindowsPresence())
                    }
                }
                delay(10_000)
            }
        }
    }

    fun setPreferCompanionCompute(enabled: Boolean) {
        if (_state.value.busy) return
        prefs.edit().putBoolean("prefer_companion_compute", enabled).apply()
        _state.value = _state.value.copy(
            preferCompanionCompute = enabled,
            status = if (enabled) "PC prioritaire demandé · autorisation Windows requise" else "Calcul du PC désactivé",
            error = null
        )
    }

    fun setMode(mode: MelMode) {
        if (_state.value.busy) return
        prefs.edit().putString("mode", mode.name).apply()
        _state.value = _state.value.copy(
            mode = mode,
            status = if (mode == MelMode.COMPLETE) "Mode complet activé · outils natifs disponibles" else "Mode normal activé",
            error = null
        )
    }

    fun requestMiniPairCode(username: String, secret: String) {
        if (secret.isBlank() || _state.value.miniPairBusy) {
            if (secret.isBlank()) _state.value = _state.value.copy(miniPairError = "Mot de passe MEL requis")
            return
        }
        _state.value = _state.value.copy(miniPairBusy = true, miniPairError = null, miniPairCode = null)
        viewModelScope.launch(Dispatchers.IO) {
            try {
                val response = client.createMiniPairCodeWithOwnerCredentials(username.trim(), secret)
                _state.value = _state.value.copy(
                    miniPairBusy = false,
                    miniPairCode = response.optString("code").trim().ifBlank { null },
                    miniPairExpiresAt = response.optLong("expires_at").takeIf { it > 0L },
                    miniPairError = null
                )
            } catch (error: Throwable) {
                _state.value = _state.value.copy(
                    miniPairBusy = false,
                    miniPairError = explain(error)
                )
            }
        }
    }

    fun verifyExistingSession() {
        if (vault.load().isNullOrBlank()) {
            MelBackground.cancel(appContext)
            _state.value = _state.value.copy(
                session = SessionStage.DISCONNECTED,
                status = "Connexion requise",
                error = null
            )
            return
        }
        _state.value = _state.value.copy(
            session = SessionStage.VERIFYING,
            busy = true,
            status = "Vérification sécurisée…",
            error = null
        )
        viewModelScope.launch(Dispatchers.IO) {
            try {
                val sessionId = vault.historySession()
                runCatching { vault.history(conversationId, sessionId).load() }
                    .onSuccess { cached ->
                        if (runCatching { vault.historySession() }.getOrNull() == sessionId) {
                            _state.update { current ->
                                current.copy(messages = mergeSyncedMessages(current.messages, cached))
                            }
                        }
                    }.onFailure { appendDiagnosticLine("Historique local indisponible") }
                client.heartbeat(sdkInt = Build.VERSION.SDK_INT)
                MelBackground.schedule(appContext)
                _state.value = _state.value.copy(
                    session = SessionStage.CONNECTED,
                    busy = false,
                    status = "MEL connectée",
                    error = null
                )
                refreshCompanions()
            } catch (error: Throwable) {
                if (isInvalidSession(error)) {
                    vault.clear()
                    MelBackground.cancel(appContext)
                    _state.value = _state.value.copy(
                        session = SessionStage.DISCONNECTED,
                        busy = false,
                        status = "Session expirée",
                        error = explain(error)
                    )
                } else {
                    _state.value = _state.value.copy(
                        session = SessionStage.ERROR,
                        busy = false,
                        status = "Serveur momentanément indisponible",
                        error = explain(error)
                    )
                }
            }
        }
    }

    fun pair(username: String, password: String) {
        if (password.isBlank()) {
            _state.value = _state.value.copy(error = "Le mot de passe MEL est requis.")
            return
        }
        _state.value = _state.value.copy(
            session = SessionStage.VERIFYING,
            busy = true,
            status = "Association sécurisée du téléphone…",
            error = null
        )
        viewModelScope.launch(Dispatchers.IO) {
            try {
                client.pairWithOwnerCredentials(username.trim(), password)
                client.heartbeat(sdkInt = Build.VERSION.SDK_INT)
                MelBackground.schedule(appContext)
                _state.value = _state.value.copy(
                    session = SessionStage.CONNECTED,
                    busy = false,
                    status = "Téléphone associé et vérifié",
                    error = null
                )
                refreshCompanions()
            } catch (error: Throwable) {
                vault.clear()
                MelBackground.cancel(appContext)
                _state.value = _state.value.copy(
                    session = SessionStage.DISCONNECTED,
                    busy = false,
                    status = "Association refusée",
                    error = explain(error)
                )
            }
        }
    }

    fun interruptSpeechForBargeIn() {
        MelVoicePlayer.stop()
        if (_state.value.speaking || _state.value.busy) {
            _state.value = _state.value.copy(
                busy = false,
                speaking = false,
                status = "Je t’écoute…",
                error = null
            )
        }
        appendDiagnosticLine("Audio MEL: interrompu par la voix utilisateur")
    }

    fun disconnect() {
        MelVoicePlayer.stop()
        vault.clear()
        MelBackground.cancel(appContext)
        _state.value = MelUiState(
            session = SessionStage.DISCONNECTED,
            mode = _state.value.mode,
            status = "Téléphone déconnecté"
        )
    }

    fun localCompanionReply(userText: String, answer: String, voice: Boolean) {
        val cleanUser = userText.trim()
        val cleanAnswer = answer.trim()
        if (cleanUser.isBlank() || cleanAnswer.isBlank() || _state.value.busy || _state.value.speaking) return
        val mode = _state.value.mode
        _state.value = _state.value.copy(
            busy = voice,
            speaking = voice,
            status = if (voice) "MEL répond…" else "Commande locale exécutée",
            error = null,
            messages = _state.value.messages +
                MelChatMessage("user", cleanUser, voice) +
                MelChatMessage("mel", cleanAnswer)
        )
        if (!voice) return
        viewModelScope.launch(Dispatchers.IO) {
            try {
                speakAnswer(cleanAnswer, mode)
                appendDiagnosticLine("Compagnon local: OK · voix MEL")
            } catch (error: Throwable) {
                _state.value = _state.value.copy(
                    busy = false,
                    speaking = false,
                    status = "Commande locale exécutée",
                    error = null
                )
                appendDiagnosticLine("Compagnon local: action OK · voix locale indisponible")
            }
        }
    }

    private fun localMiniAnswer(text: String): String? {
        val normalized = text.lowercase()
            .replace('’', '\'')
            .replace('é', 'e')
            .replace('è', 'e')
            .replace('ê', 'e')
            .replace('à', 'a')
            .replace('ù', 'u')
        if (!normalized.contains("mini")) return null
        val diagnosticIntent = listOf(
            "vois", "voir", "detect", "connect", "bluetooth", "internet",
            "en ligne", "etat", "statut", "relais", "appair"
        ).any { normalized.contains(it) }
        if (!diagnosticIntent) return null

        val bridge = MelLinkV2ClientService.bridgeState.value
        val linked = MelLinkV2ClientService.miniLinkReady.value
        val internet = MelLinkV2ClientService.internetReady.value
        return when {
            linked && internet ->
                "Oui. Je vois la MINI, son canal Bluetooth réel est actif et son relais Internet fonctionne."
            linked ->
                "Oui. Le canal Bluetooth réel de la MINI est actif, mais Internet n'est pas encore confirmé."
            bridge.contains("BLUETOOTH OFF", ignoreCase = true) ->
                "Non. Le Bluetooth du téléphone est coupé, donc je ne peux pas voir la MINI pour le moment."
            else ->
                "Non. Je ne vois pas actuellement de canal Bluetooth MINI actif. État : $bridge."
        }
    }

    private val pendingContext = mutableListOf<JSONObject>()

    private fun pendingContextArray(): JSONArray {
        val array = JSONArray()
        synchronized(pendingContext) {
            pendingContext.take(50).forEach { array.put(it) }
        }
        return array
    }

    private fun flushPendingContext() {
        val batch = pendingContextArray()
        if (batch.length() == 0) return
        val receipt = client.remember(conversationId, batch)
        if (receipt.optString("conversation_id") != conversationId) return
        val ids = receipt.optJSONArray("recorded_ids") ?: return
        val submitted = (0 until batch.length()).map { batch.getJSONObject(it).getString("id") }.toSet()
        val accepted = (0 until ids.length()).map { ids.getString(it) }.filter { it in submitted }.toSet()
        synchronized(pendingContext) { pendingContext.removeAll { it.getString("id") in accepted } }
    }

    private fun rememberLocalExchange(userText: String, answer: String) {
        val stamp = java.util.UUID.randomUUID().toString()
        synchronized(pendingContext) {
            pendingContext.add(JSONObject().put("id", "local-user-$stamp").put("role", "user").put("content", userText.take(4000)))
            pendingContext.add(JSONObject().put("id", "local-mel-$stamp").put("role", "assistant").put("content", answer.take(4000)))
        }
        viewModelScope.launch(Dispatchers.IO) {
            try {
                flushPendingContext()
            } catch (_: Throwable) {
                appendDiagnosticLine("Mémoire locale MINI en attente du prochain message")
            }
        }
    }
    private fun chatWithRecovery(
        text: String,
        voice: Boolean,
        mode: MelMode
    ): JSONObject {
        val turnId = java.util.UUID.randomUUID().toString()
        try {
            flushPendingContext()
        } catch (_: Exception) {
            appendDiagnosticLine("Mémoire locale en attente de confirmation")
        }
        return try {
            client.chat(
                text = text,
                conversationId = conversationId,
                voice = voice,
                uiMode = mode.wireValue,
                preferCompanionCompute = _state.value.preferCompanionCompute && !voice,
                turnId = turnId
            )
        } catch (first: Throwable) {
            if (isInvalidSession(first)) throw first
            // Do not resubmit a rejected 4xx request: it adds delay without fixing input.
            if (first is MelApiException && first.status in 400..499) throw first
            appendDiagnosticLine("Chat: première tentative échouée · ${explain(first)}")
            val serverFailure = first is MelApiException && first.status >= 500
            if (!serverFailure) {
                client.heartbeat(sdkInt = Build.VERSION.SDK_INT)
                _state.value = _state.value.copy(
                    session = SessionStage.CONNECTED,
                    status = "Connexion rétablie · nouvelle tentative…",
                    error = null
                )
            } else {
                _state.value = _state.value.copy(
                    status = "MEL réessaie immédiatement…",
                    error = null
                )
            }
            client.chat(
                text = text,
                conversationId = conversationId,
                voice = voice,
                uiMode = mode.wireValue,
                preferCompanionCompute = _state.value.preferCompanionCompute && !voice,
                turnId = turnId
            )
        }
    }

    fun send(text: String, voice: Boolean = false) {
        val clean = text.trim()
        if (clean.isBlank() || _state.value.busy || _state.value.speaking) return
        val mode = _state.value.mode
        val localAnswer = localMiniAnswer(clean)
        if (localAnswer != null) {
            _state.value = _state.value.copy(
                busy = true,
                speaking = false,
                status = "Réponse locale MINI…",
                error = null,
                messages = _state.value.messages +
                    MelChatMessage("user", clean, voice) +
                    MelChatMessage("mel", localAnswer)
            )
            rememberLocalExchange(clean, localAnswer)
            if (voice) {
                viewModelScope.launch(Dispatchers.IO) {
                    appendDiagnosticLine("MINI local fast-path: ${MelLinkV2ClientService.bridgeState.value}")
                    speakAnswer(localAnswer, mode)
                }
            } else {
                _state.value = _state.value.copy(
                    busy = false,
                    speaking = false,
                    status = "MEL connectée · mode ${mode.label}"
                )
            }
            return
        }
        _state.value = _state.value.copy(
            busy = true,
            status = "MEL réfléchit…",
            error = null,
            messages = _state.value.messages + MelChatMessage("user", clean, voice)
        )
        viewModelScope.launch(Dispatchers.IO) {
            val requestStartedAt = SystemClock.elapsedRealtime()
            try {
                val response = chatWithRecovery(
                    text = clean,
                    voice = voice,
                    mode = mode
                )
                val serverElapsedMs = SystemClock.elapsedRealtime() - requestStartedAt
                appendDiagnosticLine("Chat serveur · ${serverElapsedMs} ms · voix=$voice")
                val answer = response.optString("text", response.optString("response", "")).trim()
                if (answer.isBlank()) throw MelApiException("EMPTY_RESPONSE", 502)
                val shown = messageFromServer(displayChatAnswer(answer, response), response)
                val spoken = MelChatMessage("mel", displayChatAnswer(answer, response))
                _state.value = _state.value.copy(
                    busy = voice,
                    speaking = false,
                    status = if (voice) "MEL prépare sa voix…" else "MEL connectée · mode ${mode.label}",
                    messages = _state.value.messages + spoken.copy(voice = shown.voice, serverId = shown.serverId, imageUrl = shown.imageUrl, pageUrl = shown.pageUrl, audioUrl = shown.audioUrl, videoUrl = shown.videoUrl)
                )
                if (voice) speakAnswer(answer, mode)
                appendDiagnosticLine("Chat complet · ${SystemClock.elapsedRealtime() - requestStartedAt} ms")
                if (voice) appendDiagnosticLine("Micro réel: OK · reconnaissance Android")
            } catch (error: Throwable) {
                appendDiagnosticLine("Chat échec · ${SystemClock.elapsedRealtime() - requestStartedAt} ms · ${error.javaClass.simpleName}")
                if (isInvalidSession(error)) {
                    vault.clear()
                    MelBackground.cancel(appContext)
                    _state.value = _state.value.copy(
                        session = SessionStage.DISCONNECTED,
                        busy = false,
                        status = "Session expirée",
                        error = explain(error)
                    )
                } else {
                    _state.value = _state.value.copy(
                        busy = false,
                        status = "Envoi interrompu",
                        error = explain(error)
                    )
                }
            }
        }
    }

    fun sendVoice(audioBytes: ByteArray, mimeType: String = "audio/mp4") {
        if (audioBytes.isEmpty() || _state.value.busy || _state.value.speaking) return
        _state.value = _state.value.copy(
            busy = true,
            status = "Transcription de ta voix…",
            error = null
        )
        viewModelScope.launch(Dispatchers.IO) {
            val voiceRequestStartedAt = SystemClock.elapsedRealtime()
            try {
                val transcript = client.transcribe(audioBytes, mimeType).optString("text").trim()
                appendDiagnosticLine("Voix transcription · ${SystemClock.elapsedRealtime() - voiceRequestStartedAt} ms")
                if (transcript.isBlank()) throw MelApiException("TRANSCRIPTION_EMPTY", 502)
                val mode = _state.value.mode
                val localAnswer = localMiniAnswer(transcript)
                if (localAnswer != null) {
                    _state.value = _state.value.copy(
                        busy = true,
                        speaking = false,
                        status = "Réponse locale MINI…",
                        error = null,
                        messages = _state.value.messages +
                            MelChatMessage("user", transcript, voice = true) +
                            MelChatMessage("mel", localAnswer)
                    )
                    rememberLocalExchange(transcript, localAnswer)
                    appendDiagnosticLine("MINI voice fast-path: ${MelLinkV2ClientService.bridgeState.value}")
                    speakAnswer(localAnswer, mode)
                    appendDiagnosticLine("Voix locale complète · ${SystemClock.elapsedRealtime() - voiceRequestStartedAt} ms")
                    appendDiagnosticLine("Micro réel: OK · réponse MINI locale")
                    return@launch
                }
                _state.value = _state.value.copy(
                    status = "MEL réfléchit…",
                    messages = _state.value.messages + MelChatMessage("user", transcript, voice = true)
                )
                val chatStartedAt = SystemClock.elapsedRealtime()
                val response = chatWithRecovery(
                    text = transcript,
                    voice = true,
                    mode = mode
                )
                appendDiagnosticLine("Voix chat serveur · ${SystemClock.elapsedRealtime() - chatStartedAt} ms")
                val answer = response.optString("text", response.optString("response", "")).trim()
                if (answer.isBlank()) throw MelApiException("EMPTY_RESPONSE", 502)
                val shown = messageFromServer(displayChatAnswer(answer, response), response)
                val spoken = MelChatMessage("mel", displayChatAnswer(answer, response))
                _state.value = _state.value.copy(
                    busy = true,
                    speaking = false,
                    status = "MEL prépare sa voix…",
                    messages = _state.value.messages + spoken.copy(voice = shown.voice, serverId = shown.serverId, imageUrl = shown.imageUrl, pageUrl = shown.pageUrl, audioUrl = shown.audioUrl, videoUrl = shown.videoUrl)
                )
                speakAnswer(answer, mode)
                appendDiagnosticLine("Voix complète · ${SystemClock.elapsedRealtime() - voiceRequestStartedAt} ms")
                appendDiagnosticLine("Micro réel: OK")
            } catch (error: Throwable) {
                appendDiagnosticLine("Voix échec · ${SystemClock.elapsedRealtime() - voiceRequestStartedAt} ms · ${error.javaClass.simpleName}")
                if (isInvalidSession(error)) {
                    vault.clear()
                    MelBackground.cancel(appContext)
                    _state.value = _state.value.copy(
                        session = SessionStage.DISCONNECTED,
                        busy = false,
                        status = "Session expirée",
                        error = explain(error)
                    )
                } else {
                    _state.value = _state.value.copy(
                        busy = false,
                        status = "Voix interrompue",
                        error = explain(error)
                    )
                }
            }
        }
    }

    private fun displayChatAnswer(answer: String, response: JSONObject): String {
        return if (response.optBoolean("response_truncated", false)) {
            "$answer\n\nRéponse incomplète. Demande « continue » pour obtenir la suite."
        } else answer
    }

    private fun speakAnswer(answer: String, mode: MelMode) {
        var frenchFailure: Throwable? = null
        try {
            _state.value = _state.value.copy(
                busy = true,
                speaking = true,
                status = "MEL parle…",
                error = null
            )
            val storedVoiceLanguage = appContext.getSharedPreferences("mel_voice", Context.MODE_PRIVATE)
                .getString("recognition_language", "fr-FR")
            val spokenLanguage = when (storedVoiceLanguage) {
                "es-ES" -> "es-ES"
                "pt-PT" -> "pt-PT"
                "pt-BR" -> "pt-BR"
                else -> "fr-FR" // AUTO cannot assert a detected response language.
            }
            MelVoicePlayer.playSystemVoice(appContext, answer, spokenLanguage)
            _state.value = _state.value.copy(
                busy = false,
                speaking = false,
                status = "MEL connectée · mode ${mode.label}",
                error = null
            )
            appendDiagnosticLine("Audio MEL: voix Android " + spokenLanguage)
            return
        } catch (error: MelPlaybackInterruptedException) {
            _state.value = _state.value.copy(
                busy = false,
                speaking = false,
                status = "Je t’écoute…",
                error = null
            )
            appendDiagnosticLine("Audio MEL: interruption volontaire")
            return
        } catch (error: Throwable) {
            frenchFailure = error
            MelVoicePlayer.stop()
        }

        var pcmFailure: Throwable? = null
        try {
            val pcm = client.tts(answer, speaker = "luna", format = "pcm")
            if (pcm.isEmpty() || (pcm.size and 1) != 0) throw MelApiException("TTS_PCM_INVALID", 502)
            _state.value = _state.value.copy(
                busy = true,
                speaking = true,
                status = "MEL parle · PCM…",
                error = null
            )
            MelVoicePlayer.playPcm48kMono(pcm)
            _state.value = _state.value.copy(
                busy = false,
                speaking = false,
                status = "MEL connectée · mode ${mode.label}",
                error = null
            )
            appendDiagnosticLine("Audio MEL: secours PCM 48 kHz")
            return
        } catch (error: MelPlaybackInterruptedException) {
            _state.value = _state.value.copy(
                busy = false,
                speaking = false,
                status = "Je t’écoute…",
                error = null
            )
            appendDiagnosticLine("Audio MEL: interruption volontaire pendant PCM")
            return
        } catch (error: Throwable) {
            pcmFailure = error
            MelVoicePlayer.stop()
        }

        // Final compatibility path for devices where raw PCM playback is unavailable.
        try {
            val audio = client.tts(answer, speaker = "luna", format = "mp3")
            if (audio.isEmpty()) throw MelApiException("TTS_AUDIO_EMPTY", 502)
            _state.value = _state.value.copy(
                busy = true,
                speaking = true,
                status = "MEL parle · secours MP3…",
                error = null
            )
            MelVoicePlayer.playMp3(appContext, audio)
            _state.value = _state.value.copy(
                busy = false,
                speaking = false,
                status = "MEL connectée · mode ${mode.label}",
                error = null
            )
            appendDiagnosticLine("Audio MEL: secours MP3")
        } catch (fallbackError: MelPlaybackInterruptedException) {
            _state.value = _state.value.copy(
                busy = false,
                speaking = false,
                status = "Je t’écoute…",
                error = null
            )
            appendDiagnosticLine("Audio MEL: interruption volontaire pendant secours MP3")
            return
        } catch (fallbackError: Throwable) {
            MelVoicePlayer.stop()
            _state.value = _state.value.copy(
                busy = false,
                speaking = false,
                status = "MEL connectée · audio indisponible",
                error = "Réponse reçue · audio indisponible · " +
                    explain(pcmFailure ?: frenchFailure ?: fallbackError)
            )
        }
    }

    fun sendFile(name: String, mimeType: String, bytes: ByteArray) {
        if (_state.value.busy) return
        if (bytes.isEmpty()) {
            _state.value = _state.value.copy(error = "Le fichier est vide.")
            return
        }
        if (bytes.size > 25_000_000) {
            _state.value = _state.value.copy(error = "Le fichier dépasse la limite de 25 Mo.")
            return
        }
        _state.value = _state.value.copy(
            busy = true,
            status = "Envoi de " + name + "…",
            error = null
        )
        viewModelScope.launch(Dispatchers.IO) {
            try {
                var stored = false
                var compatibilityFallback = false
                val preview = try {
                    val upload = client.uploadFile(name, mimeType, bytes)
                    stored = upload.optBoolean("stored", false)
                    upload.optString("preview_text").trim()
                } catch (error: MelApiException) {
                    if (error.code != "ANDROID_ROUTE_NOT_FOUND" && error.status != 404) throw error
                    compatibilityFallback = true
                    localTextPreview(name, mimeType, bytes)
                        ?: throw MelApiException("ANDROID_FILE_BACKEND_UPDATE_REQUIRED", 404)
                }

                _state.value = _state.value.copy(
                    messages = _state.value.messages + MelChatMessage("user", "📎 " + name)
                )

                if (preview.isNotBlank()) {
                    val mode = _state.value.mode
                    val prompt = "Analyse ce fichier en tenant compte de son contenu.\n\nFichier : " +
                        name + "\n--- contenu extrait ---\n" + preview
                    _state.value = _state.value.copy(
                        status = if (compatibilityFallback)
                            "Analyse locale compatible de " + name + "…"
                        else
                            "MEL analyse " + name + "…"
                    )
                    val response = client.chat(
                        text = prompt,
                        conversationId = conversationId,
                        voice = false,
                        uiMode = mode.wireValue
                    )
                    val answer = response.optString("text", response.optString("response", "")).trim()
                    if (answer.isBlank()) throw MelApiException("EMPTY_RESPONSE", 502)
                    _state.value = _state.value.copy(
                        busy = false,
                        status = if (compatibilityFallback)
                            "Fichier texte analysé · serveur ancien compatible"
                        else
                            "Fichier analysé · mode " + mode.label,
                        messages = _state.value.messages + messageFromServer(answer, response)
                    )
                    appendDiagnosticLine("Fichier réel: OK")
                } else {
                    _state.value = _state.value.copy(
                        busy = false,
                        status = if (stored)
                            "Fichier privé chargé. Aucun texte directement extractible."
                        else
                            "Fichier reçu. Aucun texte directement extractible."
                    )
                    appendDiagnosticLine("Fichier réel: OK")
                }
            } catch (error: Throwable) {
                if (isInvalidSession(error)) {
                    vault.clear()
                    MelBackground.cancel(appContext)
                    _state.value = _state.value.copy(
                        session = SessionStage.DISCONNECTED,
                        busy = false,
                        status = "Session expirée",
                        error = explain(error)
                    )
                } else {
                    _state.value = _state.value.copy(
                        busy = false,
                        status = "Envoi du fichier interrompu",
                        error = explain(error)
                    )
                }
            }
        }
    }

    fun runDiagnostics() {
        if (_state.value.busy) return
        if (_state.value.session != SessionStage.CONNECTED) {
            _state.value = _state.value.copy(
                diagnosticReport = "Session: NON CONNECTÉE\nAction: reconnecter le téléphone à MEL."
            )
            return
        }
        val mode = _state.value.mode
        _state.value = _state.value.copy(
            busy = true,
            status = "Auto-diagnostic Android…",
            error = null,
            diagnosticReport = "Diagnostic en cours…"
        )
        viewModelScope.launch(Dispatchers.IO) {
            try {
                val response = client.heartbeat(sdkInt = Build.VERSION.SDK_INT)
                val accepted = response.optJSONObject("accepted")
                val serverTime = response.optLong("server_time", 0L)
                val acceptedVersion = accepted?.optString("app_version").orEmpty().ifBlank { "non renvoyée" }
                val serverDeviceId = response.optString("device_id").ifBlank { "non renvoyé" }
                val report = buildString {
                    appendLine("MEL Android ${MelApiClient.APP_VERSION}")
                    appendLine("Session: OK")
                    appendLine("Heartbeat: OK")
                    appendLine("Mode: ${mode.label}")
                    appendLine("SDK Android: ${Build.VERSION.SDK_INT}")
                    appendLine("Backend accepte version: $acceptedVersion")
                    appendLine("Device ID serveur: $serverDeviceId")
                    appendLine("Heure serveur: " + if (serverTime > 0L) serverTime.toString() else "non renvoyée")
                    append("Jeton local: Android Keystore")
                }
                _state.value = _state.value.copy(
                    busy = false,
                    status = "Auto-diagnostic terminé",
                    diagnosticReport = report,
                    error = null
                )
            } catch (error: Throwable) {
                if (isInvalidSession(error)) {
                    vault.clear()
                    MelBackground.cancel(appContext)
                    _state.value = _state.value.copy(
                        session = SessionStage.DISCONNECTED,
                        busy = false,
                        status = "Session expirée pendant le diagnostic",
                        diagnosticReport = "Session: ÉCHEC\nHeartbeat: ÉCHEC\nCause: " + explain(error),
                        error = explain(error)
                    )
                } else {
                    _state.value = _state.value.copy(
                        busy = false,
                        status = "Auto-diagnostic en échec",
                        diagnosticReport = "Session: ${_state.value.session}\nHeartbeat: ÉCHEC\nCause: " + explain(error),
                        error = explain(error)
                    )
                }
            }
        }
    }

    fun runNormalProbe() {
        if (_state.value.busy || _state.value.session != SessionStage.CONNECTED) return
        _state.value = _state.value.copy(busy = true, status = "Test Mode Normal…", error = null)
        viewModelScope.launch(Dispatchers.IO) {
            try {
                val response = client.chat(
                    text = "Test technique Android. Réponds simplement OK.",
                    conversationId = conversationId + "-android-validation",
                    voice = false,
                    uiMode = MelMode.NORMAL.wireValue
                )
                val answer = response.optString("text", response.optString("response", "")).trim()
                if (answer.isBlank()) throw MelApiException("EMPTY_RESPONSE", 502)
                appendDiagnosticLine("Mode Normal: OK")
                _state.value = _state.value.copy(busy = false, status = "Mode Normal validé")
            } catch (error: Throwable) {
                handleProbeFailure("Mode Normal", error)
            }
        }
    }

    fun runFileProbe() {
        if (_state.value.busy || _state.value.session != SessionStage.CONNECTED) return
        _state.value = _state.value.copy(busy = true, status = "Test fichier Android…", error = null)
        viewModelScope.launch(Dispatchers.IO) {
            try {
                val marker = "MEL_ANDROID_FILE_PROBE_" + System.currentTimeMillis()
                val upload = client.uploadFile(
                    "mel-android-validation.txt",
                    "text/plain; charset=utf-8",
                    marker.toByteArray(Charsets.UTF_8)
                )
                val preview = upload.optString("preview_text").trim()
                if (preview.isBlank() || !preview.contains(marker)) {
                    throw MelApiException("FILE_PROBE_PREVIEW_MISSING", 502)
                }
                appendDiagnosticLine("Fichier texte: OK")
                _state.value = _state.value.copy(busy = false, status = "Fichier texte validé")
            } catch (error: Throwable) {
                handleProbeFailure("Fichier texte", error)
            }
        }
    }

    fun runBackgroundProbe() {
        if (_state.value.busy || _state.value.session != SessionStage.CONNECTED) return
        _state.value = _state.value.copy(busy = true, status = "Test arrière-plan…", error = null)
        viewModelScope.launch(Dispatchers.IO) {
            try {
                client.heartbeat(sdkInt = Build.VERSION.SDK_INT)
                MelBackground.schedule(appContext)
                val scheduled = MelBackground.heartbeatScheduled(appContext)
                val notifications = MelBackground.notificationsAllowed(appContext)
                appendDiagnosticLine("Heartbeat immédiat: OK")
                appendDiagnosticLine("Heartbeat arrière-plan planifié: " + if (scheduled) "OK" else "ÉCHEC")
                appendDiagnosticLine("Notifications: " + if (notifications) "OK" else "À AUTORISER")
                _state.value = _state.value.copy(
                    busy = false,
                    status = if (scheduled) "Arrière-plan validé" else "Planification arrière-plan à vérifier"
                )
            } catch (error: Throwable) {
                handleProbeFailure("Arrière-plan", error)
            }
        }
    }

    private fun appendDiagnosticLine(line: String) {
        val current = _state.value.diagnosticReport.orEmpty().trimEnd()
        _state.value = _state.value.copy(
            diagnosticReport = if (current.isBlank()) line else current + "\n" + line
        )
    }

    private fun handleProbeFailure(label: String, error: Throwable) {
        if (isInvalidSession(error)) {
            vault.clear()
            MelBackground.cancel(appContext)
            _state.value = _state.value.copy(
                session = SessionStage.DISCONNECTED,
                busy = false,
                status = "Session expirée pendant " + label,
                diagnosticReport = (_state.value.diagnosticReport.orEmpty().trimEnd() + "\n" + label + ": ÉCHEC").trim(),
                error = explain(error)
            )
        } else {
            appendDiagnosticLine(label + ": ÉCHEC · " + explain(error))
            _state.value = _state.value.copy(
                busy = false,
                status = label + " en échec",
                error = explain(error)
            )
        }
    }

    fun refreshCompanions() {
        if (_state.value.session != SessionStage.CONNECTED || _state.value.busy) return
        _state.value = _state.value.copy(companionStatus = "Recherche des compagnons…", error = null)
        viewModelScope.launch(Dispatchers.IO) {
            try {
                val rows = client.companions()
                val devices = buildList {
                    for (i in 0 until rows.length()) {
                        val row = rows.getJSONObject(i)
                        fun nullableBoolean(key: String): Boolean? =
                            if (row.has(key) && !row.isNull(key)) row.optBoolean(key) else null
                        add(
                            MelCompanionDevice(
                                deviceId = row.optString("device_id"),
                                name = row.optString("name").ifBlank { "MINI" },
                                model = row.optString("model").ifBlank { "waveshare-terminal" },
                                online = row.optBoolean("online", false),
                                phase = row.optString("phase").takeIf { it.isNotBlank() },
                                firmware = row.optString("firmware").takeIf { it.isNotBlank() },
                                battery = if (row.has("battery") && !row.isNull("battery")) row.optInt("battery") else null,
                                wifiRssi = if (row.has("wifi_rssi") && !row.isNull("wifi_rssi")) row.optInt("wifi_rssi") else null,
                                camera = nullableBoolean("camera"),
                                microphone = nullableBoolean("microphone"),
                                speaker = nullableBoolean("speaker")
                            )
                        )
                    }
                }
                // Only one unambiguous MINI is eligible for a read-only
                // preview. The server performs actual link authorization.
                val miniPhase = devices.singleOrNull()?.deviceId
                    ?.takeIf { it.isNotBlank() }
                    ?.let { id ->
                        runCatching {
                            parseMiniDelegatedPhase(
                                client.delegatedMiniTriadPhase(id),
                                SystemClock.elapsedRealtime(),
                                System.currentTimeMillis()
                            )
                        }.getOrNull()
                    } ?: MelMiniDelegatedPhase()
                _state.value = _state.value.copy(
                    companions = devices,
                    miniDelegatedPhase = miniPhase,
                    companionStatus = if (devices.isEmpty()) "Aucun MINI appairé" else "${devices.size} compagnon(s) détecté(s)"
                )
            } catch (error: Throwable) {
                _state.value = _state.value.copy(
                    companionStatus = "Compagnon indisponible",
                    miniDelegatedPhase = MelMiniDelegatedPhase(),
                    error = explain(error)
                )
            }
        }
    }

    fun sync() {
        if (_state.value.busy) return
        _state.value = _state.value.copy(busy = true, status = "Synchronisation…", error = null)
        viewModelScope.launch(Dispatchers.IO) {
            try {
                // Do not ACK until the downloaded messages have been applied
                // to the UI. An interrupted or failed ACK can safely retry.
                val sessionId = vault.historySession()
                val history = vault.history(conversationId, sessionId)
                var pages = 0
                var received = 0
                var previous: Pair<Long,String>? = null
                var more: Boolean
                do {
                    val response = client.sync(conversationId)
                    check(response.optBoolean("ok") && response.optString("conversationId") == conversationId)
                    more = response.optBoolean("has_more")
                    val rows = response.optJSONArray("messages") ?: JSONArray()
                    val incoming = buildList {
                        for (i in 0 until rows.length()) {
                            val row = rows.getJSONObject(i)
                            val role = row.optString("role").lowercase()
                            if (role == "user" || role == "assistant" || role == "mel") {
                                val messageId = row.optString("id")
                                if (messageId.isBlank()) throw MelApiException("SYNC_MESSAGE_ID_INVALID", 502)
                                add(
                                    MelChatMessage(
                                        role = if (role == "user") "user" else "mel",
                                        text = row.optString("content", row.optString("text")),
                                        serverId = messageId
                                    )
                                )
                            }
                        }
                    }
                    val last = if (rows.length() > 0) rows.getJSONObject(rows.length() - 1) else null
                    val checkpointId = last?.optString("id").orEmpty()
                    val checkpointTimestamp = last?.optLong("timestamp", -1L) ?: -1L
                    if (last != null && (checkpointId.isBlank() || checkpointTimestamp < 0L)) {
                        throw MelApiException("SYNC_CHECKPOINT_INVALID", 502)
                    }
                    check(!more || last != null)
                    check(previous != (checkpointTimestamp to checkpointId))
                    previous = checkpointTimestamp to checkpointId
                    if (last != null) history.persist(checkpointTimestamp, checkpointId, incoming)
                    check(vault.historySession() == sessionId)
                    received += incoming.size
                    pages++
                    _state.update { current ->
                        val merged = mergeSyncedMessages(current.messages, incoming)
                        current.copy(
                            busy = true,
                            status = "Synchronisation · $received message(s) reçu(s)",
                            messages = merged
                        )
                    }
                    if (last != null) {
                        try {
                            check(vault.historySession() == sessionId)
                            val ack = client.ack(conversationId, checkpointId, checkpointTimestamp)
                            check(ack.optBoolean("ok") && ack.optString("conversation_id") == conversationId &&
                                ack.optString("last_message_id") == checkpointId &&
                                ack.optLong("last_message_timestamp",-1L) == checkpointTimestamp)
                        } catch (error: Throwable) {
                            // The messages are already visible, and a later sync
                            // will be deduplicated by immutable server ID.
                            appendDiagnosticLine("Sync ACK en attente · " + explain(error))
                            _state.update {
                                it.copy(busy = false, status = "Messages reçus · accusé de réception à réessayer")
                            }
                            return@launch
                        }
                    }
                } while (more && pages < 128)
                _state.update { it.copy(busy = false, status = when {
                    more -> "Synchronisation partielle · relancer pour continuer"
                    received == 0 -> "Déjà synchronisé"
                    else -> "$received message(s) synchronisé(s)"
                }) }
            } catch (error: Throwable) {
                if (isInvalidSession(error)) {
                    vault.clear()
                    MelBackground.cancel(appContext)
                    _state.value = _state.value.copy(
                        session = SessionStage.DISCONNECTED,
                        busy = false,
                        status = "Session expirée",
                        error = explain(error)
                    )
                } else {
                    _state.value = _state.value.copy(
                        busy = false,
                        status = "Synchronisation impossible",
                        error = explain(error)
                    )
                }
            }
        }
    }

    private fun localTextPreview(name: String, mimeType: String, bytes: ByteArray): String? {
        if (bytes.size > 512_000) return null
        val extension = name.substringAfterLast('.', "").lowercase()
        val textExtensions = setOf(
            "txt", "md", "json", "csv", "tsv", "js", "mjs", "cjs", "ts", "tsx", "jsx",
            "css", "html", "htm", "xml", "yml", "yaml", "toml", "ini", "log", "sql", "py",
            "sh", "ps1", "java", "c", "h", "cpp", "hpp", "rs", "go", "php", "rb"
        )
        if (!mimeType.startsWith("text/", ignoreCase = true) && extension !in textExtensions) return null
        return bytes.toString(Charsets.UTF_8).take(120_000).trim().takeIf { it.isNotBlank() }
    }

    private fun isInvalidSession(error: Throwable): Boolean {
        val code = (error as? MelApiException)?.code ?: return false
        return code in setOf("DEVICE_AUTH_REQUIRED", "DEVICE_AUTH_INVALID", "DEVICE_NOT_PAIRED")
    }

    private fun explain(error: Throwable): String {
        return when (error) {
            is MelApiException -> when (error.code) {
                "AUTH_REQUIRED" -> "Identifiant ou mot de passe MEL refusé."
                "AUTH_NOT_CONFIGURED" -> "L’authentification MEL n’est pas configurée sur le serveur."
                "PAIR_CODE_INVALID_OR_EXPIRED" -> "Le code d’association a expiré. Relance la connexion."
                "DEVICE_AUTH_INVALID", "DEVICE_AUTH_REQUIRED", "DEVICE_NOT_PAIRED" ->
                    "La session de ce téléphone n’est plus valide. Reconnecte-le."
                "PROTOCOL_UNSUPPORTED" -> "Cette version de l’application n’est pas compatible avec le serveur MEL."
                "TRANSCRIPTION_EMPTY" -> "Je n’ai pas réussi à comprendre l’enregistrement."
                "FILE_TOO_LARGE" -> "Le fichier dépasse la limite autorisée."
                "FILE_REQUIRED", "FILE_EMPTY" -> "Le fichier sélectionné est vide ou illisible."
                "ANDROID_FILE_BACKEND_UPDATE_REQUIRED" ->
                    "Le serveur MEL doit être mis à jour pour stocker ou analyser ce type de fichier."
                "EMPTY_RESPONSE" -> "MEL n’a renvoyé aucune réponse."
                else -> "Erreur MEL : ${error.code}" + if (error.detail.isNotBlank()) " · ${error.detail}" else ""
            }
            is SocketTimeoutException -> "Le serveur met trop de temps à répondre."
            is UnknownHostException -> "Impossible de joindre MEL. Vérifie la connexion Internet."
            else -> error.message?.takeIf { it.isNotBlank() } ?: "Erreur inconnue."
        }
    }

    companion object {
        fun factory(
            context: Context,
            client: MelApiClient,
            vault: TokenVault,
            conversationId: String
        ): ViewModelProvider.Factory = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>, extras: CreationExtras): T {
                return MelViewModel(context, client, vault, conversationId) as T
            }
        }
    }
}
