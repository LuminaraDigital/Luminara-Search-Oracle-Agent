package com.luminarasuite.app.core.orbit

import com.luminarasuite.app.core.cards.OrbitApprovalCard
import com.luminarasuite.app.core.cards.OrbitCard
import com.luminarasuite.app.core.cards.OrbitCardCost
import com.luminarasuite.app.core.cards.OrbitProgressCard
import com.luminarasuite.app.core.cards.OrbitQuestionCard
import com.luminarasuite.app.core.cards.OrbitResultCard
import com.luminarasuite.app.core.cards.OrbitSuggestionCard
import java.util.Locale

const val NOT_MEASURED = "not measured"
const val MAX_SUGGESTED = 3

/** Home's groups, each newest first. */
data class HomeFeed(
    val needsYou: List<OrbitCard>,
    val working: List<OrbitProgressCard>,
    val done: List<OrbitResultCard>,
    val suggested: List<OrbitSuggestionCard>,
) {
    val isEmpty: Boolean get() = needsYou.isEmpty() && working.isEmpty() && done.isEmpty() && suggested.isEmpty()

    companion object {
        /** Approvals and questions are pinned on top. At most [MAX_SUGGESTED] suggestions. ISO times sort as text. */
        fun from(cards: List<OrbitCard>): HomeFeed {
            val newest = cards.sortedByDescending { createdAt(it) }
            return HomeFeed(
                needsYou = newest.filter { it is OrbitApprovalCard || it is OrbitQuestionCard },
                working = newest.filterIsInstance<OrbitProgressCard>(),
                done = newest.filterIsInstance<OrbitResultCard>(),
                suggested = newest.filterIsInstance<OrbitSuggestionCard>().take(MAX_SUGGESTED),
            )
        }

        private fun createdAt(card: OrbitCard): String =
            when (card) {
                is OrbitProgressCard -> card.createdAt
                is OrbitApprovalCard -> card.createdAt
                is OrbitResultCard -> card.createdAt
                is OrbitSuggestionCard -> card.createdAt
                is OrbitQuestionCard -> card.createdAt
            }
    }
}

/** The state a card's teammate shows. */
fun crewStateOf(card: OrbitCard): CrewState =
    when (card) {
        is OrbitProgressCard -> CrewState.WORKING
        is OrbitApprovalCard, is OrbitQuestionCard -> CrewState.NEEDS_YOU
        is OrbitResultCard -> CrewState.DONE
        is OrbitSuggestionCard -> CrewState.RESTING
    }

/** "12 of 38 done", or "not measured". A missing number is never shown as 0. */
fun progressText(card: OrbitProgressCard): String {
    val done = card.done
    val total = card.total
    return if (done == null || total == null) "Progress: $NOT_MEASURED" else "$done of $total done"
}

/** "$1.50", "free", or "cost not measured". A card with no cost concept shows nothing. */
fun costText(cost: OrbitCardCost?): String? =
    when {
        cost == null -> null
        cost.amount == null -> "Cost: $NOT_MEASURED"
        cost.amount == 0.0 -> "Free"
        cost.unit == "usd" -> String.format(Locale.US, "Costs about $%.2f", cost.amount)
        else -> String.format(Locale.US, "Costs about %.2f %s", cost.amount, cost.unit)
    }

fun checkedText(checked: String?): String = if (checked == null) "Checked: $NOT_MEASURED" else "Checked $checked"

fun expiresText(expires: String?): String = if (expires == null) "Expires: $NOT_MEASURED" else "Expires $expires"

/** Evidence links open only on luminarasuite.com over https, whatever the feed says. */
fun isSafeEvidenceUrl(url: String): Boolean {
    val rest = url.removePrefix("https://")
    if (rest == url) return false
    val host = rest.substringBefore('/').substringBefore('?').substringBefore('#')
    return host == "luminarasuite.com" || host == "www.luminarasuite.com"
}
