package com.luminarasuite.app.core.network

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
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
 * out can only be declined. [actionType] is `read`, `draft`, `publish`, `spend`, `send` or `delete`
 * once the server sends it; until then it is null and the approval takes the careful path.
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
    val actionType: String? = null,
)

@Serializable
data class ActionRequestDetailResponse(
    val request: ActionRequestDetail? = null,
)
