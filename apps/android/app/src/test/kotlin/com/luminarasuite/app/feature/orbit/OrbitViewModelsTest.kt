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
import com.luminarasuite.app.core.orbit.ApprovalNotifyPort
import com.luminarasuite.app.core.orbit.ApprovalStep
import com.luminarasuite.app.core.orbit.DeckCard
import com.luminarasuite.app.core.orbit.NOTIFICATIONS_DENIED_MESSAGE
import com.luminarasuite.app.core.orbit.NotifySwitchState
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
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
    private var elapsedClock = 5_000L
    private var wallClock = now

    @Before
    fun setUp() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun row(id: String) = ActionRequestRow(id, null, "some_tool", "pending", "tool", now + 600_000)

    private fun detail(
        id: String,
        actionType: String?,
        truncated: Boolean = false,
    ) = ActionRequestDetail(
        id = id,
        toolName = "some_tool",
        domain = "example.com",
        args = "{\"title\":\"x\"}",
        argsTruncated = truncated,
        consequence = "Does a thing",
        status = "pending",
        expiresAt = now + 600_000,
        actionType = actionType,
    )

    /** Each request is an id and the `actionType` the server sends for it (null: the field is absent). */
    private fun newInbox() = InboxViewModel(DefaultOrbitRepository(api), port, "acct", { wallClock }, { elapsedClock })

    private fun inbox(vararg requests: Pair<String, String?>): InboxViewModel {
        api.requests = { ActionRequestListResponse(requests.map { row(it.first) }) }
        api.detail =
            { id -> ActionRequestDetailResponse(detail(id, requests.first { it.first == id }.second, id == "long")) }
        val vm = newInbox()
        vm.refresh()
        requests.forEach { vm.loadDetail(it.first) }
        return vm
    }

    private fun InboxViewModel.card(id: String): DeckCard = state.value.cards.first { it.row.id == id }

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
    fun aDraftIsDecidedOnTheFirstApproveTap() {
        val vm = inbox("r1" to "draft")
        vm.approveTapped("r1")
        assertEquals(listOf("r1" to true), api.decisions)
        assertTrue((vm.state.value.content as InboxContent.Deck).cards.isEmpty())
    }

    @Test
    fun everyOtherTypeAndAnAbsentTypeNeedsAConfirmStep() {
        listOf("publish", "spend", "send", "delete", "weird", null).forEach { type ->
            api.decisions.clear()
            val vm = inbox("r1" to type)
            vm.approveTapped("r1")
            assertTrue("$type", api.decisions.isEmpty())
            assertTrue("$type", vm.card("r1").step is ApprovalStep.Confirming)
        }
    }

    @Test
    fun aConfirmCannotBeSkippedByADoubleTap() {
        val vm = inbox("r1" to "publish")
        vm.approveTapped("r1")
        vm.confirmTapped("r1") // the second tap of a double tap, a few milliseconds later
        assertTrue(api.decisions.isEmpty())
        assertTrue(vm.card("r1").step is ApprovalStep.Confirming)
    }

    @Test
    fun aConfirmAfterThePauseSendsExactlyOneApproval() {
        val vm = inbox("r1" to "publish")
        vm.approveTapped("r1")
        elapsedClock += ApprovalFlow.CONFIRM_DELAY_MS
        vm.confirmTapped("r1")
        vm.confirmTapped("r1")
        assertEquals(listOf("r1" to true), api.decisions)
    }

    @Test
    fun approveFailureLeavesTheCardPendingWithItsErrorInTheStep() {
        api.decision = { _, _ -> throw httpError(500) }
        val vm = inbox("r1" to "draft")
        vm.approveTapped("r1")
        val step = vm.card("r1").step
        assertTrue(step is ApprovalStep.Reviewing)
        assertNotNull((step as ApprovalStep.Reviewing).error)
        assertEquals(1, vm.state.value.cards.size)
    }

    @Test
    fun declineFailureAlsoLeavesTheCardPending() {
        api.decision = { _, _ -> throw httpError(500) }
        val vm = inbox("r1" to "draft")
        vm.declineTapped("r1")
        assertNotNull((vm.card("r1").step as ApprovalStep.Reviewing).error)
    }

    @Test
    fun aTruncatedRequestCanOnlyBeDeclinedAndSaysWhy() {
        val vm = inbox("long" to "draft")
        assertEquals("Too long to review here: decline only", vm.card("long").blockReason)
        vm.approveTapped("long")
        assertTrue(api.decisions.isEmpty())
        vm.declineTapped("long")
        assertEquals(listOf("long" to false), api.decisions)
    }

    @Test
    fun approveDoesNothingBeforeTheDetailsHaveLoaded() {
        api.requests = { ActionRequestListResponse(listOf(row("r1"))) }
        api.detail = { throw httpError(500) }
        val vm = newInbox()
        vm.refresh()
        vm.loadDetail("r1")
        assertEquals("Could not load the details. Try again.", vm.card("r1").blockReason)
        vm.approveTapped("r1")
        assertTrue(api.decisions.isEmpty())
    }

    @Test
    fun theBlockReasonIsClearWhenTheDetailsAreWhole() {
        assertNull(inbox("r1" to "draft").card("r1").blockReason)
    }

    @Test
    fun declineWorksFromTheConfirmStep() {
        val vm = inbox("r1" to "publish")
        vm.approveTapped("r1")
        assertTrue(vm.card("r1").step is ApprovalStep.Confirming)
        vm.declineTapped("r1")
        assertEquals(listOf("r1" to false), api.decisions)
    }

    @Test
    fun skipWhileConfirmingGoesBackToReviewing() {
        val vm = inbox("r1" to "publish", "r2" to "draft")
        vm.approveTapped("r1")
        vm.skip("r1")
        assertEquals(ApprovalStep.Reviewing(), vm.card("r1").step)
        assertTrue(api.decisions.isEmpty())
    }

    @Test
    fun skipMovesTheCardToTheBackAndNeverDecidesInAnyStep() {
        val vm = inbox("r1" to "draft", "r2" to "publish")
        vm.skip("r1")
        assertEquals(listOf("r2", "r1"), vm.state.value.cards.map { it.row.id })
        // Not from Reviewing, not from Confirming: a swipe only ever calls skip, and skip decides nothing.
        vm.approveTapped("r2")
        vm.skip("r2")
        vm.skip("r2")
        assertTrue(api.decisions.isEmpty())
    }

    @Test
    fun aDeadRequestOn404Or409IsRemovedAndExplained() {
        val failures =
            listOf(
                httpError(404, """{"code":"NOT_FOUND"}"""),
                httpError(409, """{"code":"ALREADY_DECIDED"}"""),
                httpError(409, """{"code":"EXPIRED"}"""),
            )
        failures.forEach { failure ->
            api.decisions.clear()
            val vm = inbox("r1" to "draft")
            // The server no longer lists it, so the refresh after the failure comes back empty.
            api.decision = { _, _ ->
                api.requests = { ActionRequestListResponse() }
                throw failure
            }
            vm.approveTapped("r1")
            assertEquals(ALREADY_HANDLED_NOTICE, vm.state.value.notice)
            assertTrue(vm.state.value.cards.none { it.row.id == "r1" })
        }
    }

    @Test
    fun aTooLongAnswerKeepsTheCard() {
        api.decision = { _, _ -> throw httpError(409, """{"code":"TOO_LONG_TO_REVIEW","error":"Too long"}""") }
        val vm = inbox("r1" to "draft")
        vm.approveTapped("r1")
        assertEquals(1, vm.state.value.cards.size)
        assertEquals("Too long", (vm.card("r1").step as ApprovalStep.Reviewing).error)
    }

    @Test
    fun expiryBetweenLoadAndTapIsCheckedAtTapTime() {
        val vm = inbox("r1" to "draft")
        assertNull(vm.card("r1").blockReason)
        wallClock = now + 700_000
        vm.approveTapped("r1")
        assertTrue(api.decisions.isEmpty())
        assertEquals("This request has expired: decline only", vm.card("r1").blockReason)
    }

    @Test
    fun emptyDeckIsInboxZero() {
        val vm = inbox()
        assertEquals(InboxContent.Deck(emptyList()), vm.state.value.content)
    }

    @Test
    fun aFailedRefreshIsAnErrorNotAStaleDeck() {
        api.requests = { throw httpError(500) }
        val vm = newInbox()
        vm.refresh()
        assertTrue(vm.state.value.content is InboxContent.Error)
    }

    @Test
    fun deniedNotificationPermissionTurnsTheSwitchOffWithAReason() {
        port.permission = false
        val vm = inbox("r1" to "draft")
        vm.setNotify(true)
        assertEquals(NotifySwitchState.AskingPermission, vm.state.value.notify)
        assertNull("nothing is enabled before the person answers", port.enabledWith)
        vm.notifyPermissionResult(granted = false)
        assertEquals(NotifySwitchState.Off(NOTIFICATIONS_DENIED_MESSAGE), vm.state.value.notify)
        assertNull(port.enabledWith)
    }

    @Test
    fun turningItOnBaselinesTheRequestsThatAlreadyExist() {
        val vm = inbox("r1" to "draft", "r2" to "draft")
        vm.setNotify(true)
        assertEquals(NotifySwitchState.On, vm.state.value.notify)
        assertEquals("acct" to setOf("r1", "r2"), port.enabledWith)
        vm.setNotify(false)
        assertEquals(NotifySwitchState.Off(), vm.state.value.notify)
        assertTrue(port.disabled)
    }

    @Test
    fun theSwitchStartsOffUntilThePersonTurnsItOn() {
        assertEquals(NotifySwitchState.Off(), inbox().state.value.notify)
    }

    @Test
    fun switchingOffDuringAnInFlightEnableKeepsItOff() {
        val gate = CompletableDeferred<Unit>()
        api.requestsGate = gate
        val vm = newInbox()
        vm.setNotify(true) // waits on the list call
        vm.setNotify(false)
        gate.complete(Unit)
        assertEquals(NotifySwitchState.Off(), vm.state.value.notify)
        assertNull("a late enable must not turn it back on", port.enabledWith)
    }

    @Test
    fun theSwitchShowsOffWhenThePhoneNoLongerAllowsNotifications() {
        // The real port reports off when the permission is gone, even if the check is still scheduled.
        val revoked = FakePort(on = false, permission = false)
        val vm = InboxViewModel(DefaultOrbitRepository(api), revoked, "acct", { now }, { elapsedClock })
        assertEquals(NotifySwitchState.Off(), vm.state.value.notify)
    }
}
