package com.luminarasuite.app.feature.orbit

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.luminarasuite.app.core.designsystem.CrewBot
import com.luminarasuite.app.core.designsystem.CrewPortrait
import com.luminarasuite.app.core.orbit.CrewState
import com.luminarasuite.app.core.orbit.NEEDS_YOU_BOBS
import com.luminarasuite.app.core.orbit.Teammate
import com.luminarasuite.app.core.orbit.crewDescription

@Composable
internal fun CrewCharacter(
    teammate: Teammate,
    state: CrewState,
    modifier: Modifier = Modifier,
    size: Dp = 48.dp,
    animate: Boolean = false,
) {
    val portrait = when (teammate) {
        Teammate.AUDITOR -> CrewBot.Audit
        Teammate.COACH -> CrewBot.Oracle
        Teammate.FIXER -> CrewBot.Fixer
    }
    val motion = animate && rememberCrewMotionAllowed()
    val lift = remember { Animatable(0f) }
    LaunchedEffect(state, motion) {
        lift.snapTo(0f)
        if (motion) {
            repeat(if (state == CrewState.NEEDS_YOU) NEEDS_YOU_BOBS else 1) {
                lift.animateTo(-4f, tween(280))
                lift.animateTo(0f, tween(280))
            }
        }
    }
    Box(
        modifier.graphicsLayer { translationY = lift.value.dp.toPx() }.semantics {
            contentDescription = crewDescription(teammate, state)
            role = Role.Image
        },
    ) { CrewPortrait(portrait, size) }
}
