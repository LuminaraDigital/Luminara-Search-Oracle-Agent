package com.luminarasuite.app.core.network

import com.luminarasuite.app.core.auth.InMemoryVaultStorage
import com.luminarasuite.app.core.model.BrowserMeshStatus
import com.luminarasuite.app.core.model.BrowserStreamEvent
import kotlinx.coroutines.flow.take
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.ResponseBody.Companion.toResponseBody
import okhttp3.WebSocket
import okio.ByteString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import retrofit2.HttpException
import retrofit2.Response

class BrowserMeshGatewayTest {
    @Test
    fun streamUrlEnforcesWssAndRejectsCleartextForPublicHosts() {
        assertEquals(
            "wss://www.luminarasuite.com/api/browser/stream",
            browserStreamUrl("https://www.luminarasuite.com/"),
        )
        assertEquals("ws://10.0.2.2:8787/api/browser/stream", browserStreamUrl("http://10.0.2.2:8787/"))
        assertTrue(runCatching { browserStreamUrl("http://luminarasuite.com/") }.isFailure)
    }

    @Test
    fun authRequired401ClearsStatusAndSurfacesAuthError() =
        runTest {
            val api =
                FakeLuminaraApi().apply {
                    browserMeshStatusResult = {
                        throw HttpException(
                            Response.error<Unit>(
                                401,
                                """{"ok":false,"error":"Sign in required.","code":"AUTH_REQUIRED"}"""
                                    .toResponseBody("application/json".toMediaType()),
                            ),
                        )
                    }
                }
            val gateway = DefaultBrowserMeshGateway(api = api, apiBaseUrl = "https://www.luminarasuite.com/")
            val res = gateway.refreshStatus()

            assertTrue(res.isFailure)
            val err = res.exceptionOrNull() as BrowserMeshException
            assertEquals("AUTH_REQUIRED", err.code)
            assertEquals(401, err.httpStatus)
            assertNull(gateway.statusFlow.value)
        }

    @Test
    fun pairingRevokeRpcAndRenderedAuditRoundTrip() =
        runTest {
            var paired = false
            val api =
                FakeLuminaraApi().apply {
                    browserMeshStatusResult = {
                        BrowserMeshStatus(
                            ok = true,
                            configured = true,
                            paired = paired,
                            online = paired,
                            nodeId = if (paired) "lbn_demo1" else null,
                        )
                    }
                    browserPairStartResult = {
                        paired = true
                        com.luminarasuite.app.core.model.BrowserMeshPairStartResponse(
                            ok = true,
                            code = "123456",
                            nodeId = "lbn_demo1",
                            expiresAt = 9_999_999_999L,
                        )
                    }
                    browserRevokeResult = {
                        paired = false
                        com.luminarasuite.app.core.model.BrowserMeshRevokeResponse(ok = true, revoked = true)
                    }
                }
            val gateway = DefaultBrowserMeshGateway(api = api, apiBaseUrl = "https://www.luminarasuite.com/")

            val initial = gateway.refreshStatus().getOrThrow()
            assertFalse(initial.paired)

            val pair = gateway.startPairing().getOrThrow()
            assertEquals("123456", pair.code)
            assertTrue(gateway.statusFlow.value?.online == true)

            org.junit.Assert.assertTrue(
                gateway.invokeRpc(
                    "session/open",
                    buildJsonObject {
                        put("url", JsonPrimitive("https://example.com"))
                    },
                )
                    .isSuccess,
            )
            assertEquals("session_open", api.browserRpcCalls.last().method)

            val audit = gateway.runRenderedAudit("example.com").getOrThrow()
            assertEquals("measured", audit.effectiveMeasurementStatus)
            assertEquals("Example Rendered", audit.title)
            assertEquals(12, audit.resolvedElementCount)
            assertEquals("LUM-SIG-1", audit.receiptId)

            val revoked = gateway.revokePairing().getOrThrow()
            assertTrue(revoked.revoked)
            assertFalse(gateway.statusFlow.value?.paired == true)
        }

    @Test
    fun streamDeliversFramesAndFallsBackToPollingOnSocketFailure() =
        runTest {
            val api =
                FakeLuminaraApi().apply {
                    browserRpcResult = { req ->
                        buildJsonObject {
                            put("ok", JsonPrimitive(true))
                            if (req.method == "screenshot") {
                                put("screenshot_base64", JsonPrimitive("POLL_JPEG"))
                            }
                        }
                    }
                }

            val wsGateway =
                DefaultBrowserMeshGateway(
                    api = api,
                    apiBaseUrl = "https://www.luminarasuite.com/",
                    webSocketConnector = { req, listener ->
                        val fakeSocket = StubWebSocket(req)
                        val resp =
                            okhttp3.Response.Builder()
                                .request(req)
                                .protocol(Protocol.HTTP_1_1)
                                .code(101)
                                .message("Switching Protocols")
                                .build()
                        listener.onOpen(fakeSocket, resp)
                        listener.onMessage(fakeSocket, """{"type":"frame","data_base64":"WS_JPEG","bot":"oracle"}""")
                        listener.onMessage(fakeSocket, """{"type":"bot_event","takeover":true,"bot":"oracle"}""")
                        fakeSocket
                    },
                )
            val wsEvents = wsGateway.openStream().take(3).toList()
            assertTrue(wsEvents[0] is BrowserStreamEvent.Connected)
            assertEquals("WS_JPEG", (wsEvents[1] as BrowserStreamEvent.Frame).jpegBase64)
            assertEquals(true, (wsEvents[2] as BrowserStreamEvent.BotEvent).takeover)

            val pollGateway =
                DefaultBrowserMeshGateway(
                    api = api,
                    apiBaseUrl = "https://www.luminarasuite.com/",
                    pollIntervalMs = 5L,
                    webSocketConnector = { req, listener ->
                        val fakeSocket = StubWebSocket(req)
                        listener.onFailure(fakeSocket, IllegalStateException("socket down"), null)
                        fakeSocket
                    },
                )
            val pollEvents = pollGateway.openStream().take(2).toList()
            assertTrue(pollEvents[0] is BrowserStreamEvent.FallbackPolling)
            val polledFrame = pollEvents[1] as BrowserStreamEvent.Frame
            assertEquals("POLL_JPEG", polledFrame.jpegBase64)
            assertTrue(polledFrame.viaPolling)
        }

    @Test
    fun repositoryAuditCrewUsesPairedBrowserWhenOnlineAndHostedScrapeIsEmpty() =
        runTest {
            val api =
                FakeLuminaraApi().apply {
                    scrapedPage = null
                    browserMeshStatusResult = {
                        BrowserMeshStatus(ok = true, configured = true, paired = true, online = true, nodeId = "lbn_1")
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
            org.junit.Assert.assertTrue(repo.signIn("operator@luminarasuite.com", "password123").isSuccess)
            assertNull(mesh.statusFlow.value)
            org.junit.Assert.assertTrue(mesh.refreshStatus().isSuccess)

            val report = repo.runInstantAudit("example.com").getOrThrow()
            val crew = requireNotNull(report.crew)
            assertEquals(1, crew.pages.size)
            assertEquals("Example Rendered", crew.pages.first().title)
            assertTrue(crew.healthScore != null)
        }
}

private class StubWebSocket(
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
