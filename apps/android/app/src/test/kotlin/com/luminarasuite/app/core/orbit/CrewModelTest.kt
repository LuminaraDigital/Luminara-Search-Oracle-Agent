package com.luminarasuite.app.core.orbit

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CrewModelTest {
    @Test
    fun everyCharacterHasANameAndStateInWords() {
        assertEquals("Auditor, working", crewDescription(Teammate.AUDITOR, CrewState.WORKING))
        assertEquals("Fixer, needs you", crewDescription(Teammate.FIXER, CrewState.NEEDS_YOU))
        assertEquals("Coach, resting", crewDescription(Teammate.COACH, CrewState.RESTING))
        assertEquals("Coach, done", crewDescription(Teammate.COACH, CrewState.DONE))
        Teammate.entries.forEach { t ->
            CrewState.entries.forEach { s -> assertFalse(crewDescription(t, s).contains("dot", ignoreCase = true)) }
        }
    }

    @Test
    fun onlyOneCharacterAnimatesAndNeedsYouWins() {
        val states =
            listOf(CrewState.RESTING, CrewState.WORKING, CrewState.NEEDS_YOU, CrewState.NEEDS_YOU, CrewState.DONE)
        assertEquals(2, animatedCrewIndex(states))
        assertEquals(1, animatedCrewIndex(listOf(CrewState.RESTING, CrewState.WORKING, CrewState.DONE)))
        assertEquals(0, animatedCrewIndex(listOf(CrewState.RESTING, CrewState.RESTING, CrewState.RESTING)))
        assertNull(animatedCrewIndex(emptyList()))
        // Exactly one index is chosen, never a set.
        assertEquals(1, states.indices.count { it == animatedCrewIndex(states) })
    }

    @Test
    fun removeAnimationsStopsMotion() {
        assertTrue(animationsAllowed(1f, resumed = true, powerSave = false))
        assertFalse(animationsAllowed(0f, resumed = true, powerSave = false))
    }

    @Test
    fun motionStopsWhenNotResumedOrOnBatterySaver() {
        assertFalse(animationsAllowed(1f, resumed = false, powerSave = false))
        assertFalse(animationsAllowed(1f, resumed = true, powerSave = true))
    }

    @Test
    fun teammatesAreFoundByName() {
        assertEquals(Teammate.FIXER, Teammate.fromName(" fixer "))
        assertNull(Teammate.fromName("Analyst"))
    }
}
