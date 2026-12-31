import ael
import ael.impl
import ael.ref

ael.Component("host_entry") {
    title = "Host entry"
    statement = "Builds the provider registry and registers search and fetch with the host."
    preserves = [ref.invariant("gate_survives_provider_outage"), ref.invariant("native_site_routing")]
    uses = [ref.component("core_runtime"), ref.component("providers"), ref.component("sentry_telemetry")]
}

impl.Bind(ref.component("host_entry")) {
    owns = [impl.glob("src/index.ts"), impl.glob("src/entryConfig.ts")]
    code = [
        impl.symbol("Config", file = "src/entryConfig.ts", purpose = "Validates user configuration at the public plugin entry boundary.")
    ]
}

ael.Component("core_runtime") {
    title = "Core runtime"
    statement = "Provides settings, quota, key rotation, caching, and the shared search and fetch pipeline."
    preserves = [
        ref.invariant("attempt_budget")
        ref.invariant("credential_cooldown")
        ref.invariant("quota_observation_order")
        ref.invariant("unofficial_endpoints_never_receive_keys")
        ref.invariant("cloud_fetch_private_isolation")
        ref.invariant("turn_isolation")
        ref.invariant("native_search_rank")
        ref.invariant("native_site_routing")
        ref.invariant("shared_retry_deadline")
    ]
}

impl.Bind(ref.component("core_runtime")) {
    owns = [impl.glob("src/[!ie]*.ts"), impl.glob("src/intent.ts"), impl.glob("src/errors.ts"), impl.glob("src/enrich.ts")]
    code = [
        impl.symbol("newerDeadline", file = "src/cooldownPolicy.ts", purpose = "Preserves the longest valid deadline for this credential.")
        impl.symbol("activeDeadline", file = "src/cooldownPolicy.ts", purpose = "Reopens the credential at expiry.")
        impl.symbol("createSharedCooldownStore", file = "src/sharedCooldown.ts", purpose = "Reads and publishes independent credential markers.")
        impl.symbol("DEFAULT_SETTINGS", file = "src/settings.ts", purpose = "Declares fetch and search defaults for each service.")
        impl.symbol("createAccountGuard", file = "src/freeBudget.ts", purpose = "Skips account guard calls for non-official endpoints.")
        impl.symbol("canAttempt", file = "src/attemptPolicy.ts", purpose = "Checks the remaining request budget before dispatch.")
        impl.symbol("attemptsAfterSkip", file = "src/attemptPolicy.ts", purpose = "Counts dispatched attempts on a skip.")
        impl.symbol("fastSearchLimit", file = "src/attemptPolicy.ts", purpose = "Bounds fast search retries.")
        impl.symbol("cloudFetchLimit", file = "src/attemptPolicy.ts", purpose = "Bounds cloud requests for each routing mode.")
        impl.symbol("cloudLimitAfterRejection", file = "src/attemptPolicy.ts", purpose = "Adjusts the budget after an authentication failure.")
        impl.symbol("stopAfterCloudSkip", file = "src/attemptPolicy.ts", purpose = "Stops dispatch after a preflight rejection.")
        impl.symbol("preferFastSource", file = "src/attemptPolicy.ts", purpose = "Restricts fast preference to eligible sources.")
        impl.symbol("shouldRotateFailure", file = "src/keyRotation.ts", purpose = "Selects credential failures that trigger rotation.")
        impl.symbol("restDurationMs", file = "src/keyRotation.ts", purpose = "Caps the retry delay for a resting key.")
        impl.symbol("isKeyAvailable", file = "src/keyRotation.ts", purpose = "Reopens the key at its expiry time.")
        impl.symbol("canClearRestOnSuccess", file = "src/keyRotation.ts", purpose = "Preserves a newer cooldown when an older request succeeds.")
        impl.symbol("acceptQuotaObservation", file = "src/quotaPolicy.ts", purpose = "Rejects stale readings for each credential.")
        impl.symbol("quotaRemaining", file = "src/quotaPolicy.ts", purpose = "Clamps negative quota readings to zero.")
        impl.symbol("sharedRemaining", file = "src/quotaPolicy.ts", purpose = "Tracks the lowest accepted balance in the pool.")
    ]
}

ael.Component("cloud_fetch_guard") {
    parent = ref.component("core_runtime")
    title = "Cloud fetch guard"
    statement = "Rejects private cloud fetch targets and results before dispatch to enabled cloud providers."
    preserves = [ref.invariant("cloud_fetch_private_isolation")]
}

impl.Bind(ref.component("cloud_fetch_guard")) {
    code = [
        impl.symbol("CloudFetchGuard", file = "src/cloudPolicy.ts", purpose = "Defines the cloud fetch policy guard.")
        impl.symbol("CloudFetchGuard::begin", file = "src/cloudPolicy.ts", purpose = "Checks service and fetch capability before target URL policy.")
        impl.symbol("assertCloudFetchUrl", file = "src/cloudPolicy.ts", purpose = "Rejects private and unsafe cloud fetch URLs.")
    ]
}

ael.Component("providers") {
    title = "Provider adapters"
    statement = "Implements search and fetch provider adapters that never send credentials to non-official endpoints."
    preserves = [ref.invariant("unofficial_endpoints_never_receive_keys"), ref.invariant("native_site_routing")]
    uses = [ref.component("core_runtime")]
}

impl.Bind(ref.component("providers")) {
    owns = [impl.glob("src/providers/**")]
    code = [
        impl.symbol("FirecrawlProvider", file = "src/providers/firecrawl.ts", purpose = "Attaches Firecrawl API key only on the official base URL.")
    ]
}

ael.Component("settings_page") {
    title = "Settings page"
    statement = "Renders the plugin settings page and persists user drafts across browser reloads."
    preserves = [ref.invariant("settings_persist_after_reload")]
    uses = [ref.component("core_runtime")]
}

impl.Bind(ref.component("settings_page")) {
    owns = [impl.glob("src/client/**")]
}

ael.Component("sentry_telemetry") {
    title = "Opt-in Sentry error telemetry"
    statement = "Sends only scrubbed unexpected internal exceptions to the configured official Sentry ingest endpoint when explicitly enabled, without altering error outcomes or hooking host globals."
    preserves = [ref.invariant("sentry_telemetry_is_opt_in_and_scrubbed")]
    uses = [ref.component("core_runtime")]
}

impl.Bind(ref.component("sentry_telemetry")) {
    owns = [impl.glob("src/sentry.ts")]
    code = [
        impl.symbol("createSentryReporter", file = "src/sentry.ts", purpose = "Queues and dispatches scrubbed internal exceptions with deduplication and bounded timeouts.")
        impl.symbol("isReportableError", file = "src/sentry.ts", purpose = "Filters expected business and control-flow failures out of error reporting.")
    ]
}

ael.Component("build_config") {
    title = "Build config"
    statement = "Builds server and browser bundles within deterministic artifact budgets."
    preserves = [ref.invariant("repository_stays_lean_and_comment_free")]
}

impl.Bind(ref.component("build_config")) {
    owns = [impl.glob("config/**")]
}

ael.Component("repository_scripts") {
    title = "Repository scripts"
    statement = "Generates and checks documentation from runtime settings and UI labels. Checks repository standards, artifact budgets, coverage ratchets, green-zone eligibility, and resumable release state."
    preserves = [
        ref.invariant("release_never_leaves_half_published_lock")
        ref.invariant("review_matches_revision")
        ref.invariant("portable_maintenance_evidence")
        ref.invariant("repository_stays_lean_and_comment_free")
        ref.invariant("model_verification_is_complete")
        ref.invariant("local_verification_preserves_gates")
        ref.invariant("development_cache_matches_inputs")
        ref.invariant("e2e_optimization_preserves_evidence")

    ]
    uses = [ref.component("build_config"), ref.component("core_runtime"), ref.component("host_entry"), ref.component("settings_page")]
}

impl.Bind(ref.component("repository_scripts")) {
    owns = [impl.glob("scripts/**")]
    code = [
        impl.symbol("recoveryAction", file = "scripts/release-recovery.ts", purpose = "Resumes publication or rejects an unverified existing package.")
        impl.symbol("githubReady", file = "scripts/release-recovery.ts", purpose = "Checks for the tag, public release, and required assets.")
        impl.symbol("verifyReceipt", file = "scripts/pr-review/independent.ts", purpose = "Authenticates the exact revision, roles, evidence and review lifetime.")
        impl.symbol("allowDelivery", file = "scripts/delivery-policy.ts", purpose = "Requires current review, appropriate verification and a healthy main.")
        impl.symbol("allowGreenMerge", file = "scripts/pr-review/merge-policy.ts", purpose = "Rejects an outdated base, a low review score or pending cleanup.")
        impl.symbol("canStartVerification", file = "scripts/verification-policy.ts", purpose = "Allows ready checks only before cancellation and within the configured concurrency limit.")
        impl.symbol("canReleaseLease", file = "scripts/verification-policy.ts", purpose = "Releases a run lock only when its complete ownership token matches.")
    ]
}

ael.Decision("code_is_ssot_ael_guards_invariants") {
    title = "Code SSOT guarded by AEL"
    statement = "Source code is the behavioral truth while AEL guards invariants, bindings, and decisions that code."
    rationale = "Human prose specs and comment walls drift away from code. Code plus executable checks are authoritative; AEL binds the small set of invariants and active decisions to AST symbols and end-to-end verifiers with content pins."
    rejected_alternatives = {
        markdown_spec_directories: "Prose specifications and ADR folders drift into a second competing truth source."
        status_field_adrs: "ADR status fields go stale; superseded decisions are replaced and rejected options recorded on the active Decision."
        comment_heavy_contracts: "Inline comments rot without breaking builds and mislead coding agents."
    }
    governs = [
        ref.component("core_runtime")
        ref.component("providers")
        ref.component("repository_scripts")
    ]
}

ael.Decision("e2e_over_unit_mocks") {
    title = "Behavior E2E over unit mirrors"
    statement = "Verification asserts externally observable behavior through e2e tests and coverage ratchets."
    rationale = "Model-written unit tests mirror the same wrong assumptions as model-written implementation. Testing public boundaries, HTTP requests, host plugin registration, and real browser flows catches behavior regressions without coupling to private structure."
    rejected_alternatives = {
        yaml_mirror_contracts: "Contract scripts that grep source strings or mirror YAML configs pass while runtime behavior breaks."
        internal_unit_tests: "White-box tests of private helpers force rewrites to churn tests that do not protect user outcomes."
    }
    governs = [
        ref.invariant("unofficial_endpoints_never_receive_keys")
        ref.invariant("release_never_leaves_half_published_lock")
        ref.component("repository_scripts")
    ]
}

ael.Decision("independent_review_auto_merge") {
    title = "Independent review before auto-merge"
    statement = "Automatic merging requires an eligible current revision, successful required checks and an accepted review. The whole change must be green. Sensitive changes require independent security review, incremental verification and explicit human approval for the current revision; full E2E runs before release."
    rationale = "Review attention belongs on billing, credentials, network exfiltration, workflows, dependencies, and gate rules. Deterministic paths classify risk instead of diff size, and trusted main checks signed evidence for the reviewed revision."
    rejected_alternatives = {
        self_approval_bots: "GitHub rejects approving a pull request with the same token owner that opened it."
        line_count_risk_gates: "Line-count or file-count gates block safe refactors and wave through tiny credential changes."
        adversarial_multi_agent_review: "Unverified review debates generate speculative noise without reproductions."
    }
    governs = [ref.component("repository_scripts")]
}

ael.Decision("resumable_release_state_machine") {
    title = "Resumable release state machine"
    statement = "Release publication recovers idempotently from tag, GitHub release, npm, and asset verification state."
    rationale = "The v0.6.0 publish failed after creating the tag and GitHub release while npm failed with E404, leaving a half-published deployment. Release steps query real remote state before each mutation and verify npm and GitHub asset sha256 parity."
    rejected_alternatives = {
        fail_on_existing_tag: "Retrying a partially completed release aborts immediately when the tag already exists."
        publish_npm_before_tag_checks: "Publishing to npm before verifying tag and version conflicts makes rollback impossible."
    }
    governs = [ref.invariant("release_never_leaves_half_published_lock")]
}
