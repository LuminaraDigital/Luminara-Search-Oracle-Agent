package com.luminarasuite.app

import com.luminarasuite.app.core.designsystem.CrewBot
import com.luminarasuite.app.feature.ask.participants
import org.junit.Assert.assertEquals
import org.junit.Test

class CrewThreadTest {
    @Test
    fun onlyExplicitMentionsDelegateAndOrderIsStable() {
        assertEquals(listOf(CrewBot.Studio), participants("test@fixer.com", CrewBot.Studio))
        assertEquals(listOf(CrewBot.Scout, CrewBot.Fixer), participants("@scout @Fixer @Scout", CrewBot.Oracle))
    }
}
