package com.luminarasuite.app.core.designsystem

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.luminarasuite.app.R

enum class CrewBot(val portrait: Int) {
    Oracle(R.drawable.crew_oracle),
    Audit(R.drawable.crew_audit),
    Scout(R.drawable.crew_scout),
    Studio(R.drawable.crew_studio),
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
    val shape = RoundedCornerShape(24.dp)
    val light = LuminaraColors.GoldAccent.copy(alpha = 0.14f)
    Column(
        modifier =
        Modifier
            .fillMaxWidth()
            .background(Brush.linearGradient(listOf(LuminaraColors.Paper2, light)), shape)
            .border(1.dp, LuminaraColors.GoldRule, shape)
            .padding(horizontal = 18.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                EyebrowKicker(label)
                AccentHeadline(lead, accent)
            }
            CrewPortrait(bot, 112.dp)
        }
        Text(detail, style = LuminaraTextStyles.Body)
    }
}
