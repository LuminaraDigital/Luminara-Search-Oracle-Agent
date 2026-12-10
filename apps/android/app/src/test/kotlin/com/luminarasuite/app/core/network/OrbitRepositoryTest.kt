package com.luminarasuite.app.core.network

import com.luminarasuite.app.core.cards.OrbitProgressCard
import com.luminarasuite.app.core.orbit.OrbitFixtures
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import retrofit2.HttpException
import retrofit2.Response
import java.io.IOException

class FakeOrbitApi : OrbitApi {
    var health: () -> HealthResponse = { HealthResponse() }
    var activity: () -> ActivityResponse = { ActivityResponse() }
    var requests: () -> ActionRequestListResponse = { ActionRequestListResponse() }
    var detail: (String) -> ActionRequestDetailResponse = { ActionRequestDetailResponse() }
    var decision: (String, Boolean) -> JsonObject = { _, _ -> buildJsonObject {} }
    val decisions = mutableListOf<Pair<String, Boolean>>()

    /** When set, health runs this suspending call instead, so a test can hold it open. */
    var healthSuspend: (suspend () -> HealthResponse)? = null

    override suspend fun health() = healthSuspend?.invoke() ?: health.invoke()

    override suspend fun activity(project: String?) = activity.invoke()

    /** When set, the list call waits for it, so a test can hold a request in flight. */
    var requestsGate: kotlinx.coroutines.CompletableDeferred<Unit>? = null

    override suspend fun actionRequests(limit: Int): ActionRequestListResponse {
        requestsGate?.await()
        return requests.invoke()
    }

    override suspend fun actionRequest(id: String) = detail.invoke(id)

    override suspend fun approveRequest(id: String): JsonObject {
        decisions += id to true
        return decision(id, true)
    }

    override suspend fun denyRequest(id: String): JsonObject {
        decisions += id to false
        return decision(id, false)
    }
}

fun httpError(code: Int, body: String = "{}") = HttpException(Response.error<Any>(code, body.toResponseBody()))

class OrbitRepositoryTest {
    private val api = FakeOrbitApi()
    private val repo = DefaultOrbitRepository(api)

    @Test
    fun theSwitchIsOffWhenTheAndroidFieldIsAbsent() =
        runTest {
            // What the Worker sends today: no android key.
            val health = LuminaraWireJson.decodeFromString<HealthResponse>(
                """{"ok":true,"orbit":{"enabled":true,"since":"2026-12-10"}}""",
            )
            assertFalse(health.orbit!!.android)
            api.health = { health }
            assertEquals(false, repo.androidEnabled())
        }

    @Test
    fun aMissingOrbitFieldIsACleanFalse() =
        runTest {
            api.health = { LuminaraWireJson.decodeFromString("""{"ok":true}""") }
            assertEquals(false, repo.androidEnabled())
            api.health = { LuminaraWireJson.decodeFromString("""{"orbit":{"enabled":true,"android":null}}""") }
            assertEquals(false, repo.androidEnabled())
        }

    @Test
    fun anErrorIsUnknownNotFalse() =
        runTest {
            api.health = { throw IOException("offline") }
            assertNull(repo.androidEnabled())
            api.health = { throw httpError(500) }
            assertNull(repo.androidEnabled())
        }

    @Test
    fun theSwitchIsOnOnlyWhenAndroidIsTrue() =
        runTest {
            api.health =
                { LuminaraWireJson.decodeFromString("""{"orbit":{"enabled":true,"since":null,"android":true}}""") }
            assertEquals(true, repo.androidEnabled())
            api.health = { LuminaraWireJson.decodeFromString("""{"orbit":{"enabled":true,"android":false}}""") }
            assertEquals(false, repo.androidEnabled())
        }

    @Test
    fun errorBodiesAreReadForMessageAndCode() =
        runTest {
            suspend fun failure(
                status: Int,
                body: String,
            ): OrbitApiException {
                api.decision = { _, _ -> throw httpError(status, body) }
                return repo.decide("r1", approve = true).exceptionOrNull() as OrbitApiException
            }
            val full = failure(409, """{"ok":false,"error":"Already decided","code":"ALREADY_DECIDED"}""")
            assertEquals("Already decided", full.message)
            assertEquals("ALREADY_DECIDED", full.code)
            val codeOnly = failure(500, """{"code":"X"}""")
            assertEquals("X", codeOnly.code)
            assertEquals("Something went wrong. Try again.", codeOnly.message)
            // Not JSON, empty, or the wrong shape: no code, a plain message.
            listOf("<html>bad gateway</html>", "", "[1,2]").forEach {
                val e = failure(502, it)
                assertNull(e.code)
                assertEquals("Something went wrong. Try again.", e.message)
            }
            assertEquals("Your session ended. Sign in again.", failure(401, "{}").message)
        }

    @Test
    fun aFailedDecisionCarriesTheStatusAndCode() =
        runTest {
            api.decision = { _, _ -> throw httpError(409, """{"error":"Expired","code":"EXPIRED"}""") }
            val e = repo.decide("r1", approve = true).exceptionOrNull() as OrbitApiException
            assertEquals(409, e.status)
            assertEquals("EXPIRED", e.code)
            assertTrue(e.requestIsDead)
        }

    @Test
    fun onlyGoneOrSettledRequestsAreDead() {
        assertTrue(OrbitApiException(404, null, "x").requestIsDead)
        assertTrue(OrbitApiException(409, "ALREADY_DECIDED", "x").requestIsDead)
        assertFalse("too long stays", OrbitApiException(409, "TOO_LONG_TO_REVIEW", "x").requestIsDead)
        assertFalse(OrbitApiException(500, null, "x").requestIsDead)
        assertFalse(OrbitApiException(null, null, "offline").requestIsDead)
    }

    @Test
    fun feed404MeansNotAvailableYet() =
        runTest {
            api.activity = { throw httpError(404) }
            assertEquals(ActivityResult.NotAvailable, repo.activity())
        }

    @Test
    fun feedErrorsAreFailuresWithAMessage() =
        runTest {
            api.activity = { throw httpError(500, """{"error":"Feed is down"}""") }
            assertEquals(ActivityResult.Failed("Feed is down"), repo.activity())
            api.activity = { throw IOException("offline") }
            assertTrue(repo.activity() is ActivityResult.Failed)
        }

    @Test
    fun feedSkipsCardsItCannotReadAndKeepsTheRest() =
        runTest {
            val parse = { s: String -> LuminaraWireJson.parseToJsonElement(s) }
            api.activity = {
                ActivityResponse(
                    version = 1,
                    cards = listOf(
                        parse(OrbitFixtures.PROGRESS),
                        parse(OrbitFixtures.UNKNOWN_KIND),
                        parse(OrbitFixtures.FUTURE_VERSION),
                        parse("\"junk\""),
                    ),
                )
            }
            val cards = (repo.activity() as ActivityResult.Cards).cards
            assertEquals(1, cards.size)
            assertTrue(cards.single() is OrbitProgressCard)
        }

    @Test
    fun pendingListKeepsOnlyOpenToolRequests() =
        runTest {
            api.requests = {
                ActionRequestListResponse(
                    listOf(
                        ActionRequestRow("open", null, "t", "pending", "tool", 2_000L),
                        ActionRequestRow("expired", null, "t", "pending", "tool", 500L),
                        ActionRequestRow("done", null, "t", "approved", "tool", 2_000L),
                        ActionRequestRow("budget", null, "t", "pending", "budget_override", 2_000L),
                    ),
                )
            }
            assertEquals(listOf("open"), repo.pendingApprovals(now = 1_000L).getOrThrow().map { it.id })
        }

    @Test
    fun detailWithoutTheTruncatedFlagCanOnlyBeDeclined() {
        val d = LuminaraWireJson.decodeFromString<ActionRequestDetailResponse>(
            """{"ok":true,"request":{"id":"r","toolName":"t","args":"{}"}}""",
        )
        assertTrue(d.request!!.argsTruncated)
    }

    @Test
    fun aFailedDecisionIsAFailureWithTheServerMessage() =
        runTest {
            api.decision =
                { _, _ -> throw httpError(409, """{"ok":false,"error":"Already decided","code":"ALREADY_DECIDED"}""") }
            val result = repo.decide("r1", approve = true)
            assertTrue(result.isFailure)
            assertEquals("Already decided", result.exceptionOrNull()?.message)
            assertEquals(listOf("r1" to true), api.decisions)
        }
}
