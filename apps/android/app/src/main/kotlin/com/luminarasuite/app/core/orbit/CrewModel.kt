package com.luminarasuite.app.core.orbit

/** The three teammates that exist today. Analyst and Prospector come later. */
internal enum class Teammate(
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
internal enum class CrewState(
    val words: String,
) {
    RESTING("resting"),
    WORKING("working"),
    NEEDS_YOU("needs you"),
    DONE("done"),
}

/** "Auditor, working": the accessible name of a character. */
internal fun crewDescription(
    teammate: Teammate,
    state: CrewState,
): String = "${teammate.displayName}, ${state.words}"

/** How many times "needs you" bobs before it settles to a still ring. */
internal const val NEEDS_YOU_BOBS = 3
