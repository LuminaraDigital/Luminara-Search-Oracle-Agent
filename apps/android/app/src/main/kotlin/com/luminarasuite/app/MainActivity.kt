package com.luminarasuite.app

import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Assignment
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.Dashboard
import androidx.compose.material.icons.outlined.Explore
import androidx.compose.material.icons.outlined.Headphones
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.edit
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.ViewModelStoreOwner
import androidx.lifecycle.viewmodel.compose.LocalViewModelStoreOwner
import androidx.lifecycle.viewmodel.compose.viewModel
import com.luminarasuite.app.core.auth.VaultSnapshot
import com.luminarasuite.app.core.designsystem.LuminaraColors
import com.luminarasuite.app.core.designsystem.LuminaraMark
import com.luminarasuite.app.core.designsystem.LuminaraTextStyles
import com.luminarasuite.app.core.designsystem.LuminaraTheme
import com.luminarasuite.app.core.designsystem.ObsidianBackdrop
import com.luminarasuite.app.core.designsystem.ScreenGutter
import com.luminarasuite.app.core.model.QuotaStatus
import com.luminarasuite.app.core.model.ShareLink
import com.luminarasuite.app.core.network.BrowserMeshGateway
import com.luminarasuite.app.core.network.LuminaraRepository
import com.luminarasuite.app.core.network.OfflineBrowserMeshGateway
import com.luminarasuite.app.core.network.OrbitOffRepository
import com.luminarasuite.app.core.network.OrbitRepository
import com.luminarasuite.app.core.network.WorkspaceGateway
import com.luminarasuite.app.core.orbit.ApprovalNotifications
import com.luminarasuite.app.feature.ask.AskScreen
import com.luminarasuite.app.feature.ask.AskViewModel
import com.luminarasuite.app.feature.audit.AuditScreen
import com.luminarasuite.app.feature.audit.AuditViewModel
import com.luminarasuite.app.feature.browser.BrowserVmScreen
import com.luminarasuite.app.feature.browser.BrowserVmViewModel
import com.luminarasuite.app.feature.business.BusinessProfileScreen
import com.luminarasuite.app.feature.business.BusinessProfileViewModel
import com.luminarasuite.app.feature.dashboard.DashboardScreen
import com.luminarasuite.app.feature.dashboard.DashboardViewModel
import com.luminarasuite.app.feature.enquiry.EnquiryDeskScreen
import com.luminarasuite.app.feature.enquiry.EnquiryDeskViewModel
import com.luminarasuite.app.feature.memory.MemoryScreen
import com.luminarasuite.app.feature.onboarding.WelcomeScreen
import com.luminarasuite.app.feature.orbit.OrbitAccountScreens
import com.luminarasuite.app.feature.orbit.OrbitApp
import com.luminarasuite.app.feature.orbit.OrbitGate
import com.luminarasuite.app.feature.orbit.OrbitLinks
import com.luminarasuite.app.feature.orbit.OrbitScreens
import com.luminarasuite.app.feature.scout.ScoutScreen
import com.luminarasuite.app.feature.scout.ScoutViewModel
import com.luminarasuite.app.feature.settings.SettingsScreen
import com.luminarasuite.app.feature.settings.SettingsViewModel
import com.luminarasuite.app.feature.share.SharedReportScreen
import com.luminarasuite.app.feature.share.SharedViewModel
import com.luminarasuite.app.feature.studio.StudioScreen
import com.luminarasuite.app.feature.studio.StudioViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.map

enum class LuminaraTab(
    val label: String,
    val icon: ImageVector,
    val tag: String,
) {
    HOME("Home", Icons.Outlined.Dashboard, "nav_tab_home"),
    ASK("Ask", Icons.Outlined.AutoAwesome, "nav_tab_ask"),
    SCOUT("Scout", Icons.Outlined.Explore, "nav_tab_scout"),
    AUDIT("Audit", Icons.AutoMirrored.Outlined.Assignment, "nav_tab_audit"),
    STUDIO("Studio", Icons.Outlined.Headphones, "nav_tab_studio"),
}

private enum class Overlay { MEMORY, SETTINGS, SHARED, PROFILE, ENQUIRIES, BROWSER_VM }

private const val PREFS = "luminara_app"
private const val KEY_WELCOMED = "welcomed"

class MainActivity : ComponentActivity() {
    private val sharedLink = MutableStateFlow<ShareLink?>(null)
    private val _openInbox = MutableStateFlow(false)
    val openInbox: StateFlow<Boolean> = _openInbox.asStateFlow()

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        sharedLink.value = ShareLink.parse(intent.dataString)
        takeInboxRequest(intent, restored = false)
    }

    /** A tap on an approval notification asks for the Inbox once: the extra is cleared, a restore never reopens it. */
    private fun takeInboxRequest(
        from: Intent,
        restored: Boolean,
    ) {
        val tapped = from.getBooleanExtra(ApprovalNotifications.EXTRA_OPEN_INBOX, false)
        if (tapped) from.removeExtra(ApprovalNotifications.EXTRA_OPEN_INBOX)
        if (tapped && !restored) _openInbox.value = true
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        sharedLink.value = ShareLink.parse(intent?.dataString)
        takeInboxRequest(intent, restored = savedInstanceState != null)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.Transparent.toArgb()),
            navigationBarStyle = SystemBarStyle.dark(Color.Transparent.toArgb()),
        )
        val app = application as LuminaraApplication
        val prefs = getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        setContent {
            LuminaraTheme {
                LuminaraWorkbenchApp(
                    repository = app.repository,
                    workspace = app.workspace,
                    browserMesh = app.browserMesh,
                    sharedLinks = sharedLink,
                    orbit = app.orbit,
                    openInbox = openInbox,
                    onInboxOpened = { _openInbox.value = false },
                    showWelcome = !prefs.getBoolean(KEY_WELCOMED, false),
                    onWelcomed = { prefs.edit { putBoolean(KEY_WELCOMED, true) } },
                )
            }
        }
    }
}

// Retain screens across rotation, but cancel all screen jobs when the identity changes.
private class AccountScreens : ViewModel(), ViewModelStoreOwner {
    override val viewModelStore = ViewModelStore()
    private var owner: String? = null

    fun select(next: String) {
        if (owner == next) return
        viewModelStore.clear()
        owner = next
    }

    override fun onCleared() = viewModelStore.clear()
}

@Composable
fun LuminaraWorkbenchApp(
    repository: LuminaraRepository,
    workspace: WorkspaceGateway,
    browserMesh: BrowserMeshGateway = OfflineBrowserMeshGateway,
    sharedLinks: StateFlow<ShareLink?> = MutableStateFlow(null),
    orbit: OrbitRepository = OrbitOffRepository,
    openInbox: StateFlow<Boolean> = MutableStateFlow(false),
    onInboxOpened: () -> Unit = {},
    showWelcome: Boolean = false,
    onWelcomed: () -> Unit = {},
) {
    val vault = repository.vaultFlow.collectAsState(initial = null).value ?: return
    val screens = viewModel { AccountScreens() }
    screens.select(vault.owner)
    key(vault.owner) {
        CompositionLocalProvider(LocalViewModelStoreOwner provides screens) {
            AccountWorkbench(
                vault,
                repository,
                workspace,
                browserMesh,
                sharedLinks,
                orbit,
                openInbox,
                onInboxOpened,
                showWelcome,
                onWelcomed,
            )
        }
    }
}

@Composable
private fun AccountWorkbench(
    vault: VaultSnapshot,
    repository: LuminaraRepository,
    workspace: WorkspaceGateway,
    browserMesh: BrowserMeshGateway,
    sharedLinks: StateFlow<ShareLink?>,
    orbit: OrbitRepository,
    openInbox: StateFlow<Boolean>,
    onInboxOpened: () -> Unit,
    showWelcome: Boolean,
    onWelcomed: () -> Unit,
) {
    var welcome by rememberSaveable { mutableStateOf(showWelcome) }
    var selectedTab by rememberSaveable { mutableStateOf(LuminaraTab.HOME) }
    var overlay by rememberSaveable { mutableStateOf<Overlay?>(null) }
    var askSeed by rememberSaveable { mutableStateOf<String?>(null) }
    var browserVmSeedUrl by rememberSaveable { mutableStateOf<String?>(null) }

    val auditViewModel = viewModel { AuditViewModel(repository, browserMesh) }
    val askViewModel = viewModel { AskViewModel(repository, browserMesh) }
    val dashboardViewModel = viewModel { DashboardViewModel(repository) }
    val settingsViewModel = viewModel { SettingsViewModel(repository) }
    val scoutViewModel = viewModel { ScoutViewModel(repository, browserMesh) }
    val studioViewModel = viewModel { StudioViewModel(repository) }
    val sharedViewModel = viewModel { SharedViewModel(workspace, repository) }
    val profileViewModel = viewModel { BusinessProfileViewModel(workspace) }
    val enquiryViewModel = viewModel { EnquiryDeskViewModel(workspace, repository) }
    val browserVmViewModel = viewModel { BrowserVmViewModel(browserMesh) }

    val quota by repository.quotaFlow.collectAsState()
    val browserStatus by browserMesh.statusFlow.collectAsState()
    LaunchedEffect(vault.isSignedIn) {
        repository.refreshQuota()
        if (vault.isSignedIn) {
            browserMesh.refreshStatus()
        } else {
            browserMesh.clearLocalState()
        }
    }

    // People upgrading with saved audits already know the app, so they skip first-run.
    val hasHistory by remember { repository.auditHistoryFlow.map { it.isNotEmpty() } }
        .collectAsState(initial = false)
    LaunchedEffect(hasHistory) {
        if (hasHistory && welcome) {
            welcome = false
            onWelcomed()
        }
    }

    val sharedLink by sharedLinks.collectAsState()
    LaunchedEffect(sharedLink) {
        sharedLink?.let {
            welcome = false
            overlay = Overlay.SHARED
            sharedViewModel.open(it)
        }
    }

    fun askAbout(question: String) {
        askSeed = question
        overlay = null
        selectedTab = LuminaraTab.ASK
    }

    fun auditHost(host: String?) {
        if (host != null) auditViewModel.runAudit(host)
        overlay = null
        selectedTab = LuminaraTab.AUDIT
    }

    fun openBrowserVm(url: String? = null) {
        if (!url.isNullOrBlank()) browserVmSeedUrl = url
        overlay = Overlay.BROWSER_VM
    }

    if (welcome) {
        WelcomeScreen(
            onCheckSite = { host ->
                welcome = false
                onWelcomed()
                auditHost(host)
            },
            onSkip = {
                welcome = false
                onWelcomed()
            },
        )
        return
    }

    // One gate chooses between the black splash, Orbit and today's screens (see OrbitGate).
    OrbitGate(
        orbit = orbit,
        signedIn = vault.isSignedIn,
        accountKey = vault.accountId.ifBlank { vault.email },
        orbitContent = { onUseClassic ->
            OrbitApp(
                orbit = orbit,
                accountKey = vault.accountId.ifBlank { vault.email },
                screens =
                OrbitScreens(
                    audit = { onAsk, onOpenBrowserVm ->
                        AuditScreen(
                            viewModel = auditViewModel,
                            quota = quota,
                            signedIn = true,
                            onAskAbout = onAsk,
                            onOpenBrowserVm = onOpenBrowserVm,
                            onShareLink = workspace::createShareLink,
                        )
                    },
                    ask = { seed, onSeedTaken, onOpenBrowserVm ->
                        AskScreen(
                            viewModel = askViewModel,
                            seedPrompt = seed,
                            quota = quota,
                            signedIn = true,
                            onSeedConsumed = onSeedTaken,
                            onOpenBrowserVm = onOpenBrowserVm,
                        )
                    },
                    memory = { onRunAudit, onAsk ->
                        MemoryScreen(
                            viewModel = dashboardViewModel,
                            signedIn = true,
                            onSignIn = {},
                            onRunAudit = onRunAudit,
                            onAskAbout = onAsk,
                        )
                    },
                    shared = { SharedReportScreen(viewModel = sharedViewModel) },
                    browserVm = { seed, onSeedTaken, onAuditUrl, onAskAbout ->
                        BrowserVmScreen(
                            viewModel = browserVmViewModel,
                            signedIn = true,
                            seedUrl = seed,
                            onSeedConsumed = onSeedTaken,
                            onSignIn = {},
                            onAuditUrl = onAuditUrl,
                            onAskAbout = onAskAbout,
                        )
                    },
                    startAudit = { auditViewModel.runAudit(it) },
                    account =
                    OrbitAccountScreens(
                        settings = { onProfile, onEnquiries, onBrowserVm ->
                            SettingsScreen(
                                viewModel = settingsViewModel,
                                browserStatus = browserStatus,
                                onOpenProfile = onProfile,
                                onOpenEnquiries = onEnquiries,
                                onOpenBrowserVm = onBrowserVm,
                            )
                        },
                        profile = { BusinessProfileScreen(viewModel = profileViewModel) },
                        enquiries = { EnquiryDeskScreen(viewModel = enquiryViewModel) },
                    ),
                ),
                links = OrbitLinks(
                    sharedReportOpen = sharedLink != null,
                    openInbox = openInbox,
                    onInboxOpened = onInboxOpened,
                ),
                onUseClassic = onUseClassic,
            )
        },
    ) { canTryNewLook, onTryNewLook ->
        BackHandler(enabled = overlay != null) { overlay = null }
        BackHandler(enabled = overlay == null && selectedTab != LuminaraTab.HOME) { selectedTab = LuminaraTab.HOME }

        ObsidianBackdrop {
            Column(
                modifier =
                Modifier
                    .fillMaxSize()
                    .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top)),
            ) {
                TopBar(
                    quota = quota,
                    vault = vault,
                    onMark = {
                        overlay = null
                        selectedTab = LuminaraTab.HOME
                    },
                    onAccount = { overlay = Overlay.SETTINGS },
                    canTryNewLook = canTryNewLook,
                    onTryNewLook = {
                        overlay = null
                        onTryNewLook()
                    },
                )
                Box(
                    modifier =
                    Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .windowInsetsPadding(WindowInsets.ime.only(WindowInsetsSides.Bottom)),
                ) {
                    AnimatedContent(
                        targetState = overlay?.name ?: selectedTab.name,
                        transitionSpec = { fadeIn(tween(180, delayMillis = 60)) togetherWith fadeOut(tween(60)) },
                        label = "screen",
                    ) { target ->
                        when (target) {
                            Overlay.MEMORY.name ->
                                MemoryScreen(
                                    viewModel = dashboardViewModel,
                                    signedIn = vault.isSignedIn,
                                    onSignIn = { overlay = Overlay.SETTINGS },
                                    onRunAudit = { auditHost(null) },
                                    onAskAbout = ::askAbout,
                                )
                            Overlay.SETTINGS.name ->
                                SettingsScreen(
                                    viewModel = settingsViewModel,
                                    browserStatus = browserStatus,
                                    onOpenProfile = { overlay = Overlay.PROFILE },
                                    onOpenEnquiries = { overlay = Overlay.ENQUIRIES },
                                    onOpenBrowserVm = { openBrowserVm() },
                                )
                            Overlay.SHARED.name -> SharedReportScreen(viewModel = sharedViewModel)
                            Overlay.PROFILE.name -> BusinessProfileScreen(viewModel = profileViewModel)
                            Overlay.ENQUIRIES.name -> EnquiryDeskScreen(viewModel = enquiryViewModel)
                            Overlay.BROWSER_VM.name ->
                                BrowserVmScreen(
                                    viewModel = browserVmViewModel,
                                    signedIn = vault.isSignedIn,
                                    seedUrl = browserVmSeedUrl,
                                    onSeedConsumed = { browserVmSeedUrl = null },
                                    onSignIn = { overlay = Overlay.SETTINGS },
                                    onAuditUrl = ::auditHost,
                                    onAskAbout = ::askAbout,
                                )
                            LuminaraTab.ASK.name ->
                                AskScreen(
                                    viewModel = askViewModel,
                                    seedPrompt = askSeed,
                                    quota = quota,
                                    signedIn = vault.isSignedIn,
                                    onSeedConsumed = { askSeed = null },
                                    onSignIn = { overlay = Overlay.SETTINGS },
                                    onOpenBrowserVm = ::openBrowserVm,
                                )
                            LuminaraTab.SCOUT.name ->
                                ScoutScreen(
                                    viewModel = scoutViewModel,
                                    isSignedIn = vault.isSignedIn,
                                    onSignIn = { overlay = Overlay.SETTINGS },
                                    onAuditDomain = ::auditHost,
                                    onOpenBrowserVm = ::openBrowserVm,
                                    onShareLink = workspace::createShareLink,
                                )
                            LuminaraTab.AUDIT.name ->
                                AuditScreen(
                                    viewModel = auditViewModel,
                                    quota = quota,
                                    signedIn = vault.isSignedIn,
                                    onSignIn = { overlay = Overlay.SETTINGS },
                                    onAskAbout = ::askAbout,
                                    onOpenBrowserVm = ::openBrowserVm,
                                    onShareLink = workspace::createShareLink,
                                )
                            LuminaraTab.STUDIO.name ->
                                StudioScreen(
                                    viewModel = studioViewModel,
                                    onSignIn = { overlay = Overlay.SETTINGS },
                                )
                            else ->
                                DashboardScreen(
                                    viewModel = dashboardViewModel,
                                    isSignedIn = vault.isSignedIn,
                                    browserStatus = browserStatus,
                                    onRunAudit = ::auditHost,
                                    onAskAbout = ::askAbout,
                                    onOpenMemory = { overlay = Overlay.MEMORY },
                                    onOpenScout = { selectedTab = LuminaraTab.SCOUT },
                                    onOpenStudio = { selectedTab = LuminaraTab.STUDIO },
                                    onOpenBrowserVm = { openBrowserVm() },
                                    onOpenSettings = { overlay = Overlay.SETTINGS },
                                )
                        }
                    }
                }
                val keyboardOpen = WindowInsets.ime.getBottom(LocalDensity.current) > 0
                if (!keyboardOpen) {
                    Dock(
                        selected = selectedTab.takeIf { overlay == null },
                        onSelect = {
                            overlay = null
                            selectedTab = it
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun TopBar(
    quota: QuotaStatus?,
    vault: VaultSnapshot,
    onMark: () -> Unit,
    onAccount: () -> Unit,
    canTryNewLook: Boolean,
    onTryNewLook: () -> Unit,
) {
    Row(
        modifier =
        Modifier
            .fillMaxWidth()
            .padding(horizontal = ScreenGutter, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier =
            Modifier
                .size(48.dp)
                .clip(CircleShape)
                .clickable(role = Role.Button, onClick = onMark)
                .testTag("brand_mark"),
            contentAlignment = Alignment.Center,
        ) {
            LuminaraMark(size = 38.dp)
        }
        Spacer(modifier = Modifier.width(8.dp))
        Text(text = "Luminara", style = LuminaraTextStyles.HeadlineSerif.copy(fontSize = 19.sp))
        Spacer(modifier = Modifier.weight(1f))
        if (canTryNewLook) {
            Text(
                text = "Try the new look",
                style = LuminaraTextStyles.EyebrowMono.copy(color = LuminaraColors.GoldLight),
                modifier =
                Modifier
                    .heightIn(min = 48.dp)
                    .clickable(role = Role.Button, onClick = onTryNewLook)
                    .padding(horizontal = 8.dp, vertical = 14.dp)
                    .testTag("try_new_look"),
            )
        }
        quotaLabel(quota)?.let { label ->
            Row(
                modifier =
                Modifier
                    .background(LuminaraColors.Paper3, CircleShape)
                    .padding(horizontal = 12.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Box(
                    modifier =
                    Modifier
                        .size(6.dp)
                        .background(LuminaraColors.GoldAccent, CircleShape),
                )
                Text(
                    text = label,
                    style = LuminaraTextStyles.EyebrowMono.copy(color = LuminaraColors.GoldLight),
                    modifier = Modifier.testTag("quota_pill"),
                )
            }
            Spacer(modifier = Modifier.width(8.dp))
        }
        Box(
            modifier =
            Modifier
                .size(44.dp)
                .clip(CircleShape)
                .background(LuminaraColors.Paper3)
                .border(1.dp, LuminaraColors.GoldRule, CircleShape)
                .clickable(role = Role.Button, onClick = onAccount)
                .semantics { contentDescription = "Account and settings" }
                .testTag("nav_tab_settings"),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = vault.email.firstOrNull()?.uppercase() ?: "G",
                style = LuminaraTextStyles.SectionTitle.copy(color = LuminaraColors.GoldLight),
            )
        }
    }
}

private fun quotaLabel(quota: QuotaStatus?): String? =
    when {
        quota == null || quota.isUnlimited -> null
        else -> "${quota.remaining.coerceAtLeast(0)} of ${quota.limit} audits"
    }

@Composable
private fun Dock(
    selected: LuminaraTab?,
    onSelect: (LuminaraTab) -> Unit,
) {
    val haptics = LocalHapticFeedback.current
    Row(
        modifier =
        Modifier
            .fillMaxWidth()
            .background(LuminaraColors.Paper.copy(alpha = 0.92f))
            .windowInsetsPadding(WindowInsets.navigationBars)
            .height(70.dp)
            .padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        LuminaraTab.entries.forEach { tab ->
            val active = tab == selected
            val tint = if (active) LuminaraColors.GoldAccent else LuminaraColors.Ink3
            Column(
                modifier =
                Modifier
                    .weight(1f)
                    .height(56.dp)
                    .clip(RoundedCornerShape(18.dp))
                    .background(if (active) LuminaraColors.GoldAccent.copy(alpha = 0.12f) else Color.Transparent)
                    .selectable(selected = active, role = Role.Tab) {
                        haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        onSelect(tab)
                    }.testTag(tab.tag),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                Icon(tab.icon, contentDescription = null, tint = tint, modifier = Modifier.size(23.dp))
                Spacer(Modifier.height(4.dp))
                Text(
                    text = tab.label,
                    style = LuminaraTextStyles.EyebrowMono.copy(fontSize = 12.sp, letterSpacing = 0.sp, color = tint),
                )
            }
        }
    }
}
