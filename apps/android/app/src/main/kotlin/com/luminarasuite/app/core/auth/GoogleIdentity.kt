package com.luminarasuite.app.core.auth

import android.content.Context
import android.util.Log
import androidx.credentials.Credential
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.NoCredentialException
import com.google.android.gms.common.api.ApiException
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.android.libraries.identity.googleid.GoogleIdTokenParsingException

private const val TAG = "LuminaraGoogleSignIn"

/** Opens Google sign-in. Null means the person closed it, which is not an error. */
suspend fun requestGoogleIdToken(
    activityContext: Context,
    webClientId: String,
): String? {
    val manager = CredentialManager.create(activityContext)
    val credential = loadGoogleCredential(manager, activityContext, webClientId) ?: return null
    return readGoogleIdToken(credential)
}

private suspend fun loadGoogleCredential(
    manager: CredentialManager,
    activityContext: Context,
    webClientId: String,
): Credential? {
    try {
        return manager.getCredential(activityContext, googleAccountsRequest(webClientId)).credential
    } catch (_: NoCredentialException) {
        return explicitGoogleAccount(manager, activityContext, webClientId)
    } catch (err: GetCredentialException) {
        logGoogleFailure(err)
        // 28433 / no saved credential: Google's own account screen still works.
        if (classifyGoogleSignIn(err.toFacts()) != GoogleSignInKind.NoAccount) {
            raiseUnlessClosed(err)
            return null
        }
    }
    return explicitGoogleAccount(manager, activityContext, webClientId)
}

private suspend fun explicitGoogleAccount(
    manager: CredentialManager,
    activityContext: Context,
    webClientId: String,
): Credential? =
    try {
        val option = GetSignInWithGoogleOption.Builder(webClientId).build()
        val request = GetCredentialRequest.Builder().addCredentialOption(option).build()
        manager.getCredential(activityContext, request).credential
    } catch (err: NoCredentialException) {
        throw IllegalStateException(NO_GOOGLE_ACCOUNT, err)
    } catch (err: GetCredentialException) {
        logGoogleFailure(err)
        raiseUnlessClosed(err)
        null
    }

private fun readGoogleIdToken(credential: Credential): String {
    check(
        credential is CustomCredential &&
            credential.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL,
    ) {
        "Google did not return an account. Try again."
    }
    return try {
        GoogleIdTokenCredential.createFrom(credential.data).idToken
    } catch (err: GoogleIdTokenParsingException) {
        logGoogleFailure(err)
        throw IllegalStateException(GOOGLE_SIGN_IN_FAILED)
    }
}

/** Button flow: every account on the device. Authorized-only would hide a first sign-in. */
private fun googleAccountsRequest(webClientId: String): GetCredentialRequest {
    val option =
        GetGoogleIdOption.Builder()
            .setServerClientId(webClientId)
            .setFilterByAuthorizedAccounts(false)
            .build()
    return GetCredentialRequest.Builder().addCredentialOption(option).build()
}

private fun raiseUnlessClosed(err: Throwable) {
    val banner = googleSignInBanner(err.toFacts()) ?: return
    throw IllegalStateException(banner)
}

private fun logGoogleFailure(err: Throwable) {
    val codes = gmsCodes(err)
    val type = (err as? GetCredentialException)?.type ?: "none"
    val gms = if (codes.isEmpty()) "none" else codes.joinToString(",")
    Log.w(
        TAG,
        "class=${err.javaClass.name} type=$type gms=$gms message=${failureText(err)}",
    )
}

private fun failureText(err: Throwable): String {
    val parts = ArrayList<String>(3)
    val seen = HashSet<Int>()
    var current: Throwable? = err
    while (current != null && seen.add(System.identityHashCode(current)) && parts.size < 3) {
        val text = logSafeFailureText(current.message)
        if (text != "none" && text !in parts) parts += text
        current = current.cause
    }
    return parts.joinToString(" | ").ifBlank { "none" }.take(180)
}

private fun Throwable.toFacts(): GoogleFailureFacts =
    GoogleFailureFacts(
        className = javaClass.name,
        type = (this as? GetCredentialException)?.type,
        message = message,
        gmsStatus = primaryGmsStatus(gmsCodes(this)),
    )

private fun gmsCodes(err: Throwable): List<Int> {
    val codes = LinkedHashSet<Int>()
    val seen = HashSet<Int>()
    var current: Throwable? = err
    while (current != null && seen.add(System.identityHashCode(current))) {
        (current as? ApiException)?.statusCode?.let { codes += it }
        codes += gmsStatusTokens(current.message.orEmpty())
        current = current.cause
    }
    return codes.toList()
}
