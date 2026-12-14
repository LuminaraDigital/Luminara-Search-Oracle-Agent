package com.luminarasuite.app.feature.browser

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.DesktopWindows
import androidx.compose.material.icons.outlined.OpenInBrowser
import androidx.compose.material.icons.outlined.PersonAdd
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Sync
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.luminarasuite.app.core.designsystem.AccentHeadline
import com.luminarasuite.app.core.designsystem.AiEvidenceDisclosureBar
import com.luminarasuite.app.core.designsystem.ChipStrip
import com.luminarasuite.app.core.designsystem.EmptyStateCard
import com.luminarasuite.app.core.designsystem.EyebrowKicker
import com.luminarasuite.app.core.designsystem.FoundryButton
import com.luminarasuite.app.core.designsystem.FoundryFieldColors
import com.luminarasuite.app.core.designsystem.GhostPillButton
import com.luminarasuite.app.core.designsystem.LiveEyebrow
import com.luminarasuite.app.core.designsystem.LiveTrack
import com.luminarasuite.app.core.designsystem.LuminaraColors
import com.luminarasuite.app.core.designsystem.LuminaraOrb
import com.luminarasuite.app.core.designsystem.LuminaraTextStyles
import com.luminarasuite.app.core.designsystem.MeasurementStatusBadge
import com.luminarasuite.app.core.designsystem.PillChip
import com.luminarasuite.app.core.designsystem.ScreenGutter
import com.luminarasuite.app.core.designsystem.SectionHeader
import com.luminarasuite.app.core.designsystem.WorkbenchCard
import com.luminarasuite.app.core.model.BrowserMeshPairStartResponse
import com.luminarasuite.app.core.model.BrowserMeshStatus

@Composable
fun BrowserVmScreen(
    viewModel: BrowserVmViewModel,
    signedIn: Boolean,
    seedUrl: String? = null,
    onSeedConsumed: () -> Unit = {},
    onSignIn: () -> Unit = {},
    onAuditUrl: (String) -> Unit = {},
    onAskAbout: (String) -> Unit = {},
) {
    val state by viewModel.uiState.collectAsState()
    val context = LocalContext.current

    LaunchedEffect(signedIn) {
        if (signedIn) viewModel.refresh()
    }
    LaunchedEffect(seedUrl) {
        if (!seedUrl.isNullOrBlank()) {
            viewModel.updateTargetUrl(seedUrl)
            onSeedConsumed()
        }
    }
    DisposableEffect(signedIn, state.status?.paired, state.status?.online) {
        if (signedIn && state.status?.paired == true && state.status?.online == true) {
            viewModel.startLiveStream()
        } else {
            viewModel.stopLiveStream()
        }
        onDispose { viewModel.stopLiveStream() }
    }

    Column(
        modifier =
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = ScreenGutter, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        LiveEyebrow("Cloudflare Browser Mesh")
        AccentHeadline(lead = "Watchable ", accent = "Browser VM")
        Text(
            text = "Pair your Luminara Browser node over Cloudflare Durable Objects with zero AWS or Azure setup.",
            style = LuminaraTextStyles.Body,
        )

        if (!signedIn) {
            EmptyStateCard(
                title = "Sign in for Browser VM",
                body = "Pairing codes, live Chromium streams, and signed rendered checks require your account.",
                icon = Icons.Outlined.PersonAdd,
                action = "Sign in",
                onAction = onSignIn,
            )
            AiEvidenceDisclosureBar()
            Spacer(modifier = Modifier.height(8.dp))
            return
        }

        if (state.isLoadingStatus && state.status == null) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                LuminaraOrb(size = 88.dp, thinking = true)
                Text(text = "Checking paired browser node...", style = LuminaraTextStyles.Body)
                LiveTrack()
            }
        }

        state.errorMessage?.let { err ->
            WorkbenchCard(railColor = LuminaraColors.ErrorRed) {
                EyebrowKicker("Browser Mesh notice")
                Text(text = err, style = LuminaraTextStyles.Body.copy(color = LuminaraColors.ErrorRed))
                GhostPillButton(text = "Retry status", onClick = viewModel::refresh, icon = Icons.Outlined.Refresh)
            }
        }

        state.statusBanner?.let { banner ->
            WorkbenchCard(railColor = LuminaraColors.PassGreen) {
                Text(text = banner, style = LuminaraTextStyles.Body.copy(color = LuminaraColors.PassGreen))
            }
        }

        NodeConnectionCard(
            state = state,
            onRefresh = viewModel::refresh,
            onStartPair = viewModel::startPairing,
            onRevoke = viewModel::revokePairing,
            onCopyText = { label, text -> copyToClipboard(context, label, text) },
        )

        LiveVmViewportCard(
            state = state,
            onSelectBot = viewModel::selectBot,
            onSyncBots = viewModel::refreshBotScreens,
            onTargetUrlChange = viewModel::updateTargetUrl,
            onOpenUrl = { viewModel.openUrlInVm() },
            onRunAudit = { viewModel.runRenderedAudit() },
            onToggleTakeover = viewModel::toggleTakeover,
        )

        PairedBrowserCheckCard(
            state =
            RenderedCheckUiState(
                isRunning = state.isAuditBusy,
                targetUrl = state.targetUrl,
                result = state.auditResult,
            ),
            onFollowUp = { res ->
                val url = res.url?.takeIf { it.isNotBlank() } ?: state.targetUrl
                onAuditUrl(url)
            },
            followUpLabel = "Run Instant Audit",
        )

        state.auditResult?.let { res ->
            if (res.ok) {
                GhostPillButton(
                    text = "Ask Oracle about this page",
                    onClick = {
                        val title = res.title?.takeIf { it.isNotBlank() } ?: res.url ?: state.targetUrl
                        val receipt = res.receiptId?.let { " (receipt $it)" }.orEmpty()
                        onAskAbout("Review the rendered check for $title$receipt and tell me the top SEO/AEO fix.")
                    },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }

        AiEvidenceDisclosureBar(
            note = "Screenshots and element counts come directly from your paired Chromium node. " +
                "Offline nodes never fabricate checks.",
        )
        Spacer(modifier = Modifier.height(8.dp))
    }
}

@Composable
private fun NodeConnectionCard(
    state: BrowserVmUiState,
    onRefresh: () -> Unit,
    onStartPair: () -> Unit,
    onRevoke: () -> Unit,
    onCopyText: (String, String) -> Unit,
) {
    val status = state.status
    val statusLabel = statusBadgeLabel(status)
    WorkbenchCard(emphasized = status?.online == true, railColor = statusRailColor(status)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            EyebrowKicker("1. Node connection")
            MeasurementStatusBadge(statusLabel)
        }
        if (status == null && !state.isLoadingStatus) {
            Text(
                text = "No node status loaded yet. Refresh to check your paired desktop.",
                style = LuminaraTextStyles.Body,
            )
        } else if (status != null) {
            NodeMetadataRows(status = status)
        }
        FoundryButton(
            text = if (state.pairing?.code != null) "Generate New Code" else "Generate 6-Digit Pairing Code",
            onClick = onStartPair,
            enabled = !state.isPairBusy,
            testTag = "browser_generate_code_button",
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            GhostPillButton(
                text = if (state.isLoadingStatus) "Checking" else "Refresh",
                onClick = onRefresh,
                enabled = !state.isLoadingStatus,
                icon = Icons.Outlined.Refresh,
                modifier = Modifier.weight(1f),
            )
            if (status?.paired == true) {
                GhostPillButton(
                    text = "Revoke Node",
                    onClick = onRevoke,
                    enabled = !state.isPairBusy,
                    modifier = Modifier.weight(1f),
                    testTag = "browser_revoke_button",
                )
            }
        }
        state.pairing?.takeIf { !it.code.isNullOrBlank() }?.let { pair ->
            PairingCodeBox(pair = pair, onCopyText = onCopyText)
        }
    }
}

@Composable
private fun NodeMetadataRows(status: BrowserMeshStatus) {
    status.nodeName?.takeIf { it.isNotBlank() }?.let { name ->
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(text = "Node", style = LuminaraTextStyles.Body)
            Text(text = name, style = LuminaraTextStyles.SectionTitle)
        }
    }
    status.nodeId?.takeIf { it.isNotBlank() }?.let { id ->
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(text = "Node ID", style = LuminaraTextStyles.Body)
            Text(text = id, style = LuminaraTextStyles.EyebrowMono.copy(color = LuminaraColors.GoldLight))
        }
    }
    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        Text(text = "Bot screens", style = LuminaraTextStyles.Body)
        Text(text = "${status.botCount}", style = LuminaraTextStyles.MetricTabular)
    }
    if (status.capabilities.isNotEmpty()) {
        Text(
            text = "Capabilities: ${status.capabilities.joinToString(", ")}",
            style = LuminaraTextStyles.Body.copy(fontSize = 12.sp),
        )
    }
}

@Composable
private fun PairingCodeBox(
    pair: BrowserMeshPairStartResponse,
    onCopyText: (String, String) -> Unit,
) {
    val code = pair.code.orEmpty()
    val pairCmd = pair.resolvedPairCommand()
    val connectCmd = pair.resolvedConnectCommand()
    WorkbenchCard(emphasized = true) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            EyebrowKicker("6-digit pairing code")
            Text(
                text = code,
                style = LuminaraTextStyles.DisplaySerif.copy(fontSize = 24.sp, color = LuminaraColors.GoldLight),
                modifier = Modifier.testTag("browser_pairing_code"),
            )
        }
        Text(
            text = pairCmd,
            style = LuminaraTextStyles.EyebrowMono.copy(letterSpacing = 0.2.sp, color = LuminaraColors.Ink),
        )
        Text(
            text = connectCmd,
            style = LuminaraTextStyles.EyebrowMono.copy(letterSpacing = 0.2.sp, color = LuminaraColors.Ink),
        )
        pair.expiresAt?.takeIf { it > 0L }?.let { exp ->
            val timeLabel =
                java.time.Instant.ofEpochMilli(exp)
                    .atZone(java.time.ZoneId.systemDefault())
                    .toLocalTime()
                    .withNano(0)
            Text(
                text = "Expires at $timeLabel",
                style = LuminaraTextStyles.Body.copy(fontSize = 12.sp),
            )
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            GhostPillButton(
                text = "Copy code",
                onClick = { onCopyText("Pairing code", code) },
                icon = Icons.Outlined.ContentCopy,
                modifier = Modifier.weight(1f),
                testTag = "browser_copy_code_button",
            )
            GhostPillButton(
                text = "Copy CLI",
                onClick = { onCopyText("Browser mesh CLI", "$pairCmd\n$connectCmd") },
                icon = Icons.Outlined.ContentCopy,
                modifier = Modifier.weight(1f),
                testTag = "browser_copy_cli_button",
            )
        }
    }
}

@Composable
private fun LiveVmViewportCard(
    state: BrowserVmUiState,
    onSelectBot: (String) -> Unit,
    onSyncBots: () -> Unit,
    onTargetUrlChange: (String) -> Unit,
    onOpenUrl: () -> Unit,
    onRunAudit: () -> Unit,
    onToggleTakeover: () -> Unit,
) {
    val paired = state.status?.paired == true
    val online = state.status?.online == true
    WorkbenchCard {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            SectionHeader(title = "2. Live VM viewport", modifier = Modifier.weight(1f))
            TextButton(onClick = onSyncBots, enabled = paired && !state.isRpcBusy) {
                Icon(Icons.Outlined.Sync, contentDescription = null, tint = LuminaraColors.GoldLight)
                Text(text = " Screens", style = LuminaraTextStyles.EyebrowMono)
            }
        }
        ChipStrip {
            state.bots.forEach { bot ->
                PillChip(
                    text = bot.displayName(),
                    selected = bot.id == state.activeBotId,
                    onClick = { onSelectBot(bot.id) },
                )
            }
        }
        OutlinedTextField(
            value = state.targetUrl,
            onValueChange = onTargetUrlChange,
            label = { Text("Target public URL") },
            singleLine = true,
            shape = RoundedCornerShape(16.dp),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go),
            keyboardActions = KeyboardActions(onGo = { if (paired && !state.isAuditBusy) onRunAudit() }),
            colors = FoundryFieldColors(),
            modifier = Modifier.fillMaxWidth().testTag("browser_url_input"),
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            GhostPillButton(
                text = "Open in VM",
                onClick = onOpenUrl,
                enabled = paired && !state.isRpcBusy,
                icon = Icons.Outlined.OpenInBrowser,
                modifier = Modifier.weight(1f),
                testTag = "browser_open_url_button",
            )
            GhostPillButton(
                text = if (state.takeoverActive) "Resume Bots" else "Take the Wheel",
                onClick = onToggleTakeover,
                enabled = paired && !state.isRpcBusy,
                icon = Icons.Outlined.DesktopWindows,
                modifier = Modifier.weight(1f),
                testTag = "browser_takeover_button",
            )
        }
        FoundryButton(
            text = if (state.isAuditBusy) "Running Rendered Audit..." else "Run Rendered Audit",
            onClick = onRunAudit,
            enabled = paired && !state.isAuditBusy,
            testTag = "browser_run_audit_button",
        )
        Base64JpegViewport(
            base64Jpeg = state.liveFrameBase64,
            emptyTitle = if (online) "Connected to VM" else "Viewport not streaming",
            emptyBody = if (online) {
                "Open a URL or run Rendered Audit to display live Chromium frames."
            } else {
                "Pair and connect your desktop node to stream live frames."
            },
            statusPill = if (state.takeoverActive) "TAKEOVER" else state.streamState.label,
            testTag = "browser_live_viewport",
        )
    }
}

private fun statusBadgeLabel(status: BrowserMeshStatus?): String =
    when {
        status == null -> "not_measured"
        status.online -> "online"
        status.paired -> "offline"
        else -> "not_paired"
    }

private fun statusRailColor(status: BrowserMeshStatus?) =
    when {
        status?.online == true -> LuminaraColors.PassGreen
        status?.paired == true -> LuminaraColors.WarnAmber
        else -> LuminaraColors.RuleBorder
    }

private fun copyToClipboard(
    context: Context,
    label: String,
    text: String,
) {
    context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText(label, text))
}
