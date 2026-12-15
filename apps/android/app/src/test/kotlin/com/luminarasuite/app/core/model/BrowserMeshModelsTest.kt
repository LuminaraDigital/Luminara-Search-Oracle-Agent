package com.luminarasuite.app.core.model

import com.luminarasuite.app.core.network.LuminaraWireJson
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BrowserMeshModelsTest {
    @Test
    fun statusDeserializesVerbatimWorkerPayloadWithSparseBots() {
        val raw =
            """
            {
              "ok": true,
              "configured": true,
              "paired": true,
              "nodeId": "lbn_demo1",
              "pairedAt": 1730000000000,
              "online": true,
              "revoked": false,
              "nodeName": "Studio Host",
              "bots": [{"id": "oracle"}],
              "activeViewers": 2,
              "lastSeenAt": 1730000005000,
              "capabilities": ["rendered_audit", "takeover"],
              "browserMeshUrl": "https://browser.luminarasuite.com",
              "downloadUrl": "https://github.com/LuminaraDigital/Luminara-Browser/releases/latest"
            }
            """.trimIndent()
        val status = LuminaraWireJson.decodeFromString<BrowserMeshStatus>(raw)
        assertTrue(status.ok)
        assertTrue(status.paired)
        assertTrue(status.online)
        assertEquals("lbn_demo1", status.nodeId)
        assertEquals("Studio Host", status.nodeName)
        assertEquals(1, status.bots.size)
        assertEquals("oracle", status.bots.first().displayName())
        assertEquals(2, status.activeViewers)
        assertEquals(listOf("rendered_audit", "takeover"), status.capabilities)
    }

    @Test
    fun pairStartAndRenderedAuditDeserializeWorkerContracts() {
        val pairRaw =
            """
            {
              "ok": true,
              "code": "482910",
              "nodeId": "lbn_node",
              "expiresAt": 1730000600000,
              "browserMeshUrl": "https://browser.luminarasuite.com",
              "cliPairCommand": "py -3.12 -m forge mesh-pair --hub https://browser.luminarasuite.com --code 482910",
              "cliConnectCommand": "py -3.12 -m forge mesh-connect"
            }
            """.trimIndent()
        val pair = LuminaraWireJson.decodeFromString<BrowserMeshPairStartResponse>(pairRaw)
        assertEquals("482910", pair.code)
        assertTrue(pair.resolvedPairCommand().contains("mesh-pair"))
        assertEquals("py -3.12 -m forge mesh-connect", pair.resolvedConnectCommand())

        val auditRaw =
            """
            {
              "ok": true,
              "measurementStatus": "measured",
              "url": "https://example.com",
              "title": "Example Domain",
              "text_excerpt": "Example Domain body copy.",
              "element_count": 7,
              "actions": [{"id": "e1", "tag": "a", "role": "link", "name": "More info", "href": "https://iana.org"}],
              "screenshot_base64": "AQID",
              "receipt_id": "LUM-SIG-V2-9"
            }
            """.trimIndent()
        val audit = LuminaraWireJson.decodeFromString<BrowserRenderedAuditResult>(auditRaw)
        assertEquals("measured", audit.effectiveMeasurementStatus)
        assertEquals("Example Domain", audit.title)
        assertEquals(7, audit.resolvedElementCount)
        assertEquals("LUM-SIG-V2-9", audit.receiptId)
        assertArrayEquals(byteArrayOf(1, 2, 3), decodeBase64Payload(audit.screenshotBase64.orEmpty()))
    }

    @Test
    fun rpcMethodNormalizesAliasesAndRejectsUnknownMethods() {
        assertEquals("session_open", BrowserMeshRpcMethod.normalize("session/open"))
        assertEquals("session_observe", BrowserMeshRpcMethod.normalize("session/observe"))
        assertEquals("bot_screens", BrowserMeshRpcMethod.normalize("bot_screens"))
        assertEquals("takeover", BrowserMeshRpcMethod.normalize("takeover"))

        val rejected = runCatching { BrowserMeshRpcMethod.normalize("shell_exec") }
        assertTrue(rejected.isFailure)
    }

    @Test
    fun rpcResultAndStreamParsersHandleFramesBotEventsAndMalformedPayloads() {
        val rpcJson =
            buildJsonObject {
                put("ok", JsonPrimitive(true))
                put("takeover", JsonPrimitive(true))
                put(
                    "bots",
                    JsonArray(
                        listOf(
                            buildJsonObject {
                                put("id", JsonPrimitive("oracle"))
                                put("name", JsonPrimitive("Oracle"))
                            },
                        ),
                    ),
                )
            }
        val parsedRpc = parseBrowserMeshRpcResult(rpcJson)
        assertTrue(parsedRpc.ok)
        assertEquals(true, parsedRpc.takeover)
        assertEquals("Oracle", parsedRpc.bots.single().name)

        val frameEvent =
            parseBrowserStreamMessage("""{"type":"frame","data_base64":"AQID","bot":"oracle"}""")
                as BrowserStreamEvent.Frame
        assertEquals("AQID", frameEvent.jpegBase64)
        assertEquals("oracle", frameEvent.botId)

        val botEvent =
            parseBrowserStreamMessage("""{"type":"bot_event","takeover":true,"bot":"vision","message":"Paused"}""")
                as BrowserStreamEvent.BotEvent
        assertEquals(true, botEvent.takeover)
        assertEquals("vision", botEvent.botId)

        assertNull(parseBrowserStreamMessage("not-json"))
        assertNull(parseBrowserStreamMessage("""{"type":"frame"}"""))
    }

    @Test
    fun publicUrlValidatorRejectsLoopbackPrivateIpsAndExtractsPublicLinks() {
        assertEquals("https://luminarasuite.com", normalizePublicBrowserUrl("luminarasuite.com"))
        assertEquals("https://example.com/pricing?a=1", normalizePublicBrowserUrl("https://example.com/pricing?a=1"))
        assertNull(normalizePublicBrowserUrl("http://127.0.0.1:8796"))
        assertNull(normalizePublicBrowserUrl("http://localhost:3000"))
        assertNull(normalizePublicBrowserUrl("http://10.0.0.1/admin"))
        assertNull(normalizePublicBrowserUrl("http://192.168.1.10"))
        assertNull(normalizePublicBrowserUrl("http://172.16.0.5"))
        assertNull(normalizePublicBrowserUrl("ftp://example.com"))

        val extracted = extractFirstPublicUrl("Check https://luminarasuite.com/docs and compare.")
        assertEquals("https://luminarasuite.com/docs", extracted)
        assertFalse(decodeBase64Payload("!!!invalid!!!") != null)
    }
}
