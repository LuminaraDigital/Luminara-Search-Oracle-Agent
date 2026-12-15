package com.luminarasuite.app.core.orbit

import com.luminarasuite.app.core.network.OrbitRepository

/** The words of a notification. The teammate only; the total says how many are waiting. */
internal data class ApprovalNotificationText(
    val title: String,
    val text: String,
)

/** One new request names its teammate; several say how many. Both count everything pending. */
internal fun approvalNotificationText(
    newToolNames: List<String>,
    totalPending: Int,
): ApprovalNotificationText {
    val total = maxOf(totalPending, newToolNames.size)
    return if (newToolNames.size == 1) {
        val who = teammateOf(newToolNames.first())?.displayName ?: "A teammate"
        val text = if (total > 1) "$total waiting in your Inbox" else "Open your Inbox to decide"
        ApprovalNotificationText("$who needs your OK", text)
    } else {
        ApprovalNotificationText("$total things need your OK", "Open your Inbox to decide")
    }
}

/**
 * One run of the background check. Kept free of Android so it can be tested:
 * - no session: the switch is turned off, so a signed-out phone never keeps checking;
 * - permission revoked: nothing is marked as seen, so those requests still notify once it is back;
 * - otherwise new ids notify once.
 */
internal class ApprovalCheck(
    private val orbit: OrbitRepository,
    private val planner: ApprovalNotifyPlanner,
    private val canNotify: () -> Boolean,
    private val onNoSession: () -> Unit,
    private val post: (ApprovalNotificationText) -> Unit,
) {
    suspend fun run(accountKey: String?) {
        if (accountKey.isNullOrBlank()) {
            onNoSession()
            return
        }
        if (!canNotify()) return
        val open = orbit.pendingApprovals().getOrNull() ?: return
        val byId = open.associateBy { it.id }
        val fresh = planner.newIds(accountKey, byId.keys)
        if (fresh.isNotEmpty()) post(approvalNotificationText(fresh.mapNotNull { byId[it]?.toolName }, open.size))
    }
}
