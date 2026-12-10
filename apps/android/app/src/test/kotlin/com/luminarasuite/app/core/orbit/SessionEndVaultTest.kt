package com.luminarasuite.app.core.orbit

import com.luminarasuite.app.core.auth.InMemoryVaultStorage
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class SessionEndVaultTest {
    private var ended = 0
    private val inner = InMemoryVaultStorage()
    private val vault = SessionEndVault(inner) { ended++ }

    @Test
    fun aVoluntarySignOutAndARefusedRefreshBothEndTheSessionThroughTheSameCall() =
        runTest {
            vault.saveSession("id", "refresh", "a@b.example", "acct")
            assertEquals(0, ended)
            // Sign out and account deletion call clearSession; so does the 401 authenticator.
            vault.clearSession()
            assertEquals(1, ended)
            assertFalse(inner.getSnapshot().isSignedIn)
            vault.saveSession("id", "refresh", "a@b.example", "acct")
            vault.clearSession()
            assertEquals(2, ended)
        }

    @Test
    fun everythingElseGoesStraightToTheRealVault() =
        runTest {
            vault.saveSession("id", "refresh", "a@b.example", "acct")
            assertEquals("a@b.example", vault.getSnapshot().email)
            assertEquals(0, ended)
        }
}
