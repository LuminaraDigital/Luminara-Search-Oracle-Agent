package com.luminarasuite.app.core.orbit

import com.luminarasuite.app.core.network.ActionRequestDetail
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ApprovalPolicyTest {
    private val now = 1_000_000L

    private fun detail(
        truncated: Boolean = false,
        expiresAt: Long = now + 60_000,
        status: String = "pending",
    ) = ActionRequestDetail("r1", "prepare_cms_mcp_call", "example.com", "{\"a\":1}", truncated, "Does a thing", status, expiresAt)

    @Test
    fun readAndDraftTakeOneTapEverythingElseNeedsAConfirm() {
        assertFalse(ActionType.READ.confirm)
        assertFalse(ActionType.DRAFT.confirm)
        listOf(ActionType.PUBLISH, ActionType.SPEND, ActionType.SEND, ActionType.DELETE, ActionType.UNKNOWN).forEach {
            assertTrue("$it needs a confirm", it.confirm)
        }
    }

    @Test
    fun toolsMapToTypesAndUnknownToolsGetTheCarefulPath() {
        assertEquals(ActionType.PUBLISH, actionTypeOf("prepare_cms_mcp_call"))
        assertEquals(ActionType.SEND, actionTypeOf("crm_bridge_push_record"))
        assertEquals(ActionType.DELETE, actionTypeOf("memory_forget"))
        assertEquals(ActionType.DRAFT, actionTypeOf("draft_fix"))
        assertEquals(ActionType.READ, actionTypeOf("ask_auditor"))
        assertEquals(ActionType.UNKNOWN, actionTypeOf("some_new_tool"))
        assertTrue(actionTypeOf("some_new_tool").confirm)
    }

    @Test
    fun buttonThatNamesTheTargetForConsequentialActions() {
        assertEquals("Approve", approveLabel(ActionType.READ, "example.com"))
        assertEquals("Publish to example.com", approveLabel(ActionType.PUBLISH, "example.com"))
        assertEquals("Delete on this site", approveLabel(ActionType.DELETE, null))
    }

    @Test
    fun oneTapActionSubmitsOnTheFirstTap() {
        val r = ApprovalFlow.approveTapped(ApprovalStep.Reviewing, canApprove = true, type = ActionType.DRAFT, now = now)
        assertTrue(r.submit)
        assertEquals(ApprovalStep.Submitting, r.step)
    }

    @Test
    fun consequentialActionNeedsAConfirmStepFirst() {
        val first = ApprovalFlow.approveTapped(ApprovalStep.Reviewing, true, ActionType.PUBLISH, now)
        assertFalse(first.submit)
        assertTrue(first.step is ApprovalStep.Confirming)
    }

    @Test
    fun doubleTapCannotSkipTheConfirmStep() {
        val first = ApprovalFlow.approveTapped(ApprovalStep.Reviewing, true, ActionType.PUBLISH, now)
        // The second tap of a double tap lands a few milliseconds later, on the confirm button.
        val second = ApprovalFlow.confirmTapped(first.step, now + 60)
        assertFalse(second.submit)
        assertTrue(second.step is ApprovalStep.Confirming)
        // A deliberate tap after the pause works.
        val third = ApprovalFlow.confirmTapped(second.step, now + ApprovalFlow.CONFIRM_DELAY_MS)
        assertTrue(third.submit)
    }

    @Test
    fun doubleTapOnAOneTapActionSubmitsOnce() {
        val first = ApprovalFlow.approveTapped(ApprovalStep.Reviewing, true, ActionType.READ, now)
        val second = ApprovalFlow.approveTapped(first.step, true, ActionType.READ, now + 10)
        assertTrue(first.submit)
        assertFalse(second.submit)
    }

    @Test
    fun confirmWithoutTheConfirmStepDoesNothing() {
        assertFalse(ApprovalFlow.confirmTapped(ApprovalStep.Reviewing, now + 10_000).submit)
    }

    @Test
    fun approveStaysOffUntilTheDetailsAreOnScreenAndWhole() {
        assertFalse(canApprove(null, now))
        assertTrue(canApprove(detail(), now))
        assertFalse("truncated can only be declined", canApprove(detail(truncated = true), now))
        assertFalse("expired", canApprove(detail(expiresAt = now - 1), now))
        assertFalse("already decided", canApprove(detail(status = "approved"), now))
        assertFalse(ApprovalFlow.approveTapped(ApprovalStep.Reviewing, canApprove = false, type = ActionType.READ, now = now).submit)
    }

    @Test
    fun declineIsOneTapAndNeverTwice() {
        val first = ApprovalFlow.declineTapped(ApprovalStep.Reviewing)
        assertTrue(first.submit)
        assertFalse(ApprovalFlow.declineTapped(first.step).submit)
    }

    @Test
    fun swipeMapsOnlyToSkip() {
        val outcomes = mutableSetOf<SwipeOutcome>()
        for (dx in -600..600 step 40) for (dy in -600..600 step 40) outcomes += swipeOutcome(dx.toFloat(), dy.toFloat())
        assertEquals(setOf(SwipeOutcome.SKIP, SwipeOutcome.NONE), outcomes)
        assertEquals(SwipeOutcome.SKIP, swipeOutcome(-300f, 10f))
        assertEquals(SwipeOutcome.SKIP, swipeOutcome(300f, 10f))
        assertEquals(SwipeOutcome.NONE, swipeOutcome(10f, -400f))
        // The enum has no approve value at all.
        assertEquals(listOf("SKIP", "NONE"), SwipeOutcome.entries.map { it.name })
    }
}
