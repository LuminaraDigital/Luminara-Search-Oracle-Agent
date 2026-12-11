package com.luminarasuite.app.core.network

import com.luminarasuite.app.core.cards.OrbitCard
import com.luminarasuite.app.core.cards.decodeOrbitCard
import com.luminarasuite.app.core.model.WorkerErrorPayload
import kotlinx.coroutines.CancellationException
import retrofit2.HttpException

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

private const val HTTP_UNAUTHORIZED = 401
private const val HTTP_NOT_FOUND = 404
private const val HTTP_CONFLICT = 409
private const val OFFLINE_MESSAGE = "Could not reach Luminara. Check your connection and try again."
private const val GENERIC_MESSAGE = "Something went wrong. Try again."
private val DEAD_CODES = setOf("ALREADY_DECIDED", "EXPIRED")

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

/** Used where no real repository is wired (previews, tests of the classic app): the switch reads off. */
object OrbitOffRepository : OrbitRepository {
    override suspend fun androidEnabled(): Boolean = false

    override suspend fun activity(): ActivityResult = ActivityResult.NotAvailable

    override suspend fun pendingApprovals(now: Long): Result<List<ActionRequestRow>> =
        Result.failure(OrbitApiException(null, null, OFFLINE_MESSAGE))

    override suspend fun approvalDetail(id: String): Result<ActionRequestDetail> =
        Result.failure(OrbitApiException(null, null, OFFLINE_MESSAGE))

    override suspend fun decide(
        id: String,
        approve: Boolean,
    ): Result<Unit> = Result.failure(OrbitApiException(null, null, OFFLINE_MESSAGE))
}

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
            val failure = toException(e)
            val gone = failure.status == HTTP_NOT_FOUND
            if (gone) ActivityResult.NotAvailable else ActivityResult.Failed(failure.message.orEmpty())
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

    /** The error body can be read once, so it is read here and nowhere else, with the app's own error payload. */
    private fun toException(e: HttpException): OrbitApiException {
        val body = runCatching { e.response()?.errorBody()?.string() }.getOrNull()
        val parsed = body?.let { runCatching { LuminaraWireJson.decodeFromString<WorkerErrorPayload>(it) }.getOrNull() }
        val message =
            parsed?.error?.takeIf { it.isNotBlank() }
                ?: if (e.code() == HTTP_UNAUTHORIZED) "Your session ended. Sign in again." else GENERIC_MESSAGE
        return OrbitApiException(e.code(), parsed?.code?.takeIf { it.isNotBlank() }, message)
    }
}
