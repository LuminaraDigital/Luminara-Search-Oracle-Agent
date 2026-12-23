package com.luminarasuite.app.feature.orbit

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.viewmodel.compose.viewModel
import com.luminarasuite.app.core.network.OrbitRepository
import com.luminarasuite.app.core.orbit.AndroidApprovalNotifyPort

@Composable
internal fun ActivityScreen(
    orbit: OrbitRepository,
    accountKey: String,
    approvals: Boolean,
    selectApprovals: (Boolean) -> Unit,
    audit: (String) -> Unit,
    ask: (String) -> Unit,
) {
    val context = LocalContext.current.applicationContext
    val home = viewModel { HomeViewModel(orbit) }
    val inbox = viewModel { InboxViewModel(orbit, AndroidApprovalNotifyPort(context), accountKey) }
    val state by inbox.state.collectAsState()
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        home.refresh()
        inbox.refresh()
    }
    Column {
        Row(Modifier.fillMaxWidth()) {
            TextButton({ selectApprovals(false) }, Modifier.weight(1f), enabled = approvals) { Text("Work history") }
            TextButton({ selectApprovals(true) }, Modifier.weight(1f), enabled = !approvals) {
                Text("Approvals (" + state.cards.size + ")")
            }
        }
        if (approvals) InboxScreen(inbox) else HomeScreen(home, audit, { selectApprovals(true) }, ask)
    }
}
