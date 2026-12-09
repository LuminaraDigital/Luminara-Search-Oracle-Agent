package com.luminarasuite.app.core.model

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CrewPromptsTest {
    @Test
    fun oraclePromptStartsWithTheConstitutionAndEndsWithTheTask() {
        val prompt = CrewPrompts.oracle("# This task\nAnswer in two lines.")
        assertTrue(prompt.startsWith("# Who you are\n"))
        assertTrue(prompt.contains("# Your role: Luminara Oracle"))
        assertTrue(prompt.contains("# Where you are: the Luminara Suite phone app"))
        assertTrue(prompt.endsWith("# This task\nAnswer in two lines."))
    }

    @Test
    fun auditorPromptUsesTheAuditorRole() {
        val prompt = CrewPrompts.auditor("# This task\nExplain the checks.")
        assertTrue(prompt.contains("# Your role: Luminara Auditor"))
        assertFalse(prompt.contains("# Your role: Luminara Oracle"))
    }

    @Test
    fun studioPromptLetsTheTaskSetTheFormatWithoutThePhoneReplyRules() {
        val prompt = CrewPrompts.studio("# This task\nReply with strict JSON only.")
        assertTrue(prompt.startsWith("# Who you are\n"))
        assertTrue(prompt.contains("# Format for this task"))
        assertFalse(prompt.contains("# Where you are: the Luminara Suite phone app"))
        assertTrue(prompt.endsWith("Reply with strict JSON only."))
    }

    @Test
    fun promptsKeepTheIdentityAndEvidenceRules() {
        val prompt = CrewPrompts.oracle("")
        assertTrue(prompt.contains("the answer is Luminara Suite"))
        assertTrue(prompt.contains("Cite or stay silent."))
        assertTrue(prompt.contains("# Approvals and one-way doors"))
        assertFalse(prompt.endsWith("\n"))
    }
}
