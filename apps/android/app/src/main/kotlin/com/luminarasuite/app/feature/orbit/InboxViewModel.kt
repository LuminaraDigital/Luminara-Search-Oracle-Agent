package com.luminarasuite.app.feature.orbit

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.luminarasuite.app.core.network.ActionRequestDetail
import com.luminarasuite.app.core.network.ActionRequestRow
import com.luminarasuite.app.core.network.OrbitRepository
import com.luminarasuite.app.core.orbit.ApprovalFlow
import com.luminarasuite.app.core.orbit.ApprovalStep
import com.luminarasuite.app.core.orbit.NotifySwitchState
import com.luminarasuite.app.core.orbit.StepResult
import com.luminarasuite.app.core.orbit.actionTypeOf
import com.luminarasuite.app.core.orbit.canApprove
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** The Android side of "tell me when something needs my OK". The permission is only ever asked from the switch. */
interface ApprovalNotifyPort {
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

class InboxViewModel(
    private val orbit: OrbitRepository,
    private val notifyPort: ApprovalNotifyPort,
    private val accountKey: suspend () -> String?,
    private val now: () -> Long = System::currentTimeMillis,
) : ViewModel() {
    private val _state = MutableStateFlow(InboxUiState(notify = NotifySwitchState(on = notifyPort.isOn())))
    val state: StateFlow<InboxUiState> = _state.asStateFlow()

    fun refresh() {
        _state.update { it.copy(loading = it.cards.isEmpty(), error = null) }
        viewModelScope.launch {
            orbit.pendingApprovals(now())
                .onSuccess { rows ->
                    _state.update { current ->
                        val known = current.cards.associateBy { it.row.id }
                        // Soonest to expire first, so the card that needs you most is on top.
                        val fresh = rows.sortedBy { it.expiresAt }.map { known[it.id]?.copy(row = it) ?: DeckCard(it) }
                        val kept = current.cards.mapNotNull { old -> fresh.firstOrNull { it.row.id == old.row.id } }
                        current.copy(loading = false, cards = kept + fresh.filter { f -> kept.none { it.row.id == f.row.id } })
                    }
                }
                .onFailure { err ->
                    _state.update { it.copy(loading = false, error = err.message ?: "Could not load your Inbox.") }
                }
        }
    }

    /** Reads the redacted details of one request. The approve button stays off until this has loaded. */
    fun loadDetail(id: String) {
        val card = _state.value.cards.firstOrNull { it.row.id == id } ?: return
        if (card.detail is DetailState.Loaded) return
        updateCard(id) { it.copy(detail = DetailState.Loading) }
        viewModelScope.launch {
            orbit.approvalDetail(id)
                .onSuccess { d -> updateCard(id) { it.copy(detail = DetailState.Loaded(d)) } }
                .onFailure { e -> updateCard(id) { it.copy(detail = DetailState.Failed(e.message ?: "Could not read this request.")) } }
        }
    }

    /** Skipping moves the card to the back of the deck. It decides nothing. */
    fun skip(id: String) {
        _state.update { s ->
            val card = s.cards.firstOrNull { it.row.id == id } ?: return@update s
            if (card.step is ApprovalStep.Submitting) s else s.copy(cards = s.cards.filterNot { it.row.id == id } + card)
        }
    }

    fun approveTapped(id: String) {
        val card = card(id) ?: return
        val detail = (card.detail as? DetailState.Loaded)?.detail
        val result =
            ApprovalFlow.approveTapped(card.step, canApprove(detail, now()), actionTypeOf(card.row.toolName), now())
        applyStep(id, result, approve = true)
    }

    fun confirmTapped(id: String) {
        val card = card(id) ?: return
        applyStep(id, ApprovalFlow.confirmTapped(card.step, now()), approve = true)
    }

    fun cancelConfirm(id: String) {
        updateCard(id) { it.copy(step = ApprovalFlow.cancelConfirm(it.step)) }
    }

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
                            notice = if (approve) "Approved. Your teammate will go ahead." else "Declined. Nothing was run.",
                        )
                    }
                }
                .onFailure { e ->
                    // Still undecided: back to reviewing, with the reason.
                    updateCard(id) { it.copy(step = ApprovalFlow.failed(), error = e.message ?: "Could not send your answer.") }
                }
        }
    }

    fun dismissNotice() = _state.update { it.copy(notice = null) }

    /** The switch. Returns nothing: when [NotifySwitchState.askingPermission] turns true the screen asks the system. */
    fun setNotify(wantOn: Boolean) {
        val next = _state.value.notify.toggled(wantOn, notifyPort.hasPermission())
        if (!wantOn) notifyPort.disable()
        if (next.on) startNotifying()
        _state.update { it.copy(notify = next) }
    }

    fun notifyPermissionResult(granted: Boolean) {
        val next = _state.value.notify.permissionResult(granted)
        if (next.on) startNotifying()
        _state.update { it.copy(notify = next) }
    }

    private fun startNotifying() {
        viewModelScope.launch {
            // What is open right now counts as already seen. If it cannot be read, the first background run takes the baseline.
            val ids = orbit.pendingApprovals(now()).getOrNull()?.map { it.id }?.toSet()
            notifyPort.enable(accountKey(), ids)
        }
    }

    private fun card(id: String): DeckCard? = _state.value.cards.firstOrNull { it.row.id == id }

    private fun updateCard(
        id: String,
        change: (DeckCard) -> DeckCard,
    ) = _state.update { s -> s.copy(cards = s.cards.map { if (it.row.id == id) change(it) else it }) }
}
