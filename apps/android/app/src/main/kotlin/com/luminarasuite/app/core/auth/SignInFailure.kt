package com.luminarasuite.app.core.auth

/**
 * User-facing sign-in copy. Pure data in, a sentence out, so unit tests can
 * cover the mapping without Credential Manager or Firebase.
 */
data class GoogleFailureFacts(
    val className: String,
    val type: String? = null,
    val message: String? = null,
    val gmsStatus: Int? = null,
)

internal enum class GoogleSignInKind {
    Cancelled,
    NoAccount,
    NotAuthorized,
    Network,
    Failed,
}

internal const val NO_GOOGLE_ACCOUNT =
    "No Google account is on this device. Add one in system settings, or sign in with email."

internal const val GOOGLE_APP_NOT_AUTHORIZED =
    "Google has not authorized this app version. Update the app, or use email."

internal const val GOOGLE_NETWORK = "Google sign-in needs a network connection."

internal const val GOOGLE_SIGN_IN_FAILED = "Google sign-in failed. Try again."

internal const val GOOGLE_PASSWORD_HINT =
    "This email may use Google sign-in. Try Continue with Google or reset your password."

private const val NO_CREDENTIAL_STATUS = 28433
private const val DEVELOPER_ERROR = 10
private const val DEVELOPER_CONSOLE = 28444
private const val NETWORK_ERROR = 7
private const val GMS_CANCELED = 16
private const val SIGN_IN_CANCELLED = 12501

private val STATUS_TOKEN = Regex("\\[(\\d{2,6})]|\\b(\\d{2,6}):")
private val EMAIL_IN_TEXT = Regex("[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}")
private val JWT = Regex("[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}")
private val LONG_SECRET = Regex("[A-Za-z0-9_\\-]{40,}")

private val EXISTING_ACCOUNT_MARKERS =
    listOf(
        "could not create an account with those details",
        "email_exists",
        "email-already-in-use",
        "email already in use",
        "error_email_already_in_use",
    )

private val PASSWORD_REJECTED_MARKERS =
    listOf(
        "email or password is incorrect",
        "invalid_login_credentials",
        "invalid_password",
        "wrong password",
        "wrong_password",
        "error_wrong_password",
        "error_invalid_credential",
        "invalid-credential",
        "invalid credential",
        "sign_in_failed",
    )

private val NETWORK_CLASSES =
    setOf(
        "UnknownHostException",
        "ConnectException",
        "SocketTimeoutException",
    )

/** Prefer the identity code inside a canceled wrapper (16 or 12501). */
internal fun primaryGmsStatus(codes: Collection<Int>): Int? =
    codes.firstOrNull { it != GMS_CANCELED && it != SIGN_IN_CANCELLED } ?: codes.firstOrNull()

/** Bracketed GMS codes and the "16:" wrapper in a Credential Manager message. */
internal fun gmsStatusTokens(message: String): Set<Int> {
    if (message.isEmpty()) return emptySet()
    return STATUS_TOKEN.findAll(message)
        .mapNotNull { match ->
            match.groupValues[1].ifEmpty { match.groupValues[2] }.toIntOrNull()
        }.toSet()
}

/** Log text with emails and long tokens removed. */
fun logSafeFailureText(message: String?): String {
    val raw = message?.trim().orEmpty()
    if (raw.isEmpty()) return "none"
    return raw
        .replace(EMAIL_IN_TEXT, "[email]")
        .replace(JWT, "[redacted]")
        .replace(LONG_SECRET, "[redacted]")
        .take(180)
}

/** Null means the person closed the sheet. Every other kind has a banner. */
fun googleSignInBanner(facts: GoogleFailureFacts): String? =
    when (classifyGoogleSignIn(facts)) {
        GoogleSignInKind.Cancelled -> null
        GoogleSignInKind.NoAccount -> NO_GOOGLE_ACCOUNT
        GoogleSignInKind.NotAuthorized -> GOOGLE_APP_NOT_AUTHORIZED
        GoogleSignInKind.Network -> GOOGLE_NETWORK
        GoogleSignInKind.Failed -> GOOGLE_SIGN_IN_FAILED
    }

internal fun classifyGoogleSignIn(facts: GoogleFailureFacts): GoogleSignInKind {
    val className = facts.className.substringAfterLast('.')
    val type = facts.type.orEmpty()
    val message = facts.message.orEmpty()
    val codes = statusCodes(facts.gmsStatus, message)
    return when {
        noGoogleAccount(className, type, message, codes) -> GoogleSignInKind.NoAccount
        appNotAuthorized(className, message, codes) -> GoogleSignInKind.NotAuthorized
        networkFailure(className, message, codes) -> GoogleSignInKind.Network
        personClosedSheet(className, type, message, codes) -> GoogleSignInKind.Cancelled
        else -> GoogleSignInKind.Failed
    }
}

/**
 * True when sign-up already told the person those details did not create an
 * account. That is the worker's collapsed EMAIL_EXISTS copy, or the raw code
 * if a client ever sees it. A later wrong password may then mention Google.
 */
fun signUpMayBeExistingAccount(failureText: String?): Boolean {
    val text = failureText.orEmpty().lowercase()
    if (text.isBlank()) return false
    return EXISTING_ACCOUNT_MARKERS.any { marker -> marker in text }
}

/**
 * Wrong-password copy stays as-is unless this session already saw a sign-up
 * rejection for the same email. A first sign-in attempt must not grow more
 * specific than "email or password is incorrect".
 */
fun emailSignInBanner(
    failureText: String?,
    accountMayExist: Boolean,
): String {
    val text = failureText?.trim().orEmpty()
    if (accountMayExist && passwordRejected(text)) return GOOGLE_PASSWORD_HINT
    return text.ifBlank { "Sign-in failed." }
}

fun sameSignInEmail(
    saved: String?,
    entered: String,
): Boolean {
    val known = saved?.trim().orEmpty()
    val typed = entered.trim()
    return known.isNotEmpty() && known.equals(typed, ignoreCase = true)
}

private fun statusCodes(
    gmsStatus: Int?,
    message: String,
): Set<Int> {
    val codes = LinkedHashSet<Int>()
    if (gmsStatus != null) codes += gmsStatus
    codes += gmsStatusTokens(message)
    return codes
}

private fun noGoogleAccount(
    className: String,
    type: String,
    message: String,
    codes: Set<Int>,
): Boolean {
    if (className == "NoCredentialException") return true
    if ("TYPE_NO_CREDENTIAL" in type) return true
    if (NO_CREDENTIAL_STATUS in codes) return true
    val lower = message.lowercase()
    return "no credentials available" in lower || "cannot find a matching credential" in lower
}

private fun appNotAuthorized(
    className: String,
    message: String,
    codes: Set<Int>,
): Boolean {
    if (className == "GetCredentialProviderConfigurationException") return true
    if (className == "GetCredentialUnsupportedException") return true
    if (DEVELOPER_ERROR in codes || DEVELOPER_CONSOLE in codes) return true
    val lower = message.lowercase()
    return "developer_error" in lower || "developer console" in lower
}

private fun networkFailure(
    className: String,
    message: String,
    codes: Set<Int>,
): Boolean {
    if (NETWORK_ERROR in codes) return true
    if (className in NETWORK_CLASSES) return true
    val lower = message.lowercase()
    return "network" in lower || "unable to resolve" in lower || "timed out" in lower
}

private fun personClosedSheet(
    className: String,
    type: String,
    message: String,
    codes: Set<Int>,
): Boolean {
    if (className == "GetCredentialCancellationException") return true
    if ("TYPE_USER_CANCELED" in type || "TYPE_USER_CANCELLED" in type) return true
    if (NO_CREDENTIAL_STATUS !in codes && (GMS_CANCELED in codes || SIGN_IN_CANCELLED in codes)) return true
    val lower = message.lowercase()
    return "cancelled" in lower || "canceled" in lower
}

private fun passwordRejected(text: String): Boolean {
    val lower = text.lowercase()
    if (lower.isBlank()) return false
    if ("network" in lower || "unavailable" in lower || "too many" in lower) return false
    return PASSWORD_REJECTED_MARKERS.any { marker -> marker in lower }
}
