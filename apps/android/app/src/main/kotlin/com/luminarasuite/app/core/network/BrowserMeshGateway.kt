package com.luminarasuite.app.core.network

import com.luminarasuite.app.BuildConfig
import com.luminarasuite.app.core.model.BrowserMeshPairStartRequest
import com.luminarasuite.app.core.model.BrowserMeshPairStartResponse
import com.luminarasuite.app.core.model.BrowserMeshRevokeResponse
import com.luminarasuite.app.core.model.BrowserMeshRpcMethod
import com.luminarasuite.app.core.model.BrowserMeshRpcRequest
import com.luminarasuite.app.core.model.BrowserMeshRpcResult
import com.luminarasuite.app.core.model.BrowserMeshStatus
import com.luminarasuite.app.core.model.BrowserRenderedAuditRequest
import com.luminarasuite.app.core.model.BrowserRenderedAuditResult
import com.luminarasuite.app.core.model.BrowserStreamEvent
import com.luminarasuite.app.core.model.WorkerErrorPayload
import com.luminarasuite.app.core.model.normalizePublicBrowserUrl
import com.luminarasuite.app.core.model.parseBrowserMeshRpcResult
import com.luminarasuite.app.core.model.parseBrowserStreamMessage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import retrofit2.HttpException
import java.net.URI
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

class BrowserMeshException(
    val code: String?,
    val httpStatus: Int?,
    message: String,
) : IllegalStateException(message)

fun browserStreamUrl(apiBaseUrl: String): String {
    val clean = apiBaseUrl.trim().trimEnd('/')
    val uri = requireNotNull(runCatching { URI(clean) }.getOrNull()) { "Invalid API base URL." }
    val scheme = uri.scheme?.lowercase(Locale.ROOT)
    val host = requireNotNull(uri.host?.lowercase(Locale.ROOT)) { "Missing API host." }
    require(scheme == "https" || (scheme == "http" && host == "10.0.2.2")) {
        "Cleartext WebSocket is disabled outside emulator debug."
    }
    val wsScheme = if (scheme == "https") "wss" else "ws"
    val portPart = if (uri.port != -1) ":${uri.port}" else ""
    return "$wsScheme://$host$portPart/api/browser/stream"
}

interface BrowserMeshGateway {
    val statusFlow: StateFlow<BrowserMeshStatus?>

    suspend fun refreshStatus(): Result<BrowserMeshStatus>

    suspend fun startPairing(label: String = "Luminara Desktop"): Result<BrowserMeshPairStartResponse>

    suspend fun revokePairing(): Result<BrowserMeshRevokeResponse>

    suspend fun invokeRpc(
        method: String,
        params: JsonObject = JsonObject(emptyMap()),
    ): Result<BrowserMeshRpcResult>

    suspend fun runRenderedAudit(
        url: String,
        keepOpen: Boolean = false,
    ): Result<BrowserRenderedAuditResult>

    fun openStream(): Flow<BrowserStreamEvent> = emptyFlow()

    fun clearLocalState() {}
}

object OfflineBrowserMeshGateway : BrowserMeshGateway {
    private val empty = MutableStateFlow<BrowserMeshStatus?>(null)
    override val statusFlow: StateFlow<BrowserMeshStatus?> = empty.asStateFlow()

    override suspend fun refreshStatus(): Result<BrowserMeshStatus> =
        Result.failure(BrowserMeshException("MESH_UNAVAILABLE", null, "Browser Mesh is unavailable offline."))

    override suspend fun startPairing(label: String): Result<BrowserMeshPairStartResponse> =
        Result.failure(BrowserMeshException("MESH_UNAVAILABLE", null, "Sign in to pair a Browser VM node."))

    override suspend fun revokePairing(): Result<BrowserMeshRevokeResponse> =
        Result.success(BrowserMeshRevokeResponse(ok = true, revoked = false))

    override suspend fun invokeRpc(
        method: String,
        params: JsonObject,
    ): Result<BrowserMeshRpcResult> =
        Result.failure(BrowserMeshException("BROWSER_NOT_PAIRED", 404, "No Luminara Browser VM node is paired."))

    override suspend fun runRenderedAudit(
        url: String,
        keepOpen: Boolean,
    ): Result<BrowserRenderedAuditResult> =
        Result.failure(BrowserMeshException("BROWSER_NOT_PAIRED", 404, "No Luminara Browser VM node is paired."))
}

class DefaultBrowserMeshGateway(
    private val api: LuminaraApi,
    private val wsClient: OkHttpClient? = null,
    private val apiBaseUrl: String = BuildConfig.API_BASE_URL,
    private val pollIntervalMs: Long = 4_000L,
    private val webSocketConnector: ((Request, WebSocketListener) -> WebSocket)? = null,
) : BrowserMeshGateway {
    companion object {
        private const val HTTP_UNAUTHORIZED = 401
        private const val HTTP_NOT_FOUND = 404
        private const val HTTP_UNAVAILABLE = 503
        private const val WS_NORMAL_CLOSURE = 1000
    }

    private val _statusFlow = MutableStateFlow<BrowserMeshStatus?>(null)
    override val statusFlow: StateFlow<BrowserMeshStatus?> = _statusFlow.asStateFlow()

    override suspend fun refreshStatus(): Result<BrowserMeshStatus> =
        safely {
            val status = api.getBrowserMeshStatus()
            _statusFlow.value = status
            status
        }

    override suspend fun startPairing(label: String): Result<BrowserMeshPairStartResponse> =
        safely {
            val cleanLabel = label.trim().ifBlank { "Luminara Desktop" }.take(80)
            val res = api.startBrowserMeshPairing(BrowserMeshPairStartRequest(label = cleanLabel))
            check(res.ok && !res.code.isNullOrBlank()) {
                res.error ?: "Could not generate pairing code."
            }
            runCatching { refreshStatus() }.onFailure { if (it is CancellationException) throw it }
            res
        }

    override suspend fun revokePairing(): Result<BrowserMeshRevokeResponse> =
        safely {
            val res = api.revokeBrowserMeshPairing()
            val current = _statusFlow.value
            _statusFlow.value =
                current?.copy(paired = false, online = false, revoked = true, nodeId = null, bots = emptyList())
            runCatching { refreshStatus() }.onFailure { if (it is CancellationException) throw it }
            res
        }

    override suspend fun invokeRpc(
        method: String,
        params: JsonObject,
    ): Result<BrowserMeshRpcResult> =
        safely {
            val normalized = BrowserMeshRpcMethod.normalize(method)
            val raw = api.invokeBrowserMeshRpc(BrowserMeshRpcRequest(method = normalized, params = params))
            val parsed = parseBrowserMeshRpcResult(raw)
            if (normalized == BrowserMeshRpcMethod.BOT_SCREENS && parsed.bots.isNotEmpty()) {
                _statusFlow.value = _statusFlow.value?.copy(bots = parsed.bots)
            }
            if (!parsed.ok) {
                throw BrowserMeshException(null, null, parsed.error ?: "Browser RPC failed.")
            }
            parsed
        }

    override suspend fun runRenderedAudit(
        url: String,
        keepOpen: Boolean,
    ): Result<BrowserRenderedAuditResult> =
        safely {
            val normalizedUrl =
                normalizePublicBrowserUrl(url)
                    ?: throw BrowserMeshException("UNSAFE_URL", 400, "Enter a public http(s) URL.")
            val res = api.runBrowserRenderedAudit(BrowserRenderedAuditRequest(url = normalizedUrl, keepOpen = keepOpen))
            if (!res.ok && !res.error.isNullOrBlank()) {
                throw BrowserMeshException(null, null, res.error)
            }
            res
        }

    override fun openStream(): Flow<BrowserStreamEvent> =
        callbackFlow {
            val connector =
                webSocketConnector
                    ?: wsClient?.let { client ->
                        { req: Request, listener: WebSocketListener -> client.newWebSocket(req, listener) }
                    }
            if (connector == null) {
                trySend(BrowserStreamEvent.FallbackPolling("WebSocket client unavailable; polling screenshots."))
                val poller = launch { runScreenshotPollingLoop { trySend(it) } }
                awaitClose { poller.cancel() }
                return@callbackFlow
            }

            val pollerJob = AtomicReference<kotlinx.coroutines.Job?>(null)
            val closedByCaller = AtomicBoolean(false)
            fun startPollingFallback(reason: String) {
                if (closedByCaller.get()) return
                val existing = pollerJob.get()
                if (existing?.isActive == true) return
                trySend(BrowserStreamEvent.FallbackPolling(reason))
                val next = launch { runScreenshotPollingLoop { trySend(it) } }
                if (!pollerJob.compareAndSet(existing, next)) {
                    next.cancel()
                }
            }

            val req = Request.Builder().url(browserStreamUrl(apiBaseUrl)).build()
            val ws =
                connector(
                    req,
                    object : WebSocketListener() {
                        override fun onOpen(
                            webSocket: WebSocket,
                            response: Response,
                        ) {
                            trySend(BrowserStreamEvent.Connected)
                        }

                        override fun onMessage(
                            webSocket: WebSocket,
                            text: String,
                        ) {
                            parseBrowserStreamMessage(text)?.let { trySend(it) }
                        }

                        override fun onFailure(
                            webSocket: WebSocket,
                            t: Throwable,
                            response: Response?,
                        ) {
                            if (response?.code == HTTP_UNAUTHORIZED) {
                                _statusFlow.value = null
                                trySend(BrowserStreamEvent.Disconnected("Sign in to stream the paired Browser VM."))
                                close()
                                return
                            }
                            startPollingFallback(t.message ?: "Stream interrupted; polling viewport.")
                        }

                        override fun onClosed(
                            webSocket: WebSocket,
                            code: Int,
                            reason: String,
                        ) {
                            if (!closedByCaller.get()) {
                                startPollingFallback("Stream closed ($code); polling viewport.")
                            }
                        }
                    },
                )

            awaitClose {
                closedByCaller.set(true)
                pollerJob.getAndSet(null)?.cancel()
                ws.close(WS_NORMAL_CLOSURE, "Viewer closed")
            }
        }

    override fun clearLocalState() {
        _statusFlow.value = null
    }

    private suspend fun kotlinx.coroutines.CoroutineScope.runScreenshotPollingLoop(
        emit: (BrowserStreamEvent) -> Unit,
    ) {
        while (isActive) {
            val res = invokeRpc(BrowserMeshRpcMethod.SCREENSHOT).getOrNull()
            val frame = res?.screenshotBase64
            if (!frame.isNullOrBlank()) {
                emit(BrowserStreamEvent.Frame(jpegBase64 = frame, viaPolling = true))
            }
            delay(pollIntervalMs)
        }
    }

    private inline fun <T> safely(block: () -> T): Result<T> =
        runCatching(block)
            .onFailure { if (it is CancellationException) throw it }
            .recoverCatching { throw mapError(it) }

    private fun mapError(err: Throwable): Throwable {
        if (err is BrowserMeshException) return err
        if (err !is HttpException) return err
        val code = err.code()
        val raw = runCatching { err.response()?.errorBody()?.string() }.getOrNull().orEmpty()
        val parsed = runCatching { LuminaraWireJson.decodeFromString<WorkerErrorPayload>(raw) }.getOrNull()
        val errCode = parsed?.code?.takeIf { it.isNotBlank() }
        if (code == HTTP_UNAUTHORIZED || errCode == "AUTH_REQUIRED") {
            _statusFlow.value = null
        } else if (code == HTTP_NOT_FOUND && errCode == "BROWSER_NOT_PAIRED") {
            _statusFlow.value = _statusFlow.value?.copy(paired = false, online = false)
        } else if (code == HTTP_UNAVAILABLE) {
            _statusFlow.value = _statusFlow.value?.copy(online = false)
        }
        val msg =
            parsed?.error?.takeIf { it.isNotBlank() }
                ?: when (code) {
                    HTTP_UNAUTHORIZED -> "Sign in with Firebase to access Browser VM."
                    HTTP_NOT_FOUND -> "No Luminara Browser VM node is paired to this account yet."
                    else -> "Browser Mesh request failed (HTTP $code)."
                }
        return BrowserMeshException(errCode, code, msg)
    }
}
