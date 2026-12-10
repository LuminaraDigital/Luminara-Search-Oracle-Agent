package com.luminarasuite.app.feature.orbit

import android.os.SystemClock
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.luminarasuite.app.core.network.ActionRequestDetail
import com.luminarasuite.app.core.network.ActionRequestRow
import com.luminarasuite.app.core.network.OrbitApiException
import com.luminarasuite.app.core.network.OrbitRepository
import com.luminarasuite.app.core.orbit.ApprovalFlow
import com.luminarasuite.app.core.orbit.ApprovalStep
import com.luminarasuite.app.core.orbit.NotifySwitchState
import com.luminarasuite.app.core.orbit.StepResult
import com.luminarasuite.app.core.orbit.actionTypeOf
import com.luminarasuite.app.core.orbit.canApprove
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** The Android side of "tell me when something needs my OK". The permission is only ever asked from the switch. */
interface ApprovalNotifyPort {
    /** On only when the check is running and the system still allows notifications. */
    fun isOn(): Boolean

    fun hasPermission(): Boolean

    /** Starts the check. [openIds] baselines what already exists; null means take the baseline on the first run. */
    fun enable(
        accountKey: String?,
        openIds: Set<String>?,
    )

    fun disable()
}

sealed interface DetailState {
    data object Loading : DetailState

    data class Loaded(
        val detail: ActionRequestDetail,
    ) : DetailState

    data class Failed(
        val message: String,
    ) : DetailState
}

data class DeckCard(
    val row: ActionRequestRow,
    val detail: DetailState = DetailState.Loading,
    val step: ApprovalStep = ApprovalStep.Reviewing,
    val error: String? = null,
)

data class InboxUiState(
    val loading: Boolean = true,
    val error: String? = null,
    /** Deck order: the first card is the one on top. */
    val cards: List<DeckCard> = emptyList(),
    val notice: String? = null,
    val notify: NotifySwitchState = NotifySwitchState(),
) {
    val inboxZero: Boolean get() = !loading && error == null && cards.isEmpty()
}

const val ALREADY_HANDLED_NOTICE = "Already handled or expired."

/**
 * One per account (the screen keys it). [now] is wall time, for expiry. [elapsed] is a monotonic clock,
 * for the confirm pause; in the app it is SystemClock.elapsedRealtime.
 */
class InboxViewModel(
    private val orbit: OrbitRepository,
    private val notifyPort: ApprovalNotifyPort,
    private val accountKey: String?,
    private val now: () -> Long = System::currentTimeMillis,
    private val elapsed: () -> Long = SystemClock::elapsedRealtime,
) : ViewModel() {
    private val _state = MutableStateFlow(InboxUiState(notify = NotifySwitchState(on = notifyPort.isOn())))
    val state: StateFlow<InboxUiState> = _state.asStateFlow()

    private var refreshJob: Job? = null
    private var enableJob: Job? = null

    /** A newer refresh replaces an older one still in flight. */
    fun refresh() {
        refreshJob?.cancel()
        _state.update { it.copy(loading = it.cards.isEmpty(), error = null) }
        refreshJob =
            viewModelScope.launch {
                orbit.pendingApprovals(now())
                    .onSuccess { rows ->
                        _state.update { current ->
                            val fresh = rows.sortedBy { it.expiresAt }.map { row ->
                                current.cards.firstOrNull { it.row.id == row.id }?.copy(row = row) ?: DeckCard(row)
                            }
                            // Keep the order the person already sees; new requests go to the back.
                            val kept = current.cards.mapNotNull { old -> fresh.firstOrNull { it.row.id == old.row.id } }
                            current.copy(
                                loading = false,
                                cards =
                                kept + fresh.filter { f -> kept.none { it.row.id == f.row.id } },
                            )
                        }
                    }
                    .onFailure { err ->
                        _state.update { it.copy(loading = false, error = err.message ?: "Could not load your Inbox.") }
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
                    updateCard(id) {
                        it.copy(
                            detail = DetailState.Failed(
                                e.message ?: "Could not read this request.",
                            ),
                        )
                    }
                }
        }
    }

    /** Skipping moves the card to the back of the deck and cancels an open confirm. It decides nothing. */
    fun skip(id: String) {
        _state.update { s ->
            val card = s.cards.firstOrNull { it.row.id == id } ?: return@update s
            if (card.step is ApprovalStep.Submitting) {
                s
            } else {
                s.copy(cards = s.cards.filterNot { it.row.id == id } + card.copy(step = ApprovalStep.Reviewing))
            }
        }
    }

    fun approveTapped(id: String) {
        val card = card(id) ?: return
        val detail = (card.detail as? DetailState.Loaded)?.detail
        // Expiry is checked at the tap, not when the details loaded.
        val result =
            ApprovalFlow.approveTapped(card.step, canApprove(detail, now()), actionTypeOf(card.row.toolName), elapsed())
        applyStep(id, result, approve = true)
    }

    fun confirmTapped(id: String) {
        val card = card(id) ?: return
        applyStep(id, ApprovalFlow.confirmTapped(card.step, elapsed()), approve = true)
    }

    fun cancelConfirm(id: String) {
        updateCard(id) { it.copy(step = ApprovalFlow.cancelConfirm(it.step)) }
    }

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
        updateCard(id) { it.copy(step = result.step, error = if (result.submit) null else it.error) }
        if (!result.submit) return
        viewModelScope.launch {
            orbit.decide(id, approve)
                .onSuccess {
                    _state.update { s ->
                        s.copy(
                            cards = s.cards.filterNot { it.row.id == id },
                            notice =
                            if (approve) {
                                "Approved. Your teammate will go ahead."
                            } else {
                                "Declined. Nothing was run."
                            },
                        )
                    }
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
            _state.update { s ->
                s.copy(cards = s.cards.filterNot { it.row.id == id }, notice = ALREADY_HANDLED_NOTICE)
            }
            refresh()
        } else {
            // Still undecided: back to reviewing, with the reason.
            updateCard(id) { it.copy(step = ApprovalFlow.failed(), error = e.message ?: "Could not send your answer.") }
        }
    }

    fun dismissNotice() = _state.update { it.copy(notice = null) }

    /** The switch. When [NotifySwitchState.askingPermission] turns true the screen asks the system. */
    fun setNotify(wantOn: Boolean) {
        val next = _state.value.notify.toggled(wantOn, notifyPort.hasPermission())
        if (!wantOn) {
            // Off wins over an enable that is still waiting on the network.
            enableJob?.cancel()
            notifyPort.disable()
        }
        _state.update { it.copy(notify = next) }
        if (next.on) startNotifying()
    }

    fun notifyPermissionResult(granted: Boolean) {
        val next = _state.value.notify.permissionResult(granted)
        _state.update { it.copy(notify = next) }
        if (next.on) startNotifying()
    }

    private fun startNotifying() {
        enableJob?.cancel()
        enableJob =
            viewModelScope.launch {
                // What is open right now counts as already seen. If it cannot be read, the first
                // background run takes the baseline.
                val ids = orbit.pendingApprovals(now()).getOrNull()?.map { it.id }?.toSet()
                // The switch may have been turned off while that call was in flight.
                if (_state.value.notify.on) notifyPort.enable(accountKey, ids)
            }
    }

    private fun card(id: String): DeckCard? = _state.value.cards.firstOrNull { it.row.id == id }

    private fun updateCard(
        id: String,
        change: (DeckCard) -> DeckCard,
    ) = _state.update { s -> s.copy(cards = s.cards.map { if (it.row.id == id) change(it) else it }) }
}
