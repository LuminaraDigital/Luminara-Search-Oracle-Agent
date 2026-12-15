package com.luminarasuite.app.core.orbit

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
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
    fun teammatesAreFoundByName() {
        assertEquals(Teammate.FIXER, Teammate.fromName(" fixer "))
        assertNull(Teammate.fromName("Analyst"))
    }
}
