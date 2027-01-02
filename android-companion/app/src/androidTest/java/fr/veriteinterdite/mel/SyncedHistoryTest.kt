package fr.veriteinterdite.mel

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID
import javax.crypto.KeyGenerator

@RunWith(AndroidJUnit4::class)
class SyncedHistoryTest {
    @Test fun reloadAfterOfflineRestartAndAckRetry() {
        val root = File(InstrumentationRegistry.getInstrumentation().targetContext.cacheDir, UUID.randomUUID().toString())
        val key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        fun reopen() = SyncedHistory(root,"conversation") { key }
        val a = MelChatMessage("user","first confidential message",serverId="a")
        val b = MelChatMessage("mel","second confidential message",serverId="b")
        try {
            reopen().persist(1,"a",listOf(a))
            reopen().persist(1,"a",listOf(a))
            reopen().persist(1,"b",listOf(b))
            assertEquals(listOf(a,b),reopen().load())
            assertTrue(SyncedHistory(root,"other") { key }.load().isEmpty())
            val page = root.walk().first { it.extension == "page" }
            assertFalse(page.readText().contains("confidential message"))
            page.writeBytes(byteArrayOf(0))
            assertTrue(runCatching { reopen().load() }.isFailure)
        } finally {
            root.deleteRecursively()
        }
    }
}
