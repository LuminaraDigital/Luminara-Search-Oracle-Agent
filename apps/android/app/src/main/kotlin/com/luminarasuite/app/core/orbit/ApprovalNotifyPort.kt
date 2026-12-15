package com.luminarasuite.app.core.orbit

import android.content.Context

/** The Android side of "tell me when something needs my OK". The permission is only ever asked from the switch. */
internal interface ApprovalNotifyPort {
    /** On only when the check is running and the system still allows notifications. */
    fun isOn(): Boolean

    fun hasPermission(): Boolean

    /** Starts the check. [openIds] baselines what already exists; null means take the baseline on the first run. */
    fun enable(
        accountKey: String?,
        openIds: Set<String>?,
    )

    fun disable()
}

/** The port backed by the real notification manager and WorkManager. */
internal class AndroidApprovalNotifyPort(
    private val context: Context,
) : ApprovalNotifyPort {
    override fun isOn() = ApprovalNotifications.isEnabled(context) && hasPermission()

    override fun hasPermission() = !ApprovalNotifications.needsPermission(context)

    override fun enable(
        accountKey: String?,
        openIds: Set<String>?,
    ) = ApprovalNotifications.enable(context, accountKey, openIds)

    override fun disable() = ApprovalNotifications.disable(context)
}
