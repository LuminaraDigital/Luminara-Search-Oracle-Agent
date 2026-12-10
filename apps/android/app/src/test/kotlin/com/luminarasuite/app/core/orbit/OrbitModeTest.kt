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

    private fun mode(
        prefs: OrbitPrefs = MemoryPrefs(),
        signedIn: Boolean = true,
    ) = OrbitModeViewModel(DefaultOrbitRepository(api), prefs, signedIn)

    @Test
    fun signedOutIsClassicAtOnceWithNoWaitingAndNoWayToTryTheNewLook() {
        val vm = mode(signedIn = false)
        assertEquals(OrbitUi.Classic(canTryNewLook = false), vm.ui.value)
    }

    @Test
    fun aColdStartShowsTheSplashThenTakesTheAnswerAndRemembersIt() =
        runTest(dispatcher) {
            api.health = { health(android = true) }
            val prefs = MemoryPrefs()
            val vm = mode(prefs)
            assertEquals(OrbitUi.Splash, vm.ui.value)
            advanceUntilIdle()
            assertEquals(OrbitUi.Orbit, vm.ui.value)
            assertEquals(true, prefs.lastKnownServer)
        }

    @Test
    fun aCleanFalseIsClassicWithNoWayToTryTheNewLook() =
        runTest(dispatcher) {
            api.health = { health(android = false) }
            val vm = mode(MemoryPrefs(lastKnownServer = true))
            advanceUntilIdle()
            assertEquals(OrbitUi.Classic(canTryNewLook = false), vm.ui.value)
        }

    @Test
    fun aSlowHealthWaitsForTheCapThenUsesTheLastKnownValue() =
        runTest(dispatcher) {
            val never = CompletableDeferred<HealthResponse>()
            api.healthSuspend = { never.await() }
            val vm = mode(MemoryPrefs(lastKnownServer = true))
            advanceTimeBy(ORBIT_SPLASH_CAP_MS - 1)
            assertEquals(OrbitUi.Splash, vm.ui.value)
            advanceTimeBy(2)
            advanceUntilIdle()
            assertEquals(OrbitUi.Orbit, vm.ui.value)
        }

    @Test
    fun aFailedHealthUsesTheLastKnownValueElseClassic() =
        runTest(dispatcher) {
            api.health = { throw IOException("offline") }
            val known = mode(MemoryPrefs(lastKnownServer = true))
            val unknown = mode(MemoryPrefs(lastKnownServer = null))
            advanceUntilIdle()
            assertEquals(OrbitUi.Orbit, known.ui.value)
            assertEquals(OrbitUi.Classic(canTryNewLook = false), unknown.ui.value)
        }

    @Test
    fun anErrorOnResumeKeepsOrbitAndACleanFalseTurnsItOff() =
        runTest(dispatcher) {
            api.health = { health(android = true) }
            val vm = mode()
            advanceUntilIdle()
            api.health = { throw IOException("offline") }
            vm.onResume()
            advanceUntilIdle()
            assertEquals(OrbitUi.Orbit, vm.ui.value)
            api.health = { health(android = false) }
            vm.onResume()
            advanceUntilIdle()
            assertEquals(OrbitUi.Classic(canTryNewLook = false), vm.ui.value)
        }

    @Test
    fun classicNeverFlipsToOrbitOnResume() =
        runTest(dispatcher) {
            api.health = { health(android = false) }
            val prefs = MemoryPrefs()
            val vm = mode(prefs)
            advanceUntilIdle()
            api.health = { health(android = true) }
            vm.onResume()
            advanceUntilIdle()
            assertEquals(OrbitUi.Classic(canTryNewLook = false), vm.ui.value)
            // It is remembered for the next launch.
            assertEquals(true, prefs.lastKnownServer)
        }

    @Test
    fun theClassicChoiceIsHonouredAndOffersTheNewLookBack() =
        runTest(dispatcher) {
            api.health = { health(android = true) }
            val prefs = MemoryPrefs()
            val vm = mode(prefs)
            advanceUntilIdle()
            vm.useClassic(true)
            assertEquals(OrbitUi.Classic(canTryNewLook = true), vm.ui.value)
            assertTrue(prefs.classicOverride)
            vm.useClassic(false)
            assertEquals(OrbitUi.Orbit, vm.ui.value)
            assertFalse(prefs.classicOverride)
        }

    @Test
    fun aStoredClassicChoiceIsHonouredFromTheFirstDecision() =
        runTest(dispatcher) {
            api.health = { health(android = true) }
            val vm = mode(MemoryPrefs(classicOverride = true))
            advanceUntilIdle()
            assertEquals(OrbitUi.Classic(canTryNewLook = true), vm.ui.value)
        }
}
