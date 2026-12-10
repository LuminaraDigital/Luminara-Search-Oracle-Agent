package com.luminarasuite.app.feature.browser

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.luminarasuite.app.core.model.BrowserMeshPairStartResponse
import com.luminarasuite.app.core.model.BrowserMeshRpcMethod
import com.luminarasuite.app.core.model.BrowserMeshStatus
import com.luminarasuite.app.core.model.BrowserRenderedAuditResult
import com.luminarasuite.app.core.model.BrowserStreamEvent
import com.luminarasuite.app.core.model.DEFAULT_MESH_BOTS
import com.luminarasuite.app.core.model.MeshBotScreen
import com.luminarasuite.app.core.model.normalizePublicBrowserUrl
import com.luminarasuite.app.core.network.BrowserMeshException
import com.luminarasuite.app.core.network.BrowserMeshGateway
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

enum class StreamUiState(val label: String) {
    Idle("IDLE"),
    Connecting("CONNECTING"),
    Live("LIVE STREAM"),
    PollingFallback("POLLING"),
}

data class BrowserVmUiState(
    val isLoadingStatus: Boolean = false,
    val status: BrowserMeshStatus? = null,
    val pairing: BrowserMeshPairStartResponse? = null,
    val isPairBusy: Boolean = false,
    val targetUrl: String = "https://luminarasuite.com",
    val activeBotId: String = "oracle",
    val bots: List<MeshBotScreen> = DEFAULT_MESH_BOTS,
    val takeoverActive: Boolean = false,
    val isRpcBusy: Boolean = false,
    val isAuditBusy: Boolean = false,
    val liveFrameBase64: String? = null,
    val streamState: StreamUiState = StreamUiState.Idle,
    val auditResult: BrowserRenderedAuditResult? = null,
    val statusBanner: String? = null,
    val errorMessage: String? = null,
)

@Suppress("TooManyFunctions") // ViewModel exposes one intent per Browser VM control.
class BrowserVmViewModel(
    private val browserMesh: BrowserMeshGateway,
) : ViewModel() {
    private val _uiState = MutableStateFlow(BrowserVmUiState())
    val uiState: StateFlow<BrowserVmUiState> = _uiState.asStateFlow()

    private var streamJob: Job? = null

    init {
        viewModelScope.launch {
            browserMesh.statusFlow.collect { nextStatus ->
                _uiState.update { current ->
                    val resolvedBots = nextStatus?.effectiveBots ?: DEFAULT_MESH_BOTS
                    val keepBot = resolvedBots.any { it.id == current.activeBotId }
                    current.copy(
                        status = nextStatus,
                        bots = resolvedBots,
                        activeBotId = if (keepBot) current.activeBotId else resolvedBots.first().id,
                    )
                }
            }
        }
    }

    fun updateTargetUrl(value: String) {
        _uiState.update { it.copy(targetUrl = value, errorMessage = null) }
    }

    fun selectBot(botId: String) {
        _uiState.update { it.copy(activeBotId = botId, statusBanner = "Focused bot screen: $botId") }
    }

    fun refresh() {
        _uiState.update { it.copy(isLoadingStatus = true, errorMessage = null) }
        viewModelScope.launch {
            browserMesh.refreshStatus()
                .onSuccess { status ->
                    _uiState.update {
                        it.copy(
                            isLoadingStatus = false,
                            status = status,
                            bots = status.effectiveBots,
                            errorMessage = null,
                        )
                    }
                }
                .onFailure { err ->
                    _uiState.update {
                        it.copy(
                            isLoadingStatus = false,
                            errorMessage = friendlyError(err, "Unable to reach Browser Mesh status."),
                        )
                    }
                }
        }
    }

    fun startPairing() {
        _uiState.update { it.copy(isPairBusy = true, errorMessage = null, statusBanner = null) }
        viewModelScope.launch {
            browserMesh.startPairing("Luminara Desktop")
                .onSuccess { pair ->
                    _uiState.update {
                        it.copy(
                            isPairBusy = false,
                            pairing = pair,
                            statusBanner = "Pairing code generated. Run the command on your desktop host.",
                        )
                    }
                }
                .onFailure { err ->
                    _uiState.update {
                        it.copy(
                            isPairBusy = false,
                            errorMessage = friendlyError(err, "Could not generate pairing code."),
                        )
                    }
                }
        }
    }

    fun revokePairing() {
        stopLiveStream()
        _uiState.update { it.copy(isPairBusy = true, errorMessage = null, statusBanner = null) }
        viewModelScope.launch {
            browserMesh.revokePairing()
                .onSuccess {
                    _uiState.update {
                        it.copy(
                            isPairBusy = false,
                            pairing = null,
                            liveFrameBase64 = null,
                            auditResult = null,
                            takeoverActive = false,
                            statusBanner = "Paired node revoked.",
                        )
                    }
                }
                .onFailure { err ->
                    _uiState.update {
                        it.copy(
                            isPairBusy = false,
                            errorMessage = friendlyError(err, "Could not revoke paired node."),
                        )
                    }
                }
        }
    }

    fun refreshBotScreens() {
        _uiState.update { it.copy(isRpcBusy = true, errorMessage = null) }
        viewModelScope.launch {
            browserMesh.invokeRpc(BrowserMeshRpcMethod.BOT_SCREENS)
                .onSuccess { res ->
                    _uiState.update { current ->
                        val nextBots = if (res.bots.isNotEmpty()) res.bots else current.bots
                        current.copy(
                            isRpcBusy = false,
                            bots = nextBots,
                            statusBanner = "Synced ${nextBots.size} bot screens.",
                        )
                    }
                }
                .onFailure { err ->
                    _uiState.update {
                        it.copy(
                            isRpcBusy = false,
                            errorMessage = friendlyError(err, "Could not sync bot screens."),
                        )
                    }
                }
        }
    }

    fun openUrlInVm(overrideUrl: String? = null) {
        val raw = (overrideUrl ?: _uiState.value.targetUrl).trim()
        val normalized = normalizePublicBrowserUrl(raw)
        if (normalized == null) {
            _uiState.update { it.copy(errorMessage = "Enter a public http(s) URL.") }
            return
        }
        val bot = _uiState.value.activeBotId
        _uiState.update { it.copy(targetUrl = normalized, isRpcBusy = true, errorMessage = null, statusBanner = null) }
        viewModelScope.launch {
            val params =
                buildJsonObject {
                    put("url", normalized)
                    put("bot", bot)
                }
            browserMesh.invokeRpc(BrowserMeshRpcMethod.SESSION_OPEN, params)
                .onSuccess { res ->
                    _uiState.update { current ->
                        current.copy(
                            isRpcBusy = false,
                            liveFrameBase64 = res.screenshotBase64 ?: current.liveFrameBase64,
                            statusBanner = "Opened $normalized on $bot.",
                        )
                    }
                }
                .onFailure { err ->
                    _uiState.update {
                        it.copy(
                            isRpcBusy = false,
                            errorMessage = friendlyError(err, "Could not open URL in Browser VM."),
                        )
                    }
                }
        }
    }

    fun toggleTakeover() {
        val nextTakeover = !_uiState.value.takeoverActive
        val method = if (nextTakeover) BrowserMeshRpcMethod.TAKEOVER else BrowserMeshRpcMethod.RESUME_FROM_TAKEOVER
        _uiState.update { it.copy(isRpcBusy = true, errorMessage = null) }
        viewModelScope.launch {
            browserMesh.invokeRpc(method)
                .onSuccess {
                    _uiState.update {
                        it.copy(
                            isRpcBusy = false,
                            takeoverActive = nextTakeover,
                            statusBanner = if (nextTakeover) {
                                "Take the Wheel active. Bot actions paused."
                            } else {
                                "Bot control resumed."
                            },
                        )
                    }
                }
                .onFailure { err ->
                    _uiState.update {
                        it.copy(
                            isRpcBusy = false,
                            errorMessage = friendlyError(err, "Could not toggle Take the Wheel."),
                        )
                    }
                }
        }
    }

    fun runRenderedAudit(overrideUrl: String? = null) {
        val raw = (overrideUrl ?: _uiState.value.targetUrl).trim()
        val normalized = normalizePublicBrowserUrl(raw)
        if (normalized == null) {
            _uiState.update { it.copy(errorMessage = "Enter a public http(s) URL.") }
            return
        }
        _uiState.update {
            it.copy(targetUrl = normalized, isAuditBusy = true, errorMessage = null, statusBanner = null)
        }
        viewModelScope.launch {
            browserMesh.runRenderedAudit(normalized, keepOpen = true)
                .onSuccess { res ->
                    _uiState.update { current ->
                        current.copy(
                            isAuditBusy = false,
                            auditResult = res,
                            liveFrameBase64 = res.screenshotBase64 ?: current.liveFrameBase64,
                            statusBanner = "Rendered check complete.",
                        )
                    }
                }
                .onFailure { err ->
                    _uiState.update {
                        it.copy(
                            isAuditBusy = false,
                            errorMessage = friendlyError(err, "Rendered audit failed."),
                        )
                    }
                }
        }
    }

    fun startLiveStream() {
        if (streamJob?.isActive == true) return
        _uiState.update { it.copy(streamState = StreamUiState.Connecting) }
        streamJob =
            viewModelScope.launch {
                browserMesh.openStream()
                    .catch { err ->
                        _uiState.update {
                            it.copy(
                                streamState = StreamUiState.Idle,
                                errorMessage = friendlyError(err, "Stream disconnected."),
                            )
                        }
                    }
                    .collect { event ->
                        when (event) {
                            BrowserStreamEvent.Connected ->
                                _uiState.update { it.copy(streamState = StreamUiState.Live) }
                            is BrowserStreamEvent.Frame ->
                                _uiState.update {
                                    it.copy(
                                        liveFrameBase64 = event.jpegBase64,
                                        streamState = if (event.viaPolling) {
                                            StreamUiState.PollingFallback
                                        } else {
                                            StreamUiState.Live
                                        },
                                    )
                                }
                            is BrowserStreamEvent.BotEvent ->
                                _uiState.update { current ->
                                    current.copy(
                                        takeoverActive = event.takeover ?: current.takeoverActive,
                                        activeBotId = event.botId ?: current.activeBotId,
                                        statusBanner = event.message ?: current.statusBanner,
                                    )
                                }
                            is BrowserStreamEvent.FallbackPolling ->
                                _uiState.update {
                                    it.copy(
                                        streamState = StreamUiState.PollingFallback,
                                        statusBanner = event.reason,
                                    )
                                }
                            is BrowserStreamEvent.Disconnected ->
                                _uiState.update {
                                    it.copy(
                                        streamState = StreamUiState.Idle,
                                        errorMessage = event.reason ?: it.errorMessage,
                                    )
                                }
                        }
                    }
            }
    }

    fun stopLiveStream() {
        streamJob?.cancel()
        streamJob = null
        _uiState.update { it.copy(streamState = StreamUiState.Idle) }
    }

    override fun onCleared() {
        stopLiveStream()
        super.onCleared()
    }

    private fun friendlyError(
        err: Throwable,
        fallback: String,
    ): String {
        val raw = (err as? BrowserMeshException)?.message ?: err.message
        return raw?.takeIf { it.isNotBlank() }?.replace("\u2014", "-") ?: fallback
    }
}
