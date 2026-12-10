package com.luminarasuite.app.core.orbit

import com.luminarasuite.app.core.network.ActionRequestListResponse
import com.luminarasuite.app.core.network.ActionRequestRow
import com.luminarasuite.app.core.network.DefaultOrbitRepository
import com.luminarasuite.app.core.network.FakeOrbitApi
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private class CheckStore : ApprovalSeenStore {
    override var enabled = true
    override var baselineAccount: String? = null
    override var seenIds: Set<String> = emptySet()
}

class ApprovalCheckTest {
    private val api = FakeOrbitApi()
    private val store = CheckStore()
    private val planner = ApprovalNotifyPlanner(store)
    private val posted = mutableListOf<ApprovalNotificationText>()
    private var noSession = 0
    private var canNotify = true

    private val far = Long.MAX_VALUE / 2

    private fun row(
        id: String,
        tool: String = "draft_fix",
    ) = ActionRequestRow(id, null, tool, "pending", "tool", far)

    private fun check() =
        ApprovalCheck(
            orbit = DefaultOrbitRepository(api),
            planner = planner,
            canNotify = { canNotify },
            onNoSession = { noSession++ },
            post = { posted += it },
        )

    @Test
    fun noSessionTurnsTheCheckOff() =
        runTest {
            check().run(null)
            check().run("")
            assertEquals(2, noSession)
            assertTrue(posted.isEmpty())
        }

    @Test
    fun aNewRequestIsPostedOnce() =
        runTest {
            planner.baseline("acct", setOf("a"))
            api.requests = { ActionRequestListResponse(listOf(row("a"), row("b"))) }
            check().run("acct")
            check().run("acct")
            assertEquals(1, posted.size)
        }

    @Test
    fun aRevokedPermissionDoesNotMarkNewRequestsAsSeen() =
        runTest {
            planner.baseline("acct", setOf("a"))
            api.requests = { ActionRequestListResponse(listOf(row("a"), row("b"))) }
            canNotify = false
            check().run("acct")
            assertTrue(posted.isEmpty())
            assertFalse("b" in store.seenIds)
            canNotify = true
            check().run("acct")
            assertEquals(1, posted.size)
        }

    @Test
    fun theTextCountsEverythingWaitingNotOnlyTheNewOnes() {
        val one = approvalNotificationText(listOf("draft_fix"), totalPending = 4)
        assertEquals("Fixer needs your OK", one.title)
        assertTrue(one.text, one.text.endsWith(". 4 waiting in your Inbox"))
        val alone = approvalNotificationText(listOf("draft_fix"), totalPending = 1)
        assertFalse(alone.text.contains("waiting"))
        assertEquals("5 things need your OK", approvalNotificationText(listOf("a", "b"), 5).title)
        assertEquals("2 things need your OK", approvalNotificationText(listOf("a", "b"), 0).title)
    }

    @Test
    fun theNotificationNeverCarriesTheRequestDetails() {
        val words = approvalNotificationText(listOf("prepare_cms_mcp_call"), 1)
        assertFalse((words.title + words.text).contains("prepare_cms"))
    }

    @Test
    fun anInboxTapIsHandledOnceAndNeverOnARestore() {
        assertTrue(InboxDeepLink.wanted(hasExtra = true, restoredFromSavedState = false))
        assertFalse(InboxDeepLink.wanted(hasExtra = true, restoredFromSavedState = true))
        assertFalse(InboxDeepLink.wanted(hasExtra = false, restoredFromSavedState = false))
    }
}
