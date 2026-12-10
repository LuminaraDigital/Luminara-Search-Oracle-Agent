package com.luminarasuite.app.core.orbit

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private class MemoryStore : ApprovalSeenStore {
    override var enabled = true
    override var baselineAccount: String? = null
    override var seenIds: Set<String> = emptySet()
}

class ApprovalNotifyTest {
    private val store = MemoryStore()
    private val planner = ApprovalNotifyPlanner(store)

    @Test
    fun nothingFiresForRequestsThatExistedWhenTheSwitchTurnedOn() {
        planner.baseline("acct", setOf("a", "b"))
        assertEquals(emptyList<String>(), planner.newIds("acct", setOf("a", "b")))
    }

    @Test
    fun aNewRequestFiresOnceOnly() {
        planner.baseline("acct", setOf("a"))
        assertEquals(listOf("c"), planner.newIds("acct", setOf("a", "c")))
        assertEquals(emptyList<String>(), planner.newIds("acct", setOf("a", "c")))
        assertEquals(emptyList<String>(), planner.newIds("acct", setOf("c")))
    }

    @Test
    fun aMissedBaselineIsTakenSilentlyOnTheFirstRun() {
        // Turned on while offline: no baseline yet. The first background run must not notify about old requests.
        assertEquals(emptyList<String>(), planner.newIds("acct", setOf("a", "b")))
        assertEquals(listOf("z"), planner.newIds("acct", setOf("a", "b", "z")))
    }

    @Test
    fun aDifferentAccountIsBaselinedNotNotified() {
        planner.baseline("acct", setOf("a"))
        assertEquals(emptyList<String>(), planner.newIds("other", setOf("x", "y")))
        assertEquals("other", store.baselineAccount)
    }

    @Test
    fun nothingFiresWhileOffOrSignedOut() {
        planner.baseline("acct", emptySet())
        store.enabled = false
        assertEquals(emptyList<String>(), planner.newIds("acct", setOf("new")))
        store.enabled = true
        assertEquals(emptyList<String>(), planner.newIds("", setOf("new")))
    }

    @Test
    fun turningOffForgetsTheBaseline() {
        planner.baseline("acct", setOf("a"))
        planner.turnedOff()
        assertFalse(store.enabled)
        assertNull(store.baselineAccount)
        assertTrue(store.seenIds.isEmpty())
    }

    @Test
    fun deniedPermissionTurnsTheSwitchBackOffAndSaysWhy() {
        val asking = NotifySwitchState().toggled(wantOn = true, permissionGranted = false)
        assertTrue(asking.askingPermission)
        assertFalse(asking.on)
        val denied = asking.permissionResult(granted = false)
        assertFalse(denied.on)
        assertFalse(denied.askingPermission)
        assertEquals(NOTIFICATIONS_DENIED_MESSAGE, denied.message)
    }

    @Test
    fun grantedPermissionTurnsItOn() {
        val granted = NotifySwitchState().toggled(true, false).permissionResult(true)
        assertTrue(granted.on)
        assertNull(granted.message)
        assertTrue(NotifySwitchState().toggled(true, permissionGranted = true).on)
        assertFalse(NotifySwitchState(on = true).toggled(false, true).on)
    }
}
