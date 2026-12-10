package com.luminarasuite.app.feature.orbit

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.luminarasuite.app.core.orbit.CrewState
import com.luminarasuite.app.core.orbit.Teammate
import com.luminarasuite.app.core.orbit.animatedCrewIndex

/**
 * Auditor, Fixer and Coach, each with one job line and one real action that exists in the app today.
 * Fixer has no screen of its own yet (fixes are drafted inside the audit report), so it shows its job only.
 */
@Composable
fun TeammatesScreen(
    onOpenAudit: () -> Unit,
    onOpenAsk: () -> Unit,
) {
    val crew = Teammate.entries
    // All three are resting, so only the first one breathes.
    val animatedAt = animatedCrewIndex(crew.map { CrewState.RESTING })
    Column(
        modifier =
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = OrbitGutter, vertical = 24.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Text("Teammates", style = OrbitText.Display)
        Text("Three teammates, each with one job. They ask before they change anything.", style = OrbitText.Body)
        crew.forEachIndexed { index, teammate ->
            OrbitSurface(modifier = Modifier.testTag("orbit_teammate_${teammate.name.lowercase()}")) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    CrewCharacter(teammate, CrewState.RESTING, size = 56.dp, animate = index == animatedAt)
                    Column(Modifier.weight(1f)) {
                        Text(teammate.displayName, style = OrbitText.Question)
                        Text(teammate.job, style = OrbitText.Body)
                    }
                }
                when (teammate) {
                    Teammate.AUDITOR -> GoldButton(
                        "Give Auditor your website",
                        onClick = onOpenAudit,
                        modifier = Modifier.testTag("orbit_open_audit"),
                    )
                    Teammate.COACH -> GoldButton(
                        "Ask Coach",
                        onClick = onOpenAsk,
                        modifier = Modifier.testTag("orbit_open_ask"),
                    )
                    Teammate.FIXER -> Unit
                }
            }
        }
    }
}
