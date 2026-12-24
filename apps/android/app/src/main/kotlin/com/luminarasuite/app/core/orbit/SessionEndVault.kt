package com.luminarasuite.app.core.orbit

import com.luminarasuite.app.core.auth.VaultStorage

/**
 * Every way a session ends (sign out, account deletion, a refresh the server refuses) clears the vault,
 * so this is the one place that stops the approval check when a session ends.
 */
class SessionEndVault(
    private val inner: VaultStorage,
    private val onSessionEnded: () -> Unit,
) : VaultStorage by inner {
    override suspend fun clearSession(expectedToken: String?): Boolean {
        if (!inner.clearSession(expectedToken)) return false
        onSessionEnded()
        return true
    }
}
