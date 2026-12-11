package com.luminarasuite.app.feature.orbit

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.viewmodel.compose.viewModel
import com.luminarasuite.app.core.designsystem.OrbitColors
import com.luminarasuite.app.core.network.OrbitRepository
import com.luminarasuite.app.core.orbit.AndroidApprovalNotifyPort
import kotlinx.coroutines.flow.StateFlow

/** Settings and the screens reached from it. They are the app's existing screens, supplied by the host. */
internal class OrbitAccountScreens(
    val settings: @Composable (
        onOpenProfile: () -> Unit,
        onOpenEnquiries: () -> Unit,
        onOpenBrowserVm: () -> Unit,
    ) -> Unit,
    val profile: @Composable () -> Unit,
    val enquiries: @Composable () -> Unit,
)

/** The app's existing tools that Orbit opens full screen, so their view models stay where it is. */
internal class OrbitScreens(
    val audit: @Composable (onAskAbout: (String) -> Unit, onOpenBrowserVm: (String?) -> Unit) -> Unit,
    val ask: @Composable (seed: String?, onSeedTaken: () -> Unit, onOpenBrowserVm: (String?) -> Unit) -> Unit,
    val memory: @Composable (onRunAudit: () -> Unit, onAskAbout: (String) -> Unit) -> Unit,
    val shared: @Composable () -> Unit,
    val browserVm: @Composable (
        seed: String?,
        onSeedTaken: () -> Unit,
        onAuditUrl: (String) -> Unit,
        onAskAbout: (String) -> Unit,
    ) -> Unit,
    val startAudit: (String) -> Unit,
    val account: OrbitAccountScreens,
)

/** Requests that arrive from outside the app: a shared report link, a tap on an approval notification. */
internal class OrbitLinks(
    val sharedReportOpen: Boolean,
    val openInbox: StateFlow<Boolean>,
    val onInboxOpened: () -> Unit,
)

/**
 * The Orbit scaffold: Home, Teammates and Inbox with one bottom bar, in black and gold. It owns the whole
 * screen, so no old tab bar or old top bar is drawn inside it. The view models are keyed by [accountKey],
 * so a different account never sees the previous one's cards.
 */
@Composable
internal fun OrbitApp(
    orbit: OrbitRepository,
    accountKey: String,
    screens: OrbitScreens,
    links: OrbitLinks,
    onUseClassic: () -> Unit,
) {
    val context = LocalContext.current.applicationContext
    val homeViewModel = viewModel(key = "orbit-home-$accountKey") { HomeViewModel(orbit) }
    val inboxViewModel =
        viewModel(key = "orbit-inbox-$accountKey") {
            InboxViewModel(orbit, AndroidApprovalNotifyPort(context), accountKey)
        }
    val navigator = rememberSaveable(saver = OrbitNavigator.Saver) { OrbitNavigator() }
    val inbox by inboxViewModel.state.collectAsState()
    val wantsInbox by links.openInbox.collectAsState()

    // The one place feeds are loaded: when the app is first shown and each time it comes back.
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        homeViewModel.refresh()
        inboxViewModel.refresh()
    }
    // A tap on an approval notification lands here, after the phone is unlocked.
    LaunchedEffect(wantsInbox) {
        if (wantsInbox) {
            navigator.openInbox()
            links.onInboxOpened()
        }
    }
    LaunchedEffect(links.sharedReportOpen) {
        if (links.sharedReportOpen) navigator.openShared()
    }
    BackHandler(enabled = navigator.canGoBack) { navigator.back() }

    // The bar steps aside while the keyboard is open, so no field or button is ever covered.
    val keyboardOpen = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    Box(Modifier.fillMaxSize().background(OrbitColors.Paper)) {
        GoldGlow()
        Column(
            Modifier
                .fillMaxSize()
                .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top))
                .imePadding(),
        ) {
            if (navigator.tool == null) YouRow(onOpen = { navigator.open(OrbitTool.SETTINGS) })
            Box(Modifier.weight(1f).fillMaxWidth()) {
                val tool = navigator.tool
                if (tool != null) {
                    ToolScreen(tool, navigator, screens, onUseClassic)
                } else {
                    PlaceScreen(navigator, screens, homeViewModel, inboxViewModel)
                }
            }
            if (!keyboardOpen) {
                OrbitBar(
                    selected = navigator.place.takeIf { navigator.tool == null },
                    waiting = inbox.cards.size,
                    onSelect = navigator::selectPlace,
                )
            }
        }
    }
}

@Composable
private fun GoldGlow() {
    Canvas(Modifier.fillMaxSize()) {
        val top = Offset(size.width / 2, 0f)
        val glow = Brush.radialGradient(
            listOf(OrbitColors.Accent.copy(alpha = 0.12f), Color.Transparent),
            top,
            size.width,
        )
        drawCircle(brush = glow, radius = size.width, center = top)
    }
}

@Composable
private fun PlaceScreen(
    navigator: OrbitNavigator,
    screens: OrbitScreens,
    homeViewModel: HomeViewModel,
    inboxViewModel: InboxViewModel,
) {
    when (navigator.place) {
        OrbitPlace.HOME ->
            HomeScreen(
                viewModel = homeViewModel,
                onStartAudit = {
                    screens.startAudit(it)
                    navigator.open(OrbitTool.AUDIT)
                },
                onReviewInbox = navigator::openInbox,
                onAsk = navigator::askAbout,
            )
        OrbitPlace.TEAMMATES ->
            TeammatesScreen(
                onOpenAudit = { navigator.open(OrbitTool.AUDIT) },
                onOpenAsk = { navigator.open(OrbitTool.ASK) },
            )
        OrbitPlace.INBOX -> InboxScreen(inboxViewModel)
    }
}

@Composable
private fun ToolScreen(
    tool: OrbitTool,
    navigator: OrbitNavigator,
    screens: OrbitScreens,
    onUseClassic: () -> Unit,
) {
    val account = screens.account
    when (tool) {
        OrbitTool.AUDIT -> ToolFrame(navigator::back) { screens.audit(navigator::askAbout, navigator::openBrowserVm) }
        OrbitTool.ASK ->
            ToolFrame(navigator::back) {
                screens.ask(
                    navigator.askSeed,
                    navigator::askSeedTaken,
                    navigator::openBrowserVm,
                )
            }
        OrbitTool.SETTINGS ->
            ToolFrame(
                onBack = navigator::back,
                actions = {
                    TextButton(onClick = {
                        navigator.open(OrbitTool.MEMORY)
                    }, modifier = Modifier.testTag("orbit_open_memory")) {
                        Text("Your memory", style = OrbitText.Title.copy(color = OrbitColors.Accent))
                    }
                    TextButton(onClick = onUseClassic, modifier = Modifier.testTag("orbit_use_classic")) {
                        Text("Use the classic app", style = OrbitText.Title.copy(color = OrbitColors.Accent))
                    }
                },
            ) {
                account.settings(
                    { navigator.open(OrbitTool.PROFILE) },
                    { navigator.open(OrbitTool.ENQUIRIES) },
                    { navigator.openBrowserVm() },
                )
            }
        OrbitTool.PROFILE -> ToolFrame(navigator::back) { account.profile() }
        OrbitTool.ENQUIRIES -> ToolFrame(navigator::back) { account.enquiries() }
        OrbitTool.MEMORY ->
            ToolFrame(navigator::back) {
                screens.memory({ navigator.open(OrbitTool.AUDIT) }, navigator::askAbout)
            }
        OrbitTool.SHARED -> ToolFrame(navigator::back) { screens.shared() }
        OrbitTool.BROWSER_VM ->
            ToolFrame(navigator::back) {
                screens.browserVm(
                    navigator.browserSeed,
                    navigator::browserSeedTaken,
                    { url ->
                        screens.startAudit(url)
                        navigator.open(OrbitTool.AUDIT)
                    },
                    navigator::askAbout,
                )
            }
    }
}
