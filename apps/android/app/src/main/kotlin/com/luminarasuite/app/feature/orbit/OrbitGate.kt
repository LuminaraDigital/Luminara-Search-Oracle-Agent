package com.luminarasuite.app.feature.orbit

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.viewmodel.compose.viewModel
import com.luminarasuite.app.core.network.OrbitRepository
import com.luminarasuite.app.core.orbit.OrbitModeViewModel
import com.luminarasuite.app.core.orbit.OrbitUi
import com.luminarasuite.app.core.orbit.SharedOrbitPrefs

/**
 * The one place that chooses between the plain black splash, Orbit and today's screens. It is called once
 * from the app root. [classic] is told whether to offer "Try the new look" and what that does.
 */
@Composable
internal fun OrbitGate(
    orbit: OrbitRepository,
    signedIn: Boolean,
    accountKey: String,
    orbitContent: @Composable (onUseClassic: () -> Unit) -> Unit,
    classic: @Composable (canTryNewLook: Boolean, onTryNewLook: () -> Unit) -> Unit,
) {
    val context = LocalContext.current.applicationContext
    val mode =
        viewModel(key = "orbit-mode-$signedIn-$accountKey") {
            OrbitModeViewModel(orbit, SharedOrbitPrefs(context), signedIn)
        }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { mode.onResume() }
    when (val ui = mode.ui.collectAsState().value) {
        OrbitUi.Splash -> Box(Modifier.fillMaxSize().background(Color.Black).testTag("orbit_splash"))
        OrbitUi.Orbit -> orbitContent { mode.useClassic(true) }
        is OrbitUi.Classic -> classic(ui.canTryNewLook) { mode.useClassic(false) }
    }
}
