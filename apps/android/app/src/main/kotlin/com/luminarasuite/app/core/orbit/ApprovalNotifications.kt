package com.luminarasuite.app.core.orbit

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import androidx.work.CoroutineWorker
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.luminarasuite.app.LuminaraApplication
import com.luminarasuite.app.MainActivity
import com.luminarasuite.app.R
import kotlinx.coroutines.flow.first
import java.util.concurrent.TimeUnit

/** Preferences-backed memory for the approval check. Holds request ids only, never request content. */
class PrefsApprovalSeenStore(
    context: Context,
) : ApprovalSeenStore {
    private val prefs = context.applicationContext.getSharedPreferences("orbit_approvals", Context.MODE_PRIVATE)

    override var enabled: Boolean
        get() = prefs.getBoolean(KEY_ENABLED, false)
        set(value) = prefs.edit { putBoolean(KEY_ENABLED, value) }

    override var baselineAccount: String?
        get() = prefs.getString(KEY_ACCOUNT, null)
        set(value) = prefs.edit { putString(KEY_ACCOUNT, value) }

    override var seenIds: Set<String>
        get() = prefs.getStringSet(KEY_SEEN, emptySet()).orEmpty().toSet()
        set(value) = prefs.edit { putStringSet(KEY_SEEN, value) }

    private companion object {
        const val KEY_ENABLED = "enabled"
        const val KEY_ACCOUNT = "baseline_account"
        const val KEY_SEEN = "seen_ids"
    }
}

/**
 * Approval notifications. The lock screen shows no content (private visibility with a bare public
 * version), the full text is the teammate and the action type only, tapping opens the Inbox, and
 * there is no approve button on the notification.
 */
object ApprovalNotifications {
    const val CHANNEL_ID = "approvals"
    const val EXTRA_OPEN_INBOX = "com.luminarasuite.app.OPEN_INBOX"
    private const val WORK_NAME = "orbit_approval_check"
    private const val CHECK_MINUTES = 15L // WorkManager's floor for periodic work.
    private const val SUMMARY_ID = 7101

    fun needsPermission(context: Context): Boolean =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED

    fun isEnabled(context: Context): Boolean = PrefsApprovalSeenStore(context).enabled

    /** Turns checking on. [openIds] and [accountId] baseline what already exists, so none of it notifies. */
    fun enable(
        context: Context,
        accountId: String?,
        openIds: Set<String>?,
    ) {
        val store = PrefsApprovalSeenStore(context)
        store.enabled = true
        // Without a baseline now, the first background run takes it silently.
        if (accountId != null && openIds != null) ApprovalNotifyPlanner(store).baseline(accountId, openIds)
        createChannel(context)
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(
            WORK_NAME,
            ExistingPeriodicWorkPolicy.UPDATE,
            PeriodicWorkRequestBuilder<ApprovalCheckWorker>(CHECK_MINUTES, TimeUnit.MINUTES)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build(),
        )
    }

    fun disable(context: Context) {
        ApprovalNotifyPlanner(PrefsApprovalSeenStore(context)).turnedOff()
        WorkManager.getInstance(context).cancelUniqueWork(WORK_NAME)
    }

    private fun createChannel(context: Context) {
        val channel =
            NotificationChannel(CHANNEL_ID, "Needs your OK", NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = "Tells you when a teammate is waiting for your approval"
                lockscreenVisibility = Notification.VISIBILITY_PRIVATE
            }
        context.getSystemService(NotificationManager::class.java)?.createNotificationChannel(channel)
    }

    /** One notification per new request, or one summary when several arrive together. */
    fun post(
        context: Context,
        toolNames: List<String>,
    ) {
        if (toolNames.isEmpty() || needsPermission(context)) return
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        if (toolNames.size == 1) {
            val tool = toolNames.first()
            val who = teammateOf(tool)?.displayName ?: "A teammate"
            manager.notify(
                SUMMARY_ID,
                build(context, "$who needs your OK", actionTypeOf(tool).label),
            )
        } else {
            manager.notify(
                SUMMARY_ID,
                build(context, "${toolNames.size} things need your OK", "Open your Inbox to decide"),
            )
        }
    }

    private fun build(
        context: Context,
        title: String,
        text: String,
    ): Notification {
        val open =
            PendingIntent.getActivity(
                context,
                SUMMARY_ID,
                Intent(context, MainActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                    .putExtra(EXTRA_OPEN_INBOX, true),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
        // What shows on the lock screen: no teammate, no action, nothing to read.
        val publicVersion =
            NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_launcher_monochrome)
                .setContentTitle("Luminara")
                .setContentText("Something needs your OK")
                .build()
        return NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher_monochrome)
            .setContentTitle(title)
            .setContentText(text)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicVersion)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setContentIntent(open)
            .setAutoCancel(true)
            .build()
    }
}

/** The periodic check. It uses the same signed-in session as the rest of the app and sends nothing anywhere else. */
class ApprovalCheckWorker(
    context: Context,
    params: WorkerParameters,
) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val app = applicationContext as LuminaraApplication
        val vault = app.repository.vaultFlow.first()
        if (!vault.isSignedIn) return Result.success()
        val open = app.orbit.pendingApprovals().getOrNull() ?: return Result.success()
        val byId = open.associateBy { it.id }
        val fresh = ApprovalNotifyPlanner(PrefsApprovalSeenStore(applicationContext)).newIds(vault.accountId.ifBlank { vault.email }, byId.keys)
        ApprovalNotifications.post(applicationContext, fresh.mapNotNull { byId[it]?.toolName })
        return Result.success()
    }
}
