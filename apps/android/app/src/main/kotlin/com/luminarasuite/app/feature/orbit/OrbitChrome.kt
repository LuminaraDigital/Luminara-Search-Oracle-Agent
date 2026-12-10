package com.luminarasuite.app.feature.orbit

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Groups
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.Inbox
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.luminarasuite.app.core.designsystem.OrbitColors
import com.luminarasuite.app.core.designsystem.OrbitRadii

private fun OrbitPlace.label() =
    when (this) {
        OrbitPlace.HOME -> "Home"
        OrbitPlace.TEAMMATES -> "Teammates"
        OrbitPlace.INBOX -> "Inbox"
    }

private fun OrbitPlace.icon(): ImageVector =
    when (this) {
        OrbitPlace.HOME -> Icons.Outlined.Home
        OrbitPlace.TEAMMATES -> Icons.Outlined.Groups
        OrbitPlace.INBOX -> Icons.Outlined.Inbox
    }

private fun OrbitPlace.tag() = "orbit_tab_${name.lowercase()}"

/** The entry to account and settings: sign out, privacy, keys and plan all live behind it. */
@Composable
internal fun YouRow(onOpen: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), horizontalArrangement = Arrangement.End) {
        TextButton(
            onClick = onOpen,
            modifier =
            Modifier
                .heightIn(min = 48.dp)
                .semantics { contentDescription = "You: account and settings" }
                .testTag("orbit_you"),
        ) {
            Icon(
                Icons.Outlined.Settings,
                contentDescription = null,
                tint = OrbitColors.Accent,
                modifier = Modifier.size(22.dp),
            )
            Text("  You", style = OrbitText.Title.copy(color = OrbitColors.Accent))
        }
    }
}

/** A tool's frame: a Back button, any extra [actions], then the tool's own screen. */
@Composable
internal fun ToolFrame(
    onBack: () -> Unit,
    actions: @Composable RowScope.() -> Unit = {},
    content: @Composable () -> Unit,
) {
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = onBack, modifier = Modifier.testTag("orbit_tool_back")) {
                Text("Back", style = OrbitText.Title.copy(color = OrbitColors.Accent))
            }
            actions()
        }
        Box(Modifier.weight(1f).fillMaxWidth()) { content() }
    }
}

/** The bottom bar. [selected] is null while a tool is open. */
@Composable
internal fun OrbitBar(
    selected: OrbitPlace?,
    waiting: Int,
    onSelect: (OrbitPlace) -> Unit,
) {
    Row(
        modifier =
        Modifier
            .fillMaxWidth()
            .background(OrbitColors.Paper2)
            .windowInsetsPadding(WindowInsets.navigationBars)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        OrbitPlace.entries.forEach { place ->
            val active = place == selected
            val tint = if (active) OrbitColors.AccentInk else OrbitColors.Ink2
            val count = if (place == OrbitPlace.INBOX && waiting > 0) waiting else null
            val name = place.label()
            Column(
                modifier =
                Modifier
                    .weight(1f)
                    .heightIn(min = 56.dp)
                    .clip(RoundedCornerShape(OrbitRadii.OrbitPill))
                    .background(if (active) OrbitColors.Accent else Color.Transparent)
                    .clickable(role = Role.Tab) { onSelect(place) }
                    .semantics {
                        this.selected = active
                        contentDescription = if (count != null) "$name, $count waiting" else name
                    }
                    .testTag(place.tag()),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                Icon(place.icon(), contentDescription = null, tint = tint, modifier = Modifier.size(22.dp))
                Text(
                    text = if (count != null) "$name $count" else name,
                    style = OrbitText.Label.copy(color = tint, fontSize = 11.sp, letterSpacing = 0.2.sp),
                )
            }
        }
    }
}
