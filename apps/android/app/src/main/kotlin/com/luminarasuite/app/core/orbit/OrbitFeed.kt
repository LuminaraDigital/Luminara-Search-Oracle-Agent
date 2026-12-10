package com.luminarasuite.app.core.orbit

import com.luminarasuite.app.core.cards.OrbitApprovalCard
import com.luminarasuite.app.core.cards.OrbitCard
import com.luminarasuite.app.core.cards.OrbitCardCost
import com.luminarasuite.app.core.cards.OrbitProgressCard
import com.luminarasuite.app.core.cards.OrbitQuestionCard
import com.luminarasuite.app.core.cards.OrbitResultCard
import com.luminarasuite.app.core.cards.OrbitSuggestionCard
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.util.Locale

internal const val NOT_MEASURED = "not measured"
internal const val MAX_SUGGESTED = 3
private const val SITE_HOST = "luminarasuite.com"

/** Home's groups, each newest first. */
internal data class HomeFeed(
    val needsYou: List<OrbitCard>,
    val working: List<OrbitProgressCard>,
    val done: List<OrbitResultCard>,
    val suggested: List<OrbitSuggestionCard>,
) {
    val isEmpty: Boolean get() = needsYou.isEmpty() && working.isEmpty() && done.isEmpty() && suggested.isEmpty()

    /**
     * The groups in the order Home shows them, without empty ones and without suggestions the person
     * said "Not now" to. The first card of the first group is the one that most needs a look.
     */
    fun sections(dismissed: Set<String>): List<Pair<String, List<OrbitCard>>> =
        listOf(
            "Needs you" to needsYou,
            "Working now" to working,
            "Done" to done,
            "Suggested" to suggested.filter { it.id !in dismissed },
        ).filter { it.second.isNotEmpty() }

    companion object {
        /** Approvals and questions are pinned on top. At most [MAX_SUGGESTED] suggestions. ISO times sort as text. */
        fun from(cards: List<OrbitCard>): HomeFeed {
            val newest = cards.sortedByDescending { it.createdAt }
            return HomeFeed(
                needsYou = newest.filter { it is OrbitApprovalCard || it is OrbitQuestionCard },
                working = newest.filterIsInstance<OrbitProgressCard>(),
                done = newest.filterIsInstance<OrbitResultCard>(),
                suggested = newest.filterIsInstance<OrbitSuggestionCard>().take(MAX_SUGGESTED),
            )
        }
    }
}

/** The state a card's teammate shows. */
internal fun crewStateOf(card: OrbitCard): CrewState =
    when (card) {
        is OrbitProgressCard -> CrewState.WORKING
        is OrbitApprovalCard, is OrbitQuestionCard -> CrewState.NEEDS_YOU
        is OrbitResultCard -> CrewState.DONE
        is OrbitSuggestionCard -> CrewState.RESTING
    }

/** "12 of 38 done", or "not measured". A missing number is never shown as 0. */
internal fun progressText(card: OrbitProgressCard): String {
    val done = card.done
    val total = card.total
    return if (done == null || total == null) "Progress: $NOT_MEASURED" else "$done of $total done"
}

/** "$1.50", "free", or "cost not measured". A card with no cost concept shows nothing. */
internal fun costText(cost: OrbitCardCost?): String? =
    when {
        cost == null -> null
        cost.amount == null -> "Cost: $NOT_MEASURED"
        cost.amount == 0.0 -> "Free"
        cost.unit == "usd" -> String.format(Locale.US, "Costs about $%.2f", cost.amount)
        else -> String.format(Locale.US, "Costs about %.2f %s", cost.amount, cost.unit)
    }

internal fun checkedText(checked: String?): String =
    if (checked == null) "Checked: $NOT_MEASURED" else "Checked $checked"

internal fun expiresText(expires: String?): String =
    if (expires == null) "Expires: $NOT_MEASURED" else "Expires $expires"

/**
 * Evidence links open only on luminarasuite.com (or a subdomain) over https, whatever the feed says:
 * no sign-in details in the address, and the standard port.
 */
internal fun isSafeEvidenceUrl(url: String): Boolean {
    val parsed = url.toHttpUrlOrNull() ?: return false
    val host = parsed.host
    return parsed.isHttps &&
        parsed.username.isEmpty() &&
        parsed.password.isEmpty() &&
        parsed.port == 443 &&
        (host == SITE_HOST || host.endsWith(".$SITE_HOST"))
}
