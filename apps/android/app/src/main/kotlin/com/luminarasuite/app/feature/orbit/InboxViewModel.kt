package com.luminarasuite.app.feature.orbit

import android.os.SystemClock
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.luminarasuite.app.core.network.OrbitApiException
import com.luminarasuite.app.core.network.OrbitRepository
import com.luminarasuite.app.core.orbit.ApprovalFlow
import com.luminarasuite.app.core.orbit.ApprovalNotifyPort
import com.luminarasuite.app.core.orbit.ApprovalStep
import com.luminarasuite.app.core.orbit.DeckCard
import com.luminarasuite.app.core.orbit.DetailState
import com.luminarasuite.app.core.orbit.NotifySwitchState
import com.luminarasuite.app.core.orbit.StepResult
import com.luminarasuite.app.core.orbit.actionTypeOrUnknown
import com.luminarasuite.app.core.orbit.approveBlockReason
import com.luminarasuite.app.core.orbit.mergeDeck
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** What the Inbox shows. A deck with no cards is "inbox zero". */
internal sealed interface InboxContent {
    data object Loading : InboxContent

    data class Error(
        val message: String,
    ) : InboxContent

    /** The first card is the one on top. */
    data class Deck(
        val cards: List<DeckCard>,
    ) : InboxContent
}

/** The content plus the two things shown above it whatever the content is. */
internal data class InboxUiState(
    val content: InboxContent = InboxContent.Loading,
    val notice: String? = null,
    val notify: NotifySwitchState = NotifySwitchState.Off(),
) {
    val cards: List<DeckCard> get() = (content as? InboxContent.Deck)?.cards.orEmpty()
}

internal const val ALREADY_HANDLED_NOTICE = "Already handled or expired."
private const val APPROVED_NOTICE = "Approved. Your teammate will go ahead."
private const val DECLINED_NOTICE = "Declined. Nothing was run."

/**
 * One per account (the screen keys it). [now] is wall time, for expiry. [elapsed] is a monotonic clock,
 * for the confirm pause; in the app it is SystemClock.elapsedRealtime.
 */
internal class InboxViewModel(
    private val orbit: OrbitRepository,
    private val notifyPort: ApprovalNotifyPort,
    private val accountKey: String?,
    private val now: () -> Long = System::currentTimeMillis,
    private val elapsed: () -> Long = SystemClock::elapsedRealtime,
) : ViewModel() {
    private val _state =
        MutableStateFlow(
            InboxUiState(notify = if (notifyPort.isOn()) NotifySwitchState.On else NotifySwitchState.Off()),
        )
    val state: StateFlow<InboxUiState> = _state.asStateFlow()

    private var refreshJob: Job? = null
    private var enableJob: Job? = null

    /** A newer refresh replaces an older one still in flight. */
    fun refresh() {
        refreshJob?.cancel()
        change { if (it.content is InboxContent.Deck) it else it.copy(content = InboxContent.Loading) }
        refreshJob =
            viewModelScope.launch {
                orbit.pendingApprovals(now())
                    .onSuccess { rows -> change { it.copy(content = InboxContent.Deck(mergeDeck(it.cards, rows))) } }
                    .onFailure { e ->
                        change { it.copy(content = InboxContent.Error(e.message ?: "Could not load your Inbox.")) }
                    }
            }
    }

    /** Reads the redacted details of one request. The approve button stays off until this has loaded. */
    fun loadDetail(id: String) {
        val card = card(id) ?: return
        if (card.detail is DetailState.Loaded) return
        updateCard(id) { it.copy(detail = DetailState.Loading) }
        viewModelScope.launch {
            orbit.approvalDetail(id)
                .onSuccess { d -> updateCard(id) { it.copy(detail = DetailState.Loaded(d)) } }
                .onFailure { e ->
                    updateCard(id) { it.copy(detail = DetailState.Failed(e.message ?: "Could not read this request.")) }
                }
        }
    }

    /** Skipping moves the card to the back of the deck and cancels an open confirm. It decides nothing. */
    fun skip(id: String) {
        val card = card(id)?.takeUnless { it.step is ApprovalStep.Submitting } ?: return
        setCards { cards -> cards.filterNot { it.row.id == id } + card.copy(step = ApprovalStep.Reviewing()) }
    }

    fun approveTapped(id: String) {
        val card = card(id) ?: return
        // The reason is worked out again now, so a request that expired since it loaded cannot be approved.
        val allowed = reasonFor(card) == null
        val type = card.loadedDetail.actionTypeOrUnknown()
        applyStep(id, ApprovalFlow.approveTapped(card.step, allowed, type, elapsed()), approve = true)
    }

    fun confirmTapped(id: String) {
        val card = card(id) ?: return
        applyStep(id, ApprovalFlow.confirmTapped(card.step, elapsed()), approve = true)
    }

    fun cancelConfirm(id: String) = updateCard(id) { it.copy(step = ApprovalFlow.cancelConfirm(it.step)) }

    /** Decline is one tap from the review or from the confirm step. */
    fun declineTapped(id: String) {
        val card = card(id) ?: return
        applyStep(id, ApprovalFlow.declineTapped(card.step), approve = false)
    }

    private fun applyStep(
        id: String,
        result: StepResult,
        approve: Boolean,
    ) {
        updateCard(id) { it.copy(step = result.step) }
        if (!result.submit) return
        viewModelScope.launch {
            orbit.decide(id, approve)
                .onSuccess {
                    val notice = if (approve) APPROVED_NOTICE else DECLINED_NOTICE
                    setCards(notice) { cards -> cards.filterNot { it.row.id == id } }
                }
                .onFailure { e -> decisionFailed(id, e) }
        }
    }

    private fun decisionFailed(
        id: String,
        e: Throwable,
    ) {
        if ((e as? OrbitApiException)?.requestIsDead == true) {
            // Someone else decided it, or it expired. Drop the card and show what is really left.
            setCards(ALREADY_HANDLED_NOTICE) { cards -> cards.filterNot { it.row.id == id } }
            refresh()
        } else {
            // Still undecided: back to reviewing, with the reason.
            updateCard(id) { it.copy(step = ApprovalFlow.failed(e.message ?: "Could not send your answer.")) }
        }
    }

    fun dismissNotice() = change { it.copy(notice = null) }

    /** The switch. When it moves to [NotifySwitchState.AskingPermission] the screen asks the system. */
    fun setNotify(wantOn: Boolean) {
        if (wantOn) {
            applyNotify(_state.value.notify.turnedOn(notifyPort.hasPermission()))
        } else {
            // Off wins over an enable that is still waiting on the network.
            enableJob?.cancel()
            notifyPort.disable()
            applyNotify(NotifySwitchState.Off())
        }
    }

    fun notifyPermissionResult(granted: Boolean) = applyNotify(_state.value.notify.permissionResult(granted))

    private fun applyNotify(next: NotifySwitchState) {
        change { it.copy(notify = next) }
        if (next == NotifySwitchState.On) startNotifying()
    }

    private fun startNotifying() {
        enableJob?.cancel()
        enableJob =
            viewModelScope.launch {
                // What is open right now counts as already seen. If it cannot be read, the first
                // background run takes the baseline.
                val ids = orbit.pendingApprovals(now()).getOrNull()?.map { it.id }?.toSet()
                // The switch may have been turned off while that call was in flight.
                if (_state.value.notify == NotifySwitchState.On) notifyPort.enable(accountKey, ids)
            }
    }

    private fun card(id: String): DeckCard? = _state.value.cards.firstOrNull { it.row.id == id }

    private fun reasonFor(card: DeckCard): String? =
        approveBlockReason(card.loadedDetail, loading = card.detail is DetailState.Loading, now = now())

    private fun setCards(
        notice: String? = null,
        transform: (List<DeckCard>) -> List<DeckCard>,
    ) = change { s ->
        val deck = s.content as? InboxContent.Deck ?: return@change s
        s.copy(content = InboxContent.Deck(transform(deck.cards)), notice = notice ?: s.notice)
    }

    private fun updateCard(
        id: String,
        edit: (DeckCard) -> DeckCard,
    ) = setCards { cards -> cards.map { if (it.row.id == id) edit(it) else it } }

    /** Every change refreshes each card's block reason, so it never goes stale beside its details. */
    private fun change(edit: (InboxUiState) -> InboxUiState) =
        _state.update { s ->
            val next = edit(s)
            val deck = next.content as? InboxContent.Deck ?: return@update next
            next.copy(content = InboxContent.Deck(deck.cards.map { it.copy(blockReason = reasonFor(it)) }))
        }
}
