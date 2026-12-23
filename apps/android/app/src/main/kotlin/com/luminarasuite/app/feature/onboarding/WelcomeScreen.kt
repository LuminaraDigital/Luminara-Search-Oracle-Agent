package com.luminarasuite.app.feature.onboarding

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.luminarasuite.app.core.designsystem.CrewBot
import com.luminarasuite.app.core.designsystem.CrewPortrait
import com.luminarasuite.app.core.designsystem.FoundryButton
import com.luminarasuite.app.core.designsystem.LuminaraColors
import com.luminarasuite.app.core.designsystem.LuminaraTextStyles
import com.luminarasuite.app.core.designsystem.ObsidianBackdrop
import com.luminarasuite.app.core.designsystem.foundryFieldColors

/** First run asks one thing: which site. The first answer is the product, not a tour of it. */
@Composable
fun WelcomeScreen(
    onCheckSite: (String) -> Unit,
    onSkip: () -> Unit,
) {
    var host by rememberSaveable { mutableStateOf("") }
    ObsidianBackdrop {
        Column(
            modifier =
            Modifier
                .fillMaxSize()
                .windowInsetsPadding(WindowInsets.safeDrawing)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 24.dp, vertical = 16.dp),
            horizontalAlignment = Alignment.Start,
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                CrewPortrait(CrewBot.Audit, 42.dp)
                Text("Luminara", style = LuminaraTextStyles.SectionTitle)
            }
            Spacer(modifier = Modifier.height(18.dp))
            Text(
                "Site review",
                style = LuminaraTextStyles.SectionTitle.copy(fontSize = 30.sp, lineHeight = 36.sp),
            )
            Text(
                "Check what search engines can read and get the first fix to make.",
                style = LuminaraTextStyles.Body,
            )
            OutlinedTextField(
                label = { Text("Website") },
                value = host,
                onValueChange = { host = it },
                placeholder = { Text("yoursite.com", color = LuminaraColors.Ink3) },
                singleLine = true,
                shape = RoundedCornerShape(16.dp),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go),
                keyboardActions = KeyboardActions(onGo = { if (host.isNotBlank()) onCheckSite(host.trim()) }),
                colors = foundryFieldColors(),
                modifier =
                Modifier
                    .fillMaxWidth()
                    .testTag("welcome_domain_input"),
            )
            FoundryButton(
                text = "Check my site",
                onClick = { onCheckSite(host.trim()) },
                enabled = host.isNotBlank(),
                testTag = "welcome_check_button",
            )
            Text("Your review", style = LuminaraTextStyles.SectionTitle)
            listOf(
                CrewBot.Audit to "Check access and cite the pages we could read.",
                CrewBot.Fixer to "Choose a fix and draft the change.",
                CrewBot.Sentinel to "Recheck the site and compare saved reports.",
            ).forEach { (bot, task) ->
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    CrewPortrait(bot, 40.dp)
                    Column(Modifier.weight(1f)) {
                        Text(bot.title, style = LuminaraTextStyles.SectionTitle)
                        Text(task, style = LuminaraTextStyles.Body.copy(fontSize = 13.sp))
                    }
                }
            }
            TextButton(onClick = onSkip, modifier = Modifier.testTag("welcome_skip_button")) {
                Text(text = "Explore the workspace", color = LuminaraColors.Ink2)
            }
            Text(
                text =
                "First check without an account. " +
                    "Verify AI answers against the linked evidence.",
                style = LuminaraTextStyles.Body.copy(color = LuminaraColors.Ink3),
            )
        }
    }
}
