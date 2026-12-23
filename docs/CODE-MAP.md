# 代码地图

由 `scripts/gen-code-map.ts` 按 import 关系生成，不要手改。改完代码后跑 `pnpm code:map` 重新生成。

配置与安全边界见 [CONFIGURATION.md](CONFIGURATION.md) 与 [SAFETY.md](requirements/SAFETY.md)。校验命令是 `pnpm docs:check`。

## 宿主接线与共享层

|文件|公开导出|依赖（本仓库）|
|---|---|---|
|config/build-pr-artifacts.ts|compilePrArtifacts、compileRenderer、renderPrArtifactsWorkflow、checkPrArtifactsWorkflow、writePrArtifactsWorkflow|（无）|
|config/pr-artifacts.ts|（无）|（无）|
|config/tools.ts|（无）|（无）|
|config/tsdown.config.ts|default|（无）|
|src/authority.ts|isOfficialDocHost|src/domains.ts、src/officialDocs.ts|
|src/cache.ts|CacheWaitInterrupted、TtlLruCache、CacheEligibility、CacheSettings、ResultCache|src/deadline.ts|
|src/cacheKey.ts|resultFingerprint、isPublicSearchRequest、searchCacheKey、fetchCacheKey|src/host.ts|
|src/clean.ts|markUntrustedSearch、markUntrustedFetch、untrustedSearchProvider、untrustedFetchProvider、isGitHubHost、decodeHtmlEntities、htmlToText、cleanMarkdown|（无）|
|src/cloudPolicy.ts|CLOUD_FETCH_PROVIDERS、assertCloudFetchUrl、cloudPageProblem、CloudFetchGuard|src/clean.ts、src/errors.ts、src/host.ts、src/providerRunner.ts|
|src/credentials.ts|DetailedCredential、KeyResolver、createKeyResolver|src/settings.ts|
|src/domains.ts|normalizeHostname、isDomainOrSubdomain、hostMatchesDomain|（无）|
|src/errors.ts|ProviderError、InternalErrorMark、setWebErrorClass、webError、isSeamError、isAbortLike、hasErrorCode、markInternalError、internalErrorMark、WebErrorCode、isRecoverable、FailureClass、FAILURE_CLASSES、failureStatus、webErrorCodeForHttpStatus、safeServiceFailureReason、httpFailureMessage、serviceLabel、serviceRequestFailureMessage、classifyFailure、canFallbackFailure、errorMessage、toWebError、PROBE_PAUSED_LOCALLY_MESSAGE、ZHIHU_FREE_QUOTA_UNCONFIRMED_MESSAGE、TINYFISH_BALANCE_UNCONFIRMED_MESSAGE|（无）|
|src/freeBudget.ts|FreeAccessMode、FreeBudgetGuard、ZhihuKeyPreflightOptions、createZhihuKeyPreflight、KeenableKeyPreflightOptions、createKeenableKeyPreflight、TavilyKeyPreflightOptions、createTavilyKeyPreflight、PrepaidReading、PrepaidKeyPreflightOptions、createPrepaidKeyPreflight|src/deadline.ts、src/errors.ts、src/keenableFree.ts、src/keyring.ts、src/probe.ts、src/providerRunner.ts、src/quota.ts、src/quotaIdentity.ts、src/quotaStore.ts、src/settings.ts、src/tavilyConfirmation.ts、src/text.ts|
|src/health.ts|ManagementRoutesOptions、SearchHealthOptions、registerProviderManagementRoutes、registerSearchHealthRoute|src/probe.ts、src/routes.ts|
|src/host.ts|hostMatchesDomain、registrableDomain、resolveAllAddresses、privateNetworkAllowed、LookupEntry、PublicUrlOptions、BLOCKED_IPV4_RANGES、isPrivateAddress、assertPublicLiteralHost、requiresDirectFetch、assertPublicHttpUrl|src/domains.ts、src/errors.ts|
|src/http.ts|ProviderRequestError、isHTTPURL、MAX_RESPONSE_BODY_BYTES、readResponseText、joinURL、requestJSON、requestText|src/errors.ts、src/host.ts、src/pinnedFetch.ts|
|src/index.ts|name、inject、Config、createProviders、apply|src/cacheKey.ts、src/catalog.ts、src/clean.ts、src/cloudPolicy.ts、src/credentials.ts、src/errors.ts、src/freeBudget.ts、src/health.ts、src/keyring.ts、src/providerRunner.ts、src/providers/anysearch.ts、src/providers/crawl4ai.ts、src/providers/exa.ts、src/providers/firecrawl.ts、src/providers/http.ts、src/providers/keenable.ts、src/providers/router.ts、src/providers/tavily.ts、src/providers/tinyfish.ts、src/providers/zhihu.ts、src/quota.ts、src/quotaIdentity.ts、src/quotaStore.ts、src/settings.ts|
|src/keenableFree.ts|KEENABLE_MONTHLY_FREE_UNITS、KEENABLE_FREE_SAFETY_MARGIN_UNITS、KeenableUtcMonthWindow、KeenableFreeOperation、KeenableFreeEvaluation、keenableUtcMonthWindow、evaluateKeenableMonthlyFree、fetchKeenableMonthlyUsage、fetchKeenableBilling|src/http.ts、src/quotaIdentity.ts|
|src/keyring.ts|ENTER_KEY_SLOT、KeyPreflightSkipReason、KeyPreflightSkipObserver、KeyPreflightHandle、KeyFallbackContext、shouldRotateKey、resolveKeyCandidates、createMultiKeyProvider|src/deadline.ts、src/errors.ts|
|src/pinnedFetch.ts|fetchPinned|（无）|
|src/probe.ts|ProviderConfig、HealthSettings、ProviderHandle、HealthProviders、SearchHealthOptions、MAX_TEST_TIMEOUT_MS、requestError、isRecord、probeTimeoutMs、ProviderProbe、createProbe|src/errors.ts、src/providerRunner.ts|
|src/quota.ts|QUOTA_PROVIDER_IDS、QuotaProviderId、isQuotaProviderId、parseTavilyQuota、tavilyConfirmedFreeRemaining、parseZhihuQuota、parseFirecrawlQuota、parseTinyfishQuota、quotaReadingCacheKey、SLOT_QUOTA_PROVIDERS、quotaSlotRef、isValidQuotaSlot、fetchProviderQuota|src/credentials.ts、src/errors.ts、src/http.ts、src/probe.ts、src/quotaIdentity.ts、src/quotaStore.ts、src/settings.ts|
|src/quotaIdentity.ts|TAVILY_OFFICIAL_BASE_URL、KEENABLE_OFFICIAL_BASE_URL、TINYFISH_OFFICIAL_SEARCH_BASE_URL、TINYFISH_OFFICIAL_FETCH_BASE_URL、fingerprintCredential、quotaIdentityFor、quotaFamily|（无）|
|src/quotaStore.ts|ProviderUsageReading、QuotaBucketReading、QuotaReservation、beijingDayKey、utcMonthKey、slotQuotaCacheKey、blockSharedFreeQuota、sharedFreeQuotaBlocked、nextUsageObservation、recordProviderUsage、readProviderUsage、recordQuotaObservation、ZhihuQuotaWrite、recordZhihuQuotaObservations、readZhihuBucketByIdentity、readQuotaBucket、quotaCacheVersion、availableQuota、effectiveQuotaRemaining、reserveQuota、releaseQuotaReservation、commitQuotaReservation、quarantineQuotaReservation、quotaCooldownUntil、recordQuotaReading、readQuotaReading、clearProviderUsage|src/settings.ts|
|src/routingPolicy.ts|RouteMode、ACTIVE_SEARCH_PROVIDER_IDS、ACTIVE_CLOUD_FETCH_PROVIDER_IDS、ACTIVE_FETCH_PROVIDER_IDS、ConstraintCounts、normalizeRouteMode、searchProviderOrder、constrainSearchResult、isChallengeOrLoginResult、isChallengeOrLoginError、activeCloudFetchOrder、activeFetchOrder|src/clean.ts、src/domains.ts、src/intent.ts、src/query.ts|
|src/settings.ts|MAX_KEY_REFS、CredentialReferenceKind、credentialReferenceKind、SettingsSpec、SettingsKind、assertNever、readConfigValue、DEFAULT_SETTINGS、SETTINGS_SPEC、parseOrder、parseFailureClasses、parseEnum、positiveInteger、nonNegativeInteger、settingDefault、resolveSettings、providerSettings|src/catalog.ts、src/errors.ts、src/roles.ts|
|src/tavilyConfirmation.ts|TAVILY_CONFIRMATION_REF_PREFIX、TAVILY_CONFIRMATION_PATH、DetailedCredential、DetailedKeyResolver、tavilyConfirmationRef、parseTavilyConfirmationSlot、mintTavilyConfirmationToken、verifyTavilyConfirmationToken、findConfirmedTavilySlot、issueTavilyConfirmation|src/probe.ts、src/quota.ts、src/quotaIdentity.ts、src/settings.ts|
|src/text.ts|hasHan、detectLanguage|（无）|
|src/trust.ts|RouteRequest、RouteResponse、TrustCheck、sendJSON、trustCheck、untrusted|（无）|

## 检索管线

|文件|公开导出|依赖（本仓库）|
|---|---|---|
|src/catalog.ts|PROVIDER_CATALOG、PROVIDER_IDS、ProviderCatalogEntry、ProviderCapability、providerEntry、providersWithCapability、settingsKeyForProvider、paidSearchFallback、keylessSearchFallback、paidFetchFallback|（无）|
|src/deadline.ts|HOST_TOOL_DEADLINE_MS、Clock、internalDeadlineMs、fetchDeadlineMs、remainingMs、isInternalDeadline、attemptTimeoutMs|（无）|
|src/enrich.ts|SourceFetcher、EnrichSettings、enrichSources|src/authority.ts、src/clean.ts、src/deadline.ts、src/errors.ts、src/intent.ts、src/settings.ts、src/summarize.ts、src/technical.ts|
|src/intent.ts|SearchIntent、isAiQuery、classifyIntent、researchDepth、qualityPair、FastOrderSettings、fastOrder|src/roles.ts、src/technical.ts、src/text.ts|
|src/news.ts|newsDomainLanguage、NEWS_FRESHNESS_WINDOW_DAYS、NEWS_FRESHNESS_MIN_DATED、countFreshSources、filterNewsLanguage|src/domains.ts、src/text.ts|
|src/officialDocs.ts|OFFICIAL_DOC_DOMAINS、officialDomainsForQuery、isDeprecatedDocUrl、filterOfficialDocs|（无）|
|src/providerRunner.ts|AttemptContext、AttemptPermit、ProviderSkipDetails、ProviderSkipFailure、AttemptGuardDecision、AttemptGuard、RunnerSettings、providerCapabilityEnabled、ProviderHealth、ProviderSkipError、ProviderRunner|src/deadline.ts、src/errors.ts、src/settings.ts|
|src/providers/anysearch.ts|ANYSEARCH_PROVIDER_ID、mapAnySearchSource、anySearchErrorCode、AnySearchProvider|src/clean.ts、src/errors.ts、src/providers/anysearchClient.ts、src/providers/shared.ts、src/routing.ts、src/summarize.ts|
|src/providers/anysearchClient.ts|ANYSEARCH_DSH_CLIENT_ID、ANYSEARCH_HTTP_TIMEOUT_MS、AnySearchClientError、AnySearchClient|src/errors.ts、src/http.ts|
|src/providers/crawl4ai.ts|CRAWL4AI_PROVIDER_ID、crawl4aiSettings、crawl4aiRouterSettings、crawl4aiKeyResolver、mapCrawl4aiSearch、crawl4aiProvider|src/clean.ts、src/errors.ts、src/http.ts、src/providers/shared.ts、src/quotaIdentity.ts、src/quotaStore.ts|
|src/providers/exa.ts|EXA_PROVIDER_ID、ExaRouterSettings、ExaKeyResolver、mapExaMcpSearch、ExaProvider|src/clean.ts、src/errors.ts、src/host.ts、src/http.ts、src/providers/shared.ts、src/routing.ts|
|src/providers/firecrawl.ts|FIRECRAWL_PROVIDER_ID、FirecrawlRouterSettings、FirecrawlKeyResolver、toMonthDayYear、mapFirecrawlSearch、FirecrawlProvider|src/clean.ts、src/errors.ts、src/http.ts、src/providers/shared.ts、src/routing.ts|
|src/providers/http.ts|HTTP_PROVIDER_ID、HttpRouterSettings、HttpFetchProvider|src/clean.ts、src/deadline.ts、src/errors.ts、src/host.ts、src/http.ts、src/pinnedFetch.ts、src/providers/shared.ts|
|src/providers/keenable.ts|KEENABLE_PROVIDER_ID、KeenableRouterSettings、KeenableKeyResolver、mapKeenableSearch、KeenableProvider|src/clean.ts、src/errors.ts、src/http.ts、src/providers/shared.ts、src/quotaIdentity.ts、src/quotaStore.ts、src/routing.ts|
|src/providers/router.ts|AutoSearchProvider、AutoFetchProvider|src/cache.ts、src/cacheKey.ts、src/catalog.ts、src/clean.ts、src/credentials.ts、src/deadline.ts、src/enrich.ts、src/errors.ts、src/intent.ts、src/providerRunner.ts、src/quality.ts、src/quotaIdentity.ts、src/realtime.ts、src/routing.ts、src/routingPolicy.ts、src/searchResults.ts、src/settings.ts|
|src/providers/shared.ts|USER_AGENT、OperatorKind、ProviderOperationOptions、clampCount、jsonHeaders、textResult、requireKey、isProviderAvailable、queryWithoutOperators、dateBoundary、operatorNote、onlyDomainSources、seamSource、sourceHead、resultList、hasCredential、providerOperation|src/errors.ts、src/host.ts、src/http.ts、src/query.ts|
|src/providers/tavily.ts|TAVILY_PROVIDER_ID、TavilySearchAdvancedOptions、TavilyExtractOptions、TavilyExtractedPage、TavilyExtractFailure、TavilyExtractOutcome、mapTavilySearch、TavilyProvider|src/clean.ts、src/errors.ts、src/http.ts、src/providers/shared.ts、src/quotaIdentity.ts、src/routing.ts|
|src/providers/tinyfish.ts|TINYFISH_PROVIDER_ID、TinyFishRouterSettings、TinyFishKeyResolver、mapTinyFishSearch、mapTinyFishFetch、TinyFishProvider|src/clean.ts、src/errors.ts、src/http.ts、src/providers/shared.ts、src/routing.ts|
|src/providers/zhihu.ts|ZHIHU_PROVIDER_ID、ZHIHU_SITE_PROVIDER_ID、isZhihuHost、toEpochBoundary、mapZhihuSearch、ZhihuProvider、ZhihuSiteProvider|src/clean.ts、src/errors.ts、src/http.ts、src/providers/shared.ts、src/query.ts、src/routing.ts、src/text.ts|
|src/quality.ts|normalizeUrl、QualitySettings、isQualityExcludedProvider、QualityEngine|src/catalog.ts、src/deadline.ts、src/domains.ts、src/enrich.ts、src/errors.ts、src/intent.ts、src/news.ts、src/officialDocs.ts、src/providerRunner.ts、src/routing.ts、src/routingPolicy.ts、src/searchResults.ts|
|src/query.ts|QuerySyntax、parseQuerySyntax|（无）|
|src/realtime.ts|RealtimeSettings、parseWeatherQuery、parseFxQuery、realtimeSearch|src/deadline.ts、src/errors.ts、src/http.ts|
|src/roles.ts|SEARCH_ROLES、searchRole、DEFAULT_SEARCH_ORDERS|src/intent.ts|
|src/routes.ts|ManagementRoutesOptions、registerManagementRoutes、registerHealthRoute|src/credentials.ts、src/errors.ts、src/http.ts、src/probe.ts、src/quota.ts、src/quotaIdentity.ts、src/quotaStore.ts、src/settings.ts、src/tavilyConfirmation.ts、src/trust.ts|
|src/routing.ts|RoutingFacts、RoutingRequest、routingFacts、resolveRouting|src/intent.ts、src/query.ts、src/text.ts|
|src/searchResults.ts|normalizeSourceUrl、dedupeSources、mergeSearchResults|src/domains.ts|
|src/summarize.ts|queryTerms、summarizeContent、summarizeTechnicalContent|src/technical.ts|
|src/technical.ts|TECH_PATTERN、isTechnicalQuery、TECHNICAL_MARKERS、isTechnicalText、parseRepoSlug、looksLikeErrorText、wantsGithub|（无）|

## 站点工具

|文件|公开导出|依赖（本仓库）|
|---|---|---|
|src/tools/ch-ua.ts|secChUaFor|（无）|
|src/tools/wire.ts|WireRequest、WireOptions、WireSender、WireConfig、Wire、WreqModule、createWireSender|src/errors.ts|

## 插件详情页的设置区

|文件|公开导出|依赖（本仓库）|
|---|---|---|
|src/client/catalog.ts|SettingsRow、BackendRow、CardRow、CapabilityCredential、SETTINGS_UI、CAPABILITY_CREDENTIALS、BACKENDS、PROVIDER_IDS、CARDS、rowOf|src/settings.ts|
|src/client/draft.ts|KeyPlanWrite、PlannedWrite、DraftField、DraftShell、KeyEdit、KeyState、KeyPlan、CredentialStatus、Draft、KeyPlanResult、splitKeyInput、applyKeyPlan、VERIFY_REASON_KEYS、keyRefsFor、serverReason、safeCall、isOk、createDraft、referenceOf、slotCount、readCredentialStatus|src/client/catalog.ts、src/client/host.ts、src/settings.ts|
|src/client/host.ts|HostModules、HostRequire、RenderNode、HostProps、HostReact、HostPrimitive、HostPrimitives、ModuleLoader、HostAnswer、SettingsOperation、SettingsSnapshot、ConfigForm、LocaleText、PluginCtx|（无）|
|src/client/index.ts|（无）|src/client/catalog.ts、src/client/draft.ts、src/client/host.ts、src/client/locale.ts、src/client/page.ts、src/client/probe.ts、src/client/style.ts|
|src/client/locale.ts|fieldLabelKey、fieldHintKey、optionLabelKey、failureClassKey、groupTitleKey、en、zh|（无）|
|src/client/page.ts|createSettingsPage|src/client/catalog.ts、src/client/draft.ts、src/client/host.ts、src/client/locale.ts、src/client/probe.ts、src/settings.ts|
|src/client/probe.ts|hostPost、humanizeVerifyError、quotaSlotText、QuotaSlotStatusError、tavilyPaygoMarkerRef、TavilyConfirmation、fetchTavilyConfirmation|src/client/draft.ts、src/client/host.ts、src/errors.ts|
|src/client/style.ts|SETTINGS_STYLE|（无）|

## 门禁脚本

|文件|公开导出|依赖（本仓库）|
|---|---|---|
|scripts/acceptance-run.ts|（无）|scripts/verify-live/shared.ts|
|scripts/benchmark-relative.ts|（无）|scripts/helpers/performance-probes.ts|
|scripts/check-architecture.ts|ENV_ALLOWED_FILES、FETCH_ALLOWED_FILES、WREQ_ALLOWED_FILES、SOCKET_ALLOWED_FILES、DNS_ALLOWED_FILES、CORE_FILES、PAID_DEEPSEEK_MARKERS、ArchitectureLayer、layerOf、findViolations、findEnvironmentReads、findDirectFetchCalls、findOutboundImports、a7EnvironmentReadsStayAllowlisted、a10DirectFetchStaysAllowlisted、c65NoPaidMarkersInSource、c66NoPaidMarkersInScripts、c67NoMcpDependency、c69SigningSandboxStaysIsolated、importsModuleAtRuntime、c126WreqImportersStayRegistered、b10DependencyDirection、b10OutboundLayersAreSingle、scanRuntimeEdges、findCoreViolations、c310CoreWhitelistFilesExist、c311CoreHasNoShellDependency、c312CoreEdgesAreScanned、findCoreClockReads、c452CoreClockReadsStayInjected、c313RuntimeEdgeClassifier|scripts/gates-lib.ts、scripts/module-syntax.ts|
|scripts/check-boundary.ts|EXEMPT、EnvironmentError、normalizePath、isExempt、isForbiddenPath、parseNameStatus、pathHits、collectBoundary、scan|scripts/gates-lib.ts|
|scripts/check-build.ts|collectFiles、checkEntry、removedAdapterPaths、compareTrees、checkBrowserArtifact、artifactProblems、sizeBudgetProbeProblems|scripts/gates-lib.ts、scripts/helpers/client-fixture.ts|
|scripts/check-changelog.ts|（无）|scripts/gates-lib.ts、scripts/release-notes.ts|
|scripts/check-commits.ts|validateEvent、validateHookFile|scripts/gates-lib.ts、scripts/release-notes.ts|
|scripts/check-contracts.ts|（无）|scripts/gates-lib.ts|
|scripts/check-credential-leaks.ts|inspectSource、l1CredentialValuesStayOutOfErrorMessages、l5ScannerCorpusStaysDetectable、l4SigningSandboxHidesProcessEnv|scripts/gates-lib.ts、scripts/module-syntax.ts|
|scripts/check-dangerous-apis.ts|dangerousIn、dangerousProblems|scripts/gates-lib.ts、scripts/module-syntax.ts|
|scripts/check-deadline-scan.ts|deadlineProblems、timerProblems|scripts/gates-lib.ts、scripts/module-syntax.ts|
|scripts/check-doc-guards.ts|（无）|scripts/gates-lib.ts、scripts/gen-doc-tables.ts、scripts/helpers/fences.ts、src/client/locale.ts|
|scripts/check-e2e-fixtures.ts|（无）|e2e/lib/recorder.ts、e2e/record.ts、scripts/gates-lib.ts、scripts/verify-live/shared.ts|
|scripts/check-effect-cleanup.ts|effectProblems、fireAndForgetProblems|scripts/gates-lib.ts、scripts/module-syntax.ts|
|scripts/check-error-vocabulary.ts|EXPECTED_CLASS_BY_CODE、collect、a11WebErrorVocabulary、a12TerminalCodes、a15ClassifyFailureMatrix、a8BareErrorsDoNotEscape、findUnwrappedBareThrows、c13AnySearchWithholdsCredentialBodies、c27TerminalCodesStopTheChain、c32AnySearchRefusalIsProviderError、d13AllFailedCodeSplit、d14RedirectBlockedIsRecoverable|scripts/gates-lib.ts、scripts/helpers/fake-provider.ts、scripts/module-syntax.ts、src/errors.ts、src/providerRunner.ts、src/providers/anysearch.ts、src/providers/anysearchClient.ts、src/providers/firecrawl.ts、src/providers/shared.ts|
|scripts/check-gate-helpers.ts|sharedExportsOf、localDefinitions、gateSources、duplicateProblems|scripts/gates-lib.ts、scripts/helpers/run-gates.ts、scripts/module-syntax.ts|
|scripts/check-host-constraints.ts|（无）|scripts/gates-lib.ts、src/index.ts、src/providers/http.ts、src/settings.ts|
|scripts/check-invariants.ts|discoverGates、readTally|scripts/helpers/run-gates.ts|
|scripts/check-keyref-ring.ts|（无）|scripts/gates-lib.ts、scripts/helpers/fake-provider.ts、src/catalog.ts、src/credentials.ts、src/errors.ts、src/index.ts、src/keyring.ts、src/providerRunner.ts、src/settings.ts|
|scripts/check-no-comments.ts|scanText、scanYamlText|scripts/gates-lib.ts、scripts/module-syntax.ts|
|scripts/check-orphan-exports.ts|（无）|scripts/gates-lib.ts|
|scripts/check-package-version.ts|plannedPackageVersion、VersionRange、PackageVersionResult、packageVersionFromManifest、assertPackageVersionSource、verifyRepositoryPackageVersion|scripts/gates-lib.ts、scripts/publish-release.ts、scripts/release-notes.ts|
|scripts/check-provider-types.ts|providerTypeProblems、doubleCastProblems|scripts/gates-lib.ts、scripts/module-syntax.ts|
|scripts/check-release-preflight.ts|（无）|scripts/gates-lib.ts|
|scripts/check-settings-spec.ts|（无）|e2e/contracts/helpers/ui-cases.ts、scripts/gates-lib.ts、src/errors.ts、src/index.ts、src/quotaStore.ts、src/settings.ts|
|scripts/check-ui-dictionary.ts|dictionaryAudit|scripts/gates-lib.ts、src/client/catalog.ts、src/client/locale.ts、src/errors.ts、src/settings.ts|
|scripts/check-workflows.ts|indentOf|config/build-pr-artifacts.ts、scripts/gates-lib.ts、scripts/module-syntax.ts、scripts/publish-release.ts、scripts/release-notes.ts、scripts/verify-published.ts|
|scripts/gates-lib.ts|GateSource、CheckDetail、CheckBody、CheckEntry、CheckEntryInput、CheckNote、CheckFailure、CheckFailStream、RunChecksOptions、InvariantCheck、InvariantRegistry、RecordedFetchCall、FetchResponder、RecordingFetchOptions、RecordingFetchResult、PUBLIC_AGENT_SKILLS、isPublicAgentFile、lineStarts、yamlCommentLines、lineOf、gateFilesUnder、gateSourceFilesUnder、gateLoadSources、rootOf、JSON_BODY、Skipped、ok、same、equal、OFFLINE_FETCH_STUB、createInvariantRegistry、withRecordingFetch、runChecks、isRetiredAdapterPath、assertNoRetiredAdapterPaths|（无）|
|scripts/gen-code-map.ts|CodeMapRow、layerOf、buildMap、renderMap|scripts/module-syntax.ts|
|scripts/gen-doc-tables.ts|renderFacts|scripts/helpers/client-fixture.ts、src/catalog.ts、src/client/locale.ts、src/roles.ts、src/settings.ts|
|scripts/helpers/client-fixture.ts|ClientDefinition、SettingsSection、ClientFixtureOptions、FixtureProps、FixtureNode、FixtureText、FixtureElement、FakeReactHarness、SettingsHarness、SettingsPage、loadClientDefinition、textOf、findNode、findAll、fieldAnchors、anchorOf、rowOf、saveOf、addKeyOf、selectBackend、revealBackend、settingsSection、refusalOf、revealSetting、stageEdit、openSettingsPage|src/client/catalog.ts、src/client/host.ts、src/settings.ts|
|scripts/helpers/fake-provider.ts|FakeSearchProviderOptions、fakeSearchProvider|（无）|
|scripts/helpers/fences.ts|FencedBlock、fencedBlocks、fencedLines|（无）|
|scripts/helpers/merge-pr.ts|（无）|scripts/helpers/pr-evidence.ts|
|scripts/helpers/performance-probes.ts|PerformanceProbe、PerformanceComparison、ProbeFunctions、summarize、measure、compare|（无）|
|scripts/helpers/pr-evidence.ts|repository、revision、issueNumber、record、verifyIssue、mergeRisk、verifyChecks、verifyReview、verifyCodeReview、validateEvidence、changedPaths、checkPull|scripts/pr-artifacts/native-plan.ts|
|scripts/helpers/run-gates.ts|GateTally、GateResult、GateRunSummary、discoverGates、readTally、runGate、runGates|（无）|
|scripts/module-syntax.ts|SyntaxNode、ParsedModule、ExportEntry、SyntaxEdge、ModuleSyntax、FunctionDefinition、parseModule、exportEntries、memberTail、walk、moduleSyntax、functionDefinitions|scripts/gates-lib.ts|
|scripts/pr-artifacts/native-behavior.ts|behaviorPages|scripts/pr-artifacts/native-model.ts、scripts/pr-artifacts/native-shell.ts、scripts/pr-artifacts/native-volumes.ts|
|scripts/pr-artifacts/native-collect.ts|CheckSnapshot、needsUiSmoke、readChecks、readImages|scripts/pr-artifacts/native-model.ts|
|scripts/pr-artifacts/native-files.ts|treeFiles、coversChanges、completeSnapshot、completeSources|scripts/pr-artifacts/native-model.ts|
|scripts/pr-artifacts/native-model.ts|ChangedFile、Snapshot、MAX_DESKTOP_PIXELS、Images、Overlap、ReadApi、pageNames、PageName、ArtifactName|（无）|
|scripts/pr-artifacts/native-plan.ts|needsVisualDiff、artifactPlan、plannedNames|scripts/pr-artifacts/native-model.ts|
|scripts/pr-artifacts/native-review.ts|expectedArtifacts|scripts/pr-artifacts/native-files.ts、scripts/pr-artifacts/native-model.ts、scripts/pr-artifacts/native-volumes.ts、scripts/pr-artifacts/native.ts|
|scripts/pr-artifacts/native-shell.ts|escapeHtml、page、visualPage、visualFrameBytes|scripts/pr-artifacts/native-model.ts|
|scripts/pr-artifacts/native-summary.ts|reviewSections、reviewSummary|scripts/pr-artifacts/native-collect.ts、scripts/pr-artifacts/native-model.ts、scripts/pr-artifacts/native-plan.ts|
|scripts/pr-artifacts/native-tiles.ts|Tile、imageTiles|scripts/pr-artifacts/native-model.ts|
|scripts/pr-artifacts/native-tour.ts|findOverlaps、tourPage、tourVolumes、collisionPage、collisionPages|scripts/pr-artifacts/native-files.ts、scripts/pr-artifacts/native-model.ts、scripts/pr-artifacts/native-shell.ts、scripts/pr-artifacts/native-volumes.ts|
|scripts/pr-artifacts/native-volumes.ts|names、PageKey、Part、Volume、budget、minimumPageBytes、pageSizes、uploadBytes、encodedBytes、PageCapacityError、textPages、splitPages、filePages、localName、volumes|scripts/pr-artifacts/native-model.ts、scripts/pr-artifacts/native-shell.ts|
|scripts/pr-artifacts/native.ts|render|scripts/pr-artifacts/native-behavior.ts、scripts/pr-artifacts/native-collect.ts、scripts/pr-artifacts/native-files.ts、scripts/pr-artifacts/native-model.ts、scripts/pr-artifacts/native-plan.ts、scripts/pr-artifacts/native-shell.ts、scripts/pr-artifacts/native-summary.ts、scripts/pr-artifacts/native-tiles.ts、scripts/pr-artifacts/native-tour.ts、scripts/pr-artifacts/native-volumes.ts|
|scripts/pr-artifacts/preview.mjs|collectPreviewInput、writeNativePreviews、runPreview、main|scripts/pr-artifacts/native.ts|
|scripts/pr-artifacts/review.mjs|（无）|scripts/pr-artifacts/native-review.ts|
|scripts/publish-release.ts|tagTarget、ensureTag、releaseExists、upsertRelease、latestTag、planRelease|scripts/release-notes.ts|
|scripts/release-notes.ts|BUCKET_ORDER、TYPE_TO_BUCKET、VersionRange、parseStableTag、bucketOf、validateCommit、entryLines、analyzeRange、hasFeature、hasUserVisible、nextVersion、plannedPackageVersion|e2e/lib/redaction-rules.ts|
|scripts/verify-dshq.ts|（无）|（无）|
|scripts/verify-live.ts|（无）|scripts/verify-live/shared.ts|
|scripts/verify-live/features.ts|FEATURES、default|（无）|
|scripts/verify-live/shared.ts|ARTIFACT_ROOT、BUILD_TIMEOUT_MS、RUN_TIMEOUT_MS、INVARIANT_TALLY、REPLAY_TALLY、VERDICT_CODES、Verdict、RunResult、RunOptions、RunLoggedResult、ResolvedDsh、ResolvedPnpm、NpmHostLayout、ShadowCandidate、HostShadowReport、PreparedDshHost、PrepareDshHostResult、PluginCandidateResult、TAIL_LINES、TAIL_BYTES、EVIDENCE_BYTES、elapsed、delay、tailLines、redact、lastMatch、evidenceLine、claimOf、artifactDirOf、assertOwnedArtifactPath、resolveClaimSessionPath、removeQuietly、pruneArtifactRoot、finish、exists、resolveDsh、npmHostLayoutOf、packageNameOf、inspectHostShadowing、prepareDshHost、readPluginCandidate、resolvePnpm、runCapture、runLogged、envFor、portOpen、processStartedAt、stopProcess、readSession|e2e/lib/redaction-rules.ts|
|scripts/verify-published.ts|PublishedVerification、VerifyFetch、VerifyPublishedOptions、verifyPublished|（无）|
|scripts/verify.ts|（无）|scripts/verify-live/shared.ts|

## 行为验证

|文件|公开导出|依赖（本仓库）|
|---|---|---|
|e2e/contracts/check-acceptance-run.ts|（无）|scripts/gates-lib.ts、scripts/verify-live/shared.ts、src/catalog.ts、src/roles.ts、src/routingPolicy.ts|
|e2e/contracts/check-cache-keys.ts|（无）|scripts/gates-lib.ts、src/cache.ts、src/cacheKey.ts、src/providerRunner.ts、src/providers/router.ts、src/quality.ts、src/searchResults.ts、src/settings.ts|
|e2e/contracts/check-fetch-safety.ts|a9HttpHelpersOwnTheWirePolicy、b1EveryHopValidatesAndPins、b2ValidationDnsFailureIsRejected、b3RejectedRedirectsCancelTheirBodies、b5AddressGuardTable、b6EscapeHatchReleasesTheGuard、b7PinnedLookupAndTransport、c12ManagementRoutesTrustTheHost、c15DnsRebindingIsRejected、c16RedirectChain、c17ValidationLookupFailureRejects、c19HostProxyKeepsTheGuardWithoutThePin、c21PrivateRefusalStopsTheFetchChain、c22FetchEntryRejectsLiterals、c127RequestJSONPublicCheckIsOptIn、c128AnySearchResponseBudget、c31DirectStatusPolicy、d20TwoResponseCaps、d21SpaShellThresholds、c70SigningSandboxRefusesHostReach、retiredAdapterPathRegression、c589AnySearchInvalidEchoStopsFallback、c618CloudAccessGateStopsFallback|e2e/contracts/fetch-safety/cases.ts、e2e/contracts/fetch-safety/failure-attribution.ts、e2e/contracts/fetch-safety/harness.ts、e2e/contracts/fetch-safety/management.ts、e2e/contracts/fetch-safety/routing.ts、e2e/contracts/fetch-safety/runner.ts、e2e/contracts/helpers/apply-host.ts、scripts/gates-lib.ts、src/cloudPolicy.ts、src/errors.ts、src/http.ts、src/pinnedFetch.ts、src/providers/anysearch.ts、src/providers/http.ts、src/providers/router.ts|
|e2e/contracts/check-firecrawl.ts|（无）|e2e/contracts/helpers/apply-host.ts、e2e/contracts/provider-contract/lib.ts、e2e/lib/network-guard.ts、scripts/gates-lib.ts、scripts/helpers/client-fixture.ts、src/client/locale.ts、src/credentials.ts、src/errors.ts、src/index.ts|
|e2e/contracts/check-network-quota.ts|（无）|e2e/contracts/fetch-safety/harness.ts、e2e/contracts/helpers/apply-host.ts、e2e/lib/network-guard.ts、e2e/lib/offline-guard.ts、scripts/gates-lib.ts、src/catalog.ts、src/freeBudget.ts、src/http.ts、src/keenableFree.ts、src/quota.ts、src/quotaIdentity.ts、src/quotaStore.ts、src/settings.ts、src/tavilyConfirmation.ts、src/trust.ts|
|e2e/contracts/check-network-services.ts|（无）|e2e/lib/recorder.ts、scripts/gates-lib.ts、src/probe.ts、src/providers/anysearch.ts、src/providers/crawl4ai.ts、src/providers/exa.ts、src/providers/firecrawl.ts、src/providers/keenable.ts、src/providers/tavily.ts、src/providers/tinyfish.ts、src/providers/zhihu.ts|
|e2e/contracts/check-network-settings.ts|（无）|scripts/gates-lib.ts、scripts/helpers/client-fixture.ts、src/catalog.ts、src/client/host.ts、src/client/locale.ts、src/settings.ts|
|e2e/contracts/check-network-transport.ts|c601DefaultAndAutoKeepLegacyRouting、c602DirectPinsPostAndNeverFallsBackToHost、c603DirectBlocksPrivateTargetsDespiteLegacyEscape、c604HostValidatesThenUsesHostFetchWithoutFallback、c605InvalidNetworkModeFailsBeforeExchange、c606DirectPreservesTlsIdentityAndVerification、c607DirectPreservesTimeoutCancellationAndBodyLimit、c608DirectDoesNotFollowRedirectsOrReplayFailures、c609DirectPinsFakeIpWithoutHostFallback、c610DirectDnsTimeoutHonorsRequestBudget、c611DirectDnsResolutionHonorsExternalAbort、c612PreAbortedDirectSkipsDnsAndExchange、c613LateDirectDnsResolutionDoesNotSendRequest、c614DirectDnsFailurePreservesWebErrorType、c615AutoHostFailureDoesNotRetryThroughPinnedDirect、c616AutoPublicPinsValidatedAddressWithoutHostFallback、c617AutoPinnedFailureDoesNotRetryThroughHost|scripts/gates-lib.ts、src/http.ts|
|e2e/contracts/check-prepaid-preflight.ts|（无）|e2e/contracts/helpers/apply-host.ts、e2e/lib/network-guard.ts、e2e/lib/offline-guard.ts、scripts/gates-lib.ts、src/quotaStore.ts|
|e2e/contracts/check-properties.ts|（无）|scripts/gates-lib.ts、scripts/helpers/fences.ts、scripts/helpers/performance-probes.ts、src/clean.ts、src/errors.ts、src/host.ts、src/intent.ts、src/quality.ts、src/query.ts、src/routingPolicy.ts、src/searchResults.ts、src/settings.ts、src/text.ts|
|e2e/contracts/check-provider-adapters.ts|（无）|e2e/contracts/helpers/apply-host.ts、e2e/contracts/provider-contract/lib.ts、e2e/contracts/provider-contract/respond.ts、scripts/gates-lib.ts、scripts/helpers/client-fixture.ts、src/http.ts、src/providers/anysearchClient.ts、src/providers/tavily.ts、src/providers/zhihu.ts、src/settings.ts、src/trust.ts|
|e2e/contracts/check-provider-contract.ts|（无）|e2e/contracts/provider-contract/cases-a.ts、e2e/contracts/provider-contract/cases-c.ts、e2e/contracts/provider-contract/cases-d.ts、e2e/contracts/provider-contract/cases-tools.ts、scripts/gates-lib.ts|
|e2e/contracts/check-quality-pipeline.ts|（无）|scripts/gates-lib.ts、src/clean.ts、src/enrich.ts、src/news.ts、src/officialDocs.ts、src/quality.ts、src/query.ts、src/summarize.ts、src/technical.ts|
|e2e/contracts/check-quota-behavior.ts|（无）|e2e/contracts/fetch-safety/harness.ts、e2e/contracts/helpers/apply-host.ts、scripts/gates-lib.ts、src/credentials.ts、src/freeBudget.ts、src/index.ts、src/keyring.ts、src/providers/crawl4ai.ts、src/providers/shared.ts、src/providers/zhihu.ts、src/quota.ts、src/quotaIdentity.ts、src/quotaStore.ts、src/settings.ts、src/tavilyConfirmation.ts|
|e2e/contracts/check-replay-parallel.ts|（无）|scripts/gates-lib.ts|
|e2e/contracts/check-required-key.ts|（无）|e2e/contracts/helpers/apply-host.ts、e2e/contracts/provider-contract/lib.ts、scripts/gates-lib.ts、scripts/helpers/client-fixture.ts、src/catalog.ts、src/errors.ts、src/settings.ts|
|e2e/contracts/check-routing-tables.ts|（无）|e2e/contracts/helpers/apply-host.ts、e2e/contracts/helpers/provider-fixtures.ts、e2e/lib/offline-guard.ts、scripts/gates-lib.ts、src/catalog.ts、src/credentials.ts、src/deadline.ts、src/enrich.ts、src/errors.ts、src/index.ts、src/intent.ts、src/news.ts、src/providerRunner.ts、src/providers/anysearch.ts、src/providers/crawl4ai.ts、src/providers/exa.ts、src/providers/firecrawl.ts、src/providers/http.ts、src/providers/keenable.ts、src/providers/router.ts、src/providers/shared.ts、src/providers/tavily.ts、src/providers/tinyfish.ts、src/providers/zhihu.ts、src/quality.ts、src/query.ts、src/realtime.ts、src/roles.ts、src/routingPolicy.ts、src/settings.ts、src/technical.ts|
|e2e/contracts/check-scheduling.ts|（无）|e2e/contracts/helpers/provider-fixtures.ts、scripts/gates-lib.ts、src/cache.ts、src/cacheKey.ts、src/credentials.ts、src/errors.ts、src/keyring.ts、src/providerRunner.ts、src/providers/keenable.ts、src/providers/router.ts、src/quota.ts、src/quotaIdentity.ts、src/quotaStore.ts|
|e2e/contracts/check-tinyfish.ts|（无）|e2e/contracts/helpers/apply-host.ts、scripts/gates-lib.ts、src/cloudPolicy.ts、src/credentials.ts、src/errors.ts、src/freeBudget.ts、src/index.ts、src/providerRunner.ts、src/providers/router.ts、src/providers/tinyfish.ts、src/quota.ts、src/settings.ts|
|e2e/contracts/check-ui-contract.ts|（无）|e2e/contracts/helpers/apply-host.ts、e2e/contracts/helpers/ui-cases.ts、e2e/contracts/provider-contract/lib.ts、e2e/ui-settings-behavior.ts、scripts/gates-lib.ts、scripts/helpers/client-fixture.ts、src/catalog.ts、src/client/style.ts、src/credentials.ts、src/providers/anysearch.ts、src/providers/crawl4ai.ts、src/providers/exa.ts、src/providers/firecrawl.ts、src/providers/http.ts、src/providers/keenable.ts、src/providers/tavily.ts、src/providers/tinyfish.ts、src/providers/zhihu.ts、src/quota.ts、src/settings.ts、src/trust.ts|
|e2e/contracts/check-ui-evaluation-bridge.ts|（无）|e2e/ui-settings-behavior.ts、scripts/gates-lib.ts、scripts/helpers/client-fixture.ts、src/client/host.ts|
|e2e/contracts/check-verify.ts|（无）|scripts/gates-lib.ts|
|e2e/contracts/fetch-safety/cases.ts|c280ManagementTrustsSameOrigin、c281TrustAdmitsAndResetsOnUnload、c282LiteralPublicAddressPinsWithoutDns、c283PinnedResponseKeepsMultiValueHeaders、c284PinnedErrorRemovesAbortListener、c285JoinUrlRefusesNonHttpBase、c286DirectFetchRejectsNonHttpAndBinary、c290RequestJsonUsesPinnedTransportWhenGuarded、c287DirectFetchClassifiesCancellationAndTimeout、c288ResponseReadClassifiesThreeFailures、c289AnySearchClassifiesThreeFailures、c291ToolSeamsRethrowCancellation、c292ZhihuSupplementRethrowsCancellation、c293RouterDeadlineRewritesToFetchTimeout、c294OversizeResponseCancelsBeforeReading、c340ProbeRejectsBeforeAnyExchange|e2e/contracts/fetch-safety/harness.ts、src/host.ts、src/http.ts、src/pinnedFetch.ts、src/probe.ts、src/providers/anysearchClient.ts、src/providers/router.ts、src/providers/zhihu.ts、src/realtime.ts、src/tools/wire.ts、src/trust.ts|
|e2e/contracts/fetch-safety/failure-attribution.ts|c620CloudFetchAttributionAndZeroCallErrors|e2e/contracts/fetch-safety/harness.ts、e2e/contracts/helpers/apply-host.ts、scripts/gates-lib.ts、src/providerRunner.ts|
|e2e/contracts/fetch-safety/harness.ts|HttpFetchMock、CaughtError、LoopbackServer、ManagementRouteState、ManagementRoutesResult、FakeProvider、FakeProviderOptions、ManagementHarnessOptions、CapturedRequest、caughtError、REAL_FETCH、loopbackFetch、startLoopback、managementRoutes、steppedClock、startManagementServer、withFetch、withLoopback、withManagementServer、withEnv、fakeProvider、htmlResponse、redirectResponse、byteStream、PUBLIC_LOOKUP、httpSettings、providerWith、textResponse、incoming、fakeRequest、routerSettings、trackedStream、erroringStream、abortLike、trustContextFor|src/credentials.ts、src/errors.ts、src/health.ts、src/probe.ts、src/providers/http.ts、src/providers/router.ts|
|e2e/contracts/fetch-safety/management.ts|c344DirectFetchFallbackAndCancellation、c345ManagementFailurePayloads、c510RouterTitleAndSiteFetchRethrowsPlainErrors、c512ManagementRoutesDisposeThroughInject、c544ManagementRoutesRateLimitPerRoute、c545QuotaReadingsStayCachedInsideTheWindow|e2e/contracts/fetch-safety/harness.ts、src/errors.ts、src/providerRunner.ts、src/providers/router.ts、src/quotaIdentity.ts、src/quotaStore.ts|
|e2e/contracts/fetch-safety/routing.ts|c341ProbeFetchCapability、c346ProbeTimeoutClassification、c342AutoSearchOrderAndRealtimeShortcuts|e2e/contracts/fetch-safety/harness.ts、src/errors.ts、src/probe.ts、src/providerRunner.ts、src/providers/router.ts|
|e2e/contracts/fetch-safety/runner.ts|c343RunnerSkipsWeakResultsAndReasons、c619FetchTargetRejectionsDoNotTripBreaker|e2e/contracts/fetch-safety/harness.ts、e2e/contracts/helpers/apply-host.ts、scripts/gates-lib.ts、src/errors.ts、src/providerRunner.ts|
|e2e/contracts/helpers/apply-host.ts|RegisteredProvider、HostRoute、PluginCredentialFixture、MountPluginOptions、mountPlugin|src/index.ts、src/trust.ts|
|e2e/contracts/helpers/artifact-markup.mjs|embeddedTagBlocks|（无）|
|e2e/contracts/helpers/legacy-pr-artifacts.mjs|render|（无）|
|e2e/contracts/helpers/provider-fixtures.ts|StubProvider、StubExtra、stubProvider|（无）|
|e2e/contracts/helpers/ui-cases.ts|checkSettingsProjection、partialKeySave、probeSignals、keySlotCap、englishVerifyReason、editDuringAcceptedSave、editDuringCleanSave、editDuringRefusedSave、editDuringLostSave、editDuringBlockedSave、editSameKeyDuringAcceptedSave、fenceAfterEmptySaveFollowsHostRevision、c632CredentialSaveInFlight、c633CredentialSaveRefusalRecovery|scripts/helpers/client-fixture.ts、src/client/catalog.ts、src/settings.ts|
|e2e/contracts/provider-contract/cases-a.ts|a2IdentityTriplet、a3AvailabilitySendsNoRequest、a4ReturnShapes、a5SettingsReadLive、a6ExtraEntryPoints、b8ToolRegistryAndCredentialLogs、b9ProviderBoundaries|e2e/contracts/helpers/apply-host.ts、e2e/contracts/provider-contract/fixtures.ts、e2e/contracts/provider-contract/lib.ts、e2e/contracts/provider-contract/respond.ts、src/catalog.ts、src/index.ts、src/providers/tavily.ts|
|e2e/contracts/provider-contract/cases-c.ts|c1KeylessHeaderTable、c2KeenableFetchEnvelope、c4ExaFetchContentType、c29AbortedSignalStaysOffTheWire、c5ExaSearchHighlightsOnly、c38NoToolRegistration、c40NoProviderToolNames、c505AnySearchTimeoutCredentialAndEmptyFetch、c506KeenableFetchTruncationMarkers、c507Crawl4aiBalanceHeaderRecording、c508ExaFetchRejectsNonHttpUrl、c509ResultListRequiresAnArray、c537ApplyAssemblyWiresHostContext、c546UntrustedMarkerOnSearchAndFetch、c570TavilyRegisteredFreeAssembly、c571TavilyPaygoConfirmationGate|e2e/contracts/helpers/apply-host.ts、e2e/contracts/provider-contract/fixtures.ts、e2e/contracts/provider-contract/lib.ts、e2e/contracts/provider-contract/respond.ts、src/catalog.ts、src/clean.ts、src/credentials.ts、src/errors.ts、src/index.ts、src/providers/anysearch.ts、src/providers/anysearchClient.ts、src/providers/crawl4ai.ts、src/providers/exa.ts、src/providers/shared.ts、src/quotaIdentity.ts、src/quotaStore.ts、src/tavilyConfirmation.ts|
|e2e/contracts/provider-contract/cases-d.ts|d22UserAgentSingleSource、c489GeneratedBrandListStaysPinned、d30ObserveBeforeMap|e2e/contracts/provider-contract/fixtures.ts、e2e/contracts/provider-contract/lib.ts、e2e/contracts/provider-contract/respond.ts、src/catalog.ts、src/providers/anysearchClient.ts、src/providers/shared.ts、src/tools/ch-ua.ts|
|e2e/contracts/provider-contract/cases-tools.ts|c93KeenableSearchQuirks、f1TavilyDateBoundsAndZhihuSort、c460WireTransportInjectionPositiveProbe、c461WireTierSlotting、c462WireRequestAssembly、c463WireLoaderFailureDegrades、c464WireInjectedSenderSkipsLoader、c539WireTransportFailureRetriesNextSend、c540WireTransportBuiltOncePerSlotOnSuccess|e2e/contracts/provider-contract/lib.ts、src/tools/wire.ts|
|e2e/contracts/provider-contract/fixtures.ts|ROOT、SEARCH_QUERY、FETCH_URL、FAKE_API_KEY、ANYSEARCH_CLIENT_ID、EXTRA_ENTRY_POINTS、ProviderResponder、TransportResponder、ProviderFixtureCase、TAVILY_SEARCH、CASES|e2e/contracts/provider-contract/respond.ts、src/providers/anysearchClient.ts|
|e2e/contracts/provider-contract/lib.ts|ProviderSettings、ProviderMethod、ProviderContract、TransportCall、Transport、RunCaseOptions、createTransport、apiKeyResolver、noKeyResolver、providerFor、defaultResolverFor、requestFor、runCase、withTransport、rejected、clone、originOf、includeDomainsOf、applyPatch、settingsHarness、defaultSettings、SECTION_BY_ID、collectSources、assertSearchShape、assertFetchShape、assertCatalogFixtureCoverage|e2e/contracts/provider-contract/fixtures.ts、e2e/lib/recorder.ts、src/catalog.ts、src/credentials.ts、src/http.ts、src/index.ts、src/providers/anysearch.ts、src/providers/crawl4ai.ts、src/providers/exa.ts、src/providers/firecrawl.ts、src/providers/http.ts、src/providers/keenable.ts、src/providers/tavily.ts、src/providers/tinyfish.ts、src/providers/zhihu.ts、src/settings.ts|
|e2e/contracts/provider-contract/respond.ts|json、html|（无）|
|e2e/lib/cases.ts|CaseMode、CaseContext、CaseEntry、casesFor、default|e2e/lib/harness.ts、src/catalog.ts、src/cloudPolicy.ts、src/errors.ts、src/freeBudget.ts、src/probe.ts、src/providerRunner.ts、src/providers/http.ts、src/providers/router.ts、src/quota.ts、src/quotaIdentity.ts、src/quotaStore.ts、src/settings.ts|
|e2e/lib/harness.ts|readEnvFile、keyResolver、createHarness、Harness、PRIVATE_URLS、isHTTPURL、isPrivateHost、assertShape、assertNoPrivateHosts|src/credentials.ts、src/index.ts、src/providers/router.ts、src/settings.ts|
|e2e/lib/network-guard.ts|REPLAY_DNS_ADDRESS、ChannelProtocol、ChannelMethod、ChannelFunction、ChannelModule、RequestDescription、ChannelAttempt、ChannelHandler、DnsGuardResolver、describeRequest、installChannelGuards、installDnsGuard|（无）|
|e2e/lib/offline-guard.ts|（无）|e2e/lib/network-guard.ts|
|e2e/lib/recorder.ts|installDnsGuard、RecordedRequest、RecordedResponse、RecordedExchange、ReplayRequest、ReplayMiss、FakeResponse、FakeServeRequest、FakeServe、fixturePath、loadFixture、saveFixture、canonicalUrl、requestKey、ReplayMissError、installFakeChannels、installReplay、verifyReplayGuard、installRecorder|e2e/lib/network-guard.ts、e2e/lib/redaction-rules.ts|
|e2e/lib/redaction-rules.ts|SECRET_PARAM_SOURCE、isSecretParam|（无）|
|e2e/lib/run.ts|CaseEnvSpec、ReplayCaseResult、parseArgs、select、resolveCaseEnv、invokeCase、runReplayCase、formatLine|e2e/lib/cases.ts、e2e/lib/harness.ts、e2e/lib/recorder.ts|
|e2e/live.ts|（无）|e2e/lib/harness.ts、e2e/lib/run.ts、src/errors.ts|
|e2e/oracles/anysearch-private-matrix.test.ts|（无）|e2e/contracts/helpers/apply-host.ts|
|e2e/oracles/host-isolation.test.ts|（无）|scripts/verify-live/shared.ts|
|e2e/oracles/pr-evidence.test.ts|（无）|scripts/helpers/pr-evidence.ts|
|e2e/oracles/provider-references.test.ts|（无）|src/catalog.ts、src/roles.ts|
|e2e/pr-artifacts/checks-ui-smoke.test.mjs|（无）|config/build-pr-artifacts.ts|
|e2e/pr-artifacts/long-patch.test.mjs|（无）|e2e/contracts/helpers/legacy-pr-artifacts.mjs|
|e2e/pr-artifacts/native-behavior.test.mjs|（无）|scripts/pr-artifacts/native-behavior.ts|
|e2e/pr-artifacts/native-collect.test.mjs|（无）|scripts/pr-artifacts/native-collect.ts|
|e2e/pr-artifacts/native-files.test.mjs|（无）|scripts/pr-artifacts/native-files.ts、scripts/pr-artifacts/native-tour.ts|
|e2e/pr-artifacts/native-interaction.test.mjs|（无）|e2e/contracts/helpers/artifact-markup.mjs、e2e/contracts/helpers/legacy-pr-artifacts.mjs|
|e2e/pr-artifacts/native-plan.test.mjs|（无）|scripts/pr-artifacts/native-plan.ts|
|e2e/pr-artifacts/native-review.test.mjs|（无）|config/build-pr-artifacts.ts|
|e2e/pr-artifacts/native-shell.test.mjs|（无）|e2e/contracts/helpers/artifact-markup.mjs、scripts/pr-artifacts/native-shell.ts|
|e2e/pr-artifacts/native-summary.test.mjs|（无）|scripts/pr-artifacts/native-plan.ts、scripts/pr-artifacts/native-summary.ts|
|e2e/pr-artifacts/native-tiles.test.mjs|（无）|scripts/pr-artifacts/native-tiles.ts|
|e2e/pr-artifacts/native-tour.test.mjs|（无）|scripts/pr-artifacts/native-tour.ts|
|e2e/pr-artifacts/native-volumes.test.mjs|（无）|scripts/pr-artifacts/native-volumes.ts|
|e2e/pr-artifacts/preview.test.mjs|（无）|e2e/contracts/helpers/legacy-pr-artifacts.mjs、scripts/pr-artifacts/preview.mjs|
|e2e/pr-artifacts/render.test.mjs|（无）|e2e/contracts/helpers/legacy-pr-artifacts.mjs|
|e2e/pr-artifacts/review.test.mjs|（无）|e2e/contracts/helpers/legacy-pr-artifacts.mjs|
|e2e/pr-artifacts/workflow.test.mjs|（无）|config/build-pr-artifacts.ts|
|e2e/record.ts|recordEnv、recordArgs、recordStartup、main|e2e/lib/harness.ts、e2e/lib/recorder.ts、e2e/lib/run.ts、src/errors.ts|
|e2e/replay.ts|（无）|e2e/lib/cases.ts、e2e/lib/offline-guard.ts、e2e/lib/recorder.ts、e2e/lib/run.ts|
|e2e/ui-footer.mjs|checkSettingsFooterOcclusion|（无）|
|e2e/ui-menu.mjs|checkSettingsMenuOverflow|（无）|
|e2e/ui-motion.mjs|checkSettingsMotionAndVisibility|（无）|
|e2e/ui-settings-behavior.ts|BehaviorPage、UiBehaviorCheckResult、HoverVisualSample、HoverTransitionResult、EvaluationBridgeTarget、EvaluationContextFactory、TSX_EVALUATION_BRIDGE_SOURCE、installTsxEvaluationBridge、createSettingsContext、measureHoverTransition、LongErrorGeometry、auditLongErrorGeometry、checkSaveConflictInActionArea、checkConflictUndoClearsFailure、checkLongErrorContainment、checkNumericFieldHelp、checkNonValueHelpTypography、checkFetchModeMenuAccess、checkVisibleControlsAndSaveBar、checkHiddenFieldConsistency|（无）|
|e2e/ui-settings.ts|（无）|e2e/ui-settings-behavior.ts、scripts/verify-live/shared.ts|
