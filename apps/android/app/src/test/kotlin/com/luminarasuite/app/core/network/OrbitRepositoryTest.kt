package com.luminarasuite.app.core.network

import com.luminarasuite.app.core.cards.OrbitProgressCard
import com.luminarasuite.app.core.orbit.OrbitFixtures
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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

    override suspend fun health() = health.invoke()

    override suspend fun activity(project: String) = activity.invoke()

    override suspend fun actionRequests(limit: Int) = requests.invoke()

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
            val health = LuminaraWireJson.decodeFromString<HealthResponse>("""{"ok":true,"orbit":{"enabled":true,"since":"2026-12-10"}}""")
            assertFalse(health.orbit!!.android)
            api.health = { health }
            assertFalse(repo.androidEnabled())
        }

    @Test
    fun theSwitchIsOffWhenOrbitIsMissingOrHealthFails() =
        runTest {
            api.health = { LuminaraWireJson.decodeFromString("""{"ok":true}""") }
            assertFalse(repo.androidEnabled())
            api.health = { throw IOException("offline") }
            assertFalse(repo.androidEnabled())
            api.health = { throw httpError(500) }
            assertFalse(repo.androidEnabled())
            api.health = { LuminaraWireJson.decodeFromString("""{"orbit":{"enabled":true,"android":null}}""") }
            assertFalse(repo.androidEnabled())
        }

    @Test
    fun theSwitchIsOnOnlyWhenAndroidIsTrue() =
        runTest {
            api.health = { LuminaraWireJson.decodeFromString("""{"orbit":{"enabled":true,"since":null,"android":true}}""") }
            assertTrue(repo.androidEnabled())
            api.health = { LuminaraWireJson.decodeFromString("""{"orbit":{"enabled":true,"android":false}}""") }
            assertFalse(repo.androidEnabled())
        }

    @Test
    fun feed404MeansNotAvailableYet() =
        runTest {
            api.activity = { throw httpError(404) }
            assertEquals(ActivityResult.NotAvailable, repo.activity("default"))
        }

    @Test
    fun feedErrorsAreFailuresWithAMessage() =
        runTest {
            api.activity = { throw httpError(500, """{"error":"Feed is down"}""") }
            assertEquals(ActivityResult.Failed("Feed is down"), repo.activity("default"))
            api.activity = { throw IOException("offline") }
            assertTrue(repo.activity("default") is ActivityResult.Failed)
        }

    @Test
    fun feedSkipsCardsItCannotReadAndKeepsTheRest() =
        runTest {
            val parse = { s: String -> LuminaraWireJson.parseToJsonElement(s) }
            api.activity = {
                ActivityResponse(
                    version = 1,
                    cards = listOf(parse(OrbitFixtures.PROGRESS), parse(OrbitFixtures.UNKNOWN_KIND), parse(OrbitFixtures.FUTURE_VERSION), parse("\"junk\"")),
                )
            }
            val cards = (repo.activity("default") as ActivityResult.Cards).cards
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
        val d = LuminaraWireJson.decodeFromString<ActionRequestDetailResponse>("""{"ok":true,"request":{"id":"r","toolName":"t","args":"{}"}}""")
        assertTrue(d.request!!.argsTruncated)
    }

    @Test
    fun aFailedDecisionIsAFailureWithTheServerMessage() =
        runTest {
            api.decision = { _, _ -> throw httpError(409, """{"ok":false,"error":"Already decided","code":"ALREADY_DECIDED"}""") }
            val result = repo.decide("r1", approve = true)
            assertTrue(result.isFailure)
            assertEquals("Already decided", result.exceptionOrNull()?.message)
            assertEquals(listOf("r1" to true), api.decisions)
        }
}
