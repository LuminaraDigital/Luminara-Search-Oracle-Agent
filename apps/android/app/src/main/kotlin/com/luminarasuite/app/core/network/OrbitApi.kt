package com.luminarasuite.app.core.network

import com.luminarasuite.app.core.cards.OrbitCard
import com.luminarasuite.app.core.cards.decodeOrbitCard
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import retrofit2.HttpException
import retrofit2.http.GET
import retrofit2.http.POST
import retrofit2.http.Path
import retrofit2.http.Query

/** The Orbit routes. They share the session credential every other route in this app uses. */
interface OrbitApi {
    @GET("api/health")
    suspend fun health(): HealthResponse

    @GET("api/activity")
    suspend fun activity(
        // Left out when null: the feed is then account-wide.
        @Query("project") project: String? = null,
    ): ActivityResponse

    @GET("api/mcp-action-requests")
    suspend fun actionRequests(
        @Query("limit") limit: Int = 50,
    ): ActionRequestListResponse

    @GET("api/mcp-action-requests/{id}")
    suspend fun actionRequest(
        @Path("id") id: String,
    ): ActionRequestDetailResponse

    @POST("api/mcp-action-requests/{id}/approve")
    suspend fun approveRequest(
        @Path("id") id: String,
    ): JsonObject

    @POST("api/mcp-action-requests/{id}/deny")
    suspend fun denyRequest(
        @Path("id") id: String,
    ): JsonObject
}

/** Only `orbit` is read. `android` is absent until the Worker sends it, and absent means off. */
@Serializable
data class HealthResponse(
    val orbit: OrbitHealth? = null,
)

@Serializable
data class OrbitHealth(
    val enabled: Boolean = false,
    val since: String? = null,
    val android: Boolean = false,
)

@Serializable
data class ActivityResponse(
    val version: Int = 0,
    val cards: List<JsonElement> = emptyList(),
    val generatedAt: String? = null,
)

/** One row of GET /api/mcp-action-requests. The stored arguments are ignored: the single read shows them. */
@Serializable
data class ActionRequestRow(
    val id: String,
    @SerialName("project_id") val projectId: String? = null,
    @SerialName("tool_name") val toolName: String,
    val status: String = "",
    val kind: String = "",
    @SerialName("expires_at") val expiresAt: Long = 0L,
    @SerialName("created_at") val createdAt: Long = 0L,
)

@Serializable
data class ActionRequestListResponse(
    val requests: List<ActionRequestRow> = emptyList(),
)

/**
 * What the owner reads before deciding. [argsTruncated] defaults to true so a reply that leaves it
 * out can only be declined.
 */
@Serializable
data class ActionRequestDetail(
    val id: String,
    val toolName: String,
    val domain: String? = null,
    val args: String = "",
    val argsTruncated: Boolean = true,
    val consequence: String = "",
    val status: String = "",
    val expiresAt: Long = 0L,
)

@Serializable
data class ActionRequestDetailResponse(
    val request: ActionRequestDetail? = null,
)

/** What the activity feed gave back. A 404 is "not built yet", not an error. */
sealed interface ActivityResult {
    data class Cards(
        val cards: List<OrbitCard>,
    ) : ActivityResult

    data object NotAvailable : ActivityResult

    data class Failed(
        val message: String,
    ) : ActivityResult
}

/** A failed call, with the HTTP status and the Worker's error code when it sent them. */
class OrbitApiException(
    val status: Int?,
    val code: String?,
    message: String,
) : IllegalStateException(message) {
    /**
     * The request is gone or already settled, so its card should leave the deck: not found, or a 409 that
     * says "already decided" or "expired". A 409 "too long to review" or "could not update" keeps the card.
     */
    val requestIsDead: Boolean
        get() = status == HTTP_NOT_FOUND || (status == HTTP_CONFLICT && code in DEAD_CODES)

    private companion object {
        const val HTTP_NOT_FOUND = 404
        const val HTTP_CONFLICT = 409
        val DEAD_CODES = setOf("ALREADY_DECIDED", "EXPIRED")
    }
}

data class OrbitErrorBody(
    val message: String?,
    val code: String?,
)

/** Reads the Worker's `{ "error": "...", "code": "..." }`. Anything else gives nulls. */
fun parseOrbitError(body: String?): OrbitErrorBody {
    if (body.isNullOrBlank()) return OrbitErrorBody(null, null)
    return runCatching {
        val obj = LuminaraWireJson.parseToJsonElement(body).jsonObject
        OrbitErrorBody(
            message = obj["error"]?.jsonPrimitive?.content?.takeIf { it.isNotBlank() },
            code = obj["code"]?.jsonPrimitive?.content?.takeIf { it.isNotBlank() },
        )
    }.getOrDefault(OrbitErrorBody(null, null))
}

interface OrbitRepository {
    /**
     * The server switch. True or false for a clean answer (a missing `android` field is a clean false).
     * Null when no answer could be read, so the caller keeps what it knew.
     */
    suspend fun androidEnabled(): Boolean?

    /** The account-wide activity feed. */
    suspend fun activity(): ActivityResult

    /** Requests the account can still decide, as the server lists them. */
    suspend fun pendingApprovals(now: Long = System.currentTimeMillis()): Result<List<ActionRequestRow>>

    suspend fun approvalDetail(id: String): Result<ActionRequestDetail>

    /** The decision itself. A failure leaves the request undecided; an [OrbitApiException] carries the status. */
    suspend fun decide(
        id: String,
        approve: Boolean,
    ): Result<Unit>
}

/**
 * A request is open when it is a pending tool request that has not expired. Budget overrides are not
 * listed here: they are decided on the web, where the run asked for them.
 */
fun ActionRequestRow.isOpen(now: Long): Boolean = kind == "tool" && status == "pending" && expiresAt > now

class DefaultOrbitRepository(
    private val api: OrbitApi,
) : OrbitRepository {
    override suspend fun androidEnabled(): Boolean? =
        try {
            api.health().orbit?.android == true
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }

    override suspend fun activity(): ActivityResult =
        try {
            ActivityResult.Cards(api.activity().cards.mapNotNull { decodeOrbitCard(it.toString()) })
        } catch (e: CancellationException) {
            throw e
        } catch (e: HttpException) {
            if (e.code() ==
                HTTP_NOT_FOUND
            ) {
                ActivityResult.NotAvailable
            } else {
                ActivityResult.Failed(toException(e).message.orEmpty())
            }
        } catch (_: Exception) {
            ActivityResult.Failed(OFFLINE_MESSAGE)
        }

    override suspend fun pendingApprovals(now: Long): Result<List<ActionRequestRow>> =
        attempt { api.actionRequests().requests.filter { it.isOpen(now) } }

    override suspend fun approvalDetail(id: String): Result<ActionRequestDetail> =
        attempt { requireNotNull(api.actionRequest(id).request) { "Could not read this request." } }

    override suspend fun decide(
        id: String,
        approve: Boolean,
    ): Result<Unit> =
        attempt {
            if (approve) api.approveRequest(id) else api.denyRequest(id)
            Unit
        }

    private suspend fun <T> attempt(block: suspend () -> T): Result<T> =
        try {
            Result.success(block())
        } catch (e: CancellationException) {
            throw e
        } catch (e: HttpException) {
            Result.failure(toException(e))
        } catch (e: IllegalArgumentException) {
            Result.failure(OrbitApiException(null, null, e.message ?: GENERIC_MESSAGE))
        } catch (_: Exception) {
            Result.failure(OrbitApiException(null, null, OFFLINE_MESSAGE))
        }

    /** The error body can be read once, so it is parsed here and nowhere else. */
    private fun toException(e: HttpException): OrbitApiException {
        val parsed = parseOrbitError(runCatching { e.response()?.errorBody()?.string() }.getOrNull())
        val message =
            parsed.message
                ?: if (e.code() == HTTP_UNAUTHORIZED) "Your session ended. Sign in again." else GENERIC_MESSAGE
        return OrbitApiException(e.code(), parsed.code, message)
    }

    private companion object {
        const val HTTP_NOT_FOUND = 404
        const val HTTP_UNAUTHORIZED = 401
        const val OFFLINE_MESSAGE = "Could not reach Luminara. Check your connection and try again."
        const val GENERIC_MESSAGE = "Something went wrong. Try again."
    }
}
