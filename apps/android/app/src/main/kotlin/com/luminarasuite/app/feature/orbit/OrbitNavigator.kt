package com.luminarasuite.app.feature.orbit

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.setValue

/** The three places on the bottom bar. */
internal enum class OrbitPlace { HOME, TEAMMATES, INBOX }

/** Screens that open full screen over a place, each with a way back. */
internal enum class OrbitTool { AUDIT, ASK, SETTINGS, PROFILE, ENQUIRIES, MEMORY, SHARED }

/** Where the person is: on a place, or in a tool opened over it. */
internal sealed interface Destination {
    data class Tab(
        val place: OrbitPlace,
    ) : Destination

    data class Tool(
        val tool: OrbitTool,
    ) : Destination
}

/**
 * Where the person is in Orbit and how Back moves. A tool opens over the place that was showing, and
 * closing it returns there. Profile, Enquiries and Memory are opened from Settings, so Back returns to it.
 */
internal class OrbitNavigator(
    place: OrbitPlace = OrbitPlace.HOME,
    tool: OrbitTool? = null,
    askSeed: String? = null,
) {
    var place by mutableStateOf(place)
        private set
    var tool by mutableStateOf(tool)
        private set

    /** The question Ask opens with, until Ask has taken it. */
    var askSeed by mutableStateOf(askSeed)
        private set

    val destination: Destination
        get() = tool?.let { Destination.Tool(it) } ?: Destination.Tab(place)

    /** True when Back would move somewhere: out of a tool, or from Teammates or Inbox to Home. */
    val canGoBack: Boolean get() = tool != null || place != OrbitPlace.HOME

    fun selectPlace(next: OrbitPlace) {
        tool = null
        place = next
    }

    fun open(next: OrbitTool) {
        tool = next
    }

    /** A tap on an approval notification lands on the Inbox, whatever was open. */
    fun openInbox() = selectPlace(OrbitPlace.INBOX)

    /** Opens Ask with [seed] as its first question. */
    fun askAbout(seed: String) {
        askSeed = seed
        tool = OrbitTool.ASK
    }

    fun askSeedTaken() {
        askSeed = null
    }

    /** A shared report link opens the existing shared report screen. */
    fun openShared() = open(OrbitTool.SHARED)

    fun back() {
        when (tool) {
            OrbitTool.PROFILE, OrbitTool.ENQUIRIES, OrbitTool.MEMORY -> tool = OrbitTool.SETTINGS
            null -> if (place != OrbitPlace.HOME) place = OrbitPlace.HOME
            else -> tool = null
        }
    }

    companion object {
        val Saver =
            listSaver<OrbitNavigator, String?>(
                save = { listOf(it.place.name, it.tool?.name, it.askSeed) },
                restore = {
                    OrbitNavigator(
                        place = OrbitPlace.valueOf(requireNotNull(it[0])),
                        tool = it[1]?.let(OrbitTool::valueOf),
                        askSeed = it[2],
                    )
                },
            )
    }
}
