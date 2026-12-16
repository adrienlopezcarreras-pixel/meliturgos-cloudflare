package fr.veriteinterdite.mel

import org.junit.Assert.*
import org.junit.Test

class MelVoiceReplyGenerationTest {
    @Test
    fun stopInvalidatesPendingReplyAndItsFallback() {
        val old = MelVoicePlayer.beginVoiceReply()
        assertTrue(MelVoicePlayer.stopForFallback(old))
        MelVoicePlayer.stop()
        var staleUpdate = false
        assertFalse(MelVoicePlayer.withVoiceReply(old) { staleUpdate = true })
        assertFalse(staleUpdate)
        assertFalse(MelVoicePlayer.stopForFallback(old))
    }

    @Test
    fun staleReplyCannotInterruptNewReplyOrUpdateItsState() {
        val old = MelVoicePlayer.beginVoiceReply()
        val current = MelVoicePlayer.beginVoiceReply()
        assertFalse(MelVoicePlayer.stopForFallback(old))
        assertFalse(MelVoicePlayer.withVoiceReply(old) { fail("stale update") })
        assertTrue(MelVoicePlayer.stopForFallback(current))
        var updated = false
        assertTrue(MelVoicePlayer.withVoiceReply(current) { updated = true })
        assertTrue(updated)
        MelVoicePlayer.stop()
    }
}
