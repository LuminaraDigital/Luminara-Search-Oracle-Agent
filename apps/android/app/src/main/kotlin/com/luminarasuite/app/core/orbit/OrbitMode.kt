package com.luminarasuite.app.core.orbit

import android.content.Context
import androidx.core.content.edit
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.luminarasuite.app.core.network.OrbitRepository
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** What the app remembers about the switch between launches. */
internal interface OrbitPrefs {
    /** The last clean answer from the server, or null if it never gave one. */
    var lastKnownServer: Boolean?

    /** The person chose "Use the classic app". */
    var classicOverride: Boolean
}

internal class SharedOrbitPrefs(
    context: Context,
) : OrbitPrefs {
    private val prefs = context.applicationContext.getSharedPreferences("orbit_switch", Context.MODE_PRIVATE)

    override var lastKnownServer: Boolean?
        get() = if (prefs.contains(KEY_SERVER)) prefs.getBoolean(KEY_SERVER, false) else null
        set(value) =
            prefs.edit {
                if (value == null) remove(KEY_SERVER) else putBoolean(KEY_SERVER, value)
            }

    override var classicOverride: Boolean
        get() = prefs.getBoolean(KEY_CLASSIC, false)
        set(value) = prefs.edit { putBoolean(KEY_CLASSIC, value) }

    private companion object {
        const val KEY_SERVER = "last_known_server"
        const val KEY_CLASSIC = "classic_override"
    }
}

/** Which UI to show right now. There is nothing else to combine: this is the whole decision. */
internal sealed interface OrbitUi {
    /** A plain black screen while a signed-in cold start waits for the server switch. */
    data object Splash : OrbitUi

    data object Orbit : OrbitUi

    /** Today's screens. [canTryNewLook] is true when the person chose them while the new look is on. */
    data class Classic(
        val canTryNewLook: Boolean,
    ) : OrbitUi
}

/** How long a cold start waits for the switch before using what it knew last time. */
internal const val ORBIT_SPLASH_CAP_MS = 4_000L

/**
 * Decides [ui] for one account. Signed out is classic with no waiting. Signed in starts on [OrbitUi.Splash]
 * until the first clean answer, or the cap: then the answer, else the last known value, else classic.
 * Later checks only ever switch Orbit off (a clean false); classic never flips to Orbit by itself.
 */
internal class OrbitModeViewModel(
    private val orbit: OrbitRepository,
    private val prefs: OrbitPrefs,
    private val signedIn: Boolean,
    private val capMs: Long = ORBIT_SPLASH_CAP_MS,
) : ViewModel() {
    private var server: Boolean? = null
    private var classic = prefs.classicOverride
    private var checking: Job? = null

    private val _ui = MutableStateFlow<OrbitUi>(OrbitUi.Splash)
    val ui: StateFlow<OrbitUi> = _ui.asStateFlow()

    init {
        if (signedIn) {
            checking =
                viewModelScope.launch {
                    val answer = withTimeoutOrNull(capMs) { orbit.androidEnabled() }
                    answer?.let { prefs.lastKnownServer = it }
                    server = answer ?: prefs.lastKnownServer ?: false
                    publish()
                }
        } else {
            publish()
        }
    }

    /** Asks again when the app comes back. Does nothing until the first decision is made. */
    fun onResume() {
        if (!signedIn || server == null || checking?.isActive == true) return
        checking =
            viewModelScope.launch {
                val answer = orbit.androidEnabled()
                answer?.let { prefs.lastKnownServer = it }
                // Only a clean false can turn Orbit off; a true is kept for the next launch.
                if (answer == false) server = false
                publish()
            }
    }

    fun useClassic(classic: Boolean) {
        prefs.classicOverride = classic
        this.classic = classic
        publish()
    }

    private fun publish() {
        _ui.value =
            when {
                !signedIn -> OrbitUi.Classic(canTryNewLook = false)
                server == null -> OrbitUi.Splash
                server == true && !classic -> OrbitUi.Orbit
                else -> OrbitUi.Classic(canTryNewLook = server == true)
            }
    }
}
