package com.luminarasuite.app.feature.orbit

import com.luminarasuite.app.core.network.ActionRequestDetail
import com.luminarasuite.app.core.network.ActionRequestDetailResponse
import com.luminarasuite.app.core.network.ActionRequestListResponse
import com.luminarasuite.app.core.network.ActionRequestRow
import com.luminarasuite.app.core.network.ActivityResponse
import com.luminarasuite.app.core.network.DefaultOrbitRepository
import com.luminarasuite.app.core.network.FakeOrbitApi
import com.luminarasuite.app.core.network.httpError
import com.luminarasuite.app.core.orbit.ApprovalFlow
import com.luminarasuite.app.core.orbit.ApprovalStep
import com.luminarasuite.app.core.orbit.NOTIFICATIONS_DENIED_MESSAGE
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

private class FakePort(
    var on: Boolean = false,
    var permission: Boolean = true,
) : ApprovalNotifyPort {
    var enabledWith: Pair<String?, Set<String>?>? = null
    var disabled = false

    override fun isOn() = on

    override fun hasPermission() = permission

    override fun enable(
        accountKey: String?,
        openIds: Set<String>?,
    ) {
        on = true
        enabledWith = accountKey to openIds
    }

    override fun disable() {
        on = false
        disabled = true
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class OrbitViewModelsTest {
    private val now = 1_000_000L
    private val api = FakeOrbitApi()
    private val port = FakePort()

    @Before
    fun setUp() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun row(
        id: String,
        tool: String,
    ) = ActionRequestRow(id, null, tool, "pending", "tool", now + 600_000)

    private fun detail(
        id: String,
        tool: String,
        truncated: Boolean = false,
    ) = ActionRequestDetail(id, tool, "example.com", "{\"title\":\"x\"}", truncated, "Does a thing", "pending", now + 600_000)

    private fun inbox(vararg requests: Pair<String, String>): InboxViewModel {
        api.requests = { ActionRequestListResponse(requests.map { row(it.first, it.second) }) }
        api.detail = { id -> ActionRequestDetailResponse(detail(id, requests.first { it.first == id }.second, truncated = id == "long")) }
        val vm = InboxViewModel(DefaultOrbitRepository(api), port, accountKey = { "acct" }, now = { now })
        vm.refresh()
        requests.forEach { vm.loadDetail(it.first) }
        return vm
    }

    private fun InboxViewModel.card(id: String) = state.value.cards.first { it.row.id == id }

    @Test
    fun feedWith404ShowsTheEmptyState() {
        api.activity = { throw httpError(404) }
        val home = HomeViewModel(DefaultOrbitRepository(api))
        home.refresh()
        assertEquals(HomeUi.Empty, home.ui.value)
    }

    @Test
    fun feedErrorShowsErrorWithRetryThatRecovers() {
        api.activity = { throw httpError(500) }
        val home = HomeViewModel(DefaultOrbitRepository(api))
        home.refresh()
        assertTrue(home.ui.value is HomeUi.Error)
        api.activity = { ActivityResponse() }
        home.refresh()
        assertEquals(HomeUi.Empty, home.ui.value)
    }

    @Test
    fun oneTapActionIsDecidedOnTheFirstApproveTap() {
        val vm = inbox("r1" to "draft_fix")
        vm.approveTapped("r1")
        assertEquals(listOf("r1" to true), api.decisions)
        assertTrue(vm.state.value.inboxZero)
    }

    @Test
    fun publishNeedsAConfirmAndDoubleTapCannotSkipIt() {
        val vm = inbox("r1" to "prepare_cms_mcp_call")
        vm.approveTapped("r1")
        vm.confirmTapped("r1") // the second tap of a double tap, a few milliseconds later
        assertTrue(api.decisions.isEmpty())
        assertTrue(vm.card("r1").step is ApprovalStep.Confirming)
    }

    @Test
    fun aConfirmAfterThePauseSendsExactlyOneApproval() {
        var clock = now
        api.requests = { ActionRequestListResponse(listOf(row("r1", "prepare_cms_mcp_call"))) }
        api.detail = { ActionRequestDetailResponse(detail("r1", "prepare_cms_mcp_call")) }
        val vm = InboxViewModel(DefaultOrbitRepository(api), port, { "acct" }, now = { clock })
        vm.refresh()
        vm.loadDetail("r1")
        vm.approveTapped("r1")
        clock += ApprovalFlow.CONFIRM_DELAY_MS
        vm.confirmTapped("r1")
        vm.confirmTapped("r1")
        assertEquals(listOf("r1" to true), api.decisions)
    }

    @Test
    fun approveFailureLeavesTheCardPendingWithAnError() {
        api.decision = { _, _ -> throw httpError(500) }
        val vm = inbox("r1" to "draft_fix")
        vm.approveTapped("r1")
        val card = vm.card("r1")
        assertEquals(ApprovalStep.Reviewing, card.step)
        assertNotNull(card.error)
        assertFalse(vm.state.value.inboxZero)
        assertEquals(1, vm.state.value.cards.size)
    }

    @Test
    fun declineFailureAlsoLeavesTheCardPending() {
        api.decision = { _, _ -> throw httpError(500) }
        val vm = inbox("r1" to "draft_fix")
        vm.declineTapped("r1")
        assertEquals(ApprovalStep.Reviewing, vm.card("r1").step)
        assertNotNull(vm.card("r1").error)
    }

    @Test
    fun aTruncatedRequestCanOnlyBeDeclined() {
        val vm = inbox("long" to "draft_fix")
        vm.approveTapped("long")
        assertTrue(api.decisions.isEmpty())
        vm.declineTapped("long")
        assertEquals(listOf("long" to false), api.decisions)
    }

    @Test
    fun approveDoesNothingBeforeTheDetailsHaveLoaded() {
        api.requests = { ActionRequestListResponse(listOf(row("r1", "draft_fix"))) }
        val vm = InboxViewModel(DefaultOrbitRepository(api), port, { "acct" }, now = { now })
        vm.refresh()
        vm.approveTapped("r1")
        assertTrue(api.decisions.isEmpty())
    }

    @Test
    fun skipMovesTheCardToTheBackAndNeverDecides() {
        val vm = inbox("r1" to "draft_fix", "r2" to "draft_fix")
        vm.skip("r1")
        assertEquals(listOf("r2", "r1"), vm.state.value.cards.map { it.row.id })
        assertTrue(api.decisions.isEmpty())
        assertNull(vm.card("r1").error)
    }

    @Test
    fun emptyDeckIsInboxZero() {
        val vm = inbox()
        assertTrue(vm.state.value.inboxZero)
    }

    @Test
    fun deniedNotificationPermissionTurnsTheSwitchOffWithAReason() {
        port.permission = false
        val vm = inbox("r1" to "draft_fix")
        vm.setNotify(true)
        assertTrue(vm.state.value.notify.askingPermission)
        assertNull("nothing is enabled before the person answers", port.enabledWith)
        vm.notifyPermissionResult(granted = false)
        assertFalse(vm.state.value.notify.on)
        assertEquals(NOTIFICATIONS_DENIED_MESSAGE, vm.state.value.notify.message)
        assertNull(port.enabledWith)
    }

    @Test
    fun turningItOnBaselinesTheRequestsThatAlreadyExist() {
        val vm = inbox("r1" to "draft_fix", "r2" to "draft_fix")
        vm.setNotify(true)
        assertTrue(vm.state.value.notify.on)
        assertEquals("acct" to setOf("r1", "r2"), port.enabledWith)
        vm.setNotify(false)
        assertFalse(vm.state.value.notify.on)
        assertTrue(port.disabled)
    }

    @Test
    fun theSwitchStartsOffUntilThePersonTurnsItOn() {
        assertFalse(inbox().state.value.notify.on)
    }
}
