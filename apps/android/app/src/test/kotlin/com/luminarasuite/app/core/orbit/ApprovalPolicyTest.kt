package com.luminarasuite.app.core.orbit

import com.luminarasuite.app.core.network.ActionRequestDetail
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ApprovalPolicyTest {
    private val now = 1_000_000L

    private fun detail(
        truncated: Boolean = false,
        expiresAt: Long = now + 60_000,
        status: String = "pending",
        actionType: String? = null,
    ) = ActionRequestDetail(
        id = "r1",
        toolName = "some_tool",
        domain = "example.com",
        args = "{\"a\":1}",
        argsTruncated = truncated,
        consequence = "Does a thing",
        status = status,
        expiresAt = expiresAt,
        actionType = actionType,
    )

    // The server's actionType decides the path. The app holds no tool names.

    @Test
    fun onlyReadAndDraftTakeOneTap() {
        assertFalse(ActionType.fromServer("read").confirm)
        assertFalse(ActionType.fromServer("draft").confirm)
        listOf("publish", "spend", "send", "delete").forEach {
            assertTrue("$it needs a confirm", ActionType.fromServer(it).confirm)
        }
    }

    @Test
    fun eachOfTheSixValuesMapsToItsOwnType() {
        val expected =
            mapOf(
                "read" to ActionType.READ,
                "draft" to ActionType.DRAFT,
                "publish" to ActionType.PUBLISH,
                "spend" to ActionType.SPEND,
                "send" to ActionType.SEND,
                "delete" to ActionType.DELETE,
            )
        expected.forEach { (value, type) -> assertEquals(value, type, ActionType.fromServer(value)) }
    }

    @Test
    fun anAbsentOrUnknownValueTakesTheCarefulPath() {
        listOf(null, "", "run", "READ", "Read", "Draft", " read", "read ", "browse").forEach {
            val type = ActionType.fromServer(it)
            assertEquals("$it", ActionType.UNKNOWN, type)
            assertTrue("$it needs a confirm", type.confirm)
        }
    }

    @Test
    fun aRequestWhoseDetailsHaveNotLoadedIsCareful() {
        assertEquals(ActionType.UNKNOWN, (null as ActionRequestDetail?).actionTypeOrUnknown())
        assertEquals(ActionType.UNKNOWN, detail(actionType = null).actionTypeOrUnknown())
        assertEquals(ActionType.READ, detail(actionType = "read").actionTypeOrUnknown())
    }

    @Test
    fun buttonThatNamesTheTargetForConsequentialActions() {
        assertEquals("Approve", approveLabel(ActionType.READ, "example.com"))
        assertEquals("Approve", approveLabel(ActionType.DRAFT, "example.com"))
        assertEquals("Publish to example.com", approveLabel(ActionType.PUBLISH, "example.com"))
        assertEquals("Delete on this site", approveLabel(ActionType.DELETE, null))
        assertEquals("Run this on example.com", approveLabel(ActionType.UNKNOWN, "example.com"))
    }

    @Test
    fun teammateIsCosmeticAndNeverChangesWhatAnApprovalNeeds() {
        assertEquals(Teammate.AUDITOR, teammateOf("ask_auditor"))
        assertEquals(Teammate.AUDITOR, teammateOf("browse_act"))
        assertEquals(Teammate.COACH, teammateOf("ask_coach"))
        assertEquals(Teammate.FIXER, teammateOf("prepare_cms_mcp_call"))
        assertNull(teammateOf("some_new_tool"))
    }

    @Test
    fun oneTapActionSubmitsOnTheFirstTap() {
        val r = ApprovalFlow.approveTapped(
            ApprovalStep.Reviewing(),
            canApprove = true,
            type = ActionType.DRAFT,
            now = now,
        )
        assertTrue(r.submit)
        assertEquals(ApprovalStep.Submitting, r.step)
    }

    @Test
    fun consequentialActionNeedsAConfirmStepFirst() {
        val first = ApprovalFlow.approveTapped(ApprovalStep.Reviewing(), true, ActionType.PUBLISH, now)
        assertFalse(first.submit)
        assertTrue(first.step is ApprovalStep.Confirming)
    }

    @Test
    fun doubleTapCannotSkipTheConfirmStep() {
        val first = ApprovalFlow.approveTapped(ApprovalStep.Reviewing(), true, ActionType.PUBLISH, now)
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
        val first = ApprovalFlow.approveTapped(ApprovalStep.Reviewing(), true, ActionType.READ, now)
        val second = ApprovalFlow.approveTapped(first.step, true, ActionType.READ, now + 10)
        assertTrue(first.submit)
        assertFalse(second.submit)
    }

    @Test
    fun confirmWithoutTheConfirmStepDoesNothing() {
        assertFalse(ApprovalFlow.confirmTapped(ApprovalStep.Reviewing(), now + 10_000).submit)
    }

    @Test
    fun approveDoesNothingWhenItIsBlocked() {
        val r = ApprovalFlow.approveTapped(
            ApprovalStep.Reviewing(),
            canApprove = false,
            type = ActionType.READ,
            now = now,
        )
        assertFalse(r.submit)
    }

    @Test
    fun declineIsOneTapAndNeverTwice() {
        val first = ApprovalFlow.declineTapped(ApprovalStep.Reviewing())
        assertTrue(first.submit)
        assertFalse(ApprovalFlow.declineTapped(first.step).submit)
    }

    @Test
    fun aFailedAnswerGoesBackToReviewingWithItsReasonAndNothingElse() {
        val step = ApprovalFlow.failed("No connection")
        assertEquals(ApprovalStep.Reviewing("No connection"), step)
        // Tapping Approve again drops the old error: Submitting carries none.
        val again = ApprovalFlow.approveTapped(step, true, ActionType.READ, now)
        assertEquals(ApprovalStep.Submitting, again.step)
    }

    @Test
    fun cancellingTheConfirmGoesBackToReviewing() {
        assertEquals(ApprovalStep.Reviewing(), ApprovalFlow.cancelConfirm(ApprovalStep.Confirming(now)))
        assertEquals(ApprovalStep.Submitting, ApprovalFlow.cancelConfirm(ApprovalStep.Submitting))
    }

    @Test
    fun approveBlockReasonsAreSaidInWords() {
        assertEquals("Loading the details", approveBlockReason(null, loading = true, now = now))
        assertEquals("Could not load the details. Try again.", approveBlockReason(null, loading = false, now = now))
        assertEquals("Too long to review here: decline only", approveBlockReason(detail(truncated = true), false, now))
        assertEquals(
            "This request has expired: decline only",
            approveBlockReason(detail(expiresAt = now - 1), false, now),
        )
        assertEquals("Already handled", approveBlockReason(detail(status = "approved"), false, now))
        assertNull(approveBlockReason(detail(), false, now))
    }

    @Test
    fun expiryIsCheckedAgainstTheClockGiven() {
        val d = detail(expiresAt = now + 1_000)
        assertNull(approveBlockReason(d, false, now))
        assertEquals("This request has expired: decline only", approveBlockReason(d, false, now + 2_000))
    }
}
