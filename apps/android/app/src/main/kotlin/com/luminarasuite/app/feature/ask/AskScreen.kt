package com.luminarasuite.app.feature.ask

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.luminarasuite.app.core.auth.GuestTrial
import com.luminarasuite.app.core.designsystem.AiEvidenceDisclosureBar
import com.luminarasuite.app.core.designsystem.CrewBot
import com.luminarasuite.app.core.designsystem.CrewHeader
import com.luminarasuite.app.core.designsystem.CrewPortrait
import com.luminarasuite.app.core.designsystem.EyebrowKicker
import com.luminarasuite.app.core.designsystem.GhostPillButton
import com.luminarasuite.app.core.designsystem.LuminaraColors
import com.luminarasuite.app.core.designsystem.LuminaraTextStyles
import com.luminarasuite.app.core.designsystem.MeasurementStatusBadge
import com.luminarasuite.app.core.designsystem.PromptBar
import com.luminarasuite.app.core.designsystem.ScreenGutter
import com.luminarasuite.app.core.designsystem.SectionHeader
import com.luminarasuite.app.core.designsystem.WorkbenchCard
import com.luminarasuite.app.core.model.OracleTurn
import com.luminarasuite.app.core.model.QuotaStatus
import com.luminarasuite.app.core.model.askUsageLine
import com.luminarasuite.app.core.model.extractFirstPublicUrl
import com.luminarasuite.app.core.model.normalizePublicBrowserUrl
import com.luminarasuite.app.core.network.BrowserMeshGateway
import com.luminarasuite.app.core.network.LuminaraRepository
import com.luminarasuite.app.core.network.OfflineBrowserMeshGateway
import com.luminarasuite.app.core.network.OracleEvent
import com.luminarasuite.app.feature.browser.PairedBrowserCheckCard
import com.luminarasuite.app.feature.browser.RenderedCheckUiState
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

private val STARTERS =
    listOf(
        "What should I check before publishing a new page?",
        "Where do I show up in AI answers?",
        "What is missing on my site?",
        "How should I structure /llms.txt?",
    )

data class AskUiState(
    val promptInput: String = "",
    val isLoading: Boolean = false,
    val statusLine: String? = null,
    val pendingQuestion: String? = null,
    val partialAnswer: String = "",
    val errorMessage: String? = null,
    val turns: List<OracleTurn> = emptyList(),
    val browserNodeOnline: Boolean = false,
    val renderedCheck: RenderedCheckUiState = RenderedCheckUiState(),
)

class AskViewModel(
    private val repository: LuminaraRepository,
    private val browserMesh: BrowserMeshGateway = OfflineBrowserMeshGateway,
) : ViewModel() {
    private val _uiState = MutableStateFlow(AskUiState())
    private var activeReply: Job? = null
    val uiState: StateFlow<AskUiState> = _uiState.asStateFlow()

    init {
        viewModelScope.launch {
            browserMesh.statusFlow.collect { status ->
                _uiState.update { it.copy(browserNodeOnline = status?.online == true) }
            }
        }
    }

    fun updatePrompt(value: String) {
        _uiState.update { it.copy(promptInput = value, errorMessage = null) }
    }

    fun submitQuestion(overridePrompt: String? = null) {
        if (_uiState.value.isLoading) return
        val question = (overridePrompt ?: _uiState.value.promptInput).trim()
        if (question.isEmpty()) {
            _uiState.update { it.copy(errorMessage = "Enter an SEO, AEO, or GEO question.") }
            return
        }
        val earlier = _uiState.value.turns
        _uiState.update {
            it.copy(
                promptInput = "",
                isLoading = true,
                errorMessage = null,
                pendingQuestion = question,
                partialAnswer = "",
                statusLine = null,
            )
        }
        activeReply = viewModelScope.launch {
            repository.streamOracle(question, earlier)
                .catch { err ->
                    restoreQuestion(err.message ?: "Couldn't finish the reply. Try again.")
                }.collect { event ->
                    when (event) {
                        is OracleEvent.Status -> _uiState.update { it.copy(statusLine = event.text) }
                        is OracleEvent.Partial -> _uiState.update { it.copy(partialAnswer = event.text) }
                        is OracleEvent.Complete ->
                            _uiState.update {
                                it.copy(
                                    isLoading = false,
                                    pendingQuestion = null,
                                    partialAnswer = "",
                                    statusLine = null,
                                    turns = listOf(event.turn) + it.turns,
                                )
                            }
                    }
                }
        }
    }

    fun stopReply() {
        if (!_uiState.value.isLoading) return
        activeReply?.cancel()
        restoreQuestion(null)
    }

    private fun restoreQuestion(error: String?) {
        _uiState.update {
            it.copy(
                promptInput = it.promptInput.ifBlank { it.pendingQuestion.orEmpty() },
                isLoading = false,
                pendingQuestion = null,
                partialAnswer = "",
                statusLine = null,
                errorMessage = error,
            )
        }
    }

    fun reportTurn(turnId: String) {
        viewModelScope.launch {
            repository.reportOracleTurn(turnId)
            _uiState.update { current ->
                current.copy(
                    turns =
                    current.turns.map { turn ->
                        if (turn.id == turnId) turn.copy(isReported = true) else turn
                    },
                )
            }
        }
    }

    fun detectedTargetUrl(): String? {
        val current = _uiState.value
        return extractFirstPublicUrl(current.promptInput)
            ?: current.turns.firstOrNull()?.let { turn ->
                extractFirstPublicUrl(turn.question)
                    ?: turn.sources.firstNotNullOfOrNull { normalizePublicBrowserUrl(it.url) }
            }
    }

    fun runLiveRenderedCheck(overrideUrl: String? = null) {
        val candidate = overrideUrl?.let(::normalizePublicBrowserUrl) ?: detectedTargetUrl()
        if (candidate == null) {
            _uiState.update {
                it.copy(
                    renderedCheck =
                    RenderedCheckUiState(
                        errorMessage = "Include a public domain or URL in your question first.",
                    ),
                )
            }
            return
        }
        val online = browserMesh.statusFlow.value?.online == true
        if (!online) {
            _uiState.update {
                it.copy(
                    renderedCheck =
                    RenderedCheckUiState(
                        targetUrl = candidate,
                        fallbackNote = "Paired browser is offline. Ask uses hosted Worker search instead.",
                    ),
                )
            }
            return
        }
        _uiState.update {
            it.copy(renderedCheck = RenderedCheckUiState(isRunning = true, targetUrl = candidate))
        }
        viewModelScope.launch {
            browserMesh.runRenderedAudit(candidate)
                .onSuccess { res ->
                    _uiState.update {
                        it.copy(renderedCheck = RenderedCheckUiState(targetUrl = candidate, result = res))
                    }
                }
                .onFailure { err ->
                    _uiState.update {
                        it.copy(
                            renderedCheck =
                            RenderedCheckUiState(
                                targetUrl = candidate,
                                fallbackNote =
                                "${err.message ?: "Paired browser unavailable."} Hosted search remains active.",
                            ),
                        )
                    }
                }
        }
    }
}

@Composable
fun AskScreen(
    viewModel: AskViewModel,
    seedPrompt: String? = null,
    quota: QuotaStatus? = null,
    signedIn: Boolean = false,
    onSeedConsumed: () -> Unit = {},
    onSignIn: () -> Unit = {},
    onOpenBrowserVm: (String?) -> Unit = {},
) {
    val state by viewModel.uiState.collectAsState()
    val scrollState = rememberScrollState()
    val focus = LocalFocusManager.current

    LaunchedEffect(seedPrompt) {
        if (!seedPrompt.isNullOrBlank()) {
            viewModel.updatePrompt(seedPrompt)
            onSeedConsumed()
        }
    }
    LaunchedEffect(state.turns.size, state.pendingQuestion) {
        if (state.turns.isNotEmpty() || state.pendingQuestion != null) {
            scrollState.animateScrollTo(scrollState.maxValue)
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        Column(
            modifier =
            Modifier
                .weight(1f)
                .verticalScroll(scrollState)
                .padding(horizontal = ScreenGutter, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            askUsageLine(quota)?.let { line ->
                Text(text = line, style = LuminaraTextStyles.Body, modifier = Modifier.testTag("ask_usage_line"))
            }
            if (state.turns.isEmpty() && state.pendingQuestion == null) {
                AskIntro(enabled = !state.isLoading, onStarter = viewModel::updatePrompt)
            }
            if (!signedIn) {
                TextButton(onClick = onSignIn, modifier = Modifier.testTag("ask_sign_in_button")) {
                    Text("Sign in for 10 questions a day", color = LuminaraColors.GoldLight)
                }
            }
            state.turns.reversed().forEach { turn ->
                UserBubble(turn.question)
                TurnPlate(turn = turn, onReport = { viewModel.reportTurn(turn.id) })
            }
            state.pendingQuestion?.let { question ->
                UserBubble(question)
                LiveReply(status = state.statusLine, partial = state.partialAnswer)
            }
            state.errorMessage?.let { errorMsg ->
                WorkbenchCard(railColor = LuminaraColors.ErrorRed) {
                    Text(text = errorMsg, style = LuminaraTextStyles.Body, color = LuminaraColors.ErrorRed)
                    if (GuestTrial.isHostedSignInGate(errorMsg)) {
                        GhostPillButton(
                            text = "Sign in",
                            onClick = onSignIn,
                            modifier = Modifier.fillMaxWidth(),
                            testTag = "ask_error_sign_in_button",
                        )
                    }
                }
            }
            val detectedUrl = viewModel.detectedTargetUrl()
            if (state.browserNodeOnline && detectedUrl != null) {
                GhostPillButton(
                    text = if (state.renderedCheck.isRunning) {
                        "Rendering in Paired Browser..."
                    } else {
                        "Run Live Rendered Check via Paired Browser"
                    },
                    onClick = { viewModel.runLiveRenderedCheck(detectedUrl) },
                    enabled = !state.renderedCheck.isRunning && !state.isLoading,
                    modifier = Modifier.fillMaxWidth(),
                    testTag = "ask_rendered_check_button",
                )
            }
            PairedBrowserCheckCard(
                state = state.renderedCheck,
                onOpenBrowserVm = { url -> onOpenBrowserVm(url) },
                onFollowUp = { res ->
                    val label = res.title?.takeIf { it.isNotBlank() } ?: res.url ?: detectedUrl.orEmpty()
                    val receipt = res.receiptId?.let { " (receipt $it)" }.orEmpty()
                    viewModel.updatePrompt(
                        "Based on the rendered snapshot of $label$receipt " +
                            "(${res.resolvedElementCount} elements), what should I fix first?",
                    )
                },
                followUpLabel = "Ask about snapshot",
            )
            AiEvidenceDisclosureBar(
                note = "AI output can be wrong. Report AI output flags a reply for review.",
            )
            Spacer(modifier = Modifier.height(4.dp))
        }
        if (state.isLoading) {
            TextButton(
                onClick = viewModel::stopReply,
                modifier = Modifier.align(Alignment.CenterHorizontally).testTag("ask_stop_button"),
            ) {
                Text("Stop reply")
            }
        }
        PromptBar(
            value = state.promptInput,
            onValueChange = viewModel::updatePrompt,
            placeholder = "Ask about your visibility",
            onSend = {
                focus.clearFocus()
                viewModel.submitQuestion()
            },
            busy = state.isLoading,
            modifier = Modifier.padding(horizontal = ScreenGutter, vertical = 8.dp),
            inputTag = "ask_prompt_input",
            sendTag = "ask_submit_button",
        )
    }
}

@Composable
private fun AskIntro(
    enabled: Boolean,
    onStarter: (String) -> Unit,
) {
    Column(
        modifier = Modifier.fillMaxWidth(),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        CrewHeader(
            CrewBot.Oracle,
            "AI advisor",
            "Ask ",
            "Luminara",
            "Get a verdict, one next step and sources when available.",
        )
        SectionHeader(title = "Start a question")
        STARTERS.forEach { starter ->
            GhostPillButton(
                text = starter,
                onClick = { onStarter(starter) },
                enabled = enabled,
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}

@Composable
private fun UserBubble(text: String) {
    Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
        Text(
            text = text,
            style = LuminaraTextStyles.Body.copy(color = LuminaraColors.Ink),
            modifier =
            Modifier
                .background(LuminaraColors.Paper3, RoundedCornerShape(20.dp, 20.dp, 4.dp, 20.dp))
                .padding(horizontal = 16.dp, vertical = 10.dp),
        )
    }
}

@Composable
private fun LiveReply(
    status: String?,
    partial: String,
) {
    Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.Top) {
        CrewPortrait(CrewBot.Oracle, 48.dp)
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            status?.let { EyebrowKicker(it) }
            if (partial.isNotBlank()) {
                Text(text = partial, style = LuminaraTextStyles.SectionTitle)
            }
        }
    }
}

@Composable
private fun TurnPlate(
    turn: OracleTurn,
    onReport: () -> Unit,
) {
    WorkbenchCard {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            EyebrowKicker("Oracle verdict")
            MeasurementStatusBadge(turn.measurementStatus)
        }
        Text(text = turn.verdict, style = LuminaraTextStyles.HeadlineSerif.copy(fontSize = 19.sp, lineHeight = 26.sp))
        EyebrowKicker("Your next move")
        Text(text = turn.nextAction, style = LuminaraTextStyles.Body.copy(color = LuminaraColors.GoldLight))
        if (turn.sources.isEmpty()) {
            Text(
                text = "No live sources. Search evidence is not measured.",
                style = LuminaraTextStyles.Body.copy(fontSize = 12.sp, color = LuminaraColors.Ink3),
            )
        } else {
            EyebrowKicker("Sources ${turn.sources.size}")
            turn.sources.forEachIndexed { index, src ->
                Text(
                    text = "[${index + 1}] ${src.title}",
                    style = LuminaraTextStyles.Body.copy(fontSize = 12.sp),
                    maxLines = 1,
                )
            }
        }
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = turn.modelLabel,
                style = LuminaraTextStyles.Body.copy(fontSize = 11.sp, color = LuminaraColors.Ink3),
            )
            TextButton(onClick = onReport, enabled = !turn.isReported) {
                Text(
                    text = if (turn.isReported) "Reported" else "Report AI output",
                    color = LuminaraColors.Ink2,
                    fontSize = 12.sp,
                )
            }
        }
    }
}
