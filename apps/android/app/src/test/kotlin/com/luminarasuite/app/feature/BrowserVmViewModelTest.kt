package com.luminarasuite.app.feature

import com.luminarasuite.app.core.auth.InMemoryVaultStorage
import com.luminarasuite.app.core.model.BrowserMeshStatus
import com.luminarasuite.app.core.network.DefaultBrowserMeshGateway
import com.luminarasuite.app.core.network.DefaultLuminaraRepository
import com.luminarasuite.app.core.network.FakeLuminaraApi
import com.luminarasuite.app.core.network.FakeLuminaraDao
import com.luminarasuite.app.feature.ask.AskViewModel
import com.luminarasuite.app.feature.audit.AuditViewModel
import com.luminarasuite.app.feature.browser.BrowserVmViewModel
import com.luminarasuite.app.feature.browser.StreamUiState
import com.luminarasuite.app.feature.scout.ScoutViewModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okio.ByteString
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class BrowserVmViewModelTest {
    private val testDispatcher = UnconfinedTestDispatcher()

    @Before
    fun setUp() {
        Dispatchers.setMain(testDispatcher)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    @Test
    fun browserVmViewModel_pairsStreamsRunsAuditTogglesTakeoverAndRevokes() =
        runTest {
            val (api, mesh) = createStreamingPairFixture()
            val vm = BrowserVmViewModel(mesh)

            vm.refresh()
            assertFalse(vm.uiState.value.status?.paired == true)

            vm.startPairing()
            assertEquals("908172", vm.uiState.value.pairing?.code)
            assertTrue(vm.uiState.value.status?.online == true)

            vm.startLiveStream()
            assertEquals(StreamUiState.Live, vm.uiState.value.streamState)
            assertEquals("STREAM_FRAME", vm.uiState.value.liveFrameBase64)

            vm.toggleTakeover()
            assertTrue(vm.uiState.value.takeoverActive)
            assertEquals("takeover", api.browserRpcCalls.last().method)

            vm.runRenderedAudit("https://luminarasuite.com")
            assertEquals("Example Rendered", vm.uiState.value.auditResult?.title)
            assertEquals("LUM-SIG-1", vm.uiState.value.auditResult?.receiptId)

            vm.revokePairing()
            assertNull(vm.uiState.value.pairing)
            assertNull(vm.uiState.value.liveFrameBase64)
            assertNull(vm.uiState.value.auditResult)
            assertFalse(vm.uiState.value.takeoverActive)
        }

    private fun createStreamingPairFixture(): Pair<FakeLuminaraApi, DefaultBrowserMeshGateway> {
        var paired = false
        val api =
            FakeLuminaraApi().apply {
                browserMeshStatusResult = {
                    BrowserMeshStatus(
                        ok = true,
                        configured = true,
                        paired = paired,
                        online = paired,
                        nodeId = if (paired) "lbn_vm1" else null,
                    )
                }
                browserPairStartResult = {
                    paired = true
                    com.luminarasuite.app.core.model.BrowserMeshPairStartResponse(
                        ok = true,
                        code = "908172",
                        nodeId = "lbn_vm1",
                        cliPairCommand = "py -3.12 -m forge mesh-pair --code 908172",
                        cliConnectCommand = "py -3.12 -m forge mesh-connect",
                    )
                }
                browserRevokeResult = {
                    paired = false
                    com.luminarasuite.app.core.model.BrowserMeshRevokeResponse(ok = true, revoked = true)
                }
            }
        val mesh =
            DefaultBrowserMeshGateway(
                api = api,
                apiBaseUrl = "https://www.luminarasuite.com/",
                webSocketConnector = { req, listener ->
                    val sock = NoopSocket(req)
                    listener.onOpen(
                        sock,
                        Response.Builder()
                            .request(req)
                            .protocol(Protocol.HTTP_1_1)
                            .code(101)
                            .message("OK")
                            .build(),
                    )
                    listener.onMessage(sock, """{"type":"frame","data_base64":"STREAM_FRAME"}""")
                    sock
                },
            )
        return api to mesh
    }

    @Test
    fun mobileWorkflowsUsePairedBrowserWhenOnlineAndFallBackHonestWhenOffline() =
        runTest {
            var nodeOnline = true
            val api =
                FakeLuminaraApi().apply {
                    browserMeshStatusResult = {
                        BrowserMeshStatus(
                            ok = true,
                            configured = true,
                            paired = true,
                            online = nodeOnline,
                            nodeId = "lbn_flow",
                        )
                    }
                }
            val mesh = DefaultBrowserMeshGateway(api = api, apiBaseUrl = "https://www.luminarasuite.com/")
            val repo =
                DefaultLuminaraRepository(
                    api = api,
                    dao = FakeLuminaraDao(),
                    vault = InMemoryVaultStorage(),
                    browserMesh = mesh,
                )

            org.junit.Assert.assertTrue(mesh.refreshStatus().isSuccess)

            val auditVm = AuditViewModel(repo, mesh)
            val scoutVm = ScoutViewModel(repo, mesh)
            val askVm = AskViewModel(repo, mesh)

            assertTrue(auditVm.uiState.value.browserNodeOnline)
            assertTrue(scoutVm.uiState.value.browserNodeOnline)
            assertTrue(askVm.uiState.value.browserNodeOnline)

            auditVm.updateDomainInput("example.com")
            auditVm.runLiveRenderedCheck()
            assertEquals("measured", auditVm.uiState.value.renderedCheck.result?.effectiveMeasurementStatus)

            scoutVm.updateCompetitors("competitor.com")
            scoutVm.runRenderedCompetitorCheck()
            assertEquals("https://competitor.com", scoutVm.uiState.value.renderedCheck.result?.url)

            askVm.updatePrompt("Check https://luminarasuite.com/docs for schema")
            askVm.runLiveRenderedCheck()
            assertEquals("LUM-SIG-1", askVm.uiState.value.renderedCheck.result?.receiptId)

            // Transition node offline: workflows must fall back honestly without fabricated rendered data.
            nodeOnline = false
            org.junit.Assert.assertTrue(mesh.refreshStatus().isSuccess)
            assertFalse(auditVm.uiState.value.browserNodeOnline)

            auditVm.runLiveRenderedCheck("example.com")
            assertNotNull(auditVm.uiState.value.renderedCheck.fallbackNote)
            assertNull(auditVm.uiState.value.renderedCheck.result)
            assertNotNull(auditVm.uiState.value.report)

            scoutVm.runRenderedCompetitorCheck("competitor.com")
            assertNotNull(scoutVm.uiState.value.renderedCheck.fallbackNote)
            assertNull(scoutVm.uiState.value.renderedCheck.result)

            askVm.runLiveRenderedCheck("https://luminarasuite.com")
            assertNotNull(askVm.uiState.value.renderedCheck.fallbackNote)
            assertNull(askVm.uiState.value.renderedCheck.result)
        }
}

private class NoopSocket(
    private val req: Request,
) : WebSocket {
    override fun request(): Request = req

    override fun queueSize(): Long = 0L

    override fun send(text: String): Boolean = true

    override fun send(bytes: ByteString): Boolean = true

    override fun close(
        code: Int,
        reason: String?,
    ): Boolean = true

    override fun cancel() = Unit
}
