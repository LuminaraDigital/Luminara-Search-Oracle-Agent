package com.luminarasuite.app.feature.orbit

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.luminarasuite.app.core.cards.OrbitApprovalCard
import com.luminarasuite.app.core.cards.OrbitCard
import com.luminarasuite.app.core.cards.OrbitProgressCard
import com.luminarasuite.app.core.cards.OrbitQuestionCard
import com.luminarasuite.app.core.cards.OrbitResultCard
import com.luminarasuite.app.core.cards.OrbitSuggestionCard
import com.luminarasuite.app.core.designsystem.FoundryFieldColors
import com.luminarasuite.app.core.designsystem.OrbitColors
import com.luminarasuite.app.core.designsystem.OrbitRadii
import com.luminarasuite.app.core.orbit.CrewState
import com.luminarasuite.app.core.orbit.HomeFeed
import com.luminarasuite.app.core.orbit.Teammate
import com.luminarasuite.app.core.orbit.animatedCrewIndex
import com.luminarasuite.app.core.orbit.checkedText
import com.luminarasuite.app.core.orbit.costText
import com.luminarasuite.app.core.orbit.crewStateOf
import com.luminarasuite.app.core.orbit.expiresText
import com.luminarasuite.app.core.orbit.isSafeEvidenceUrl
import com.luminarasuite.app.core.orbit.progressText

/** One row of the feed, with the character index used to pick the single animated one. */
private data class FeedRow(
    val card: OrbitCard,
    val animate: Boolean,
)

/** Home: what the crew needs from you, is doing, and has done. Newest first inside each group. */
@Composable
fun HomeScreen(
    viewModel: HomeViewModel,
    onStartAudit: (String) -> Unit,
    onReviewInbox: () -> Unit,
    onAsk: (String) -> Unit,
) {
    val ui by viewModel.ui.collectAsState()
    val dismissed by viewModel.dismissed.collectAsState()

    // The first load and every refresh are started by OrbitApp, once, when the app is resumed.
    when (val state = ui) {
        HomeUi.Loading ->
            Column(
                Modifier.fillMaxSize(),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                CircularProgressIndicator(color = OrbitColors.Accent, modifier = Modifier.testTag("orbit_home_loading"))
                Text("Checking in with your crew", style = OrbitText.Body, modifier = Modifier.padding(top = 16.dp))
            }
        HomeUi.Empty -> EmptyHome(onStartAudit)
        is HomeUi.Error ->
            Column(
                Modifier.fillMaxSize().padding(OrbitGutter),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text("Could not load your feed", style = OrbitText.Question)
                Text(state.message, style = OrbitText.Body, modifier = Modifier.padding(vertical = 12.dp))
                GoldButton("Try again", onClick = viewModel::refresh, modifier = Modifier.testTag("orbit_home_retry"))
            }
        is HomeUi.Content -> FeedList(state.feed, dismissed, viewModel::notNow, onReviewInbox, onAsk)
    }
}

@Composable
private fun EmptyHome(onStartAudit: (String) -> Unit) {
    var domain by rememberSaveable { mutableStateOf("") }
    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = OrbitGutter, vertical = 24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Text("Home", style = OrbitText.Display)
        Text("Nothing is happening yet. Your crew is ready when you are.", style = OrbitText.Body)
        OrbitSurface(modifier = Modifier.testTag("orbit_home_empty")) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                CrewCharacter(Teammate.AUDITOR, CrewState.RESTING, animate = true)
                Text("Give Auditor your website", style = OrbitText.Question, modifier = Modifier.weight(1f))
            }
            Text("Auditor checks what stops AI and search from recommending you.", style = OrbitText.Body)
            OutlinedTextField(
                value = domain,
                onValueChange = { domain = it },
                placeholder = { Text("yoursite.com") },
                singleLine = true,
                shape = RoundedCornerShape(OrbitRadii.OrbitMd),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Go),
                keyboardActions = KeyboardActions(onGo = { if (domain.isNotBlank()) onStartAudit(domain.trim()) }),
                colors = FoundryFieldColors(),
                modifier = Modifier.fillMaxWidth().testTag("orbit_domain_input"),
            )
            GoldButton(
                text = "Start the audit",
                enabled = domain.isNotBlank(),
                onClick = { onStartAudit(domain.trim()) },
                modifier = Modifier.fillMaxWidth().testTag("orbit_start_audit"),
            )
        }
    }
}

@Composable
private fun FeedList(
    feed: HomeFeed,
    dismissed: Set<String>,
    onNotNow: (String) -> Unit,
    onReviewInbox: () -> Unit,
    onAsk: (String) -> Unit,
) {
    val suggestions = feed.suggested.filter { it.id !in dismissed }
    val ordered: List<OrbitCard> = feed.needsYou + feed.working + feed.done + suggestions
    val animatedAt = animatedCrewIndex(ordered.map(::crewStateOf))
    val rows = ordered.mapIndexed { index, card -> FeedRow(card, animate = index == animatedAt) }
    val rowFor = rows.associateBy { it.card }

    LazyColumn(
        modifier = Modifier.fillMaxSize().testTag("orbit_home_feed"),
        contentPadding = PaddingValues(horizontal = OrbitGutter, vertical = 24.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        item { Text("Home", style = OrbitText.Display) }
        fun section(
            title: String,
            cards: List<OrbitCard>,
        ) {
            if (cards.isEmpty()) return
            item(key = "h_$title") {
                Text(title.uppercase(), style = OrbitText.Label, modifier = Modifier.padding(top = 8.dp))
            }
            items(cards.size, key = { "${title}_${cardKey(cards[it])}" }) { index ->
                val card = cards[index]
                FeedCard(
                    card,
                    animate = rowFor[card]?.animate == true,
                    onNotNow = onNotNow,
                    onReviewInbox = onReviewInbox,
                    onAsk = onAsk,
                )
            }
        }
        section("Needs you", feed.needsYou)
        section("Working now", feed.working)
        section("Done", feed.done)
        section("Suggested", suggestions)
        item { Spacer(Modifier.height(8.dp)) }
    }
}

private fun cardKey(card: OrbitCard): String =
    when (card) {
        is OrbitProgressCard -> card.id
        is OrbitApprovalCard -> card.id
        is OrbitResultCard -> card.id
        is OrbitSuggestionCard -> card.id
        is OrbitQuestionCard -> card.id
    }

@Composable
private fun FeedCard(
    card: OrbitCard,
    animate: Boolean,
    onNotNow: (String) -> Unit,
    onReviewInbox: () -> Unit,
    onAsk: (String) -> Unit,
) {
    val state = crewStateOf(card)
    when (card) {
        is OrbitApprovalCard ->
            OrbitSurface(needsYou = true, modifier = Modifier.testTag("orbit_card_approval")) {
                CardHeader(card.teammate, state, animate, "${card.teammate} would like to ${card.action}")
                Text("On ${card.target}", style = OrbitText.Title)
                Text("Why: ${card.why}", style = OrbitText.Body)
                listOfNotNull(costText(card.cost), "Risk: ${card.risk}", expiresText(card.expires)).forEach {
                    Text(it, style = OrbitText.Body)
                }
                GoldButton("Look at it in Inbox", onClick = onReviewInbox, modifier = Modifier.fillMaxWidth())
            }
        is OrbitQuestionCard ->
            OrbitSurface(needsYou = true, modifier = Modifier.testTag("orbit_card_question")) {
                CardHeader(card.teammate, state, animate, null)
                Text(card.question, style = OrbitText.Question)
                GoldButton("Talk it over", onClick = { onAsk(card.question) }, modifier = Modifier.fillMaxWidth())
            }
        is OrbitProgressCard ->
            OrbitSurface(modifier = Modifier.testTag("orbit_card_progress")) {
                CardHeader(card.teammate, state, animate, "${card.teammate} is working on ${card.project}")
                Text(card.step, style = OrbitText.Title)
                Text(progressText(card), style = OrbitText.Body)
            }
        is OrbitResultCard -> ResultCard(card, state, animate)
        is OrbitSuggestionCard ->
            OrbitSurface(modifier = Modifier.testTag("orbit_card_suggestion")) {
                CardHeader(card.teammate, state, animate, "${card.teammate} suggests")
                Text(card.action, style = OrbitText.Title)
                Text(card.reason, style = OrbitText.Body)
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    QuietButton("Not now", onClick = { onNotNow(card.id) })
                    QuietButton("Ask about it", onClick = { onAsk(card.action) })
                }
            }
    }
}

@Composable
private fun ResultCard(
    card: OrbitResultCard,
    state: CrewState,
    animate: Boolean,
) {
    val uriHandler = LocalUriHandler.current
    OrbitSurface(modifier = Modifier.testTag("orbit_card_result")) {
        CardHeader(card.teammate, state, animate, "${card.teammate} finished")
        Text(card.verdict, style = OrbitText.Question)
        Text(checkedText(card.checked), style = OrbitText.Body)
        card.evidence.filter { isSafeEvidenceUrl(it.url) }.forEach { link ->
            TextButton(onClick = { uriHandler.openUri(link.url) }, contentPadding = PaddingValues(0.dp)) {
                Text(link.label, style = OrbitText.Title.copy(color = OrbitColors.Accent))
            }
        }
    }
}

@Composable
private fun CardHeader(
    teammateName: String,
    state: CrewState,
    animate: Boolean,
    headline: String?,
) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        // Teammates that have no character yet (Analyst, Prospector) show their name only.
        Teammate.fromName(teammateName)?.let { CrewCharacter(it, state, animate = animate) }
        Column(Modifier.weight(1f)) {
            Text(teammateName, style = OrbitText.Label)
            if (headline != null) Text(headline, style = OrbitText.Title)
        }
    }
}
