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
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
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
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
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
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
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
import kotlinx.coroutines.flow.StateFlow

enum class OrbitPlace(
    val label: String,
    val icon: ImageVector,
    val tag: String,
) {
    HOME("Home", Icons.Outlined.Home, "orbit_tab_home"),
    TEAMMATES("Teammates", Icons.Outlined.Groups, "orbit_tab_teammates"),
    INBOX("Inbox", Icons.Outlined.Inbox, "orbit_tab_inbox"),
}

/** Existing tools that open full screen from Orbit, each with a way back and no old tab bar. */
private enum class OrbitTool { AUDIT, ASK, SETTINGS, PROFILE, ENQUIRIES, MEMORY, SHARED }

/** Existing screens Orbit shows full screen, supplied by the host so their view models stay where they are. */
class OrbitExtras(
    val settings: @Composable (onOpenProfile: () -> Unit, onOpenEnquiries: () -> Unit) -> Unit,
    val profile: @Composable () -> Unit,
    val enquiries: @Composable () -> Unit,
    val memory: @Composable (onRunAudit: () -> Unit, onAskAbout: (String) -> Unit) -> Unit,
    val shared: @Composable () -> Unit,
)

/** The notification side of the Inbox switch, backed by the real notification manager and WorkManager. */
private class AndroidApprovalNotifyPort(
    private val context: Context,
) : ApprovalNotifyPort {
    // On only while the check runs and the system still allows notifications.
    override fun isOn() = ApprovalNotifications.isEnabled(context) && !ApprovalNotifications.needsPermission(context)

    override fun hasPermission() = !ApprovalNotifications.needsPermission(context)

    override fun enable(
        accountKey: String?,
        openIds: Set<String>?,
    ) = ApprovalNotifications.enable(context, accountKey, openIds)

    override fun disable() = ApprovalNotifications.disable(context)
}

/**
 * The Orbit scaffold: Home, Teammates and Inbox with one bottom bar, in black and gold. It owns the whole
 * screen, so no old tab bar or old top bar is drawn inside it. The view models are keyed by [accountKey],
 * so a different account never sees the previous one's cards.
 */
@Composable
@Suppress("LongParameterList", "LongMethod", "CyclomaticComplexMethod")
fun OrbitApp(
    orbit: OrbitRepository,
    accountKey: String,
    auditViewModel: AuditViewModel,
    askViewModel: AskViewModel,
    quota: QuotaStatus?,
    onShareLink: suspend (String, String?) -> Result<String>,
    extras: OrbitExtras,
    sharedLinkOpen: Boolean,
    onUseClassic: () -> Unit,
    openInbox: StateFlow<Boolean>,
    onInboxOpened: () -> Unit,
) {
    val context = LocalContext.current.applicationContext
    val homeViewModel = viewModel(key = "orbit-home-$accountKey") { HomeViewModel(orbit) }
    val inboxViewModel =
        viewModel(key = "orbit-inbox-$accountKey") {
            InboxViewModel(orbit, AndroidApprovalNotifyPort(context), accountKey)
        }
    var place by rememberSaveable { mutableStateOf(OrbitPlace.HOME) }
    var tool by rememberSaveable { mutableStateOf<OrbitTool?>(null) }
    var askSeed by rememberSaveable { mutableStateOf<String?>(null) }
    val inbox by inboxViewModel.state.collectAsState()
    val wantsInbox by openInbox.collectAsState()

    // The one place feeds are loaded: when the app is first shown and each time it comes back.
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        homeViewModel.refresh()
        inboxViewModel.refresh()
    }
    // A tap on an approval notification lands here, after the phone is unlocked.
    LaunchedEffect(wantsInbox) {
        if (wantsInbox) {
            tool = null
            place = OrbitPlace.INBOX
            onInboxOpened()
        }
    }
    // A shared report link opens the existing shared report screen.
    LaunchedEffect(sharedLinkOpen) {
        if (sharedLinkOpen) tool = OrbitTool.SHARED
    }
    fun back() {
        tool =
            when (tool) {
                OrbitTool.PROFILE, OrbitTool.ENQUIRIES, OrbitTool.MEMORY -> OrbitTool.SETTINGS
                else -> null
            }
    }
    BackHandler(enabled = tool != null) { back() }
    BackHandler(enabled = tool == null && place != OrbitPlace.HOME) { place = OrbitPlace.HOME }

    val keyboardOpen = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    Box(Modifier.fillMaxSize().background(OrbitColors.Paper)) {
        Canvas(Modifier.fillMaxSize()) {
            drawCircle(
                brush = Brush.radialGradient(
                    listOf(OrbitColors.Accent.copy(alpha = 0.12f), Color.Transparent),
                    center = Offset(
                        size.width / 2,
                        0f,
                    ),
                    radius = size.width,
                ),
                radius = size.width,
                center = Offset(size.width / 2, 0f),
            )
        }
        Column(
            Modifier
                .fillMaxSize()
                .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top))
                .imePadding(),
        ) {
            if (tool == null) {
                YouRow(onOpen = { tool = OrbitTool.SETTINGS })
            }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                when (tool) {
                    OrbitTool.AUDIT ->
                        ToolFrame(onBack = ::back) {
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
                        ToolFrame(onBack = ::back) {
                            AskScreen(
                                viewModel = askViewModel,
                                seedPrompt = askSeed,
                                quota = quota,
                                signedIn = true,
                                onSeedConsumed = { askSeed = null },
                            )
                        }
                    OrbitTool.SETTINGS ->
                        ToolFrame(
                            onBack = ::back,
                            actions = {
                                TextButton(onClick = {
                                    tool = OrbitTool.MEMORY
                                }, modifier = Modifier.testTag("orbit_open_memory")) {
                                    Text("Your memory", style = OrbitText.Title.copy(color = OrbitColors.Accent))
                                }
                                TextButton(onClick = onUseClassic, modifier = Modifier.testTag("orbit_use_classic")) {
                                    Text(
                                        "Use the classic app",
                                        style = OrbitText.Title.copy(color = OrbitColors.Accent),
                                    )
                                }
                            },
                        ) { extras.settings({ tool = OrbitTool.PROFILE }, { tool = OrbitTool.ENQUIRIES }) }
                    OrbitTool.PROFILE -> ToolFrame(onBack = ::back) { extras.profile() }
                    OrbitTool.ENQUIRIES -> ToolFrame(onBack = ::back) { extras.enquiries() }
                    OrbitTool.MEMORY ->
                        ToolFrame(onBack = ::back) {
                            extras.memory(
                                { tool = OrbitTool.AUDIT },
                                {
                                    askSeed = it
                                    tool = OrbitTool.ASK
                                },
                            )
                        }
                    OrbitTool.SHARED -> ToolFrame(onBack = ::back) { extras.shared() }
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
            // The bar steps aside while the keyboard is open, so no field or button is ever covered.
            if (!keyboardOpen) {
                OrbitBar(selected = place.takeIf { tool == null }, waiting = inbox.cards.size, onSelect = {
                    tool = null
                    place = it
                })
            }
        }
    }
}

/** The entry to account and settings: sign out, privacy, keys and plan all live behind it. */
@Composable
private fun YouRow(onOpen: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), horizontalArrangement = Arrangement.End) {
        TextButton(
            onClick = onOpen,
            modifier =
            Modifier
                .heightIn(min = 48.dp)
                .semantics { contentDescription = "You: account and settings" }
                .testTag("orbit_you"),
        ) {
            Icon(
                Icons.Outlined.Settings,
                contentDescription = null,
                tint = OrbitColors.Accent,
                modifier = Modifier.size(22.dp),
            )
            Text("  You", style = OrbitText.Title.copy(color = OrbitColors.Accent))
        }
    }
}

@Composable
private fun ToolFrame(
    onBack: () -> Unit,
    actions: @Composable RowScope.() -> Unit = {},
    content: @Composable () -> Unit,
) {
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = onBack, modifier = Modifier.testTag("orbit_tool_back")) {
                Text("Back", style = OrbitText.Title.copy(color = OrbitColors.Accent))
            }
            actions()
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
