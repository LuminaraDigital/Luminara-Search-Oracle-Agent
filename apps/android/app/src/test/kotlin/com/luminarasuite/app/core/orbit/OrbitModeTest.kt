package com.luminarasuite.app.core.orbit

import com.luminarasuite.app.core.network.DefaultOrbitRepository
import com.luminarasuite.app.core.network.FakeOrbitApi
import com.luminarasuite.app.core.network.HealthResponse
import com.luminarasuite.app.core.network.OrbitHealth
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.IOException

private class MemoryPrefs(
    override var lastKnownServer: Boolean? = null,
    override var classicOverride: Boolean = false,
) : OrbitPrefs

@OptIn(ExperimentalCoroutinesApi::class)
class OrbitModeTest {
    private val api = FakeOrbitApi()
    private val dispatcher = StandardTestDispatcher()

    @Before
    fun setUp() = Dispatchers.setMain(dispatcher)

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun health(android: Boolean) = HealthResponse(orbit = OrbitHealth(enabled = true, android = android))

    @Test
    fun onlyACleanFalseTurnsItOffAfterTheStart() {
        assertTrue(OrbitMode.afterResume(current = true, answer = true))
        assertTrue("an error keeps it", OrbitMode.afterResume(current = true, answer = null))
        assertFalse(OrbitMode.afterResume(current = true, answer = false))
    }

    @Test
    fun classicNeverFlipsToOrbitMidSession() {
        assertFalse(OrbitMode.afterResume(current = false, answer = true))
    }

    @Test
    fun theFirstDecisionUsesTheAnswerThenTheLastKnownThenClassic() {
        assertTrue(OrbitMode.atStart(true, false))
        assertFalse(OrbitMode.atStart(false, true))
        assertTrue(OrbitMode.atStart(null, true))
        assertFalse(OrbitMode.atStart(null, null))
    }

    @Test
    fun aColdStartWaitsOnASplashThenTakesTheAnswerAndRemembersIt() =
        runTest(dispatcher) {
            api.health = { health(android = true) }
            val prefs = MemoryPrefs()
            val vm = OrbitModeViewModel(DefaultOrbitRepository(api), prefs)
            assertNull("splash until health answers", vm.serverOn.value)
            advanceUntilIdle()
            assertEquals(true, vm.serverOn.value)
            assertEquals(true, prefs.lastKnownServer)
        }

    @Test
    fun aSlowHealthFallsBackToTheLastKnownValueAfterTheCap() =
        runTest(dispatcher) {
            val never = CompletableDeferred<HealthResponse>()
            api.healthSuspend = { never.await() }
            val vm = OrbitModeViewModel(DefaultOrbitRepository(api), MemoryPrefs(lastKnownServer = true))
            advanceTimeBy(OrbitMode.SPLASH_CAP_MS - 1)
            assertNull(vm.serverOn.value)
            advanceTimeBy(2)
            advanceUntilIdle()
            assertEquals(true, vm.serverOn.value)
        }

    @Test
    fun aFailedHealthWithNothingKnownIsClassic() =
        runTest(dispatcher) {
            api.health = { throw IOException("offline") }
            val vm = OrbitModeViewModel(DefaultOrbitRepository(api), MemoryPrefs())
            advanceUntilIdle()
            assertEquals(false, vm.serverOn.value)
        }

    @Test
    fun resumeTurnsItOffOnACleanFalseButNeverOnFromClassic() =
        runTest(dispatcher) {
            api.health = { health(android = true) }
            val vm = OrbitModeViewModel(DefaultOrbitRepository(api), MemoryPrefs())
            advanceUntilIdle()
            api.health = { throw IOException("offline") }
            vm.onResume()
            advanceUntilIdle()
            assertEquals(true, vm.serverOn.value)
            api.health = { health(android = false) }
            vm.onResume()
            advanceUntilIdle()
            assertEquals(false, vm.serverOn.value)
            api.health = { health(android = true) }
            vm.onResume()
            advanceUntilIdle()
            assertEquals(false, vm.serverOn.value)
        }

    @Test
    fun theClassicChoiceIsStoredAndRestored() {
        val prefs = MemoryPrefs()
        val vm = OrbitModeViewModel(DefaultOrbitRepository(api), prefs)
        assertFalse(vm.classic.value)
        vm.useClassic(true)
        assertTrue(prefs.classicOverride)
        assertTrue(OrbitModeViewModel(DefaultOrbitRepository(api), prefs).classic.value)
        vm.useClassic(false)
        assertFalse(prefs.classicOverride)
    }
}
