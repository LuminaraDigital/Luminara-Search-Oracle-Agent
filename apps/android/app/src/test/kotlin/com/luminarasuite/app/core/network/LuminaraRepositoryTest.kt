package com.luminarasuite.app.core.network

import com.luminarasuite.app.core.auth.FIREBASE_SDK_REFRESH
import com.luminarasuite.app.core.auth.FirebaseAccount
import com.luminarasuite.app.core.auth.InMemoryVaultStorage
import com.luminarasuite.app.core.auth.VaultSnapshot
import com.luminarasuite.app.core.database.AuditHistoryEntity
import com.luminarasuite.app.core.database.FindingEntity
import com.luminarasuite.app.core.database.LuminaraDao
import com.luminarasuite.app.core.database.StudioSourceEntity
import com.luminarasuite.app.core.model.AccountDeleteRequest
import com.luminarasuite.app.core.model.AccountDeleteResponse
import com.luminarasuite.app.core.model.AppointmentDecisionRequest
import com.luminarasuite.app.core.model.AuditFinding
import com.luminarasuite.app.core.model.AuditHistoryEntry
import com.luminarasuite.app.core.model.AuditHistoryListResponse
import com.luminarasuite.app.core.model.AuditHistoryUpsertRequest
import com.luminarasuite.app.core.model.AuditHistoryUpsertResponse
import com.luminarasuite.app.core.model.AuditRunRequest
import com.luminarasuite.app.core.model.AuditRunResponse
import com.luminarasuite.app.core.model.AuthCredentialsRequest
import com.luminarasuite.app.core.model.AuthTokenResponse
import com.luminarasuite.app.core.model.BootResponse
import com.luminarasuite.app.core.model.BrowserMeshPairStartRequest
import com.luminarasuite.app.core.model.BrowserMeshPairStartResponse
import com.luminarasuite.app.core.model.BrowserMeshRevokeResponse
import com.luminarasuite.app.core.model.BrowserMeshRpcRequest
import com.luminarasuite.app.core.model.BrowserMeshStatus
import com.luminarasuite.app.core.model.BrowserRenderedAuditRequest
import com.luminarasuite.app.core.model.BrowserRenderedAuditResult
import com.luminarasuite.app.core.model.ByokKeyBag
import com.luminarasuite.app.core.model.CrawlerFilesResponse
import com.luminarasuite.app.core.model.CrawlerFilesSnapshot
import com.luminarasuite.app.core.model.CrewPrompts
import com.luminarasuite.app.core.model.CrmApprovalDecisionRequest
import com.luminarasuite.app.core.model.CrmBridgeStatus
import com.luminarasuite.app.core.model.CrmPromoteResponse
import com.luminarasuite.app.core.model.EnquiryCreateRequest
import com.luminarasuite.app.core.model.EnquiryDeskResponse
import com.luminarasuite.app.core.model.EnquiryRecord
import com.luminarasuite.app.core.model.EnquiryTakeoverRequest
import com.luminarasuite.app.core.model.EnquiryTurnRequest
import com.luminarasuite.app.core.model.FindingPatchRequest
import com.luminarasuite.app.core.model.FindingPatchResponse
import com.luminarasuite.app.core.model.FindingsBulkRequest
import com.luminarasuite.app.core.model.FindingsBulkResponse
import com.luminarasuite.app.core.model.FindingsListResponse
import com.luminarasuite.app.core.model.FirecrawlMapRequest
import com.luminarasuite.app.core.model.FirecrawlMapResponse
import com.luminarasuite.app.core.model.FirecrawlPage
import com.luminarasuite.app.core.model.FirecrawlScrapeRequest
import com.luminarasuite.app.core.model.FirecrawlScrapeResponse
import com.luminarasuite.app.core.model.GatewayExecuteRequest
import com.luminarasuite.app.core.model.GatewayExecuteResponse
import com.luminarasuite.app.core.model.GoogleSignInRequest
import com.luminarasuite.app.core.model.GroqChatRequest
import com.luminarasuite.app.core.model.GroqChatResponse
import com.luminarasuite.app.core.model.GroqChoice
import com.luminarasuite.app.core.model.GroqMessage
import com.luminarasuite.app.core.model.HostedEntitlement
import com.luminarasuite.app.core.model.IdeaCard
import com.luminarasuite.app.core.model.IdeaCreateRequest
import com.luminarasuite.app.core.model.IdeaCreateResponse
import com.luminarasuite.app.core.model.IdeaDetailResponse
import com.luminarasuite.app.core.model.IdeaListResponse
import com.luminarasuite.app.core.model.PrivacyExportResponse
import com.luminarasuite.app.core.model.ProbeCrawlData
import com.luminarasuite.app.core.model.ProbeCrawlResponse
import com.luminarasuite.app.core.model.QuotaStatus
import com.luminarasuite.app.core.model.ScoutRecheckRequest
import com.luminarasuite.app.core.model.ScoutRecheckResponse
import com.luminarasuite.app.core.model.ShareCreateRequest
import com.luminarasuite.app.core.model.ShareCreateResponse
import com.luminarasuite.app.core.model.SharedReportBody
import com.luminarasuite.app.core.model.SharedReportResponse
import com.luminarasuite.app.core.model.SharedTeaserBody
import com.luminarasuite.app.core.model.SharedTeaserResponse
import com.luminarasuite.app.core.model.TavilyResult
import com.luminarasuite.app.core.model.TavilySearchRequest
import com.luminarasuite.app.core.model.TavilySearchResponse
import com.luminarasuite.app.core.model.WorkspacePutRequest
import com.luminarasuite.app.core.model.WorkspacePutResponse
import com.luminarasuite.app.core.model.WorkspaceResponse
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import retrofit2.Call
import retrofit2.Callback
import retrofit2.HttpException
import retrofit2.Response

class FakeLuminaraDao : LuminaraDao {
    private val historyState = MutableStateFlow<List<AuditHistoryEntity>>(emptyList())
    private val findingsState = MutableStateFlow<List<FindingEntity>>(emptyList())

    override fun observeAuditHistory(): Flow<List<AuditHistoryEntity>> = historyState

    override suspend fun upsertAuditHistory(entries: List<AuditHistoryEntity>) {
        val map = historyState.value.associateBy { it.id }.toMutableMap()
        entries.forEach { map[it.id] = it }
        historyState.value = map.values.sortedByDescending { it.measuredAt }
    }

    override fun observeFindings(): Flow<List<FindingEntity>> = findingsState

    override suspend fun upsertFindings(findings: List<FindingEntity>) {
        val map = findingsState.value.associateBy { it.id }.toMutableMap()
        findings.forEach { map[it.id] = it }
        findingsState.value = map.values.sortedByDescending { it.updatedAt }
    }

    override suspend fun deleteFindingsForDomain(domain: String) {
        findingsState.value = findingsState.value.filterNot { it.domain == domain }
    }

    override suspend fun updateFindingStatus(
        id: String,
        status: String,
        updatedAt: Long,
    ) {
        findingsState.value =
            findingsState.value.map {
                if (it.id == id) it.copy(status = status, updatedAt = updatedAt) else it
            }
    }

    override suspend fun clearAuditHistory() {
        historyState.value = emptyList()
    }

    private val studioState = MutableStateFlow<List<StudioSourceEntity>>(emptyList())

    override fun observeStudioSources(): Flow<List<StudioSourceEntity>> = studioState

    override suspend fun upsertStudioSource(source: StudioSourceEntity) {
        studioState.value = listOf(source) + studioState.value.filter { it.id != source.id }
    }

    override suspend fun setStudioSourceSelected(
        id: String,
        selected: Boolean,
    ) {
        studioState.value = studioState.value.map { if (it.id == id) it.copy(selected = selected) else it }
    }

    override suspend fun deleteStudioSource(id: String) {
        studioState.value = studioState.value.filter { it.id != id }
    }

    override suspend fun clearStudioSources() {
        studioState.value = emptyList()
    }

    override suspend fun clearFindings() {
        findingsState.value = emptyList()
    }
}

class FakeLuminaraApi : LuminaraApi {
    val queriedFindingDomains = mutableListOf<String?>()
    var lastPatchedFindingId: String? = null
    var lastPatchedFindingStatus: String? = null
    var remoteHistoryEntries: List<AuditHistoryEntry> = emptyList()
    var snapshotToReturn =
        CrawlerFilesSnapshot(
            llmsTxt = "",
            llmsHttpStatus = 404,
            robotsTxt = "User-agent: *\nAllow: /",
            robotsHttpStatus = 200,
            aiTxt = "",
            aiHttpStatus = 404,
        )

    override suspend fun probeCrawl(url: String): ProbeCrawlResponse =
        ProbeCrawlResponse(
            ok = true,
            host = "example.com",
            crawl = ProbeCrawlData(status = "measured", note = "Live crawl OK"),
        )

    override suspend fun fetchCrawlerFiles(url: String): CrawlerFilesResponse =
        CrawlerFilesResponse(ok = true, snapshot = snapshotToReturn)

    override suspend fun executeGateway(body: GatewayExecuteRequest): GatewayExecuteResponse =
        GatewayExecuteResponse(
            ok = true,
            targetDomain = body.targetDomain,
            verdict = "${body.targetDomain} allows AI crawlers but lacks /llms.txt.",
            oneMoveThisWeek = "Publish /llms.txt at your domain root.",
            healthScore = null,
            receiptIssued = true,
            receiptNote = "Live HTTP crawl receipt verified.",
        )

    override suspend fun recheckFix(body: ScoutRecheckRequest): ScoutRecheckResponse =
        ScoutRecheckResponse(
            ok = true,
            checkId = body.checkId,
            label = body.checkId,
            measured = true,
            passed = true,
            detail = "Live check passed.",
        )

    override suspend fun getAuditHistory(limit: Int): AuditHistoryListResponse =
        AuditHistoryListResponse(ok = true, entries = remoteHistoryEntries)

    override suspend fun upsertAuditHistory(body: AuditHistoryUpsertRequest): AuditHistoryUpsertResponse =
        AuditHistoryUpsertResponse(ok = true, entry = body.entry)

    override suspend fun getFindings(domain: String?): FindingsListResponse {
        queriedFindingDomains.add(domain)
        val findings =
            if (domain.isNullOrBlank()) {
                emptyList()
            } else {
                listOf(
                    AuditFinding(
                        id = "fnd_remote_$domain",
                        auditRunId = "run-1",
                        domain = domain,
                        stableKey = "crawler::llms_txt",
                        title = "Fix llms.txt present",
                        description = "Add /llms.txt",
                        status = "open",
                        createdAt = 100L,
                        updatedAt = 100L,
                    ),
                )
            }
        return FindingsListResponse(ok = true, findings = findings)
    }

    override suspend fun createFindingsBulk(body: FindingsBulkRequest): FindingsBulkResponse {
        val persisted =
            body.findings.mapIndexed { index, item ->
                AuditFinding(
                    id = "fnd_server_${index + 1}",
                    auditRunId = body.auditRunId.orEmpty(),
                    domain = body.domain,
                    stableKey = item.stableKey.orEmpty(),
                    category = item.category,
                    severity = item.severity,
                    title = item.title,
                    description = item.description,
                    status = item.status,
                    createdAt = 1730000000000L,
                    updatedAt = 1730000000000L,
                )
            }
        return FindingsBulkResponse(ok = true, findings = persisted)
    }

    override suspend fun updateFindingStatus(
        id: String,
        body: FindingPatchRequest,
    ): FindingPatchResponse {
        lastPatchedFindingId = id
        lastPatchedFindingStatus = body.status
        return FindingPatchResponse(ok = true)
    }

    var workspace = WorkspaceResponse(ok = true, updatedAt = 5L)
    var conflictsLeft = 0
    var lastWorkspacePut: WorkspacePutRequest? = null
    var enquiryTurns = mutableListOf<Pair<String, EnquiryTurnRequest>>()

    override suspend fun signInWithGoogle(body: GoogleSignInRequest): AuthTokenResponse =
        AuthTokenResponse(ok = true, idToken = "id", refreshToken = "r", localId = "g1", email = "g@example.com")

    override suspend fun getSharedReport(
        token: String,
        password: String?,
    ): SharedReportResponse =
        if (token == "locked" && password == null) {
            throw HttpException(
                Response.error<Unit>(
                    401,
                    """{"code":"SHARE_PASSWORD_REQUIRED"}""".toResponseBody("application/json".toMediaType()),
                ),
            )
        } else {
            SharedReportResponse(ok = true, report = SharedReportBody(domain = "example.com", markdownText = "Body"))
        }

    override suspend fun getSharedTeaser(token: String): SharedTeaserResponse =
        SharedTeaserResponse(ok = true, teaser = SharedTeaserBody(domain = "example.com", verdict = "V", topFix = "F"))

    override suspend fun createShare(body: ShareCreateRequest): ShareCreateResponse =
        ShareCreateResponse(ok = true, url = "https://www.luminarasuite.com/share/abc")

    override suspend fun getWorkspace(): WorkspaceResponse = workspace

    override suspend fun putWorkspace(body: WorkspacePutRequest): WorkspacePutResponse {
        if (conflictsLeft > 0) {
            conflictsLeft -= 1
            workspace = workspace.copy(updatedAt = workspace.updatedAt + 1)
            throw HttpException(Response.error<Unit>(409, "{}".toResponseBody("application/json".toMediaType())))
        }
        lastWorkspacePut = body
        return WorkspacePutResponse(ok = true, updatedAt = body.baseVersion + 1)
    }

    override suspend fun getEnquiries(projectId: String): EnquiryDeskResponse =
        EnquiryDeskResponse(ok = true, enquiries = listOf(EnquiryRecord(id = "e1", contactName = "Sam")))

    override suspend fun createEnquiry(body: EnquiryCreateRequest): JsonObject = JsonObject(emptyMap())

    override suspend fun enquiryTurn(
        id: String,
        body: EnquiryTurnRequest,
    ): JsonObject {
        enquiryTurns += id to body
        return JsonObject(emptyMap())
    }

    override suspend fun enquiryTakeover(
        id: String,
        body: EnquiryTakeoverRequest,
    ): JsonObject = JsonObject(emptyMap())

    override suspend fun decideAppointment(
        id: String,
        body: AppointmentDecisionRequest,
    ): JsonObject = JsonObject(emptyMap())

    var signInResult: AuthTokenResponse? = null
    var signUpResult: AuthTokenResponse? = null

    override suspend fun signIn(body: AuthCredentialsRequest): AuthTokenResponse =
        signInResult ?: AuthTokenResponse(
            ok = true,
            idToken = "jwt-token-123",
            refreshToken = "refresh-123",
            localId = "uid123",
            email = body.email,
        )

    override suspend fun signUp(body: AuthCredentialsRequest): AuthTokenResponse =
        signUpResult ?: AuthTokenResponse(
            ok = true,
            idToken = "jwt-token-new",
            refreshToken = "refresh-new",
            localId = "uidNew",
            email = body.email,
        )

    var bootQuota: QuotaStatus =
        QuotaStatus(
            ok = true,
            authenticated = true,
            plan = "free",
            limit = 3,
            remaining = 2,
            entitlement = HostedEntitlement(tier = "free", name = "Free", status = "none"),
        )
    var groqCalls: Int = 0
    val groqRequests = mutableListOf<GroqChatRequest>()

    override suspend fun getAccountBoot(): BootResponse =
        BootResponse(
            ok = true,
            accountId = "fb:uid123",
            quota = bootQuota,
        )

    override suspend fun deleteAccount(body: AccountDeleteRequest): AccountDeleteResponse =
        AccountDeleteResponse(ok = body.confirm == "DELETE", rows = 8, firebaseDeleted = true)

    override suspend fun requestDataExport(): PrivacyExportResponse =
        PrivacyExportResponse(ok = true, jobId = "exp-1", status = "ready", message = "Export ready.")

    override suspend fun searchTavily(
        providerKey: String?,
        auditRun: String?,
        auditDomain: String?,
        body: TavilySearchRequest,
    ): TavilySearchResponse =
        if (searchFails) {
            throw IllegalStateException("search down")
        } else {
            TavilySearchResponse(
                answer = "Grounded summary",
                results =
                listOf(
                    TavilyResult(
                        title = "LLM Crawl Guide",
                        url = "https://www.luminarasuite.com/methodology",
                        content = "Publish /llms.txt with canonical URLs.",
                    ),
                ),
            )
        }

    var streamBody: String =
        """
            |data: {"choices":[{"delta":{"content":"VERDICT: Publish /llms.txt \u2014 now.\n"}}]}
            |
            |data: {"choices":[{"delta":{"content":"NEXT_ACTION: Add H1."}}]}
            |
            |data: [DONE]
            |
            |
        """.trimMargin()

    override fun streamGroq(
        providerKey: String?,
        acceptFallback: String,
        body: GroqChatRequest,
    ): Call<ResponseBody> {
        groqRequests += body
        return object : Call<ResponseBody> {
            override fun execute() = Response.success(streamBody.toResponseBody("text/event-stream".toMediaType()))

            override fun cancel() = Unit

            override fun isCanceled() = false

            override fun isExecuted() = true

            override fun clone() = error("Unexpected clone")

            override fun enqueue(callback: Callback<ResponseBody>) = error("Unexpected enqueue")

            override fun request() = error("Unexpected request")

            override fun timeout() = okio.Timeout.NONE
        }
    }

    override suspend fun beginAuditRun(body: AuditRunRequest): AuditRunResponse =
        AuditRunResponse(token = "run", domain = body.domain)

    var scrapedPage: FirecrawlPage? = null
    var searchFails = false
    val refundBodies = mutableListOf<JsonObject>()
    val providerRunTokens = mutableListOf<String?>()

    override suspend fun firecrawlMap(
        auditRun: String,
        auditDomain: String,
        body: FirecrawlMapRequest,
    ): FirecrawlMapResponse {
        providerRunTokens += auditRun
        return FirecrawlMapResponse()
    }

    override suspend fun firecrawlScrape(
        auditRun: String,
        auditDomain: String,
        body: FirecrawlScrapeRequest,
    ): FirecrawlScrapeResponse {
        providerRunTokens += auditRun
        return FirecrawlScrapeResponse(data = scrapedPage)
    }

    override suspend fun refundAuditRun(body: JsonObject): AuditRunResponse {
        refundBodies += body
        return AuditRunResponse()
    }

    override suspend fun listIdeas(): IdeaListResponse = IdeaListResponse(ok = true)

    override suspend fun createIdea(
        providerKey: String?,
        body: IdeaCreateRequest,
    ): IdeaCreateResponse = IdeaCreateResponse(ok = true, id = "is_1", card = IdeaCard(problem = body.idea))

    override suspend fun getIdea(id: String): IdeaDetailResponse = IdeaDetailResponse(ok = true, card = IdeaCard())

    override suspend fun getCrmBridgeStatus(): CrmBridgeStatus = CrmBridgeStatus(ok = true, enabled = false)

    override suspend fun promoteEnquiryToCrm(id: String): CrmPromoteResponse =
        CrmPromoteResponse(ok = true, crmLeadId = "lead_$id", status = "completed")

    override suspend fun decideCrmApproval(
        callId: Long,
        body: CrmApprovalDecisionRequest,
    ): JsonObject = kotlinx.serialization.json.buildJsonObject {}

    var browserMeshStatusResult: () -> BrowserMeshStatus = {
        BrowserMeshStatus(ok = true, configured = true, paired = false, online = false)
    }
    var browserPairStartResult: (BrowserMeshPairStartRequest) -> BrowserMeshPairStartResponse = {
        BrowserMeshPairStartResponse(
            ok = true,
            code = "654321",
            nodeId = "lbn_demo1",
            expiresAt = 9_999_999_999L,
            cliPairCommand = "py -3.12 -m forge mesh-pair --hub https://browser.luminarasuite.com --code 654321",
            cliConnectCommand = "py -3.12 -m forge mesh-connect",
        )
    }
    var browserRevokeResult: () -> BrowserMeshRevokeResponse = {
        BrowserMeshRevokeResponse(ok = true, revoked = true)
    }
    val browserRpcCalls = mutableListOf<BrowserMeshRpcRequest>()
    var browserRpcResult: (BrowserMeshRpcRequest) -> JsonObject = {
        kotlinx.serialization.json.buildJsonObject {
            put("ok", kotlinx.serialization.json.JsonPrimitive(true))
        }
    }
    var browserRenderedAuditResult: (BrowserRenderedAuditRequest) -> BrowserRenderedAuditResult = { req ->
        BrowserRenderedAuditResult(
            ok = true,
            measurementStatus = "measured",
            url = req.url,
            title = "Example Rendered",
            textExcerpt = "Rendered content for ${req.url} with enough words to count.",
            elementCount = 12,
            receiptId = "LUM-SIG-1",
            screenshotBase64 = "AQID",
        )
    }

    override suspend fun getBrowserMeshStatus(): BrowserMeshStatus = browserMeshStatusResult()

    override suspend fun startBrowserMeshPairing(body: BrowserMeshPairStartRequest): BrowserMeshPairStartResponse =
        browserPairStartResult(body)

    override suspend fun revokeBrowserMeshPairing(body: JsonObject): BrowserMeshRevokeResponse =
        browserRevokeResult()

    override suspend fun invokeBrowserMeshRpc(body: BrowserMeshRpcRequest): JsonObject {
        browserRpcCalls += body
        return browserRpcResult(body)
    }

    override suspend fun runBrowserRenderedAudit(body: BrowserRenderedAuditRequest): BrowserRenderedAuditResult =
        browserRenderedAuditResult(body)

    override suspend fun chatGroq(
        providerKey: String?,
        acceptFallback: String,
        auditRun: String?,
        auditDomain: String?,
        body: GroqChatRequest,
    ): GroqChatResponse {
        groqCalls += 1
        groqRequests += body
        return GroqChatResponse(
            choices =
            listOf(
                GroqChoice(
                    message =
                    GroqMessage(
                        role = "assistant",
                        content =
                        "VERDICT: Publish /llms.txt \u2014 and allow GPTBot.\n" +
                            "NEXT_ACTION: Add H1 and canonical links to /llms.txt.",
                    ),
                ),
            ),
        )
    }
}

class LuminaraRepositoryTest {
    @Test
    fun runInstantAudit_storesHistoryAndFindingsWithHonestNullHealthScore() =
        runTest {
            val dao = FakeLuminaraDao()
            val vault = InMemoryVaultStorage()
            val api = FakeLuminaraApi()
            val repo = DefaultLuminaraRepository(api = api, dao = dao, vault = vault, clockMs = { 1730000000000L })

            val result = repo.runInstantAudit("https://www.example.com")
            assertTrue(result.isSuccess)
            val report = result.getOrThrow()
            assertEquals("example.com", report.domain)
            assertNull(report.healthScore)

            val storedHistory = repo.auditHistoryFlow.first()
            assertEquals(1, storedHistory.size)
            assertNull(storedHistory.first().healthScore)

            val storedFindings = repo.findingsFlow.first()
            assertTrue(storedFindings.isNotEmpty())
        }

    @Test
    fun runInstantAudit_signedInStoresRealScoresAndMetersEveryProviderCall() =
        runTest {
            val dao = FakeLuminaraDao()
            val api =
                FakeLuminaraApi().apply {
                    scrapedPage =
                        FirecrawlPage(
                            markdown = List(300) { "word" }.joinToString(" "),
                            rawHtml =
                            """<script type="application/ld+json">{"@type":"Organization"}</script>""",
                        )
                }
            val repo = DefaultLuminaraRepository(api = api, dao = dao, vault = InMemoryVaultStorage())
            repo.signIn("operator@luminarasuite.com", "password123")

            val stages = mutableListOf<String>()
            val report = repo.runInstantAudit("example.com") { stages += it }.getOrThrow()

            val crew = requireNotNull(report.crew)
            assertEquals("measured", crew.measurementStatus)
            assertEquals(crew.healthScore, report.healthScore)
            assertTrue(api.refundBodies.isEmpty())
            assertTrue(api.providerRunTokens.all { it == "run" })
            assertTrue("Reading your pages" in stages)
            val stored = repo.auditHistoryFlow.first().first()
            assertEquals(crew.healthScore, stored.healthScore)
            assertEquals(crew.citationRatePercent, stored.citationRatePercent)
        }

    @Test
    fun runInstantAudit_refundsTheCheckWhenNothingWasMeasured() =
        runTest {
            val api = FakeLuminaraApi().apply { scrapedPage = null }
            val repo = DefaultLuminaraRepository(api = api, dao = FakeLuminaraDao(), vault = InMemoryVaultStorage())
            repo.signIn("operator@luminarasuite.com", "password123")
            api.searchFails = true

            val report = repo.runInstantAudit("example.com").getOrThrow()

            assertNull(report.healthScore)
            assertNull(report.crew?.citationRatePercent)
            assertEquals("not_measured", report.crew?.measurementStatus)
            assertEquals(1, api.refundBodies.size)
            assertNull(repo.auditHistoryFlow.first().first().citationRatePercent)
        }

    @Test
    fun askOracle_requiresAuthOrByokAndScrubsEmDashes() =
        runTest {
            val dao = FakeLuminaraDao()
            val vault = InMemoryVaultStorage()
            val api = FakeLuminaraApi()
            val repo = DefaultLuminaraRepository(api = api, dao = dao, vault = vault)

            val unauthedResult = repo.askOracle("How do I fix llms.txt?")
            assertTrue(unauthedResult.isFailure)

            repo.saveByokKeys(ByokKeyBag(groqKey = "gsk_test_key"))
            val savedButOff = repo.askOracle("How do I fix llms.txt?")
            assertTrue(savedButOff.isFailure)
            assertFalse(savedButOff.exceptionOrNull()?.message.orEmpty().contains("API key"))

            repo.setDeveloperByok(true)
            val groqOnlyResult = repo.askOracle("How do I fix llms.txt?")
            assertTrue(groqOnlyResult.isSuccess)
            assertEquals("not_measured", groqOnlyResult.getOrThrow().measurementStatus)

            repo.saveByokKeys(ByokKeyBag(groqKey = "gsk_test_key", tavilyKey = "tvly_test_key"))
            val byokResult = repo.askOracle("How do I fix llms.txt?")
            assertTrue(byokResult.isSuccess)
            val turn = byokResult.getOrThrow()
            assertFalse(turn.verdict.contains("\u2014"))
            assertEquals("Using your own key", turn.modelLabel)
            assertEquals("measured", turn.measurementStatus)
        }

    @Test
    fun askOracle_gatesHostedCallsOnTheWorkerAllowance() =
        runTest {
            val api = FakeLuminaraApi()
            val vault = InMemoryVaultStorage()
            val repo = DefaultLuminaraRepository(api = api, dao = FakeLuminaraDao(), vault = vault)

            repo.signIn("operator@luminarasuite.com", "password123")
            val hosted = repo.askOracle("How do I fix llms.txt?")
            assertTrue(hosted.isSuccess)
            assertEquals("Suite hosted", hosted.getOrThrow().modelLabel)
            assertEquals(1, api.groqCalls)

            api.bootQuota =
                api.bootQuota.copy(
                    remaining = 0,
                    used = 3,
                    askLimit = 10,
                    askRemaining = 4,
                    entitlement = HostedEntitlement(tier = "free", name = "Free", status = "none"),
                )
            val auditsSpent = repo.askOracle("How do I fix llms.txt?")
            assertTrue(auditsSpent.isSuccess)
            assertEquals(2, api.groqCalls)

            api.bootQuota = api.bootQuota.copy(askRemaining = 0, askUsed = 10)
            val blocked = repo.askOracle("How do I fix llms.txt?")
            assertTrue(blocked.isFailure)
            assertTrue(blocked.exceptionOrNull()?.message.orEmpty().contains("questions"))
            assertFalse(blocked.exceptionOrNull()?.message.orEmpty().contains("API key"))
            assertEquals(2, api.groqCalls)

            api.bootQuota =
                QuotaStatus(
                    ok = true,
                    authenticated = true,
                    plan = "growth",
                    limit = -1,
                    remaining = -1,
                    isUnlimited = true,
                    entitlement = HostedEntitlement(tier = "growth", name = "Growth", status = "active"),
                )
            val paid = repo.askOracle("How do I fix llms.txt?")
            assertTrue(paid.isSuccess)
            assertEquals(3, api.groqCalls)

            api.bootQuota =
                api.bootQuota.copy(
                    remaining = 0,
                    askLimit = 10,
                    askRemaining = 0,
                    isUnlimited = false,
                    limit = 3,
                    plan = "free",
                )
            repo.saveByokKeys(ByokKeyBag(groqKey = "gsk_test_key"))
            val ignoredKey = repo.askOracle("How do I fix llms.txt?")
            assertTrue(ignoredKey.isFailure)
            repo.setDeveloperByok(true)
            val byok = repo.askOracle("How do I fix llms.txt?")
            assertTrue(byok.isSuccess)
            assertEquals("Using your own key", byok.getOrThrow().modelLabel)
            assertEquals(4, api.groqCalls)
        }

    @Test
    fun syncAuditToCloud_replacesLocalFindingIdsWithServerIdsAndUpdatesStatus() =
        runTest {
            val dao = FakeLuminaraDao()
            val vault = InMemoryVaultStorage()
            val api = FakeLuminaraApi()
            val repo = DefaultLuminaraRepository(api = api, dao = dao, vault = vault)

            repo.signIn("operator@luminarasuite.com", "password123")
            repo.runInstantAudit("example.com")

            val findings = repo.findingsFlow.first()
            assertTrue(findings.all { it.id.startsWith("fnd_server_") })

            val targetId = findings.first().id
            repo.updateFindingStatus(targetId, "in_progress")
            assertEquals(targetId, api.lastPatchedFindingId)
            assertEquals("in_progress", api.lastPatchedFindingStatus)
        }

    @Test
    fun recheckSingleCheck_evaluatesLiveCrawlerFilesForLlmsTxtAndDelegatesSchemaCheck() =
        runTest {
            val dao = FakeLuminaraDao()
            val vault = InMemoryVaultStorage()
            val api = FakeLuminaraApi()
            api.snapshotToReturn =
                CrawlerFilesSnapshot(
                    llmsTxt = "# Brand\n> Summary\n- [Docs](https://example.com/docs)",
                    llmsHttpStatus = 200,
                    robotsTxt = "User-agent: *\nAllow: /",
                    robotsHttpStatus = 200,
                    aiTxt = "User-agent: *\nAllow: /",
                    aiHttpStatus = 200,
                )
            val repo = DefaultLuminaraRepository(api = api, dao = dao, vault = vault)

            val crawlerRecheck = repo.recheckSingleCheck("example.com", "llms_txt").getOrThrow()
            assertEquals(true, crawlerRecheck.passed)
            assertTrue(crawlerRecheck.measured)

            val schemaRecheck = repo.recheckSingleCheck("example.com", "schema").getOrThrow()
            assertEquals("schema", schemaRecheck.checkId)
            assertEquals(true, schemaRecheck.passed)
        }

    @Test
    fun refreshDashboard_queriesFindingsPerAuditDomain() =
        runTest {
            val dao = FakeLuminaraDao()
            val vault = InMemoryVaultStorage()
            val api = FakeLuminaraApi()
            api.remoteHistoryEntries =
                listOf(
                    AuditHistoryEntry(
                        id = "audit-1",
                        domain = "luminarasuite.com",
                        measuredAt = 1000L,
                        title = "AEO audit",
                        summary = "Summary",
                    ),
                )
            val repo = DefaultLuminaraRepository(api = api, dao = dao, vault = vault)
            repo.signIn("operator@luminarasuite.com", "password123")
            api.queriedFindingDomains.clear()

            repo.refreshDashboard()
            assertEquals(listOf("luminarasuite.com"), api.queriedFindingDomains)
        }

    @Test
    fun signInAndDeleteAccount_wipesLocalDatabaseAndVaultSession() =
        runTest {
            val dao = FakeLuminaraDao()
            val vault = InMemoryVaultStorage()
            val api = FakeLuminaraApi()
            val repo = DefaultLuminaraRepository(api = api, dao = dao, vault = vault)

            val signInRes = repo.signIn("operator@luminarasuite.com", "password123")
            assertTrue(signInRes.isSuccess)
            assertTrue(vault.getSnapshot().isSignedIn)

            repo.runInstantAudit("luminarasuite.com")
            assertEquals(1, repo.auditHistoryFlow.first().size)

            val badDelete = repo.deleteAccountPermanently("wrong")
            assertTrue(badDelete.isFailure)

            val goodDelete = repo.deleteAccountPermanently("DELETE")
            assertTrue(goodDelete.isSuccess)
            assertFalse(vault.getSnapshot().isSignedIn)
            assertTrue(repo.auditHistoryFlow.first().isEmpty())
            assertTrue(repo.findingsFlow.first().isEmpty())
        }

    @Test
    fun attachmentSkipsSearchAndStaysOutOfTheTranscript() =
        runTest {
            val repo = DefaultLuminaraRepository(
                api = FakeLuminaraApi(),
                dao = FakeLuminaraDao(),
                vault = InMemoryVaultStorage(VaultSnapshot(idToken = "t", email = "a@b.co")),
            )
            val events = repo.streamOracle("Check citations", emptyList(), "file contents").toList()
            val turn = (events.last() as OracleEvent.Complete).turn
            assertTrue(turn.sources.isEmpty())
            assertEquals("Check citations", turn.question)
        }

    @Test
    fun streamOracle_emitsPartialsThenStructuredTurn() =
        runTest {
            val repo =
                DefaultLuminaraRepository(
                    api = FakeLuminaraApi(),
                    dao = FakeLuminaraDao(),
                    vault = InMemoryVaultStorage(VaultSnapshot(idToken = "t", email = "a@b.co")),
                )

            val events = repo.streamOracle("Check citations", emptyList()).toList()

            assertTrue(events.any { it is OracleEvent.Partial })
            val turn = (events.last() as OracleEvent.Complete).turn
            assertEquals("Publish /llms.txt - now.", turn.verdict)
            assertEquals("Add H1.", turn.nextAction)
        }

    @Test
    fun streamOracle_keepsEveryTokenWithoutRedrawingAnUnchangedVerdict() =
        runTest {
            val api = FakeLuminaraApi()
            val extra = """
                |data: {"choices":[{"delta":{"content":"a"}}]}
                |
                |
            """.trimMargin().repeat(500)
            api.streamBody = api.streamBody.replace("data: [DONE]", extra + "data: [DONE]")
            val repo = DefaultLuminaraRepository(
                api = api,
                dao = FakeLuminaraDao(),
                vault = InMemoryVaultStorage(VaultSnapshot(idToken = "t", email = "a@b.co")),
            )
            val events = repo.streamOracle("Check citations", emptyList()).toList()
            assertEquals(1, events.filterIsInstance<OracleEvent.Partial>().size)
            assertEquals("Add H1." + "a".repeat(500), (events.last() as OracleEvent.Complete).turn.nextAction)
        }

    @Test
    fun streamOracle_rejectsBrokenReplies() =
        runTest {
            val api = FakeLuminaraApi()
            val repo = DefaultLuminaraRepository(
                api = api,
                dao = FakeLuminaraDao(),
                vault = InMemoryVaultStorage(VaultSnapshot(idToken = "t", email = "a@b.co")),
            )
            val partial = api.streamBody.substringBefore("data: [DONE]")
            val capped = partial + """
                |data: {"choices":[{"finish_reason":"length"}]}
                |data: [DONE]
            """.trimMargin()
            val corrupt = partial + "data: {bad}\ndata: [DONE]"
            for (body in listOf("", partial, corrupt, capped, "data: [DONE]", "{}")) {
                api.streamBody = body
                val result = runCatching { repo.streamOracle("Q", emptyList()).toList() }
                assertEquals(INCOMPLETE_ANSWER, result.exceptionOrNull()?.message)
            }
        }

    @Test
    fun streamOracle_acceptsPlainJsonFallback() =
        runTest {
            val api = FakeLuminaraApi()
            api.streamBody =
                """{"choices":[{"message":{"role":"assistant","content":"VERDICT: Yes\nNEXT_ACTION: Go"}}]}"""
            val repo =
                DefaultLuminaraRepository(
                    api = api,
                    dao = FakeLuminaraDao(),
                    vault = InMemoryVaultStorage(VaultSnapshot(idToken = "t", email = "a@b.co")),
                )

            val turn = (repo.streamOracle("Q", emptyList()).toList().last() as OracleEvent.Complete).turn

            assertEquals("Yes", turn.verdict)
        }

    @Test
    fun explainAudit_givesOneLocalTasteThenRequiresSignIn() =
        runTest {
            val vault = InMemoryVaultStorage()
            val api = FakeLuminaraApi()
            val repo = DefaultLuminaraRepository(api = api, dao = FakeLuminaraDao(), vault = vault)
            val report = repo.runInstantAudit("example.com").getOrThrow()
            assertTrue(report.crewNote.orEmpty().contains("plain-English"))

            val read = repo.explainAudit(report).getOrThrow()
            assertTrue(read.verdict.isNotBlank())
            assertTrue(read.nextAction.isNotBlank())
            assertEquals(0, api.groqCalls)
            assertTrue(vault.getSnapshot().guestTrialUsed)
            assertFalse(read.verdict.contains("\u2014"))

            val again = repo.explainAudit(report)
            assertTrue(again.isFailure)
            val message = again.exceptionOrNull()?.message.orEmpty()
            assertTrue(message.contains("Sign in"))
            assertFalse(message.contains("API key"))
            assertFalse(message.contains("Stripe"))
            assertFalse(message.contains("checkout"))
            assertEquals(0, api.groqCalls)

            val blockedAsk = repo.askOracle("How do I fix llms.txt?")
            assertTrue(blockedAsk.exceptionOrNull()?.message.orEmpty().contains("Sign in"))
            assertFalse(blockedAsk.exceptionOrNull()?.message.orEmpty().contains("API key"))

            repo.signOut()
            assertTrue(vault.getSnapshot().guestTrialUsed)

            repo.saveByokKeys(ByokKeyBag(groqKey = "gsk_test_key"))
            assertTrue(repo.explainAudit(report).isFailure)
            repo.setDeveloperByok(true)
            assertTrue(repo.explainAudit(report).isSuccess)
            assertEquals(1, api.groqCalls)
        }

    @Test
    fun signIn_storesTheFirebaseIdTokenAndSignsTheSdkOut() =
        runTest {
            var signedOut = false
            val firebase =
                object : FirebaseAccount {
                    override suspend fun adoptPassword(
                        email: String,
                        password: String,
                        issued: AuthTokenResponse,
                    ) = issued.copy(idToken = "sdk-id")

                    override suspend fun signInWithGoogle(googleIdToken: String) =
                        AuthTokenResponse(
                            ok = true,
                            idToken = "google-id",
                            refreshToken = FIREBASE_SDK_REFRESH,
                            localId = "g1",
                            email = "g@example.com",
                        )

                    override suspend fun forceRefresh(): RefreshOutcome = RefreshOutcome.Unavailable

                    override fun signOut() {
                        signedOut = true
                    }
                }
            val vault = InMemoryVaultStorage()
            val repo =
                DefaultLuminaraRepository(
                    api = FakeLuminaraApi(),
                    dao = FakeLuminaraDao(),
                    vault = vault,
                    firebase = firebase,
                )

            org.junit.Assert.assertTrue(repo.signIn("operator@luminarasuite.com", "password123").isSuccess)
            val snap = vault.getSnapshot()
            assertEquals("sdk-id", snap.idToken)
            assertEquals("refresh-123", snap.refreshToken)
            assertEquals("fb:uid123", snap.accountId)

            repo.signOut()
            assertTrue(signedOut)
            assertFalse(vault.getSnapshot().isSignedIn)

            org.junit.Assert.assertTrue(repo.signInWithGoogle("google-token").isSuccess)
            assertEquals("google-id", vault.getSnapshot().idToken)
            assertEquals(FIREBASE_SDK_REFRESH, vault.getSnapshot().refreshToken)
            assertEquals("g@example.com", vault.getSnapshot().email)
        }

    @Test
    fun switchingAccountsDuringBootDiscardsTheOldQuota() =
        runTest {
            val vault = InMemoryVaultStorage(VaultSnapshot(idToken = "a", email = "a@example.test", accountId = "fb:a"))
            val base = FakeLuminaraApi()
            val api = object : LuminaraApi by base {
                override suspend fun getAccountBoot(): BootResponse {
                    vault.saveSession("b", "refresh", "b@example.test", "fb:b")
                    return base.getAccountBoot()
                }
            }
            val repo = DefaultLuminaraRepository(api, FakeLuminaraDao(), vault)
            assertTrue(repo.refreshQuota().isFailure)
            assertNull(repo.quotaFlow.value)
        }

    @Test
    fun signOut_wipesLocalHistoryAndByokBeforeTheNextAccount() =
        runTest {
            val vault = InMemoryVaultStorage()
            val firebase =
                object : FirebaseAccount {
                    override suspend fun adoptPassword(
                        email: String,
                        password: String,
                        issued: AuthTokenResponse,
                    ) = issued

                    override suspend fun signInWithGoogle(googleIdToken: String) =
                        AuthTokenResponse(
                            ok = true,
                            idToken = "google-id",
                            refreshToken = FIREBASE_SDK_REFRESH,
                            localId = "other",
                            email = "b@example.com",
                        )

                    override suspend fun forceRefresh(): RefreshOutcome = RefreshOutcome.Unavailable

                    override fun signOut() = Unit
                }
            val repo =
                DefaultLuminaraRepository(
                    api = FakeLuminaraApi(),
                    dao = FakeLuminaraDao(),
                    vault = vault,
                    firebase = firebase,
                )

            org.junit.Assert.assertTrue(repo.runInstantAudit("example.com").isSuccess)
            repo.addStudioSource("Plan", "Account A private note", "note")
            assertTrue(repo.auditHistoryFlow.first().isNotEmpty())
            assertTrue(repo.studioSourcesFlow.first().isNotEmpty())

            repo.saveByokKeys(ByokKeyBag(groqKey = "gsk_account_a"))
            repo.setDeveloperByok(true)
            org.junit.Assert.assertTrue(repo.signIn("a@luminarasuite.com", "password123").isSuccess)
            assertEquals("gsk_account_a", vault.getSnapshot().byokKeys.groqKey)
            assertTrue(vault.getSnapshot().developerByok)
            assertTrue(repo.auditHistoryFlow.first().isEmpty())
            assertTrue(repo.studioSourcesFlow.first().isEmpty())

            repo.addStudioSource("Plan", "Still account A", "note")
            org.junit.Assert.assertTrue(repo.signInWithGoogle("google-token").isSuccess)
            assertEquals("fb:other", vault.getSnapshot().accountId)
            assertEquals("", vault.getSnapshot().byokKeys.groqKey)
            assertFalse(vault.getSnapshot().developerByok)
            assertTrue(repo.studioSourcesFlow.first().isEmpty())

            vault.markGuestTrialUsed()
            repo.signOut()
            assertEquals("", vault.getSnapshot().byokKeys.groqKey)
            assertFalse(vault.getSnapshot().developerByok)
            assertTrue(vault.getSnapshot().guestTrialUsed)
            assertTrue(repo.auditHistoryFlow.first().isEmpty())
            assertTrue(repo.studioSourcesFlow.first().isEmpty())

            org.junit.Assert.assertTrue(repo.signInWithGoogle("google-token").isSuccess)
            assertEquals("fb:other", vault.getSnapshot().accountId)
            assertEquals("", vault.getSnapshot().byokKeys.groqKey)
            assertTrue(repo.studioSourcesFlow.first().isEmpty())
        }

    private fun systemOf(request: GroqChatRequest): String {
        val first = request.messages.first()
        assertEquals("system", first.role)
        return first.content
    }

    private fun assertNamesOnlyLuminara(prompt: String) {
        for (brand in listOf("Groq", "OpenAI", "ChatGPT", "Gemini", "Claude", "Llama", "Anthropic", "Google")) {
            assertFalse("prompt names $brand", prompt.contains(brand, ignoreCase = true))
        }
        assertTrue(prompt.contains("Luminara Suite"))
    }

    @Test
    fun modelCalls_sendTheLuminaraCrewPromptForEachTeammate() =
        runTest {
            val api = FakeLuminaraApi()
            val repo =
                DefaultLuminaraRepository(
                    api = api,
                    dao = FakeLuminaraDao(),
                    vault = InMemoryVaultStorage(VaultSnapshot(idToken = "t", email = "a@b.co")),
                )
            val constitution = CrewPrompts.CONSTITUTION.trim()

            org.junit.Assert.assertTrue(repo.askOracle("How do I fix llms.txt?").isSuccess)
            val oracle = systemOf(api.groqRequests.last())
            assertTrue(oracle.startsWith(constitution))
            assertTrue(oracle.contains(CrewPrompts.ROLE_ORACLE.trim()))
            assertTrue(oracle.contains(CrewPrompts.SURFACE_MOBILE.trim()))
            assertTrue(oracle.contains("# This task\nAnswer the owner's question"))
            assertNamesOnlyLuminara(oracle)

            repo.streamOracle("Check citations", emptyList()).toList()
            assertEquals(oracle, systemOf(api.groqRequests.last()))

            val report = repo.runInstantAudit("example.com").getOrThrow()
            org.junit.Assert.assertTrue(repo.explainAudit(report).isSuccess)
            val auditor = systemOf(api.groqRequests.last())
            assertTrue(auditor.startsWith(constitution))
            assertTrue(auditor.contains(CrewPrompts.ROLE_AUDITOR.trim()))
            assertFalse(auditor.contains(CrewPrompts.ROLE_ORACLE.trim()))
            assertTrue(auditor.contains("Explain these AI crawler checks"))
            assertNamesOnlyLuminara(auditor)

            repo.addStudioSource("Plan", "We open at 9am.", "note")
            org.junit.Assert.assertTrue(repo.askStudio("When do we open?").isSuccess)
            val studioAsk = api.groqRequests.last()
            val studio = systemOf(studioAsk)
            assertTrue(studio.startsWith(constitution))
            assertTrue(studio.contains("# Format for this task"))
            assertTrue(studio.contains("cite them like [1]"))
            assertFalse(studio.contains(CrewPrompts.SURFACE_MOBILE.trim()))
            assertTrue(studioAsk.messages.last().content.contains("<sources>\n[1] Plan\nWe open at 9am."))
            assertNamesOnlyLuminara(studio)

            repo.generateAudioOverview()
            val briefing = systemOf(api.groqRequests.last())
            assertTrue(briefing.startsWith(constitution))
            assertTrue(briefing.contains("# Format for this task"))
            assertTrue(briefing.contains("two-host briefing"))
            assertNamesOnlyLuminara(briefing)

            assertEquals(5, api.groqRequests.size)
        }
}
