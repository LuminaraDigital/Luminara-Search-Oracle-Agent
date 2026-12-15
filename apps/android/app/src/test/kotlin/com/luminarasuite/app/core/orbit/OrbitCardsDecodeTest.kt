package com.luminarasuite.app.core.orbit

import com.luminarasuite.app.core.cards.OrbitApprovalCard
import com.luminarasuite.app.core.cards.OrbitProgressCard
import com.luminarasuite.app.core.cards.OrbitQuestionCard
import com.luminarasuite.app.core.cards.OrbitResultCard
import com.luminarasuite.app.core.cards.OrbitSuggestionCard
import com.luminarasuite.app.core.cards.decodeOrbitCard
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OrbitCardsDecodeTest {
    @Test
    fun decodesEachOfTheFiveKindsFromFixtureJson() {
        assertTrue(decodeOrbitCard(OrbitFixtures.PROGRESS) is OrbitProgressCard)
        assertTrue(decodeOrbitCard(OrbitFixtures.APPROVAL) is OrbitApprovalCard)
        assertTrue(decodeOrbitCard(OrbitFixtures.RESULT) is OrbitResultCard)
        assertTrue(decodeOrbitCard(OrbitFixtures.SUGGESTION) is OrbitSuggestionCard)
        assertTrue(decodeOrbitCard(OrbitFixtures.QUESTION) is OrbitQuestionCard)
    }

    @Test
    fun keepsFieldValues() {
        val approval = decodeOrbitCard(OrbitFixtures.APPROVAL) as OrbitApprovalCard
        assertEquals("req_example_0001", approval.requestId)
        assertEquals(1.5, approval.cost?.amount)
        assertEquals("2026-12-12", approval.expires)
    }

    @Test
    fun unknownKindsAndVersionsAreSkippedQuietly() {
        assertNull(decodeOrbitCard(OrbitFixtures.FUTURE_VERSION))
        assertNull(decodeOrbitCard(OrbitFixtures.UNKNOWN_KIND))
        assertNull(decodeOrbitCard("not json"))
        assertNull(decodeOrbitCard("[]"))
    }

    @Test
    fun aCardThatOmitsANullableKeyIsRejected() {
        assertNull(decodeOrbitCard(OrbitFixtures.OMITTED_NULLABLE_KEY))
    }
}
