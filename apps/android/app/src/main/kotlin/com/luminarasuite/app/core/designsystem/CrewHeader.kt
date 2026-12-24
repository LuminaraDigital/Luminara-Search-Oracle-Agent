package com.luminarasuite.app.core.designsystem

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.luminarasuite.app.R

enum class CrewBot(val portrait: Int, val title: String, val job: String, val starter: String) {
    Oracle(
        R.drawable.crew_oracle,
        "Oracle",
        "Prioritize your next move",
        "What should I check before publishing a new page?",
    ),
    Audit(
        R.drawable.crew_audit,
        "Auditor",
        "Check crawl access and evidence",
        "How can I test crawler access to my site?",
    ),
    Scout(
        R.drawable.crew_scout,
        "Scout",
        "Find new markets and content ideas",
        "Which local pages should I research first?",
    ),
    Fixer(R.drawable.crew_fixer, "Fixer", "Draft a fix and a way to test it", "How do I fix duplicate page titles?"),
    Studio(
        R.drawable.crew_studio,
        "Studio",
        "Write briefs, scripts and reports",
        "Turn our findings into an executive brief.",
    ),
    Sentinel(
        R.drawable.crew_sentinel,
        "Sentinel",
        "Plan monitoring and review changes",
        "What should I monitor after a site migration?",
    ),
}

@Composable
fun CrewPortrait(
    bot: CrewBot,
    size: Dp,
) {
    Image(painterResource(bot.portrait), contentDescription = null, modifier = Modifier.size(size))
}

@Composable
fun CrewHeader(
    bot: CrewBot,
    label: String,
    lead: String,
    accent: String,
    detail: String,
) {
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            CrewPortrait(bot, 32.dp)
            Text(label, style = LuminaraTextStyles.SectionTitle, color = LuminaraColors.GoldLight)
        }
        Text(
            (lead + accent).trim(),
            style = LuminaraTextStyles.SectionTitle.copy(fontSize = 29.sp, lineHeight = 34.sp),
        )
        Text(detail, style = LuminaraTextStyles.Body)
    }
}
