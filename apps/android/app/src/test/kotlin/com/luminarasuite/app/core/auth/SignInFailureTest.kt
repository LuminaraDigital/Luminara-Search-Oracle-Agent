package com.luminarasuite.app.core.auth

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SignInFailureTest {
    @Test
    fun googleSignInBanner_noCredentialAnd28433SayThereIsNoAccount() {
        val noCredential =
            googleSignInBanner(
                GoogleFailureFacts(
                    className = "androidx.credentials.exceptions.NoCredentialException",
                    type = "android.credentials.GetCredentialException.TYPE_NO_CREDENTIAL",
                    message = "No credentials available",
                ),
            )
        assertEquals(
            "No Google account is on this device. Add one in system settings, or sign in with email.",
            noCredential,
        )

        val wrapped =
            googleSignInBanner(
                GoogleFailureFacts(
                    className = "androidx.credentials.exceptions.GetCredentialException",
                    type = "android.credentials.GetCredentialException.TYPE_NO_CREDENTIAL",
                    message = "16: [28433] Cannot find a matching credential.",
                    gmsStatus = 16,
                ),
            )
        assertEquals(noCredential, wrapped)
        assertFalse(wrapped.orEmpty().contains("unavailable on this device"))
    }

    @Test
    fun googleSignInBanner_closedSheetHasNoBanner() {
        assertNull(
            googleSignInBanner(
                GoogleFailureFacts(
                    className = "androidx.credentials.exceptions.GetCredentialCancellationException",
                    type = "android.credentials.GetCredentialException.TYPE_USER_CANCELED",
                    message = "User cancelled the selector",
                ),
            ),
        )
        assertNull(
            googleSignInBanner(
                GoogleFailureFacts(
                    className = "com.google.android.gms.common.api.ApiException",
                    message = "16: ",
                    gmsStatus = 16,
                ),
            ),
        )
        assertNull(
            googleSignInBanner(
                GoogleFailureFacts(
                    className = "com.google.android.gms.common.api.ApiException",
                    gmsStatus = 12501,
                ),
            ),
        )
    }

    @Test
    fun googleSignInBanner_developerErrorSaysUpdateOrUseEmail() {
        val expected = "Google has not authorized this app version. Update the app, or use email."
        assertEquals(
            expected,
            googleSignInBanner(
                GoogleFailureFacts(
                    className = "com.google.android.gms.common.api.ApiException",
                    message = "[28444] Developer console is not set up correctly",
                    gmsStatus = 28444,
                ),
            ),
        )
        assertEquals(
            expected,
            googleSignInBanner(
                GoogleFailureFacts(
                    className = "com.google.android.gms.common.api.ApiException",
                    gmsStatus = 10,
                ),
            ),
        )
        assertEquals(
            expected,
            googleSignInBanner(
                GoogleFailureFacts(
                    className = "androidx.credentials.exceptions.GetCredentialProviderConfigurationException",
                    message = "No Credential Manager provider installed",
                ),
            ),
        )
    }

    @Test
    fun googleSignInBanner_networkAndUnknownStayDistinct() {
        assertEquals(
            "Google sign-in needs a network connection.",
            googleSignInBanner(
                GoogleFailureFacts(
                    className = "java.net.UnknownHostException",
                    message = "Unable to resolve host",
                    gmsStatus = 7,
                ),
            ),
        )
        assertEquals(
            "Google sign-in failed. Try again.",
            googleSignInBanner(
                GoogleFailureFacts(
                    className = "java.lang.IllegalStateException",
                    message = "Google did not return an account. Try again.",
                ),
            ),
        )
    }

    @Test
    fun emailSignInBanner_mentionsGoogleOnlyAfterThatEmailWasAlreadyRejected() {
        val wrongPassword = "Email or password is incorrect."
        val hint = "This email may use Google sign-in. Try Continue with Google or reset your password."
        val signUpRejected = "Could not create an account with those details. Try signing in or reset your password."

        assertTrue(signUpMayBeExistingAccount(signUpRejected))
        assertTrue(signUpMayBeExistingAccount("EMAIL_EXISTS"))
        assertFalse(signUpMayBeExistingAccount("Use a password with at least 8 characters."))
        assertFalse(signUpMayBeExistingAccount("Enter a valid email address."))

        assertEquals(hint, emailSignInBanner(wrongPassword, accountMayExist = true))
        assertEquals(hint, emailSignInBanner("INVALID_LOGIN_CREDENTIALS", accountMayExist = true))
        assertEquals(hint, emailSignInBanner("ERROR_WRONG_PASSWORD", accountMayExist = true))
        assertEquals(wrongPassword, emailSignInBanner(wrongPassword, accountMayExist = false))
        assertFalse(emailSignInBanner(wrongPassword, accountMayExist = false).contains("Google"))
        assertEquals(
            "Sign-in is temporarily unavailable. Try again later.",
            emailSignInBanner("Sign-in is temporarily unavailable. Try again later.", accountMayExist = true),
        )
        assertEquals(
            "Too many attempts. Wait a minute and try again.",
            emailSignInBanner("Too many attempts. Wait a minute and try again.", accountMayExist = true),
        )
        assertEquals("Sign-in failed.", emailSignInBanner("  ", accountMayExist = true))
        assertTrue(sameSignInEmail("Ada@LuminaraSuite.com", "ada@luminarasuite.com"))
        assertFalse(sameSignInEmail("ada@luminarasuite.com", "other@luminarasuite.com"))
        assertFalse(sameSignInEmail(null, "ada@luminarasuite.com"))
    }

    @Test
    fun logSafeFailureText_dropsEmailAndLongTokens() {
        val token = "a".repeat(48)
        val logged = logSafeFailureText("failed for ada@luminarasuite.com token $token")
        assertEquals("failed for [email] token [redacted]", logged)
        assertFalse(logged.contains("@"))
        assertFalse(logged.contains(token))
        val jwt =
            "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0." +
                "dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"
        assertFalse(logSafeFailureText("id $jwt").contains("eyJ"))
        assertEquals("No credentials available", logSafeFailureText("No credentials available"))
        assertEquals("none", logSafeFailureText("  "))
        assertEquals(setOf(16, 28433), gmsStatusTokens("16: [28433] Cannot find a matching credential."))
    }

    @Test
    fun banners_usePlainHyphensOnly() {
        val copy =
            listOf(
                googleSignInBanner(
                    GoogleFailureFacts(className = "NoCredentialException", message = "No credentials available"),
                ),
                googleSignInBanner(GoogleFailureFacts(className = "ApiException", gmsStatus = 10)),
                googleSignInBanner(GoogleFailureFacts(className = "UnknownHostException", gmsStatus = 7)),
                googleSignInBanner(GoogleFailureFacts(className = "IllegalStateException", message = "nope")),
                emailSignInBanner("Email or password is incorrect.", accountMayExist = true),
                emailSignInBanner("Email or password is incorrect.", accountMayExist = false),
            ).joinToString("\n")
        assertFalse(copy.contains("\u2014"))
        assertFalse(copy.contains("\u2013"))
    }
}
