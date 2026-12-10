package com.luminarasuite.app.core.orbit

/** What the approval check remembers between runs. */
interface ApprovalSeenStore {
    var enabled: Boolean

    /** The account the seen ids belong to. Null means no baseline has been taken yet. */
    var baselineAccount: String?
    var seenIds: Set<String>
}

/**
 * Decides which open requests deserve a notification.
 * - Nothing fires for requests that already existed when the switch was turned on (the baseline).
 * - Each request id fires at most once.
 * - A new account, or a missed baseline, is baselined silently on the next run.
 */
class ApprovalNotifyPlanner(
    private val store: ApprovalSeenStore,
) {
    /** The switch was turned on: everything open right now counts as already seen. */
    fun baseline(
        accountId: String,
        openIds: Set<String>,
    ) {
        store.baselineAccount = accountId
        store.seenIds = openIds
    }

    /** The ids to notify about now, and records them as seen. */
    fun newIds(
        accountId: String,
        openIds: Set<String>,
    ): List<String> {
        if (!store.enabled || accountId.isBlank()) return emptyList()
        if (store.baselineAccount != accountId) {
            baseline(accountId, openIds)
            return emptyList()
        }
        val fresh = openIds.filter { it !in store.seenIds }
        // Keeping only open ids keeps the list small; a request never reopens.
        store.seenIds = openIds
        return fresh
    }

    fun turnedOff() {
        store.enabled = false
        store.baselineAccount = null
        store.seenIds = emptySet()
    }
}

const val NOTIFICATIONS_DENIED_MESSAGE =
    "Notifications are off for Luminara, so I cannot tell you when something needs your OK. " +
        "You can allow them in your phone's settings."

/** The "Tell me when something needs my OK" switch. The permission is asked only from here. */
data class NotifySwitchState(
    val on: Boolean = false,
    val message: String? = null,
    /** True while the system permission dialog is open. */
    val askingPermission: Boolean = false,
) {
    /** The person flipped the switch. [permissionGranted] is true on phones that need no permission. */
    fun toggled(
        wantOn: Boolean,
        permissionGranted: Boolean,
    ): NotifySwitchState =
        when {
            !wantOn -> NotifySwitchState(on = false)
            permissionGranted -> NotifySwitchState(on = true)
            else -> NotifySwitchState(on = false, askingPermission = true)
        }

    /** The system dialog answered. Denied puts the switch back off and says why. */
    fun permissionResult(granted: Boolean): NotifySwitchState =
        if (granted) {
            NotifySwitchState(
                on = true,
            )
        } else {
            NotifySwitchState(on = false, message = NOTIFICATIONS_DENIED_MESSAGE)
        }
}
