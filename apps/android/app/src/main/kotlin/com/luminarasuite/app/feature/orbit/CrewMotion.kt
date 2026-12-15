package com.luminarasuite.app.feature.orbit

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.database.ContentObserver
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState

/**
 * True when motion is allowed right now: the system animator scale is above zero ("remove animations"),
 * battery saver is off, and the screen is resumed. Both settings are watched while the app is on
 * screen, so changing them takes effect at once. Anything else draws the still version.
 */
@Composable
internal fun rememberCrewMotionAllowed(): Boolean {
    val context = LocalContext.current
    val lifecycleState by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val resumed = lifecycleState.isAtLeast(Lifecycle.State.RESUMED)
    var scale by remember { mutableFloatStateOf(animatorScale(context)) }
    var powerSave by remember { mutableStateOf(isPowerSave(context)) }
    DisposableEffect(context, resumed) {
        scale = animatorScale(context)
        powerSave = isPowerSave(context)
        val receiver =
            object : BroadcastReceiver() {
                override fun onReceive(
                    c: Context,
                    intent: Intent,
                ) {
                    powerSave = isPowerSave(context)
                }
            }
        val observer =
            object : ContentObserver(Handler(Looper.getMainLooper())) {
                override fun onChange(selfChange: Boolean) {
                    scale = animatorScale(context)
                }
            }
        if (resumed) {
            context.registerReceiver(receiver, IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED))
            context.contentResolver.registerContentObserver(
                Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE),
                false,
                observer,
            )
        }
        onDispose {
            if (resumed) {
                context.unregisterReceiver(receiver)
                context.contentResolver.unregisterContentObserver(observer)
            }
        }
    }
    return scale > 0f && resumed && !powerSave
}

private fun animatorScale(context: Context): Float =
    Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f)

private fun isPowerSave(context: Context): Boolean =
    context.getSystemService(PowerManager::class.java)?.isPowerSaveMode == true
