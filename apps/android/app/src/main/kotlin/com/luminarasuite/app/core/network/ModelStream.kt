package com.luminarasuite.app.core.network

import com.luminarasuite.app.core.model.GroqChatResponse
import com.luminarasuite.app.core.model.GroqStreamChunk
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import okhttp3.ResponseBody

private val STREAM_JSON = Json { ignoreUnknownKeys = true }
internal const val INCOMPLETE_ANSWER = "The AI reply was incomplete. Try sending your question again."
private const val MAX_WIRE_BYTES = 2L * 1024 * 1024
private const val PREVIEW_INTERVAL_NS = 50_000_000L

private inline fun <reified T> decodeReply(data: String): T =
    try {
        STREAM_JSON.decodeFromString<T>(data)
    } catch (_: SerializationException) {
        error(INCOMPLETE_ANSWER)
    }

internal fun GroqChatResponse.oracleContent(): String {
    val choice = choices.firstOrNull() ?: error(INCOMPLETE_ANSWER)
    check(choice.finishReason == null || choice.finishReason == "stop") { INCOMPLETE_ANSWER }
    return choice.message.content
}

private class ReplyBuffer {
    val text = StringBuilder()
    private var lastPreview = ""
    private var lastUpdate = 0L

    fun append(data: String): String? {
        val frame = decodeReply<GroqStreamChunk>(data)
        check(frame.error == null) { INCOMPLETE_ANSWER }
        val choice = frame.choices.firstOrNull()
        check(choice?.finishReason == null || choice.finishReason == "stop") { INCOMPLETE_ANSWER }
        val delta = choice?.delta?.content ?: return null
        text.append(delta)
        val now = System.nanoTime()
        if (lastPreview.isNotEmpty() && now - lastUpdate < PREVIEW_INTERVAL_NS) return null
        lastUpdate = now
        val preview = text.toString().replace("\u2014", "-")
            .substringBefore("NEXT_ACTION").removePrefix("VERDICT:").trim()
        if (preview.isEmpty() || preview == lastPreview) return null
        lastPreview = preview
        return preview
    }
}

private fun String.isMetadata() =
    isEmpty() || startsWith(":") || startsWith("event:") || startsWith("id:") || startsWith("retry:")

/** The relay can return a JSON completion instead of an OpenAI event stream. */
internal suspend fun readModelStream(
    body: ResponseBody,
    onPreview: suspend (String) -> Unit,
): String = body.use {
    val source = it.source()
    val answer = ReplyBuffer()
    val plain = StringBuilder()
    var remaining = MAX_WIRE_BYTES
    var streaming = false
    while (!source.exhausted()) {
        currentCoroutineContext().ensureActive()
        val end = source.indexOf(10.toByte(), 0, remaining)
        check(end >= 0 || !source.request(remaining)) { INCOMPLETE_ANSWER }
        val bytes = if (end >= 0) end + 1 else source.buffer.size
        remaining -= bytes
        val line = source.readUtf8(bytes).trim()
        if (line.isMetadata()) continue
        if (line.startsWith("data:")) {
            check(plain.isEmpty()) { INCOMPLETE_ANSWER }
            streaming = true
            val data = line.removePrefix("data:").trim()
            if (data == "[DONE]") return@use answer.text.toString()
            answer.append(data)?.let { preview -> onPreview(preview) }
        } else {
            check(!streaming) { INCOMPLETE_ANSWER }
            plain.appendLine(line)
        }
    }
    check(!streaming) { INCOMPLETE_ANSWER }
    decodeReply<GroqChatResponse>(plain.toString()).oracleContent()
}
