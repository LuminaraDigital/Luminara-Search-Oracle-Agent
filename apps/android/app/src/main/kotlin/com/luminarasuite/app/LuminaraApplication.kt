package com.luminarasuite.app

import android.app.Application
import com.google.firebase.auth.FirebaseAuth
import com.luminarasuite.app.core.auth.AndroidFirebaseAccount
import com.luminarasuite.app.core.auth.KeystoreCredentialVault
import com.luminarasuite.app.core.auth.VaultStorage
import com.luminarasuite.app.core.auth.blockingAppCheckToken
import com.luminarasuite.app.core.auth.installAppCheck
import com.luminarasuite.app.core.database.LuminaraDatabase
import com.luminarasuite.app.core.database.wipeLocalWorkspace
import com.luminarasuite.app.core.network.AppCheckTokens
import com.luminarasuite.app.core.network.BrowserMeshGateway
import com.luminarasuite.app.core.network.CrewApi
import com.luminarasuite.app.core.network.DefaultBrowserMeshGateway
import com.luminarasuite.app.core.network.DefaultLuminaraRepository
import com.luminarasuite.app.core.network.DefaultOrbitRepository
import com.luminarasuite.app.core.network.DefaultWorkspaceGateway
import com.luminarasuite.app.core.network.FIREBASE_APP_CHECK_HEADER
import com.luminarasuite.app.core.network.LuminaraApi
import com.luminarasuite.app.core.network.LuminaraRepository
import com.luminarasuite.app.core.network.LuminaraWireJson
import com.luminarasuite.app.core.network.OrbitApi
import com.luminarasuite.app.core.network.OrbitRepository
import com.luminarasuite.app.core.network.RequestAccount
import com.luminarasuite.app.core.network.SessionAuthenticator
import com.luminarasuite.app.core.network.WorkspaceGateway
import com.luminarasuite.app.core.network.appCheckHeaderValue
import com.luminarasuite.app.core.network.chooseSessionRefresh
import com.luminarasuite.app.core.network.refreshOverHttp
import com.luminarasuite.app.core.orbit.ApprovalNotifications
import com.luminarasuite.app.core.orbit.SessionEndVault
import com.luminarasuite.app.core.reminders.NextFixReminder
import kotlinx.coroutines.runBlocking
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import retrofit2.Retrofit
import retrofit2.converter.kotlinx.serialization.asConverterFactory
import java.util.concurrent.TimeUnit

class LuminaraApplication : Application() {
    lateinit var repository: LuminaraRepository
        private set

    lateinit var workspace: WorkspaceGateway
        private set

    lateinit var browserMesh: BrowserMeshGateway
        private set

    lateinit var crewApi: CrewApi
        private set

    lateinit var orbit: OrbitRepository
        private set

    override fun onCreate() {
        super.onCreate()
        // Auth enforcement rejects sign-in unless this runs before FirebaseAuth.
        installAppCheck(this)
        val appCheckTokens = AppCheckTokens(read = { blockingAppCheckToken() })
        val vault: VaultStorage =
            SessionEndVault(KeystoreCredentialVault(this)) {
                ApprovalNotifications.disable(this)
                NextFixReminder.setEnabled(this, false)
            }
        val firebase = AndroidFirebaseAccount(FirebaseAuth.getInstance())
        val database = LuminaraDatabase.build(this)
        val json = LuminaraWireJson

        val authInterceptor = buildAuthInterceptor(vault, appCheckTokens)
        val okHttp = buildOkHttpClient(authInterceptor, vault, database, firebase, json, appCheckTokens)
        val retrofit =
            Retrofit.Builder()
                .baseUrl(BuildConfig.API_BASE_URL)
                .client(okHttp)
                .addConverterFactory(json.asConverterFactory("application/json".toMediaType()))
                .build()
        val api = retrofit.create(LuminaraApi::class.java)
        crewApi = retrofit.create(CrewApi::class.java)
        orbit = DefaultOrbitRepository(retrofit.create(OrbitApi::class.java))

        val wsOkHttp =
            okHttp.newBuilder()
                .readTimeout(0, TimeUnit.SECONDS)
                .pingInterval(25, TimeUnit.SECONDS)
                .build()

        workspace = DefaultWorkspaceGateway(api)
        browserMesh =
            DefaultBrowserMeshGateway(
                api = api,
                wsClient = wsOkHttp,
                apiBaseUrl = BuildConfig.API_BASE_URL,
            )
        repository =
            DefaultLuminaraRepository(
                api = api,
                dao = database.dao(),
                vault = vault,
                firebase = firebase,
                browserMesh = browserMesh,
            )
    }

    private fun buildAuthInterceptor(
        vault: VaultStorage,
        appCheckTokens: AppCheckTokens,
    ): Interceptor =
        Interceptor { chain ->
            val session = runBlocking { vault.getSnapshot() }
            val reqBuilder = chain.request().newBuilder()
            if (chain.request().header("Sec-WebSocket-Key") == null) {
                reqBuilder.header("Accept", "application/json")
            }
            if (session.idToken.isNotBlank()) {
                reqBuilder.tag(RequestAccount::class.java, RequestAccount(session.owner))
                reqBuilder.header("Authorization", "Bearer ${session.idToken}")
            }
            appCheckHeaderValue(appCheckTokens.current())?.let { appCheck ->
                reqBuilder.header(FIREBASE_APP_CHECK_HEADER, appCheck)
            }
            chain.proceed(reqBuilder.build())
        }

    private fun buildOkHttpClient(
        authInterceptor: Interceptor,
        vault: VaultStorage,
        database: LuminaraDatabase,
        firebase: AndroidFirebaseAccount,
        json: kotlinx.serialization.json.Json,
        appCheckTokens: AppCheckTokens,
    ): OkHttpClient {
        val httpRefresh = refreshOverHttp(BuildConfig.API_BASE_URL, json) { appCheckTokens.current() }
        return OkHttpClient.Builder()
            .addInterceptor(authInterceptor)
            .authenticator(
                SessionAuthenticator(
                    vault,
                    onSessionCleared = { runBlocking { database.dao().wipeLocalWorkspace() } },
                ) { refreshToken ->
                    chooseSessionRefresh(
                        refreshToken,
                        sdk = { runBlocking { firebase.forceRefresh() } },
                        http = httpRefresh,
                    )
                },
            )
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .build()
    }
}
