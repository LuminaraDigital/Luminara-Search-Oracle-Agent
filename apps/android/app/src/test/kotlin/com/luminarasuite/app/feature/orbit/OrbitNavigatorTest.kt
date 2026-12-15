package com.luminarasuite.app.feature.orbit

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OrbitNavigatorTest {
    private val nav = OrbitNavigator()

    @Test
    fun startsOnHomeWithNowhereToGoBack() {
        assertEquals(Destination.Tab(OrbitPlace.HOME), nav.destination)
        assertFalse(nav.canGoBack)
    }

    @Test
    fun backFromAnotherPlaceGoesHome() {
        nav.selectPlace(OrbitPlace.TEAMMATES)
        assertTrue(nav.canGoBack)
        nav.back()
        assertEquals(Destination.Tab(OrbitPlace.HOME), nav.destination)
    }

    @Test
    fun backFromAToolReturnsToThePlaceUnderIt() {
        nav.selectPlace(OrbitPlace.INBOX)
        nav.open(OrbitTool.AUDIT)
        assertEquals(Destination.Tool(OrbitTool.AUDIT), nav.destination)
        nav.back()
        assertEquals(Destination.Tab(OrbitPlace.INBOX), nav.destination)
    }

    @Test
    fun profileEnquiriesAndMemoryGoBackToSettingsThenOut() {
        listOf(OrbitTool.PROFILE, OrbitTool.ENQUIRIES, OrbitTool.MEMORY).forEach { tool ->
            nav.open(OrbitTool.SETTINGS)
            nav.open(tool)
            nav.back()
            assertEquals(Destination.Tool(OrbitTool.SETTINGS), nav.destination)
            nav.back()
            assertNull(nav.tool)
        }
    }

    @Test
    fun everyOtherToolGoesStraightOut() {
        listOf(OrbitTool.AUDIT, OrbitTool.ASK, OrbitTool.SETTINGS, OrbitTool.SHARED).forEach { tool ->
            nav.open(tool)
            nav.back()
            assertNull("$tool", nav.tool)
        }
    }

    @Test
    fun openingTheInboxClosesAnyToolAndLandsOnTheInbox() {
        nav.open(OrbitTool.SETTINGS)
        nav.openInbox()
        assertEquals(Destination.Tab(OrbitPlace.INBOX), nav.destination)
    }

    @Test
    fun askingAboutSomethingOpensAskWithTheSeedUntilItIsTaken() {
        nav.askAbout("Why is my score low?")
        assertEquals(Destination.Tool(OrbitTool.ASK), nav.destination)
        assertEquals("Why is my score low?", nav.askSeed)
        nav.askSeedTaken()
        assertNull(nav.askSeed)
    }

    @Test
    fun aSharedLinkOpensTheSharedReport() {
        nav.selectPlace(OrbitPlace.TEAMMATES)
        nav.openShared()
        assertEquals(Destination.Tool(OrbitTool.SHARED), nav.destination)
        nav.back()
        assertEquals(Destination.Tab(OrbitPlace.TEAMMATES), nav.destination)
    }

    @Test
    fun openingBrowserVmSeedsUrlAndGoesBackOut() {
        nav.openBrowserVm("  ")
        assertEquals(Destination.Tool(OrbitTool.BROWSER_VM), nav.destination)
        assertNull(nav.browserSeed)

        nav.openBrowserVm("https://luminarasuite.com")
        assertEquals(Destination.Tool(OrbitTool.BROWSER_VM), nav.destination)
        assertEquals("https://luminarasuite.com", nav.browserSeed)

        nav.browserSeedTaken()
        assertNull(nav.browserSeed)

        nav.back()
        assertNull(nav.tool)
    }
}
