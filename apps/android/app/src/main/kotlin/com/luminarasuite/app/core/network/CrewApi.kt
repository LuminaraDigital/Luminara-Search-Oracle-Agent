package com.luminarasuite.app.core.network

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import retrofit2.http.Body
import retrofit2.http.DELETE
import retrofit2.http.GET
import retrofit2.http.POST
import retrofit2.http.PUT
import retrofit2.http.Path

@Serializable
data class CrewRun(val started: Long, val state: String, val result: String)

@Serializable
data class CrewProfile(
    val memory: String,
    val task: String,
    val cadence: String,
    val cap: Int,
    val used: Int,
    val runs: List<CrewRun>,
)

@Serializable
data class RoutineSettings(val memory: String, val task: String, val cadence: String, val cap: Int)

@Serializable
data class CrewReply(val text: String = "")

interface CrewApi {
    @GET("api/crew/{id}")
    suspend fun load(@Path("id") id: String): CrewProfile

    @PUT("api/crew/{id}")
    suspend fun save(@Path("id") id: String, @Body value: RoutineSettings): JsonObject

    @POST("api/crew/{id}")
    suspend fun run(@Path("id") id: String, @Body value: Map<String, String>): CrewReply

    @DELETE("api/crew/{id}")
    suspend fun clear(@Path("id") id: String): JsonObject
}
