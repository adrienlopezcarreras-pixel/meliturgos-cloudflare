package fr.veriteinterdite.mel

import android.media.AudioAttributes
import android.media.AudioManager
import android.media.AudioFormat
import android.media.AudioTrack
import android.media.MediaPlayer
import android.content.Context
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Log
import java.io.File
import java.util.Locale
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * Plays MEL's canonical MINI-compatible TTS stream:
 * PCM signed 16-bit little-endian, 48 kHz, mono.
 */
class MelPlaybackInterruptedException : Exception("MEL_PLAYBACK_INTERRUPTED")

object MelVoicePlayer {
    private const val SAMPLE_RATE = 48_000
    private val lock = Any()
    private val ttsLock = Any()
    private var activeTrack: AudioTrack? = null
    private var activePlayer: MediaPlayer? = null
    private var activeTts: TextToSpeech? = null
    @Volatile private var persistentTts: TextToSpeech? = null
    @Volatile private var ttsInitLatch: CountDownLatch? = null
    @Volatile private var ttsInitError: Throwable? = null
    @Volatile private var playbackGeneration: Long = 0L

    // A reply owns every local/cloud fallback, not just one player instance.
    private var voiceReplyGeneration = 0L

    fun beginVoiceReply(): Long = synchronized(lock) {
        voiceReplyGeneration += 1L
        playbackGeneration += 1L
        stopLocked()
        voiceReplyGeneration
    }

    fun withVoiceReply(generation: Long, action: () -> Unit): Boolean = synchronized(lock) {
        if (voiceReplyGeneration != generation) return@synchronized false
        action()
        true
    }

    fun stopForFallback(generation: Long): Boolean = withVoiceReply(generation) {
        playbackGeneration += 1L
        stopLocked()
    }

    private fun requireVoiceReplyLocked(generation: Long?) {
        if (generation != null && voiceReplyGeneration != generation) throw MelPlaybackInterruptedException()
    }

    fun initialize(context: Context) {
        Thread {
            runCatching { ensureSystemFrench(context.applicationContext) }
        }.apply { name = "mel-tts-init"; isDaemon = true }.start()
    }

    private fun ensureSystemFrench(context: Context): TextToSpeech {
        persistentTts?.let { return it }
        val latch: CountDownLatch
        var startInit = false
        synchronized(ttsLock) {
            persistentTts?.let { return it }
            val existing = ttsInitLatch
            if (existing != null) {
                latch = existing
            } else {
                latch = CountDownLatch(1)
                ttsInitLatch = latch
                ttsInitError = null
                startInit = true
            }
        }

        if (startInit) {
            Handler(Looper.getMainLooper()).post {
                val ref = AtomicReference<TextToSpeech?>(null)
                val engine = TextToSpeech(context.applicationContext) { status ->
                    // Defer one main-loop turn so the engine reference is
                    // published even when a TTS implementation initializes
                    // unusually quickly.
                    Handler(Looper.getMainLooper()).post {
                        val tts = ref.get()
                        try {
                            if (status != TextToSpeech.SUCCESS || tts == null) {
                                throw IllegalStateException("ANDROID_TTS_INIT_FAILED")
                            }
                            val languageResult = tts.setLanguage(Locale.FRANCE)
                        if (languageResult == TextToSpeech.LANG_MISSING_DATA ||
                            languageResult == TextToSpeech.LANG_NOT_SUPPORTED) {
                            throw IllegalStateException("ANDROID_TTS_FRENCH_UNAVAILABLE")
                        }
                        val frenchVoice = tts.voices
                            ?.filter { it.locale?.language.equals("fr", ignoreCase = true) }
                            ?.maxByOrNull { voice ->
                                var score = voice.quality * 10 - voice.latency
                                if (voice.locale?.country.equals("FR", ignoreCase = true)) score += 10_000
                                if (!voice.isNetworkConnectionRequired) score += 50
                                score
                            }
                        if (frenchVoice != null) {
                            tts.voice = frenchVoice
                            Log.i(
                                "MelVoicePlayer",
                                "Selected French TTS voice=${frenchVoice.name} quality=${frenchVoice.quality} latency=${frenchVoice.latency} network=${frenchVoice.isNetworkConnectionRequired}"
                            )
                        }
                        tts.setSpeechRate(0.96f)
                        tts.setPitch(1.0f)
                        tts.setAudioAttributes(
                            AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_MEDIA)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                                .build()
                        )
                        synchronized(ttsLock) {
                            persistentTts = tts
                            ttsInitError = null
                        }
                    } catch (error: Throwable) {
                        synchronized(ttsLock) { ttsInitError = error }
                        runCatching { tts?.shutdown() }
                        } finally {
                            synchronized(ttsLock) { ttsInitLatch = null }
                            latch.countDown()
                        }
                    }
                }
                ref.set(engine)
            }
        }

        if (!latch.await(8, TimeUnit.SECONDS)) {
            throw IllegalStateException("ANDROID_TTS_INIT_TIMEOUT")
        }
        persistentTts?.let { return it }
        throw ttsInitError ?: IllegalStateException("ANDROID_TTS_INIT_FAILED")
    }

    fun playPcm48kMono(bytes: ByteArray, replyGeneration: Long? = null): Long {
        require(bytes.isNotEmpty()) { "TTS_AUDIO_EMPTY" }

        val minBuffer = AudioTrack.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_OUT_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )
        require(minBuffer > 0) { "AUDIO_OUTPUT_UNAVAILABLE" }

        val track = AudioTrack.Builder()
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            )
            .setAudioFormat(
                AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(SAMPLE_RATE)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .build()
            )
            .setBufferSizeInBytes(maxOf(bytes.size, minBuffer))
            .setTransferMode(AudioTrack.MODE_STATIC)
            .build()

        require(track.state == AudioTrack.STATE_INITIALIZED) {
            track.release()
            "AUDIO_TRACK_INIT_FAILED"
        }

        val written = track.write(bytes, 0, bytes.size)
        if (written != bytes.size) {
            track.release()
            throw IllegalStateException("AUDIO_WRITE_FAILED")
        }

        val myGeneration = synchronized(lock) {
            try {
                requireVoiceReplyLocked(replyGeneration)
            } catch (error: MelPlaybackInterruptedException) {
                track.release()
                throw error
            }
            stopLocked()
            playbackGeneration += 1L
            activeTrack = track
            track.setVolume(1f)
            track.play()
            playbackGeneration
        }

        val durationMs = ((bytes.size / 2L) * 1000L / SAMPLE_RATE).coerceAtLeast(180L)
        val deadline = android.os.SystemClock.elapsedRealtime() + durationMs + 180L
        try {
            // STOP VOIX must interrupt the PCM wait too; a single full-length
            // sleep kept the ViewModel busy even after AudioTrack was stopped.
            while (android.os.SystemClock.elapsedRealtime() < deadline) {
                if (playbackGeneration != myGeneration) throw MelPlaybackInterruptedException()
                val remaining = deadline - android.os.SystemClock.elapsedRealtime()
                Thread.sleep(remaining.coerceIn(1L, 80L))
            }
            if (playbackGeneration != myGeneration) throw MelPlaybackInterruptedException()
        } finally {
            synchronized(lock) {
                // Another stop/playback already released the former track.
                // Do not stop or release that handle a second time.
                if (activeTrack === track) stopLocked()
            }
        }
        return durationMs
    }

    private fun isLikelyMp3(bytes: ByteArray): Boolean {
        if (bytes.size < 4) return false
        if (bytes[0] == 'I'.code.toByte() &&
            bytes[1] == 'D'.code.toByte() &&
            bytes[2] == '3'.code.toByte()
        ) return true

        val last = minOf(bytes.size - 1, 4096)
        for (i in 0 until last) {
            val b0 = bytes[i].toInt() and 0xff
            val b1 = bytes[i + 1].toInt() and 0xff
            if (b0 == 0xff && (b1 and 0xe0) == 0xe0 && (b1 and 0x06) != 0) return true
        }
        return false
    }

    fun playMp3(context: Context, bytes: ByteArray, replyGeneration: Long? = null): Long {
        require(bytes.isNotEmpty()) { "TTS_AUDIO_EMPTY" }
        require(isLikelyMp3(bytes)) { "TTS_AUDIO_FORMAT_INVALID" }
        val startedAt = System.currentTimeMillis()
        val file = File.createTempFile("mel-voice-", ".mp3", context.cacheDir)
        val player = try {
            MediaPlayer()
        } catch (error: Throwable) {
            file.delete()
            throw error
        }
        var registered = false
        try {
            file.writeBytes(bytes)
            val done = CountDownLatch(1)
            var failed = false
            player.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
            )
            player.setDataSource(file.absolutePath)
            player.setVolume(1f, 1f)
            player.setOnCompletionListener { done.countDown() }
            player.setOnErrorListener { _, _, _ ->
                failed = true
                done.countDown()
                true
            }
            player.prepare()

            val myGeneration = synchronized(lock) {
                requireVoiceReplyLocked(replyGeneration)
                stopLocked()
                playbackGeneration += 1L
                registered = true
                activePlayer = player
                player.start()
                playbackGeneration
            }

            val timeoutSeconds = ((player.duration.coerceAtLeast(1) / 1000L) + 15L).coerceIn(15L, 600L)
            val deadline = System.currentTimeMillis() + timeoutSeconds * 1000L
            var completed = false
            while (System.currentTimeMillis() < deadline) {
                if (playbackGeneration != myGeneration) throw MelPlaybackInterruptedException()
                if (done.await(120L, TimeUnit.MILLISECONDS)) {
                    completed = true
                    break
                }
            }
            if (playbackGeneration != myGeneration) throw MelPlaybackInterruptedException()
            if (!completed) throw IllegalStateException("MP3_PLAYBACK_TIMEOUT")
            if (failed) throw IllegalStateException("MP3_PLAYBACK_FAILED")
            return (System.currentTimeMillis() - startedAt).coerceAtLeast(1L)
        } finally {
            try {
                synchronized(lock) {
                    if (activePlayer === player) {
                        activePlayer = null
                        runCatching { player.stop() }
                        player.release()
                    } else if (!registered) {
                        // MediaPlayer failed before becoming the active playback.
                        runCatching { player.release() }
                    }
                    // If replaced/stopped, stopLocked already released it.
                }
            } finally {
                // Cleanup must run even if a vendor MediaPlayer.release() throws.
                file.delete()
            }
        }
    }

    // Retain the original entrypoint for existing callers and default French.
    fun playSystemFrench(context: Context, text: String): Long =
        playSystemVoice(context, text, "fr-FR")

    fun playSystemVoice(context: Context, text: String, requestedLanguage: String, replyGeneration: Long? = null): Long {
        require(text.isNotBlank()) { "TTS_TEXT_EMPTY" }
        // AUTO recognition does not prove a detected output language; use
        // the documented French default rather than guessing from text.
        val tag = when (requestedLanguage) {
            "fr-FR", "es-ES", "pt-PT", "pt-BR" -> requestedLanguage
            else -> "fr-FR"
        }
        val startedAt = System.currentTimeMillis()
        // Reserve ownership before initialization can block. STOP or another
        // reply may arrive while Android binds the persistent TTS service.
        val myGeneration = synchronized(lock) {
            requireVoiceReplyLocked(replyGeneration)
            stopLocked()
            playbackGeneration += 1L
            playbackGeneration
        }
        val tts = try {
            ensureSystemFrench(context.applicationContext)
        } catch (error: Throwable) {
            if (playbackGeneration != myGeneration) throw MelPlaybackInterruptedException()
            throw error
        }
        val main = Handler(Looper.getMainLooper())
        val maxChunk = (TextToSpeech.getMaxSpeechInputLength() - 128).coerceIn(800, 2800)
        val chunks = splitForTts(text, maxChunk)

        synchronized(lock) {
            if (playbackGeneration != myGeneration) throw MelPlaybackInterruptedException()
            activeTts = tts
        }

        try {
            selectSystemVoice(tts, main, Locale.forLanguageTag(tag), myGeneration)
            for (chunk in chunks) {
                if (playbackGeneration != myGeneration) throw MelPlaybackInterruptedException()
                speakSystemFrenchChunk(tts, main, chunk, myGeneration)
            }
        } finally {
            synchronized(lock) {
                if (playbackGeneration == myGeneration && activeTts === tts) activeTts = null
            }
        }

        if (playbackGeneration != myGeneration) throw MelPlaybackInterruptedException()
        return (System.currentTimeMillis() - startedAt).coerceAtLeast(1L)
    }

    private fun selectSystemVoice(
        tts: TextToSpeech,
        main: Handler,
        locale: Locale,
        generation: Long
    ) {
        val ready = CountDownLatch(1)
        val failure = AtomicReference<Throwable?>(null)
        main.post {
            try {
                synchronized(lock) {
                    if (playbackGeneration != generation || activeTts !== tts) throw MelPlaybackInterruptedException()
                }
                val available = tts.isLanguageAvailable(locale)
                if (available == TextToSpeech.LANG_NOT_SUPPORTED ||
                    available == TextToSpeech.LANG_MISSING_DATA) {
                    throw IllegalStateException("ANDROID_TTS_LANGUAGE_UNAVAILABLE_" + locale.language)
                }
                val selected = tts.setLanguage(locale)
                if (selected == TextToSpeech.LANG_NOT_SUPPORTED ||
                    selected == TextToSpeech.LANG_MISSING_DATA) {
                    throw IllegalStateException("ANDROID_TTS_LANGUAGE_UNAVAILABLE_" + locale.language)
                }
                val voice = tts.voices
                    ?.filter { it.locale?.language.equals(locale.language, ignoreCase = true) }
                    ?.maxByOrNull {
                        var score = it.quality * 10 - it.latency
                        if (it.locale?.country.equals(locale.country, ignoreCase = true)) score += 1_000
                        if (!it.isNetworkConnectionRequired) score += 10_000
                        score
                    }
                if (voice != null) tts.voice = voice
            } catch (error: Throwable) {
                failure.set(error)
            } finally {
                ready.countDown()
            }
        }
        if (!ready.await(5L, TimeUnit.SECONDS)) {
            cancelSystemVoiceGeneration(tts, generation)
            throw IllegalStateException("ANDROID_TTS_LANGUAGE_SELECTION_TIMEOUT")
        }
        failure.get()?.let { throw it }
        if (playbackGeneration != generation) throw MelPlaybackInterruptedException()
    }

    private fun speakSystemFrenchChunk(
        tts: TextToSpeech,
        main: Handler,
        text: String,
        generation: Long
    ) {
        val ready = CountDownLatch(1)
        val done = CountDownLatch(1)
        val startError = AtomicReference<Throwable?>(null)
        val playbackError = AtomicReference<Throwable?>(null)
        val utteranceId = "mel-fr-" + UUID.randomUUID().toString()

        main.post {
            try {
                synchronized(lock) {
                    if (playbackGeneration != generation || activeTts !== tts) throw MelPlaybackInterruptedException()
                    tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                        override fun onStart(id: String?) = Unit
                        override fun onDone(id: String?) {
                            if (id == utteranceId) done.countDown()
                        }
                        @Deprecated("Deprecated in Java")
                        override fun onError(id: String?) {
                            if (id == utteranceId) {
                                playbackError.set(IllegalStateException("ANDROID_TTS_PLAYBACK_FAILED"))
                                done.countDown()
                            }
                        }
                        override fun onError(id: String?, errorCode: Int) {
                            if (id == utteranceId) {
                                playbackError.set(IllegalStateException("ANDROID_TTS_ERROR_$errorCode"))
                                done.countDown()
                            }
                        }
                    })
                    val params = Bundle().apply {
                        putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1.0f)
                        @Suppress("DEPRECATION")
                        putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_MUSIC)
                    }
                    val result = tts.speak(text, TextToSpeech.QUEUE_FLUSH, params, utteranceId)
                    if (result == TextToSpeech.ERROR) throw IllegalStateException("ANDROID_TTS_SPEAK_FAILED")
                }
            } catch (error: Throwable) {
                startError.set(error)
            } finally {
                ready.countDown()
            }
        }

        if (!ready.await(4, TimeUnit.SECONDS)) {
            cancelSystemVoiceGeneration(tts, generation)
            throw IllegalStateException("ANDROID_TTS_START_TIMEOUT")
        }
        startError.get()?.let { throw it }

        val timeoutSeconds = (text.length / 7L + 30L).coerceIn(20L, 240L)
        val deadline = System.currentTimeMillis() + timeoutSeconds * 1000L
        var completed = false
        while (System.currentTimeMillis() < deadline) {
            if (playbackGeneration != generation) throw MelPlaybackInterruptedException()
            if (done.await(120L, TimeUnit.MILLISECONDS)) {
                completed = true
                break
            }
        }
        if (playbackGeneration != generation) throw MelPlaybackInterruptedException()
        if (!completed) {
            cancelSystemVoiceGeneration(tts, generation)
            throw IllegalStateException("ANDROID_TTS_TIMEOUT")
        }
        playbackError.get()?.let { throw it }
    }

    // Timeout/STOP must invalidate only the generation that owns the engine.
    private fun cancelSystemVoiceGeneration(tts: TextToSpeech, generation: Long) {
        synchronized(lock) {
            if (playbackGeneration == generation && activeTts === tts) {
                playbackGeneration += 1L
                stopLocked()
            }
        }
    }

    private fun splitForTts(text: String, maxLength: Int): List<String> {
        var remaining = text.trim()
        if (remaining.length <= maxLength) return listOf(remaining)
        val result = mutableListOf<String>()
        while (remaining.length > maxLength) {
            var cut = maxLength
            for (index in maxLength downTo maxLength / 2) {
                if (remaining[index - 1] == '.' || remaining[index - 1] == '!' ||
                    remaining[index - 1] == '?' || remaining[index - 1] == ';' ||
                    remaining[index - 1].code == 10
                ) {
                    cut = index
                    break
                }
            }
            if (cut == maxLength) {
                val space = remaining.lastIndexOf(' ', maxLength)
                if (space >= maxLength / 2) cut = space + 1
            }
            result += remaining.substring(0, cut).trim()
            remaining = remaining.substring(cut).trimStart()
        }
        if (remaining.isNotBlank()) result += remaining
        return result
    }

    fun stop() {
        synchronized(lock) {
            voiceReplyGeneration += 1L
            playbackGeneration += 1L
            stopLocked()
        }
    }

    private fun stopLocked() {
        activeTrack?.let { track ->
            activeTrack = null
            runCatching { track.stop() }
            track.release()
        }
        activePlayer?.let { player ->
            activePlayer = null
            runCatching { player.stop() }
            player.release()
        }
        activeTts?.let { tts ->
            activeTts = null
            Handler(Looper.getMainLooper()).post {
                runCatching { tts.stop() }
            }
        }
    }
}
