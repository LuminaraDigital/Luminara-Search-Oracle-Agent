package com.luminarasuite.app.feature.ask

import android.content.Intent
import android.speech.RecognizerIntent
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.luminarasuite.app.core.designsystem.CrewBot
import com.luminarasuite.app.core.designsystem.CrewPortrait
import com.luminarasuite.app.core.designsystem.LuminaraColors
import com.luminarasuite.app.core.designsystem.LuminaraTextStyles
import com.luminarasuite.app.core.designsystem.ScreenGutter
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.time.LocalDate

@Composable
internal fun CrewInbox(threads: Map<CrewBot, AskViewModel>, open: (CrewBot) -> Unit) {
    var query by remember { mutableStateOf("") }
    val rows = threads.map { (member, model) -> member to model.uiState.collectAsState().value }
        .sortedByDescending { it.second.turns.firstOrNull()?.timestampMs ?: 0L }
    Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = ScreenGutter)) {
        Text(
            "Your crew",
            style = LuminaraTextStyles.SectionTitle.copy(fontSize = 24.sp),
            modifier = Modifier.padding(vertical = 12.dp),
        )
        OutlinedTextField(
            query,
            { query = it },
            Modifier.fillMaxWidth(),
            singleLine = true,
            placeholder = { Text("Search assistants and chats") },
            shape = androidx.compose.foundation.shape.RoundedCornerShape(12.dp),
        )
        val matches = rows.filter { (member, state) ->
            member.title.contains(query, true) ||
                member.job.contains(query, true) ||
                state.turns.any {
                    it.question.contains(query, true) ||
                        it.verdict.contains(query, true) ||
                        it.nextAction.contains(query, true)
                }
        }
        if (matches.isEmpty()) Text("No matching chats", modifier = Modifier.padding(16.dp))
        matches.forEach { (member, state) ->
            val last = state.turns.firstOrNull()
            Row(
                Modifier.fillMaxWidth().clickable { open(member) }.padding(vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                CrewPortrait(member, 46.dp)
                Column(Modifier.weight(1f)) {
                    Text(member.title, style = LuminaraTextStyles.SectionTitle)
                    Text(
                        when {
                            state.isLoading -> state.statusLine ?: "Working"
                            state.promptInput.isNotBlank() -> "Draft · " + state.promptInput
                            else -> last?.verdict ?: member.job
                        },
                        style = LuminaraTextStyles.Body.copy(fontSize = 13.sp, color = LuminaraColors.Ink3),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Text(
                    if (last != null &&
                        last.id != state.history.readId
                    ) {
                        "New"
                    } else {
                        "›"
                    },
                    color = LuminaraColors.GoldLight,
                )
            }
        }
    }
}

@Composable
internal fun ChatHeader(model: AskViewModel, state: AskUiState, onCrew: () -> Unit, signedIn: Boolean) {
    var routines by remember { mutableStateOf(false) }
    if (signedIn && routines) CrewControls(model) { routines = false }
    var settings by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().padding(horizontal = ScreenGutter), verticalAlignment = Alignment.CenterVertically) {
        CrewPortrait(model.bot, 48.dp)
        TextButton(onClick = onCrew) { Text(model.bot.title + "  ▾", style = LuminaraTextStyles.SectionTitle) }
        Column(Modifier.weight(1f), horizontalAlignment = Alignment.End) {
            TextButton(onClick = { settings = true }) { Text("Chat controls", color = LuminaraColors.GoldLight) }
        }
    }
    if (state.storageError) Text("Chat storage unavailable. Changes may be lost.", color = LuminaraColors.ErrorRed)
    if (settings) {
        AlertDialog(
            onDismissRequest = { settings = false },
            title = { Text(model.bot.title + " chat") },
            text = {
                val history = state.history
                val used = if (history.day == LocalDate.now().toString()) history.requests else 0
                Column {
                    Text(
                        "Signed-in chats keep 40 replies here. Clear to forget this thread.",
                    )
                    Text("Today · $used requests. Each mention uses one request. Your plan limits still apply.")
                    if (signedIn) {
                        TextButton(onClick = {
                            settings = false
                            routines = true
                        }) { Text("Routines & images") }
                    }
                    TextButton(onClick = model::cycleLimit) {
                        Text("Daily device limit · " + (history.limit.takeIf { it > 0 }?.toString() ?: "Off"))
                    }
                }
            },
            dismissButton = {
                TextButton(
                    onClick = {
                        model.clearHistory()
                        settings = false
                    },
                    enabled =
                    !state.isLoading && state.turns.isNotEmpty(),
                ) {
                    Text("Clear chat")
                }
            },
            confirmButton = { TextButton(onClick = { settings = false }) { Text("Done") } },
        )
    }
}

@Composable
internal fun ComposerTools(model: AskViewModel, state: AskUiState) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var picking by remember { mutableStateOf(false) }
    fun append(text: String) = model.updatePrompt((model.uiState.value.promptInput + " " + text).trimStart())
    val voice = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        result.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()?.let { append(it) }
    }
    val file = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) {
            scope.launch {
                val content = withContext(Dispatchers.IO) {
                    runCatching {
                        context.contentResolver.openInputStream(uri)?.bufferedReader()?.use { reader ->
                            val chars = CharArray(4001)
                            var count = 0
                            while (count < chars.size) {
                                val n = reader.read(chars, count, chars.size - count)
                                if (n <= 0) break
                                count += n
                            }
                            if (count in 1..4000) String(chars, 0, count) else null
                        }
                    }.getOrNull()
                }
                if (!content.isNullOrBlank()) {
                    model.attach(content)
                } else {
                    Toast.makeText(context, "Choose a text file up to 4,000 characters.", Toast.LENGTH_LONG).show()
                }
            }
        }
    }
    if (state.attachment != null) {
        Text(
            "Text attached · Sent to AI with your question. Web search off.",
            modifier = Modifier.padding(horizontal = ScreenGutter),
            color = LuminaraColors.GoldLight,
        )
    }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
        TextButton(onClick = { picking = !picking }) { Text("@ Crew") }
        if (state.attachment != null) {
            TextButton(onClick = { model.attach(null) }) { Text("Remove file") }
        } else {
            TextButton(onClick = { file.launch(arrayOf("text/*")) }) { Text("Add text") }
        }
        TextButton(onClick = {
            try {
                voice.launch(
                    Intent(
                        RecognizerIntent.ACTION_RECOGNIZE_SPEECH,
                    ).putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM),
                )
            } catch (_: android.content.ActivityNotFoundException) {
                Toast.makeText(context, "Speech input unavailable on this device.", Toast.LENGTH_SHORT).show()
            }
        }) { Text("Dictate") }
        if (state.turns.isNotEmpty()) {
            TextButton(onClick = {
                model.updatePrompt(state.turns.first().question)
            }) { Text("Retry") }
        }
    }
    if (picking) {
        AlertDialog(
            onDismissRequest = { picking = false },
            title = { Text("Invite to this chat") },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    Text(
                        "Mention up to three assistants. Each reply uses one AI request.",
                    )
                    CrewBot.entries.forEach { bot ->
                        TextButton(onClick = {
                            append("@" + bot.title + " ")
                            picking = false
                        }) { Text(bot.title) }
                    }
                }
            },
            confirmButton = { TextButton(onClick = { picking = false }) { Text("Close") } },
        )
    }
}
