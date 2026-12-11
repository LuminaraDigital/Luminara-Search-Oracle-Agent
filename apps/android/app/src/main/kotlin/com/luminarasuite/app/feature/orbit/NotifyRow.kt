package com.luminarasuite.app.feature.orbit

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.luminarasuite.app.core.designsystem.OrbitColors
import com.luminarasuite.app.core.orbit.NotifySwitchState

/** Read out politely when it changes: errors and notices. */
internal val Polite = Modifier.semantics { liveRegion = LiveRegionMode.Polite }

/** The whole row is the switch, so a screen reader reads the label with it. */
@Composable
internal fun NotifyRow(
    state: NotifySwitchState,
    onChange: (Boolean) -> Unit,
) {
    val on = state == NotifySwitchState.On
    val message = (state as? NotifySwitchState.Off)?.message
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(
            modifier =
            Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp)
                .toggleable(value = on, role = Role.Switch, onValueChange = onChange)
                .testTag("orbit_notify_switch"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                "Tell me when something needs my OK",
                style = OrbitText.Body.copy(color = OrbitColors.Ink),
                modifier = Modifier.weight(1f),
            )
            Switch(
                checked = on,
                onCheckedChange = null,
                colors =
                SwitchDefaults.colors(
                    checkedThumbColor = OrbitColors.AccentInk,
                    checkedTrackColor = OrbitColors.Accent,
                    uncheckedThumbColor = OrbitColors.Ink2,
                    uncheckedTrackColor = OrbitColors.Paper3,
                ),
            )
        }
        if (message != null) {
            Text(
                message,
                style = OrbitText.Body.copy(color = OrbitColors.Accent2),
                modifier = Polite.testTag("orbit_notify_message"),
            )
        }
    }
}
