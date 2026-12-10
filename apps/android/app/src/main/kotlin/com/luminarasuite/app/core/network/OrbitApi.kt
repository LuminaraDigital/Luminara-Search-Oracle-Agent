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
        @Query("project") project: String,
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

interface OrbitRepository {
    /** True only when health says `orbit.android` is true. Unknown, absent or any error is false. */
    suspend fun androidEnabled(): Boolean

    suspend fun activity(project: String): ActivityResult

    /** Requests the account can still decide, as the server lists them. */
    suspend fun pendingApprovals(now: Long = System.currentTimeMillis()): Result<List<ActionRequestRow>>

    suspend fun approvalDetail(id: String): Result<ActionRequestDetail>

    /** The decision itself. A failure leaves the request undecided; the message is safe to show. */
    suspend fun decide(
        id: String,
        approve: Boolean,
    ): Result<Unit>
}

/** A request is open when it is a pending tool request that has not expired. */
fun ActionRequestRow.isOpen(now: Long): Boolean = kind == "tool" && status == "pending" && expiresAt > now

class DefaultOrbitRepository(
    private val api: OrbitApi,
) : OrbitRepository {
    override suspend fun androidEnabled(): Boolean =
        try {
            api.health().orbit?.android == true
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            false
        }

    override suspend fun activity(project: String): ActivityResult =
        try {
            ActivityResult.Cards(api.activity(project).cards.mapNotNull { decodeOrbitCard(it.toString()) })
        } catch (e: CancellationException) {
            throw e
        } catch (e: HttpException) {
            if (e.code() == HTTP_NOT_FOUND) ActivityResult.NotAvailable else ActivityResult.Failed(httpMessage(e))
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
            Result.failure(IllegalStateException(httpMessage(e)))
        } catch (e: IllegalArgumentException) {
            Result.failure(IllegalStateException(e.message ?: GENERIC_MESSAGE))
        } catch (_: Exception) {
            Result.failure(IllegalStateException(OFFLINE_MESSAGE))
        }

    private fun httpMessage(e: HttpException): String {
        val fromServer =
            runCatching {
                val body = e.response()?.errorBody()?.string().orEmpty()
                LuminaraWireJson.parseToJsonElement(body).jsonObject["error"]?.jsonPrimitive?.content
            }.getOrNull()
        return when {
            !fromServer.isNullOrBlank() -> fromServer
            e.code() == HTTP_UNAUTHORIZED -> "Your session ended. Sign in again."
            else -> GENERIC_MESSAGE
        }
    }

    private companion object {
        const val HTTP_NOT_FOUND = 404
        const val HTTP_UNAUTHORIZED = 401
        const val OFFLINE_MESSAGE = "Could not reach Luminara. Check your connection and try again."
        const val GENERIC_MESSAGE = "Something went wrong. Try again."
    }
}
