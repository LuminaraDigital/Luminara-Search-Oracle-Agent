package com.luminarasuite.app.feature.orbit

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.luminarasuite.app.core.designsystem.OrbitColors
import com.luminarasuite.app.core.designsystem.OrbitRadii
import com.luminarasuite.app.core.network.ActionRequestDetail
import com.luminarasuite.app.core.orbit.ApprovalStep
import com.luminarasuite.app.core.orbit.CrewState
import com.luminarasuite.app.core.orbit.DeckCard
import com.luminarasuite.app.core.orbit.DetailState
import com.luminarasuite.app.core.orbit.SWIPE_THRESHOLD_DP
import com.luminarasuite.app.core.orbit.actionTypeOrUnknown
import com.luminarasuite.app.core.orbit.approveLabel
import com.luminarasuite.app.core.orbit.teammateOf
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * The top card of the deck. A sideways drag can only call [InboxViewModel.skip]: nothing a drag reaches
 * decides a request, and every gesture has a button.
 */
@Composable
internal fun ApprovalCardView(
    card: DeckCard,
    viewModel: InboxViewModel,
) {
    val id = card.row.id
    val type = card.loadedDetail.actionTypeOrUnknown()
    val teammate = teammateOf(card.row.toolName)
    val busy = card.step is ApprovalStep.Submitting
    val thresholdPx = with(LocalDensity.current) { SWIPE_THRESHOLD_DP.dp.toPx() }
    var dragX by remember(id) { mutableFloatStateOf(0f) }

    OrbitSurface(
        needsYou = true,
        modifier =
        Modifier
            .offset { IntOffset(dragX.roundToInt(), 0) }
            .testTag("orbit_deck_card")
            .pointerInput(id, busy) {
                if (busy) return@pointerInput
                // Sideways only, so scrolling the page up and down is never taken by the card.
                detectHorizontalDragGestures(
                    onHorizontalDrag = { change, amount ->
                        change.consume()
                        dragX += amount
                    },
                    onDragEnd = {
                        if (abs(dragX) >= thresholdPx) viewModel.skip(id)
                        dragX = 0f
                    },
                    onDragCancel = { dragX = 0f },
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
        DetailBlock(card.detail, onRetry = { viewModel.loadDetail(id) })
        (card.step as? ApprovalStep.Reviewing)?.error?.let {
            Text(
                it,
                style = OrbitText.Body.copy(color = OrbitColors.Accent2),
                modifier = Polite.testTag("orbit_deck_error"),
            )
        }
        Buttons(card, viewModel)
    }
}

@Composable
private fun DetailBlock(
    detail: DetailState,
    onRetry: () -> Unit,
) {
    when (detail) {
        DetailState.Loading -> CircularProgressIndicator(color = OrbitColors.Accent, modifier = Modifier.padding(8.dp))
        is DetailState.Failed -> {
            Text(detail.message, style = OrbitText.Body, modifier = Polite)
            QuietButton("Try again", onClick = onRetry)
        }
        is DetailState.Loaded -> LoadedDetail(detail.detail)
    }
}

@Composable
private fun LoadedDetail(shown: ActionRequestDetail) {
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
}

@Composable
private fun Buttons(
    card: DeckCard,
    viewModel: InboxViewModel,
) {
    val id = card.row.id
    val step = card.step
    val reviewing = step is ApprovalStep.Reviewing
    val label = approveLabel(card.loadedDetail.actionTypeOrUnknown(), card.loadedDetail?.domain)
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (step is ApprovalStep.Confirming) {
            Text("Check the details above. Then confirm.", style = OrbitText.Body.copy(color = OrbitColors.Ink))
            GoldButton(
                "Yes: $label",
                onClick = { viewModel.confirmTapped(id) },
                modifier = Modifier.fillMaxWidth().testTag("orbit_confirm"),
            )
            QuietButton("Not yet", onClick = { viewModel.cancelConfirm(id) }, modifier = Modifier.fillMaxWidth())
            QuietButton("Decline", onClick = { viewModel.declineTapped(id) }, modifier = Modifier.fillMaxWidth())
        } else {
            GoldButton(
                text = if (step is ApprovalStep.Submitting) "Sending" else label,
                enabled = card.blockReason == null && reviewing,
                onClick = { viewModel.approveTapped(id) },
                modifier = Modifier.fillMaxWidth().testTag("orbit_approve"),
            )
            // Why Approve is off is said in words, not only by its look.
            card.blockReason?.let {
                Text(it, style = OrbitText.Body, modifier = Polite.testTag("orbit_approve_reason"))
            }
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                QuietButton(
                    "Decline",
                    enabled = reviewing,
                    onClick = { viewModel.declineTapped(id) },
                    modifier = Modifier.weight(1f).testTag("orbit_decline"),
                )
                QuietButton(
                    "Skip",
                    enabled = reviewing,
                    onClick = { viewModel.skip(id) },
                    modifier = Modifier.weight(1f).testTag("orbit_skip"),
                )
            }
        }
    }
}
