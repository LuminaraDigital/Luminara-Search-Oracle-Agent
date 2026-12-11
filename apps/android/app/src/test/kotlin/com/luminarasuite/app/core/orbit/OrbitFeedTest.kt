package com.luminarasuite.app.core.orbit

import com.luminarasuite.app.core.cards.OrbitApprovalCard
import com.luminarasuite.app.core.cards.OrbitCardCost
import com.luminarasuite.app.core.cards.OrbitProgressCard
import com.luminarasuite.app.core.cards.OrbitSuggestionCard
import com.luminarasuite.app.core.cards.decodeOrbitCard
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OrbitFeedTest {
    private fun cards(vararg json: String) = json.mapNotNull { decodeOrbitCard(it) }

    @Test
    fun groupsAreNeedsYouWorkingDoneSuggested() {
        val feed =
            HomeFeed.from(
                cards(
                    OrbitFixtures.RESULT,
                    OrbitFixtures.PROGRESS,
                    OrbitFixtures.SUGGESTION,
                    OrbitFixtures.APPROVAL,
                    OrbitFixtures.QUESTION,
                ),
            )
        assertEquals(2, feed.needsYou.size)
        assertEquals(1, feed.working.size)
        assertEquals(1, feed.done.size)
        assertEquals(1, feed.suggested.size)
        assertFalse(feed.isEmpty)
    }

    @Test
    fun newestFirstInsideAGroup() {
        val feed = HomeFeed.from(cards(OrbitFixtures.PROGRESS, OrbitFixtures.PROGRESS_NOT_MEASURED))
        assertEquals(listOf("card_prog_0002", "card_prog_0001"), feed.working.map { it.id })
    }

    @Test
    fun atMostThreeSuggestions() {
        val many =
            (1..6).map {
                decodeOrbitCard(
                    OrbitFixtures.SUGGESTION.replace("card_sugg_0001", "card_sugg_000$it"),
                ) as OrbitSuggestionCard
            }
        assertEquals(MAX_SUGGESTED, HomeFeed.from(many).suggested.size)
    }

    @Test
    fun emptyFeedIsEmpty() {
        assertTrue(HomeFeed.from(emptyList()).isEmpty)
        assertTrue(HomeFeed.from(cards(OrbitFixtures.UNKNOWN_KIND, OrbitFixtures.FUTURE_VERSION)).isEmpty)
    }

    @Test
    fun aNullNumberReadsNotMeasuredNeverZero() {
        val progress = decodeOrbitCard(OrbitFixtures.PROGRESS_NOT_MEASURED) as OrbitProgressCard
        assertEquals("Progress: not measured", progressText(progress))
        assertFalse(progressText(progress).contains("0"))
        assertEquals("3 of 7 done", progressText(decodeOrbitCard(OrbitFixtures.PROGRESS) as OrbitProgressCard))

        val approval = decodeOrbitCard(OrbitFixtures.APPROVAL_COST_NOT_MEASURED) as OrbitApprovalCard
        assertEquals("Cost: not measured", costText(approval.cost))
        assertEquals("Expires: not measured", expiresText(approval.expires))
        assertEquals("Checked: not measured", checkedText(null))
    }

    @Test
    fun costDistinguishesFreeFromNotMeasuredFromNoCost() {
        assertEquals("Free", costText(OrbitCardCost(0.0, "usd")))
        assertEquals("Costs about \$1.50", costText(OrbitCardCost(1.5, "usd")))
        assertNull(costText(null))
    }

    @Test
    fun evidenceLinksOpenOnlyOnLuminaraOverHttps() {
        assertTrue(isSafeEvidenceUrl("https://luminarasuite.com/report/example"))
        assertTrue(isSafeEvidenceUrl("https://www.luminarasuite.com/share/x"))
        assertFalse(isSafeEvidenceUrl("http://luminarasuite.com/x"))
        assertFalse(isSafeEvidenceUrl("https://luminarasuite.com.evil.example/"))
        assertFalse(isSafeEvidenceUrl("https://evil.example/luminarasuite.com"))
        assertFalse(isSafeEvidenceUrl("javascript:alert(1)"))
    }

    @Test
    fun evidenceLinkHostChecksAreStrict() {
        // The host is compared in lower case.
        assertTrue(isSafeEvidenceUrl("https://LUMINARASUITE.COM/report"))
        assertTrue(isSafeEvidenceUrl("https://app.luminarasuite.com/report"))
        // A trailing dot, sign-in details, another port and look-alike hosts are all refused.
        assertFalse(isSafeEvidenceUrl("https://luminarasuite.com./report"))
        assertFalse(isSafeEvidenceUrl("https://luminarasuite.com@evil.example/"))
        assertFalse(isSafeEvidenceUrl("https://user:pass@luminarasuite.com/"))
        assertFalse(isSafeEvidenceUrl("https://user@luminarasuite.com/"))
        assertFalse(isSafeEvidenceUrl("https://luminarasuite.com:8443/"))
        assertFalse(isSafeEvidenceUrl("https://notluminarasuite.com/"))
        assertFalse(isSafeEvidenceUrl("https://evil.example/?u=https://luminarasuite.com"))
        assertFalse(isSafeEvidenceUrl("//luminarasuite.com/x"))
        assertFalse(isSafeEvidenceUrl(""))
    }

    @Test
    fun sectionsAreInPriorityOrderWithoutEmptyOnesOrDismissedSuggestions() {
        val feed = HomeFeed.from(cards(OrbitFixtures.RESULT, OrbitFixtures.SUGGESTION, OrbitFixtures.PROGRESS))
        assertEquals(listOf("Working now", "Done", "Suggested"), feed.sections(emptySet()).map { it.first })
        val dismissed = feed.suggested.map { it.id }.toSet()
        assertEquals(listOf("Working now", "Done"), feed.sections(dismissed).map { it.first })
        assertTrue(HomeFeed.from(emptyList()).sections(emptySet()).isEmpty())
        // Needs you comes first, so its first card is the one animated.
        val withApproval = HomeFeed.from(cards(OrbitFixtures.PROGRESS, OrbitFixtures.APPROVAL))
        assertEquals("Needs you", withApproval.sections(emptySet()).first().first)
    }
}
