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
import androidx.work.Constraints
import androidx.work.CoroutineWorker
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
internal class PrefsApprovalSeenStore(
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
internal object ApprovalNotifications {
    const val CHANNEL_ID = "approvals"
    const val EXTRA_OPEN_INBOX = "com.luminarasuite.app.OPEN_INBOX"
    private const val WORK_NAME = "orbit_approval_check"
    private const val CHECK_MINUTES = 15L // WorkManager's floor for periodic work.
    private const val SUMMARY_ID = 7101

    fun needsPermission(context: Context): Boolean =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED

    private var seenStore: ApprovalSeenStore? = null

    /** The one store for this process. */
    @Synchronized
    fun store(context: Context): ApprovalSeenStore =
        seenStore ?: PrefsApprovalSeenStore(context).also { seenStore = it }

    fun isEnabled(context: Context): Boolean = store(context).enabled

    /** Turns checking on. [openIds] and [accountId] baseline what already exists, so none of it notifies. */
    fun enable(
        context: Context,
        accountId: String?,
        openIds: Set<String>?,
    ) {
        val store = store(context)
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
        ApprovalNotifyPlanner(store(context)).turnedOff()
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

    /** One notification for the new requests. It replaces the previous one instead of stacking. */
    fun post(
        context: Context,
        words: ApprovalNotificationText,
    ) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        manager.notify(SUMMARY_ID, build(context, words.title, words.text))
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
        val accountKey = vault.accountId.ifBlank { vault.email }.takeIf { vault.isSignedIn }
        ApprovalCheck(
            orbit = app.orbit,
            planner = ApprovalNotifyPlanner(ApprovalNotifications.store(applicationContext)),
            canNotify = { !ApprovalNotifications.needsPermission(applicationContext) },
            onNoSession = { ApprovalNotifications.disable(applicationContext) },
            post = { ApprovalNotifications.post(applicationContext, it) },
        ).run(accountKey)
        // Success even when the list could not be read: the next 15-minute run tries again.
        return Result.success()
    }
}
