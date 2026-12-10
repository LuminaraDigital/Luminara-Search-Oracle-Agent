package com.luminarasuite.app.core.orbit

/** The three teammates that exist today (plan section 4.2). Analyst and Prospector come later. */
enum class Teammate(
    val displayName: String,
    val job: String,
) {
    AUDITOR("Auditor", "Finds what stops AI and search from recommending you"),
    FIXER("Fixer", "Drafts and ships fixes, with your yes"),
    COACH("Coach", "Picks this week's one decision and checks it happened"),
    ;

    companion object {
        fun fromName(
            name: String,
        ): Teammate? = entries.firstOrNull { it.displayName.equals(name.trim(), ignoreCase = true) }
    }
}

/** The four states drive the drawing, and always have words too, so colour and motion never carry state alone. */
enum class CrewState(
    val words: String,
) {
    RESTING("resting"),
    WORKING("working"),
    NEEDS_YOU("needs you"),
    DONE("done"),
}

/** "Auditor, working": the accessible name of a character. */
fun crewDescription(
    teammate: Teammate,
    state: CrewState,
): String = "${teammate.displayName}, ${state.words}"

/**
 * At most one character animates at a time. The one that most needs a look wins: needs you, then
 * working, then done, then resting. Ties go to the earlier one. Returns its index, or null for none.
 */
fun animatedCrewIndex(states: List<CrewState>): Int? {
    val priority = listOf(CrewState.NEEDS_YOU, CrewState.WORKING, CrewState.DONE, CrewState.RESTING)
    for (wanted in priority) {
        val index = states.indexOf(wanted)
        if (index >= 0) return index
    }
    return null
}

/**
 * Motion is allowed only when the system animator scale is above zero ("remove animations"),
 * battery saver is off, and the screen is resumed. Anything else draws the still version.
 */
fun animationsAllowed(
    animatorDurationScale: Float,
    resumed: Boolean,
    powerSave: Boolean,
): Boolean = animatorDurationScale > 0f && resumed && !powerSave

/** How many times "needs you" bobs before it settles to a still ring. */
const val NEEDS_YOU_BOBS = 3
