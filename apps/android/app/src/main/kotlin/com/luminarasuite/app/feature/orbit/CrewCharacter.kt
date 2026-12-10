package com.luminarasuite.app.feature.orbit

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.database.ContentObserver
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import com.luminarasuite.app.core.designsystem.OrbitColors
import com.luminarasuite.app.core.orbit.CrewState
import com.luminarasuite.app.core.orbit.NEEDS_YOU_BOBS
import com.luminarasuite.app.core.orbit.Teammate
import com.luminarasuite.app.core.orbit.animationsAllowed
import com.luminarasuite.app.core.orbit.crewDescription
import kotlinx.coroutines.isActive
import kotlin.coroutines.coroutineContext

// Drawn on a 48 x 48 grid, the same grid as the web characters in components/orbit/Crew.tsx.
private const val GRID = 48f
private const val BREATH_MS = 3200
private const val BOB_MS = 180
private const val SWEEP_MS = 1400
private const val GLOW_MS = 700
private const val BOB_HEIGHT = 3.5f
private const val DONE_GLOW = 0.5f
private const val EYE_STROKE = 2.4f

// Shapes and brushes are built once, not on every frame.
private val BodyBrush = Brush.verticalGradient(
    listOf(OrbitColors.Accent2, OrbitColors.Accent, OrbitColors.Accent3),
    startY = 5f,
    endY = 43f,
)
private val GlowBrush =
    Brush.radialGradient(
        listOf(OrbitColors.Accent2, Color.Transparent),
        center = Offset(GRID / 2, GRID / 2),
        radius =
        GRID / 2,
    )
private val DiamondPath =
    Path().apply {
        moveTo(24f, 6f)
        lineTo(40f, 20f)
        lineTo(24f, 42f)
        lineTo(8f, 20f)
        close()
    }
private val StarPath =
    Path().apply {
        moveTo(24f, 5f)
        cubicTo(26f, 18f, 30f, 22f, 43f, 24f)
        cubicTo(30f, 26f, 26f, 30f, 24f, 43f)
        cubicTo(22f, 30f, 18f, 26f, 5f, 24f)
        cubicTo(18f, 22f, 22f, 18f, 24f, 5f)
        close()
    }

/**
 * True when motion is allowed right now: animator scale above zero, battery saver off, screen resumed.
 * Both settings are watched while the app is on screen, so changing them takes effect at once.
 */
@Composable
fun rememberCrewMotionAllowed(): Boolean {
    val context = LocalContext.current
    val lifecycleState by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val resumed = lifecycleState.isAtLeast(Lifecycle.State.RESUMED)
    var scale by remember { mutableFloatStateOf(animatorScale(context)) }
    var powerSave by remember { mutableStateOf(isPowerSave(context)) }
    DisposableEffect(context, resumed) {
        scale = animatorScale(context)
        powerSave = isPowerSave(context)
        val receiver =
            object : BroadcastReceiver() {
                override fun onReceive(
                    c: Context,
                    intent: Intent,
                ) {
                    powerSave = isPowerSave(context)
                }
            }
        val observer =
            object : ContentObserver(Handler(Looper.getMainLooper())) {
                override fun onChange(selfChange: Boolean) {
                    scale = animatorScale(context)
                }
            }
        if (resumed) {
            context.registerReceiver(receiver, IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED))
            context.contentResolver.registerContentObserver(
                Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE),
                false,
                observer,
            )
        }
        onDispose {
            if (resumed) {
                context.unregisterReceiver(receiver)
                context.contentResolver.unregisterContentObserver(observer)
            }
        }
    }
    return animationsAllowed(scale, resumed, powerSave)
}

private fun animatorScale(context: Context): Float =
    Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f)

private fun isPowerSave(context: Context): Boolean =
    context.getSystemService(PowerManager::class.java)?.isPowerSaveMode == true

/**
 * A crew character: a gold shape with a two-eye face. Auditor is a lens with a ring, Fixer a faceted
 * diamond, Coach a four-point star. Eyes are slits (Auditor), slanted slits (Fixer) and crescents (Coach).
 *
 * [animate] is decided by the caller so that at most one character on a screen moves. When it is false,
 * or motion is not allowed, the still version of the state is drawn. Only resting loops (a slow breath);
 * every other state plays once and holds.
 */
@Composable
fun CrewCharacter(
    teammate: Teammate,
    state: CrewState,
    modifier: Modifier = Modifier,
    size: Dp = 48.dp,
    animate: Boolean = false,
) {
    // Only the one animated character watches the system settings.
    val motion = if (animate) rememberCrewMotionAllowed() else false
    val breath = remember { Animatable(0f) }
    val bob = remember { Animatable(0f) }
    val sweep = remember { Animatable(1f) }
    val glow = remember { Animatable(DONE_GLOW) }

    LaunchedEffect(state, motion) {
        // Start from the still version of the state, then play it once if motion is allowed.
        breath.snapTo(0f)
        bob.snapTo(0f)
        sweep.snapTo(1f)
        glow.snapTo(if (state == CrewState.DONE) DONE_GLOW else 0f)
        if (!motion) return@LaunchedEffect
        when (state) {
            CrewState.RESTING ->
                while (coroutineContext.isActive) {
                    breath.animateTo(1f, tween(BREATH_MS, easing = FastOutSlowInEasing))
                    breath.animateTo(0f, tween(BREATH_MS, easing = FastOutSlowInEasing))
                }
            CrewState.WORKING -> {
                sweep.snapTo(0f)
                sweep.animateTo(1f, tween(SWEEP_MS, easing = LinearEasing))
            }
            CrewState.NEEDS_YOU ->
                repeat(NEEDS_YOU_BOBS) {
                    bob.animateTo(1f, tween(BOB_MS, easing = FastOutSlowInEasing))
                    bob.animateTo(0f, tween(BOB_MS, easing = FastOutSlowInEasing))
                }
            CrewState.DONE -> {
                glow.snapTo(0f)
                glow.animateTo(DONE_GLOW, tween(GLOW_MS))
            }
        }
    }

    Box(
        modifier =
        modifier
            .size(size)
            .semantics {
                contentDescription = crewDescription(teammate, state)
                role = Role.Image
            },
    ) {
        Canvas(modifier = Modifier.size(size)) {
            val unit = this.size.minDimension / GRID
            scale(unit, pivot = Offset.Zero) {
                translate(top = -BOB_HEIGHT * bob.value) {
                    drawCrew(teammate, state, breath.value, sweep.value, glow.value)
                }
            }
        }
    }
}

private fun DrawScope.drawCrew(
    teammate: Teammate,
    state: CrewState,
    breath: Float,
    sweep: Float,
    glow: Float,
) {
    val center = Offset(GRID / 2, GRID / 2)
    if (glow > 0f) drawCircle(brush = GlowBrush, radius = GRID / 2, center = center, alpha = glow)
    scale(1f + 0.04f * breath, pivot = center) {
        drawBody(teammate)
        drawFace(teammate)
    }
    when (state) {
        // A scan arc around the character. It sweeps once, then holds as a still arc.
        CrewState.WORKING ->
            rotate(degrees = 360f * sweep - 90f, pivot = center) {
                drawArc(
                    color = OrbitColors.Accent2,
                    startAngle = 0f,
                    sweepAngle = 100f,
                    useCenter = false,
                    topLeft = Offset(2f, 2f),
                    size = Size(GRID - 4f, GRID - 4f),
                    style = Stroke(width = 2f, cap = StrokeCap.Round),
                )
            }
        // The settled "needs you" mark: a still gold ring.
        CrewState.NEEDS_YOU ->
            drawCircle(OrbitColors.Accent, radius = GRID / 2 - 1.5f, center = center, style = Stroke(width = 2.2f))
        CrewState.RESTING, CrewState.DONE -> Unit
    }
}

private fun DrawScope.drawBody(teammate: Teammate) {
    when (teammate) {
        Teammate.AUDITOR -> {
            drawCircle(BodyBrush, radius = 15f, center = Offset(24f, 24f))
            drawCircle(OrbitColors.Accent, radius = 19.5f, center = Offset(24f, 24f), style = Stroke(width = 2f))
        }
        Teammate.FIXER -> {
            drawPath(DiamondPath, BodyBrush)
            // The facets: a girdle line and two crown lines.
            val line = OrbitColors.Accent3
            drawLine(line, Offset(8f, 20f), Offset(40f, 20f), strokeWidth = 1.2f, cap = StrokeCap.Round)
            drawLine(line, Offset(17f, 20f), Offset(24f, 6f), strokeWidth = 1.2f, cap = StrokeCap.Round)
            drawLine(line, Offset(31f, 20f), Offset(24f, 6f), strokeWidth = 1.2f, cap = StrokeCap.Round)
        }
        Teammate.COACH -> drawPath(StarPath, BodyBrush)
    }
}

/** Two eyes that are never plain circles. */
private fun DrawScope.drawFace(teammate: Teammate) {
    val ink = OrbitColors.AccentInk
    val y = if (teammate == Teammate.FIXER) 22f else 23f
    when (teammate) {
        // Upright slits.
        Teammate.AUDITOR ->
            listOf(19.5f, 28.5f).forEach { x ->
                drawLine(ink, Offset(x, y - 3.2f), Offset(x, y + 3.2f), strokeWidth = EYE_STROKE, cap = StrokeCap.Round)
            }
        // Slits slanted in toward the nose.
        Teammate.FIXER -> {
            drawLine(ink, Offset(17.5f, y + 3f), Offset(21.5f, y - 3f), strokeWidth = EYE_STROKE, cap = StrokeCap.Round)
            drawLine(ink, Offset(30.5f, y + 3f), Offset(26.5f, y - 3f), strokeWidth = EYE_STROKE, cap = StrokeCap.Round)
        }
        // Crescents, open downward, like closed smiling eyes.
        Teammate.COACH ->
            listOf(19.5f, 28.5f).forEach { x ->
                drawArc(
                    color = ink,
                    startAngle = 200f,
                    sweepAngle = 140f,
                    useCenter = false,
                    topLeft = Offset(x - 3.2f, y - 2f),
                    size = Size(6.4f, 6.4f),
                    style = Stroke(width = 2.2f, cap = StrokeCap.Round),
                )
            }
    }
}
