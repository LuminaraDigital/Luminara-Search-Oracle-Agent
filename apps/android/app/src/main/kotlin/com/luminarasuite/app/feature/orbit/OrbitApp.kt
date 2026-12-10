package com.luminarasuite.app.feature.orbit

import android.content.Context
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Groups
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.Inbox
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.viewmodel.compose.viewModel
import com.luminarasuite.app.core.designsystem.OrbitColors
import com.luminarasuite.app.core.designsystem.OrbitRadii
import com.luminarasuite.app.core.model.QuotaStatus
import com.luminarasuite.app.core.network.OrbitRepository
import com.luminarasuite.app.core.orbit.ApprovalNotifications
import com.luminarasuite.app.feature.ask.AskScreen
import com.luminarasuite.app.feature.ask.AskViewModel
import com.luminarasuite.app.feature.audit.AuditScreen
import com.luminarasuite.app.feature.audit.AuditViewModel

enum class OrbitPlace(
    val label: String,
    val icon: ImageVector,
    val tag: String,
) {
    HOME("Home", Icons.Outlined.Home, "orbit_tab_home"),
    TEAMMATES("Teammates", Icons.Outlined.Groups, "orbit_tab_teammates"),
    INBOX("Inbox", Icons.Outlined.Inbox, "orbit_tab_inbox"),
}

/** Existing tools that open full screen from a teammate, with a way back. They keep their own content, not the old tab bar. */
private enum class OrbitTool { AUDIT, ASK }

/** The notification side of the Inbox switch, backed by the real notification manager and WorkManager. */
private class AndroidApprovalNotifyPort(
    private val context: Context,
) : ApprovalNotifyPort {
    override fun isOn() = ApprovalNotifications.isEnabled(context)

    override fun hasPermission() = !ApprovalNotifications.needsPermission(context)

    override fun enable(
        accountKey: String?,
        openIds: Set<String>?,
    ) = ApprovalNotifications.enable(context, accountKey, openIds)

    override fun disable() = ApprovalNotifications.disable(context)
}

/**
 * The Orbit scaffold: Home, Teammates and Inbox with one bottom bar, in black and gold. It owns the whole
 * screen, so no old tab bar or old top bar is drawn inside it.
 */
@Composable
@Suppress("LongParameterList")
fun OrbitApp(
    orbit: OrbitRepository,
    auditViewModel: AuditViewModel,
    askViewModel: AskViewModel,
    quota: QuotaStatus?,
    accountKey: suspend () -> String?,
    onShareLink: suspend (String, String?) -> Result<String>,
    openInbox: Boolean = false,
    onInboxOpened: () -> Unit = {},
) {
    val context = LocalContext.current.applicationContext
    val homeViewModel = viewModel { HomeViewModel(orbit) }
    val inboxViewModel = viewModel { InboxViewModel(orbit, AndroidApprovalNotifyPort(context), accountKey) }
    var place by rememberSaveable { mutableStateOf(OrbitPlace.HOME) }
    var tool by rememberSaveable { mutableStateOf<OrbitTool?>(null) }
    var askSeed by rememberSaveable { mutableStateOf<String?>(null) }
    val inbox by inboxViewModel.state.collectAsState()

    LaunchedEffect(Unit) { inboxViewModel.refresh() }
    // A tap on an approval notification lands here, after the phone is unlocked.
    LaunchedEffect(openInbox) {
        if (openInbox) {
            tool = null
            place = OrbitPlace.INBOX
            onInboxOpened()
        }
    }
    BackHandler(enabled = tool != null) { tool = null }
    BackHandler(enabled = tool == null && place != OrbitPlace.HOME) { place = OrbitPlace.HOME }

    Box(Modifier.fillMaxSize().background(OrbitColors.Paper)) {
        Canvas(Modifier.fillMaxSize()) {
            drawCircle(
                brush = Brush.radialGradient(listOf(OrbitColors.Accent.copy(alpha = 0.12f), Color.Transparent), center = Offset(size.width / 2, 0f), radius = size.width),
                radius = size.width,
                center = Offset(size.width / 2, 0f),
            )
        }
        Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top))) {
            Box(Modifier.weight(1f).fillMaxWidth()) {
                when (tool) {
                    OrbitTool.AUDIT ->
                        ToolFrame(onBack = { tool = null }) {
                            AuditScreen(
                                viewModel = auditViewModel,
                                quota = quota,
                                signedIn = true,
                                onAskAbout = {
                                    askSeed = it
                                    tool = OrbitTool.ASK
                                },
                                onShareLink = onShareLink,
                            )
                        }
                    OrbitTool.ASK ->
                        ToolFrame(onBack = { tool = null }) {
                            AskScreen(
                                viewModel = askViewModel,
                                seedPrompt = askSeed,
                                quota = quota,
                                signedIn = true,
                                onSeedConsumed = { askSeed = null },
                            )
                        }
                    null ->
                        when (place) {
                            OrbitPlace.HOME ->
                                HomeScreen(
                                    viewModel = homeViewModel,
                                    onStartAudit = {
                                        auditViewModel.runAudit(it)
                                        tool = OrbitTool.AUDIT
                                    },
                                    onReviewInbox = { place = OrbitPlace.INBOX },
                                    onAsk = {
                                        askSeed = it
                                        tool = OrbitTool.ASK
                                    },
                                )
                            OrbitPlace.TEAMMATES ->
                                TeammatesScreen(
                                    onOpenAudit = { tool = OrbitTool.AUDIT },
                                    onOpenAsk = { tool = OrbitTool.ASK },
                                )
                            OrbitPlace.INBOX -> InboxScreen(inboxViewModel)
                        }
                }
            }
            OrbitBar(selected = place.takeIf { tool == null }, waiting = inbox.cards.size, onSelect = {
                tool = null
                place = it
            })
        }
    }
}

@Composable
private fun ToolFrame(
    onBack: () -> Unit,
    content: @Composable () -> Unit,
) {
    Column(Modifier.fillMaxSize()) {
        TextButton(onClick = onBack, modifier = Modifier.padding(horizontal = 8.dp).testTag("orbit_tool_back")) {
            Text("Back", style = OrbitText.Title.copy(color = OrbitColors.Accent))
        }
        Box(Modifier.weight(1f).fillMaxWidth()) { content() }
    }
}

@Composable
private fun OrbitBar(
    selected: OrbitPlace?,
    waiting: Int,
    onSelect: (OrbitPlace) -> Unit,
) {
    Row(
        modifier =
        Modifier
            .fillMaxWidth()
            .background(OrbitColors.Paper2)
            .windowInsetsPadding(WindowInsets.navigationBars)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        OrbitPlace.entries.forEach { item ->
            val active = item == selected
            val tint = if (active) OrbitColors.AccentInk else OrbitColors.Ink2
            val count = if (item == OrbitPlace.INBOX && waiting > 0) waiting else null
            Column(
                modifier =
                Modifier
                    .weight(1f)
                    .heightIn(min = 56.dp)
                    .clip(RoundedCornerShape(OrbitRadii.OrbitPill))
                    .background(if (active) OrbitColors.Accent else Color.Transparent)
                    .clickable(role = Role.Tab) { onSelect(item) }
                    .semantics {
                        this.selected = active
                        contentDescription = if (count != null) "${item.label}, $count waiting" else item.label
                    }
                    .testTag(item.tag),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                Icon(item.icon, contentDescription = null, tint = tint, modifier = Modifier.size(22.dp))
                Text(
                    text = if (count != null) "${item.label} $count" else item.label,
                    style = OrbitText.Label.copy(color = tint, fontSize = 11.sp, letterSpacing = 0.2.sp),
                )
            }
        }
    }
}
