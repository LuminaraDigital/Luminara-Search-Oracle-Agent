package com.luminarasuite.app.feature.ask

import android.content.Context
import android.util.AtomicFile
import com.luminarasuite.app.core.designsystem.CrewBot
import com.luminarasuite.app.core.model.OracleTurn
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
import java.security.MessageDigest

@Serializable
data class ThreadHistory(
    val turns: List<OracleTurn> = emptyList(),
    val day: String = "",
    val requests: Int = 0,
    val limit: Int = 0,
    val readId: String? = null,
)

class ThreadStore private constructor(private val file: AtomicFile) {
    companion object {
        fun erase(context: Context, owner: String) {
            synchronized(ThreadStore::class.java) {
                CrewBot.entries.forEach { forAccount(context, owner, it)?.file?.delete() }
            }
        }

        fun forAccount(context: Context, owner: String, member: CrewBot): ThreadStore? {
            if (owner.isBlank()) return null
            val key = MessageDigest.getInstance("SHA-256").digest(owner.toByteArray()).joinToString("") {
                "%02x".format(it)
            }
            return ThreadStore(AtomicFile(File(context.noBackupFilesDir, "crew-$key-${member.name}.json")))
        }
    }

    fun read(): ThreadHistory =
        if (file.baseFile.exists()) Json.decodeFromString(file.readFully().decodeToString()) else ThreadHistory()

    fun save(history: ThreadHistory) = synchronized(ThreadStore::class.java) {
        val bytes = Json.encodeToString(history).toByteArray()
        val out = file.startWrite()
        try {
            out.write(bytes)
            file.finishWrite(out)
        } catch (e: java.io.IOException) {
            file.failWrite(out)
            throw e
        }
    }
}

internal fun participants(question: String, fallback: CrewBot): List<CrewBot> =
    Regex("""(?:^|\s)@(\w+)""").findAll(question).mapNotNull { mention ->
        CrewBot.entries.find { it.title.equals(mention.groupValues[1], ignoreCase = true) }
    }.distinct().toList().ifEmpty { listOf(fallback) }
