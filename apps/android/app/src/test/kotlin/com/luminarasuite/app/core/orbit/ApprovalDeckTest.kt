package com.luminarasuite.app.core.orbit

import com.luminarasuite.app.core.network.ActionRequestRow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ApprovalDeckTest {
    private fun row(
        id: String,
        expiresAt: Long = 1_000,
        status: String = "pending",
    ) = ActionRequestRow(id, null, "some_tool", status, "tool", expiresAt)

    private fun ids(cards: List<DeckCard>) = cards.map { it.row.id }

    @Test
    fun cardsThatAreStillListedKeepTheirPlace() {
        val current = listOf(DeckCard(row("b")), DeckCard(row("a")), DeckCard(row("c")))
        // The server lists them in another order; the person's order wins.
        val merged = mergeDeck(current, listOf(row("a"), row("b"), row("c")))
        assertEquals(listOf("b", "a", "c"), ids(merged))
    }

    @Test
    fun cardsThatVanishedAreDropped() {
        val current = listOf(DeckCard(row("a")), DeckCard(row("b")))
        assertEquals(listOf("b"), ids(mergeDeck(current, listOf(row("b")))))
        assertTrue(mergeDeck(current, emptyList()).isEmpty())
    }

    @Test
    fun newRequestsGoToTheBackSoonestToExpireFirst() {
        val current = listOf(DeckCard(row("a", expiresAt = 500)))
        val merged = mergeDeck(current, listOf(row("z", 900), row("a", 500), row("y", 100)))
        assertEquals(listOf("a", "y", "z"), ids(merged))
    }

    @Test
    fun aKeptCardKeepsItsStateAndTakesTheFreshRow() {
        val busy = DeckCard(row("a", expiresAt = 500), step = ApprovalStep.Submitting)
        val merged = mergeDeck(listOf(busy), listOf(row("a", expiresAt = 900)))
        assertEquals(ApprovalStep.Submitting, merged.single().step)
        assertEquals(900L, merged.single().row.expiresAt)
    }

    @Test
    fun anEmptyDeckTakesEverythingSortedByExpiry() {
        assertEquals(listOf("b", "a"), ids(mergeDeck(emptyList(), listOf(row("a", 20), row("b", 10)))))
    }
}
