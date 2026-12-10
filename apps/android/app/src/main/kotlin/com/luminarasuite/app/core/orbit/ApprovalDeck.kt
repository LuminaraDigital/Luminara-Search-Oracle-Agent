package com.luminarasuite.app.core.orbit

import com.luminarasuite.app.core.network.ActionRequestDetail
import com.luminarasuite.app.core.network.ActionRequestRow

internal sealed interface DetailState {
    data object Loading : DetailState

    data class Loaded(
        val detail: ActionRequestDetail,
    ) : DetailState

    data class Failed(
        val message: String,
    ) : DetailState
}

/**
 * One request in the deck. [blockReason] says in words why Approve is off, or is null when approving is
 * possible; the view model recomputes it with its own clock whenever the card changes and at every tap.
 */
internal data class DeckCard(
    val row: ActionRequestRow,
    val detail: DetailState = DetailState.Loading,
    val step: ApprovalStep = ApprovalStep.Reviewing(),
    val blockReason: String? = null,
) {
    val loadedDetail: ActionRequestDetail? get() = (detail as? DetailState.Loaded)?.detail
}

/**
 * Brings the deck in line with what the server lists. Cards still listed keep their place and state,
 * cards that vanished leave, and new requests go to the back, soonest to expire first.
 */
internal fun mergeDeck(
    current: List<DeckCard>,
    rows: List<ActionRequestRow>,
): List<DeckCard> {
    val listed = rows.associateBy { it.id }
    val kept = current.mapNotNull { card -> listed[card.row.id]?.let { card.copy(row = it) } }
    val keptIds = kept.map { it.row.id }.toSet()
    val added = rows.filter { it.id !in keptIds }.sortedBy { it.expiresAt }.map { DeckCard(it) }
    return kept + added
}
