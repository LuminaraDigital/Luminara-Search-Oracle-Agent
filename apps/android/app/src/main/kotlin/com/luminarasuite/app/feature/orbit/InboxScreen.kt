package com.luminarasuite.app.feature.orbit

import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.luminarasuite.app.core.designsystem.OrbitColors
import com.luminarasuite.app.core.designsystem.OrbitRadii
import com.luminarasuite.app.core.orbit.CrewState
import com.luminarasuite.app.core.orbit.NotifySwitchState
import com.luminarasuite.app.core.orbit.Teammate

/** Inbox: what is waiting for your OK, one card at a time. Swiping only skips; every gesture has a button. */
@Composable
internal fun InboxScreen(viewModel: InboxViewModel) {
    val state by viewModel.state.collectAsState()
    AskNotificationPermission(state.notify, viewModel::notifyPermissionResult)

    Column(
        modifier = Modifier.fillMaxSize().padding(horizontal = OrbitGutter, vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Text("Inbox", style = OrbitText.Display)
        NotifyRow(state.notify, onChange = viewModel::setNotify)
        state.notice?.let { notice ->
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(
                    notice,
                    style = OrbitText.Body.copy(color = OrbitColors.Accent2),
                    modifier = Polite.weight(1f).testTag("orbit_inbox_notice"),
                )
                QuietButton("OK", onClick = viewModel::dismissNotice)
            }
        }
        when (val content = state.content) {
            InboxContent.Loading ->
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(color = OrbitColors.Accent)
                }
            is InboxContent.Error ->
                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text("Could not load your Inbox", style = OrbitText.Question)
                    Text(content.message, style = OrbitText.Body, modifier = Polite)
                    GoldButton(
                        "Try again",
                        onClick = viewModel::refresh,
                        modifier = Modifier.testTag("orbit_inbox_retry"),
                    )
                }
            is InboxContent.Deck ->
                if (content.cards.isEmpty()) InboxZero(onCheckAgain = viewModel::refresh) else Deck(content, viewModel)
        }
    }
}

/** Asks the system once per tap on the switch. The flag survives a rotation, so the dialog never opens twice. */
@Composable
private fun AskNotificationPermission(
    notify: NotifySwitchState,
    onResult: (Boolean) -> Unit,
) {
    var launched by rememberSaveable { mutableStateOf(false) }
    val permission =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            launched = false
            onResult(granted)
        }
    LaunchedEffect(notify) {
        if (notify != NotifySwitchState.AskingPermission || launched) return@LaunchedEffect
        // Only phones on Android 13 or later ask. Older ones need no permission.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            launched = true
            permission.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            onResult(true)
        }
    }
}

@Composable
private fun InboxZero(onCheckAgain: () -> Unit) {
    Column(
        Modifier.fillMaxSize().testTag("orbit_inbox_zero"),
        verticalArrangement = Arrangement.spacedBy(14.dp, Alignment.CenterVertically),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        CrewCharacter(Teammate.COACH, CrewState.DONE, size = 96.dp, animate = true)
        Text("Inbox zero", style = OrbitText.Display)
        Text("Nothing is waiting for you. Nice. Your crew has it from here.", style = OrbitText.Body)
        QuietButton("Check again", onClick = onCheckAgain)
    }
}

@Composable
private fun Deck(
    deck: InboxContent.Deck,
    viewModel: InboxViewModel,
) {
    val top = deck.cards.first()
    LaunchedEffect(top.row.id) { viewModel.loadDetail(top.row.id) }
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(
            "${deck.cards.size} waiting for you",
            style = OrbitText.Label,
            modifier = Modifier.semantics { contentDescription = "${deck.cards.size} requests waiting for you" },
        )
        ApprovalCardView(top, viewModel)
        // The next card shows as an edge under this one, so it reads as a deck. It is not interactive.
        if (deck.cards.size > 1) {
            Box(
                Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp)
                    .heightIn(min = 12.dp, max = 12.dp)
                    .clip(RoundedCornerShape(bottomStart = OrbitRadii.OrbitLg, bottomEnd = OrbitRadii.OrbitLg))
                    .background(OrbitColors.Paper3),
            )
        }
        Text("Swiping a card sideways only skips it. It never says yes.", style = OrbitText.Body)
    }
}
