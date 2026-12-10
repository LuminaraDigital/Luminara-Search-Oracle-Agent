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
interface OrbitPrefs {
    /** The last clean answer from the server, or null if it never gave one. */
    var lastKnownServer: Boolean?

    /** The person chose "Use the classic app". */
    var classicOverride: Boolean
}

class SharedOrbitPrefs(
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

/** The rules for which UI a signed-in person gets. */
object OrbitMode {
    /** How long a cold start waits for health before using what it knew last time. */
    const val SPLASH_CAP_MS = 4_000L

    /** The first decision of a session: a clean answer, else the last known one, else classic. */
    fun atStart(
        answer: Boolean?,
        lastKnown: Boolean?,
    ): Boolean = answer ?: lastKnown ?: false

    /**
     * A later answer (on resume). Only a clean false can turn Orbit off. A true never turns it on under
     * the person's hands; it is remembered for the next launch.
     */
    fun afterResume(
        current: Boolean,
        answer: Boolean?,
    ): Boolean = current && answer != false
}

/**
 * Holds the server switch and the person's classic choice for one signed-in session.
 * [serverOn] is null until the first decision, so the screen can show a plain splash.
 */
class OrbitModeViewModel(
    private val orbit: OrbitRepository,
    private val prefs: OrbitPrefs,
    private val capMs: Long = OrbitMode.SPLASH_CAP_MS,
) : ViewModel() {
    private val _serverOn = MutableStateFlow<Boolean?>(null)
    val serverOn: StateFlow<Boolean?> = _serverOn.asStateFlow()

    private val _classic = MutableStateFlow(prefs.classicOverride)
    val classic: StateFlow<Boolean> = _classic.asStateFlow()

    private var checking: Job? = null

    init {
        checking =
            viewModelScope.launch {
                val answer = withTimeoutOrNull(capMs) { orbit.androidEnabled() }
                answer?.let { prefs.lastKnownServer = it }
                _serverOn.value = OrbitMode.atStart(answer, prefs.lastKnownServer)
            }
    }

    /** Asks again when the app comes back. Does nothing until the first decision is made. */
    fun onResume() {
        if (_serverOn.value == null || checking?.isActive == true) return
        checking =
            viewModelScope.launch {
                val answer = orbit.androidEnabled()
                answer?.let { prefs.lastKnownServer = it }
                _serverOn.value = OrbitMode.afterResume(_serverOn.value == true, answer)
            }
    }

    fun useClassic(classic: Boolean) {
        prefs.classicOverride = classic
        _classic.value = classic
    }
}
