package com.luminarasuite.app.core.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.net.URI
import java.util.Base64
import java.util.Locale

private const val DEFAULT_BROWSER_MESH_URL = "https://browser.luminarasuite.com"
private const val DEFAULT_DOWNLOAD_URL = "https://github.com/LuminaraDigital/Luminara-Browser/releases/latest"

private val STREAM_JSON = Json { ignoreUnknownKeys = true }
private val URL_CANDIDATE_REGEX =
    Regex("""(?:https?://[^\s<>"')]+|(?:[a-z0-9-]+\.)+[a-z]{2,}(?:/[^\s<>"')]*)?)""", RegexOption.IGNORE_CASE)
private val IPV4_LITERAL_REGEX = Regex("""^\d{1,3}(?:\.\d{1,3}){3}$""")

@Serializable
data class MeshBotScreen(
    val id: String = "",
    val name: String = "",
    val role: String = "",
) {
    fun displayName(): String = name.ifBlank { id.ifBlank { "Bot" } }
}

val DEFAULT_MESH_BOTS: List<MeshBotScreen> =
    listOf(
        MeshBotScreen(id = "oracle", name = "Oracle", role = "Live Research & Verified Answers"),
        MeshBotScreen(id = "audit", name = "Instant Audit", role = "Rendered DOM, Schema & CWV Inspector"),
        MeshBotScreen(id = "research", name = "Remy Research", role = "Cross-Tab Competitor & Citation Scout"),
        MeshBotScreen(id = "vision", name = "Vision Auditor", role = "Viewport Screenshot & UI Teardown"),
        MeshBotScreen(id = "data-analyst", name = "Dana Analyst", role = "Structured Table & Batch Extractor"),
        MeshBotScreen(id = "enquiry", name = "Enquiry Desk", role = "Booking & Outcomes Verification"),
    )

@Serializable
data class BrowserMeshStatus(
    val ok: Boolean = false,
    val configured: Boolean = false,
    val paired: Boolean = false,
    val online: Boolean = false,
    val revoked: Boolean = false,
    val nodeId: String? = null,
    val pairedAt: Long? = null,
    val nodeName: String? = null,
    val bots: List<MeshBotScreen> = emptyList(),
    val activeViewers: Int = 0,
    val lastSeenAt: Long? = null,
    val capabilities: List<String> = emptyList(),
    val browserMeshUrl: String = DEFAULT_BROWSER_MESH_URL,
    val downloadUrl: String = DEFAULT_DOWNLOAD_URL,
) {
    val effectiveBots: List<MeshBotScreen>
        get() = bots.ifEmpty { DEFAULT_MESH_BOTS }

    val botCount: Int
        get() = effectiveBots.size
}

@Serializable
data class BrowserMeshPairStartRequest(
    val label: String = "Luminara Desktop",
)

@Serializable
data class BrowserMeshPairStartResponse(
    val ok: Boolean = false,
    val code: String? = null,
    val nodeId: String? = null,
    val expiresAt: Long? = null,
    val browserMeshUrl: String? = null,
    val cliPairCommand: String? = null,
    val cliConnectCommand: String? = null,
    val error: String? = null,
) {
    fun resolvedPairCommand(): String =
        cliPairCommand?.takeIf { it.isNotBlank() }
            ?: "py -3.12 -m forge mesh-pair --code ${code.orEmpty()}"

    fun resolvedConnectCommand(): String =
        cliConnectCommand?.takeIf { it.isNotBlank() }
            ?: "py -3.12 -m forge mesh-connect"
}

@Serializable
data class BrowserMeshRevokeResponse(
    val ok: Boolean = false,
    val revoked: Boolean = false,
    val error: String? = null,
)

@Serializable
data class BrowserMeshRpcRequest(
    val method: String,
    val params: JsonObject = JsonObject(emptyMap()),
)

object BrowserMeshRpcMethod {
    const val CONNECT = "connect"
    const val OBSERVE = "observe"
    const val ACT = "act"
    const val EXTRACT = "extract"
    const val REPAIR = "repair"
    const val SCRAPE = "scrape"
    const val ASSIST = "assist"
    const val SCREENSHOT = "screenshot"
    const val RENDERED_AUDIT = "rendered_audit"
    const val BOT_SCREENS = "bot_screens"
    const val TAKEOVER = "takeover"
    const val RESUME_FROM_TAKEOVER = "resume_from_takeover"
    const val APPROVE_MUTATION = "approve_mutation"
    const val SESSION_OPEN = "session_open"
    const val SESSION_OBSERVE = "session_observe"
    const val SESSION_ACT = "session_act"
    const val SESSION_CLOSE = "session_close"

    val ALLOWED: Set<String> =
        setOf(
            CONNECT,
            OBSERVE,
            ACT,
            EXTRACT,
            REPAIR,
            SCRAPE,
            ASSIST,
            SCREENSHOT,
            RENDERED_AUDIT,
            BOT_SCREENS,
            TAKEOVER,
            RESUME_FROM_TAKEOVER,
            APPROVE_MUTATION,
            SESSION_OPEN,
            SESSION_OBSERVE,
            SESSION_ACT,
            SESSION_CLOSE,
        )

    private val ALIASES: Map<String, String> =
        mapOf(
            "session/open" to SESSION_OPEN,
            "session/observe" to SESSION_OBSERVE,
            "session/act" to SESSION_ACT,
            "session/close" to SESSION_CLOSE,
        )

    fun normalize(raw: String): String {
        val trimmed = raw.trim()
        val mapped = ALIASES[trimmed] ?: trimmed
        require(mapped in ALLOWED) { "Unsupported browser RPC method: $raw" }
        return mapped
    }
}

data class BrowserMeshRpcResult(
    val ok: Boolean,
    val raw: JsonObject,
    val error: String? = null,
    val takeover: Boolean? = null,
    val screenshotBase64: String? = null,
    val bots: List<MeshBotScreen> = emptyList(),
)

fun parseBrowserMeshRpcResult(raw: JsonObject): BrowserMeshRpcResult {
    val ok = raw["ok"]?.jsonPrimitive?.booleanOrNull ?: true
    val error = raw["error"]?.jsonPrimitive?.contentOrNull
    val takeover = raw["takeover"]?.jsonPrimitive?.booleanOrNull
    val frame =
        raw["screenshot_base64"]?.jsonPrimitive?.contentOrNull
            ?: raw["data_base64"]?.jsonPrimitive?.contentOrNull
    val botsArray = (raw["bots"] as? JsonArray) ?: (raw["screens"] as? JsonArray)
    val bots =
        botsArray
            ?.mapNotNull { el ->
                runCatching {
                    val obj = el.jsonObject
                    val id = obj["id"]?.jsonPrimitive?.contentOrNull.orEmpty()
                    if (id.isBlank()) {
                        null
                    } else {
                        MeshBotScreen(
                            id = id,
                            name = obj["name"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                            role = obj["role"]?.jsonPrimitive?.contentOrNull.orEmpty(),
                        )
                    }
                }.getOrNull()
            }
            .orEmpty()
    return BrowserMeshRpcResult(
        ok = ok && error.isNullOrBlank(),
        raw = raw,
        error = error,
        takeover = takeover,
        screenshotBase64 = frame,
        bots = bots,
    )
}

@Serializable
data class BrowserRenderedAuditRequest(
    val url: String,
    @SerialName("keep_open")
    val keepOpen: Boolean = false,
)

@Serializable
data class BrowserRenderedAction(
    val id: String = "",
    val tag: String = "",
    val role: String? = null,
    val name: String? = null,
    val href: String? = null,
)

@Serializable
data class BrowserRenderedAuditResult(
    val ok: Boolean = false,
    val measurementStatus: String? = null,
    val url: String? = null,
    val title: String? = null,
    @SerialName("text_excerpt")
    val textExcerpt: String? = null,
    @SerialName("element_count")
    val elementCount: Int? = null,
    val actions: List<BrowserRenderedAction> = emptyList(),
    @SerialName("screenshot_base64")
    val screenshotBase64: String? = null,
    @SerialName("receipt_id")
    val receiptId: String? = null,
    val error: String? = null,
) {
    val effectiveMeasurementStatus: String
        get() = measurementStatus?.takeIf { it.isNotBlank() } ?: if (ok) "measured" else "not_measured"

    val resolvedElementCount: Int
        get() = elementCount ?: actions.size
}

sealed interface BrowserStreamEvent {
    data object Connected : BrowserStreamEvent

    data class Frame(
        val jpegBase64: String,
        val botId: String? = null,
        val viaPolling: Boolean = false,
    ) : BrowserStreamEvent

    data class BotEvent(
        val takeover: Boolean?,
        val botId: String? = null,
        val message: String? = null,
    ) : BrowserStreamEvent

    data class FallbackPolling(
        val reason: String,
    ) : BrowserStreamEvent

    data class Disconnected(
        val reason: String? = null,
    ) : BrowserStreamEvent
}

fun parseBrowserStreamMessage(rawText: String): BrowserStreamEvent? {
    val obj =
        runCatching { STREAM_JSON.parseToJsonElement(rawText).jsonObject }.getOrNull()
            ?: return null
    val type = (obj["type"] as? JsonPrimitive)?.contentOrNull ?: return null
    val botId = (obj["bot"] as? JsonPrimitive)?.contentOrNull
    return when (type) {
        "frame" -> {
            val data = (obj["data_base64"] as? JsonPrimitive)?.contentOrNull
            if (data.isNullOrBlank()) null else BrowserStreamEvent.Frame(jpegBase64 = data, botId = botId)
        }
        "bot_event" -> {
            val takeover = (obj["takeover"] as? JsonPrimitive)?.booleanOrNull
            val message = (obj["message"] as? JsonPrimitive)?.contentOrNull
            BrowserStreamEvent.BotEvent(takeover = takeover, botId = botId, message = message)
        }
        else -> null
    }
}

/**
 * Validates and normalizes a public http(s) URL before sending it to the Worker mesh routes.
 * Rejects loopback, localhost, and private IPv4 literals at the client boundary.
 */
fun normalizePublicBrowserUrl(rawInput: String): String? {
    val trimmed = rawInput.trim()
    if (trimmed.isEmpty()) return null
    val withScheme =
        if (trimmed.startsWith("http://", ignoreCase = true) || trimmed.startsWith("https://", ignoreCase = true)) {
            trimmed
        } else {
            "https://$trimmed"
        }
    val uri = runCatching { URI(withScheme) }.getOrNull() ?: return null
    val scheme = uri.scheme?.lowercase(Locale.ROOT)
    if (scheme != "http" && scheme != "https") return null
    val host = uri.host?.lowercase(Locale.ROOT) ?: return null
    if (isUnsafeHost(host)) return null
    if (EvaluationEngine.normalizeDomain(host) == null) return null
    return withScheme
}

private fun isUnsafeHost(host: String): Boolean {
    if (host == "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return true
    if (host.contains(':')) return true
    if (!IPV4_LITERAL_REGEX.matches(host)) return false
    val octets = host.split('.').mapNotNull { it.toIntOrNull() }
    if (octets.size != 4) return true
    val (a, b) = octets[0] to octets[1]
    return a == 127 ||
        a == 10 ||
        a == 0 ||
        (a == 169 && b == 254) ||
        (a == 192 && b == 168) ||
        (a == 172 && b in 16..31)
}

fun extractFirstPublicUrl(text: String): String? =
    URL_CANDIDATE_REGEX
        .findAll(text)
        .map { it.value.trimEnd('.', ',', ';', ')', ']') }
        .firstNotNullOfOrNull(::normalizePublicBrowserUrl)

fun decodeBase64Payload(raw: String): ByteArray? {
    val cleaned = raw.substringAfter("base64,", raw).trim()
    if (cleaned.isEmpty()) return null
    return runCatching { Base64.getDecoder().decode(cleaned) }.getOrNull()
}
