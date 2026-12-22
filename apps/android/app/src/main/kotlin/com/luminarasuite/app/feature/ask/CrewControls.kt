package com.luminarasuite.app.feature.ask

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Base64
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import com.luminarasuite.app.LuminaraApplication
import com.luminarasuite.app.core.network.CrewProfile
import com.luminarasuite.app.core.network.RoutineSettings
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import retrofit2.HttpException
import java.io.ByteArrayOutputStream
import java.text.DateFormat
import java.util.Date
import kotlin.coroutines.cancellation.CancellationException

private suspend fun imageData(resolver: ContentResolver, uri: Uri) =
    withContext(Dispatchers.IO) {
        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) }
        require(options.outWidth > 0 && options.outHeight > 0)
        options.inJustDecodeBounds = false
        while (maxOf(options.outWidth, options.outHeight) / options.inSampleSize > 1024) {
            options.inSampleSize *= 2
        }
        val bitmap =
            requireNotNull(resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) })
        val bytes = ByteArrayOutputStream()
        try {
            require(bitmap.compress(Bitmap.CompressFormat.JPEG, 80, bytes))
        } finally {
            bitmap.recycle()
        }
        require(bytes.size() <= 520000)
        "data:image/jpeg;base64," + Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP)
    }

private enum class Operation { Refresh, Save, Run, Analyze, Erase }

@Composable
internal fun CrewControls(model: AskViewModel, close: () -> Unit) {
    val context = LocalContext.current
    val api = (context.applicationContext as LuminaraApplication).crewApi
    val id = model.bot.name.lowercase()
    val scope = rememberCoroutineScope()
    var profile by remember { mutableStateOf<CrewProfile?>(null) }
    var busy by remember { mutableStateOf(false) }
    var notice by remember { mutableStateOf("") }
    var confirm by remember { mutableStateOf(false) }
    var image by remember { mutableStateOf<Uri?>(null) }
    var summary by remember { mutableStateOf("") }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) {
        image = it
        summary = ""
    }

    fun update(action: Operation) {
        if (busy) return
        busy = true
        notice = "Working…"
        scope.launch {
            try {
                val value = profile
                if (action == Operation.Erase) {
                    api.clear(id)
                    summary = ""
                    image = null
                    confirm = false
                } else if (action != Operation.Refresh && value != null) {
                    api.save(id, RoutineSettings(value.memory, value.task, value.cadence, value.cap))
                    if (action == Operation.Run) api.run(id, emptyMap())
                    if (action == Operation.Analyze) {
                        val data = imageData(context.contentResolver, requireNotNull(image))
                        summary = api.run(id, mapOf("image" to data)).text
                    }
                }
                profile = api.load(id)
                notice = if (action == Operation.Run) "Started. Refresh to see the draft." else "Synced"
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: HttpException) {
                notice =
                    if (error.code() ==
                        429
                    ) {
                        "Check your limit or wait a minute."
                    } else {
                        "Check your task, limit and account access."
                    }
            } catch (_: java.io.IOException) {
                notice = "Could not connect or read the image."
            } catch (_: IllegalArgumentException) {
                notice = "Check your image or refresh the routine."
            } catch (_: SecurityException) {
                notice = "Select the image again to grant access."
            } finally {
                busy = false
            }
        }
    }
    LaunchedEffect(id) { update(Operation.Refresh) }
    fun attach(text: String) {
        model.attach(text)
        close()
    }
    AlertDialog(
        onDismissRequest = close,
        title = { Text(model.bot.title + " routines") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(notice)
                TextButton(enabled = !busy, onClick = { update(Operation.Refresh) }) { Text("Refresh") }
                profile?.let { p ->
                    RoutineFields(p, !busy) { profile = it }
                    if (p.memory.isNotBlank()) TextButton(onClick = { attach(p.memory) }) { Text("Attach notes") }
                    TextButton(enabled = !busy && p.task.isNotBlank() && p.cap > p.used, onClick = {
                        update(Operation.Run)
                    }) { Text("Save & run") }
                    TextButton(enabled = !busy, onClick = { picker.launch("image/*") }) { Text("Choose screenshot") }
                    if (image != null) {
                        TextButton(enabled = !busy && p.cap > p.used, onClick = { update(Operation.Analyze) }) {
                            Text("Save & analyze with Cloudflare AI")
                        }
                    }
                    if (summary.isNotBlank()) {
                        Text(summary)
                        TextButton(onClick = { attach(summary) }) { Text("Attach description") }
                    }
                    p.runs.forEach { run ->
                        Text(DateFormat.getDateTimeInstance().format(Date(run.started)) + " · " + run.state)
                        if (run.result.isNotBlank()) {
                            Text(run.result)
                            TextButton(onClick = { attach(run.result) }) { Text("Attach draft") }
                        }
                    }
                    TextButton(enabled = !busy, onClick = {
                        if (confirm) update(Operation.Erase) else confirm = true
                    }) {
                        Text(if (confirm) "Confirm erase and stop schedule" else "Erase routine and drafts")
                    }
                }
            }
        },
        confirmButton = {
            TextButton(enabled = !busy && profile != null, onClick = { update(Operation.Save) }) { Text("Save") }
        },
        dismissButton = { TextButton(onClick = close) { Text("Close") } },
    )
}

@Composable
private fun RoutineFields(p: CrewProfile, enabled: Boolean, change: (CrewProfile) -> Unit) {
    OutlinedTextField(p.memory, {
        change(p.copy(memory = it.take(1200)))
    }, enabled = enabled, label = { Text("Synced account notes") })
    OutlinedTextField(p.task, {
        change(p.copy(task = it.take(800)))
    }, enabled = enabled, label = { Text("Task · drafts only") })
    Text("08:00 UTC · Weekly runs on Mondays")
    Row {
        listOf("off", "daily", "weekly").forEach { cadence ->
            TextButton(enabled = enabled, onClick = { change(p.copy(cadence = cadence)) }) {
                Text(if (p.cadence == cadence) "✓ $cadence" else cadence)
            }
        }
    }
    OutlinedTextField(
        if (p.cap == 0) "" else p.cap.toString(),
        {
            if (it.all(Char::isDigit) &&
                it.length <= 3
            ) {
                change(p.copy(cap = (it.toIntOrNull() ?: 0).coerceAtMost(500)))
            }
        },
        enabled = enabled,
        label = { Text("Monthly cents · 0 to 500") },
    )
    Text("${p.used}¢ reserved this month. Each attempt reserves 1¢ including images. Separate from chat and billing.")
}
