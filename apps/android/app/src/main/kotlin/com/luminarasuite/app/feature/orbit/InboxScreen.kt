package com.luminarasuite.app.feature.orbit

import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.luminarasuite.app.core.designsystem.OrbitColors
import com.luminarasuite.app.core.network.ActionRequestDetail
import com.luminarasuite.app.core.designsystem.OrbitRadii
import com.luminarasuite.app.core.orbit.ActionType
import com.luminarasuite.app.core.orbit.ApprovalStep
import com.luminarasuite.app.core.orbit.CrewState
import com.luminarasuite.app.core.orbit.SwipeOutcome
import com.luminarasuite.app.core.orbit.Teammate
import com.luminarasuite.app.core.orbit.actionTypeOf
import com.luminarasuite.app.core.orbit.approveLabel
import com.luminarasuite.app.core.orbit.canApprove
import com.luminarasuite.app.core.orbit.swipeOutcome
import com.luminarasuite.app.core.orbit.teammateOf
import kotlin.math.roundToInt

/** Inbox: what is waiting for your OK, one card at a time. Swiping only skips; every gesture has a button. */
@Composable
fun InboxScreen(viewModel: InboxViewModel) {
    val state by viewModel.state.collectAsState()
    LaunchedEffect(Unit) { viewModel.refresh() }
    val permission =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            viewModel.notifyPermissionResult(granted)
        }
    LaunchedEffect(state.notify.askingPermission) {
        if (state.notify.askingPermission) {
            // Only phones on Android 13 or later ask; the ViewModel never reports "asking" on older ones.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                permission.launch(Manifest.permission.POST_NOTIFICATIONS)
            } else {
                viewModel.notifyPermissionResult(granted = true)
            }
        }
    }

    Column(
        modifier = Modifier.fillMaxSize().padding(horizontal = OrbitGutter, vertical = 24.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Text("Inbox", style = OrbitText.Display)
        NotifyRow(state.notify.on, state.notify.message, onChange = viewModel::setNotify)
        state.notice?.let { notice ->
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(notice, style = OrbitText.Body.copy(color = OrbitColors.Accent2), modifier = Modifier.weight(1f).testTag("orbit_inbox_notice"))
                QuietButton("OK", onClick = viewModel::dismissNotice)
            }
        }
        when {
            state.loading ->
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(color = OrbitColors.Accent)
                }
            state.error != null ->
                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text("Could not load your Inbox", style = OrbitText.Question)
                    Text(state.error.orEmpty(), style = OrbitText.Body)
                    GoldButton("Try again", onClick = viewModel::refresh, modifier = Modifier.testTag("orbit_inbox_retry"))
                }
            state.inboxZero -> InboxZero(onCheckAgain = viewModel::refresh)
            else -> Deck(state, viewModel)
        }
    }
}

@Composable
private fun NotifyRow(
    on: Boolean,
    message: String?,
    onChange: (Boolean) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("Tell me when something needs my OK", style = OrbitText.Body.copy(color = OrbitColors.Ink), modifier = Modifier.weight(1f))
            Switch(
                checked = on,
                onCheckedChange = onChange,
                colors =
                SwitchDefaults.colors(
                    checkedThumbColor = OrbitColors.AccentInk,
                    checkedTrackColor = OrbitColors.Accent,
                    uncheckedThumbColor = OrbitColors.Ink2,
                    uncheckedTrackColor = OrbitColors.Paper3,
                ),
                modifier = Modifier.testTag("orbit_notify_switch"),
            )
        }
        if (message != null) Text(message, style = OrbitText.Body.copy(color = OrbitColors.Accent2), modifier = Modifier.testTag("orbit_notify_message"))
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
    state: InboxUiState,
    viewModel: InboxViewModel,
) {
    val top = state.cards.first()
    LaunchedEffect(top.row.id) { viewModel.loadDetail(top.row.id) }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(
            "${state.cards.size} waiting for you",
            style = OrbitText.Label,
            modifier = Modifier.semantics { contentDescription = "${state.cards.size} requests waiting for you" },
        )
        ApprovalCardView(top, viewModel)
        // The next card shows as an edge under this one, so it reads as a deck. It is not interactive.
        if (state.cards.size > 1) {
            Box(
                Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp)
                    .heightIn(min = 12.dp, max = 12.dp)
                    .clip(RoundedCornerShape(bottomStart = OrbitRadii.OrbitLg, bottomEnd = OrbitRadii.OrbitLg))
                    .background(OrbitColors.Paper3),
            )
        }
        Text("Swiping a card only skips it. It never says yes.", style = OrbitText.Body)
    }
}

@Composable
private fun ApprovalCardView(
    card: DeckCard,
    viewModel: InboxViewModel,
) {
    val id = card.row.id
    val type = actionTypeOf(card.row.toolName)
    val teammate = teammateOf(card.row.toolName)
    val detail = (card.detail as? DetailState.Loaded)?.detail
    val busy = card.step is ApprovalStep.Submitting
    var dragX by remember(id) { mutableFloatStateOf(0f) }
    var dragY by remember(id) { mutableFloatStateOf(0f) }

    OrbitSurface(
        needsYou = true,
        modifier =
        Modifier
            .offset { IntOffset(dragX.roundToInt(), 0) }
            .testTag("orbit_deck_card")
            .pointerInput(id, busy) {
                if (busy) return@pointerInput
                detectDragGestures(
                    onDrag = { change, amount ->
                        change.consume()
                        dragX += amount.x
                        dragY += amount.y
                    },
                    onDragEnd = {
                        // A swipe can skip. There is no code path from here to approve.
                        if (swipeOutcome(dragX, dragY) == SwipeOutcome.SKIP) viewModel.skip(id)
                        dragX = 0f
                        dragY = 0f
                    },
                    onDragCancel = {
                        dragX = 0f
                        dragY = 0f
                    },
                )
            },
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            if (teammate != null) CrewCharacter(teammate, CrewState.NEEDS_YOU, animate = true)
            Column(Modifier.weight(1f)) {
                Text(teammate?.displayName ?: "A teammate", style = OrbitText.Label)
                Text("wants your OK: ${type.label.lowercase()}", style = OrbitText.Title)
            }
        }
        DetailBlock(card, detail, onRetry = { viewModel.loadDetail(id) })
        card.error?.let { Text(it, style = OrbitText.Body.copy(color = OrbitColors.Accent2), modifier = Modifier.testTag("orbit_deck_error")) }
        Buttons(card, type, detail, viewModel)
    }
}

@Composable
private fun DetailBlock(
    card: DeckCard,
    detail: ActionRequestDetail?,
    onRetry: () -> Unit,
) {
    when (val d = card.detail) {
        DetailState.Loading -> CircularProgressIndicator(color = OrbitColors.Accent, modifier = Modifier.padding(8.dp))
        is DetailState.Failed -> {
            Text(d.message, style = OrbitText.Body)
            QuietButton("Try again", onClick = onRetry)
        }
        is DetailState.Loaded -> {
            val shown = detail ?: return
            if (shown.consequence.isNotBlank()) Text(shown.consequence, style = OrbitText.Body.copy(color = OrbitColors.Ink))
            Text("Site: ${shown.domain ?: "not set"}", style = OrbitText.Body)
            Text("Details", style = OrbitText.Label)
            Box(
                Modifier
                    .fillMaxWidth()
                    .heightIn(max = 180.dp)
                    .clip(RoundedCornerShape(OrbitRadii.OrbitSm))
                    .background(OrbitColors.Paper)
                    .verticalScroll(rememberScrollState())
                    .padding(12.dp),
            ) {
                Text(
                    shown.args.ifBlank { "No details were sent." },
                    style = OrbitText.Body.copy(fontFamily = FontFamily.Monospace, fontSize = 12.sp, color = OrbitColors.Ink),
                    modifier = Modifier.testTag("orbit_deck_args"),
                )
            }
            if (shown.argsTruncated) {
                Text(
                    "This request is too long to show in full here, so you can only decline it.",
                    style = OrbitText.Body.copy(color = OrbitColors.Accent2),
                    modifier = Modifier.testTag("orbit_deck_truncated"),
                )
            }
        }
    }
}

@Composable
private fun Buttons(
    card: DeckCard,
    type: ActionType,
    detail: ActionRequestDetail?,
    viewModel: InboxViewModel,
) {
    val id = card.row.id
    val step = card.step
    val ready = canApprove(detail, System.currentTimeMillis())
    val label = approveLabel(type, detail?.domain)
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        when (step) {
            is ApprovalStep.Confirming -> {
                Text("Check the details above. Then confirm.", style = OrbitText.Body.copy(color = OrbitColors.Ink))
                GoldButton("Yes: $label", onClick = { viewModel.confirmTapped(id) }, modifier = Modifier.fillMaxWidth().testTag("orbit_confirm"))
                QuietButton("Not yet", onClick = { viewModel.cancelConfirm(id) }, modifier = Modifier.fillMaxWidth())
            }
            else -> {
                GoldButton(
                    text = if (step is ApprovalStep.Submitting) "Sending" else label,
                    enabled = ready && step is ApprovalStep.Reviewing,
                    onClick = { viewModel.approveTapped(id) },
                    modifier = Modifier.fillMaxWidth().testTag("orbit_approve"),
                )
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                    QuietButton("Decline", enabled = step is ApprovalStep.Reviewing, onClick = { viewModel.declineTapped(id) }, modifier = Modifier.weight(1f).testTag("orbit_decline"))
                    QuietButton("Skip", enabled = step is ApprovalStep.Reviewing, onClick = { viewModel.skip(id) }, modifier = Modifier.weight(1f).testTag("orbit_skip"))
                }
            }
        }
    }
}
