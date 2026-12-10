package com.luminarasuite.app.core.orbit

/** A tap on an approval notification opens the Inbox once, not again after a rotation or a restore. */
object InboxDeepLink {
    fun wanted(
        hasExtra: Boolean,
        restoredFromSavedState: Boolean,
    ): Boolean = hasExtra && !restoredFromSavedState
}
