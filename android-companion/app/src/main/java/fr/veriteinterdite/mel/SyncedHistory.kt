package fr.veriteinterdite.mel

import android.util.AtomicFile
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** One authenticated page per server checkpoint. The caller must wait for read-back before sending any acknowledgment. */
internal class SyncedHistory(
    root: File,
    private val conversation: String,
    private val key: () -> SecretKey
) {
    private fun digest(value: String) = MessageDigest.getInstance("SHA-256")
        .digest(value.toByteArray()).joinToString("") { "%02x".format(it) }

    private val directory = File(root, digest(conversation))

    private fun read(file: File): List<MelChatMessage> {
        val bytes = AtomicFile(file).readFully()
        require(bytes.size >= 28)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes.copyOfRange(0,12)))
        cipher.updateAAD((conversation + "|" + file.name).toByteArray())
        val array = JSONArray(String(cipher.doFinal(bytes,12,bytes.size - 12), Charsets.UTF_8))
        return List(array.length()) { index ->
            val row = array.getJSONObject(index)
            MelChatMessage(role = row.getString("role"), text = row.getString("text"), serverId = row.getString("id"))
        }
    }

    fun persist(timestamp: Long, checkpoint: String, messages: List<MelChatMessage>) {
        if (messages.isEmpty()) return
        check(directory.isDirectory || directory.mkdirs())
        val suffix = "-" + digest(checkpoint) + ".page"
        val files = checkNotNull(directory.listFiles())
        val file = files.firstOrNull { it.name.endsWith(suffix) }
            ?: File(directory, timestamp.toString().padStart(20, '0') + "-" +
                files.size.toString().padStart(12, '0') + suffix)
        val merged = mergeSyncedMessages(if (file.exists()) read(file) else emptyList(), messages)
        val byId = merged.associateBy { it.serverId }
        check(messages.all { it.serverId != null && byId[it.serverId] == it })
        val rows = JSONArray()
        for (message in merged) {
            rows.put(JSONObject().put("id",requireNotNull(message.serverId))
                .put("role",message.role).put("text",message.text))
        }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        check(cipher.iv.size == 12)
        cipher.updateAAD((conversation + "|" + file.name).toByteArray())
        val encrypted = cipher.doFinal(rows.toString().toByteArray())
        val atomic = AtomicFile(file)
        val stream = atomic.startWrite()
        try {
            stream.write(cipher.iv)
            stream.write(encrypted)
            stream.fd.sync()
            atomic.finishWrite(stream)
        } catch (error: Throwable) {
            atomic.failWrite(stream)
            throw error
        }
        check(read(file) == merged)
    }

    fun load(): List<MelChatMessage> {
        if (!directory.exists()) return emptyList()
        return checkNotNull(directory.listFiles()).filter { it.extension == "page" }
            .sortedBy { it.name }.flatMap { read(it) }.distinctBy { it.serverId }
    }
}
