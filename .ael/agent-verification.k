import ael
import ael.impl
import ael.ref

ael.Component("agent_verification") {
    title = "Agent verification"
    uses = [ref.component("build_config")]
    statement = "Runs deterministic logic and desktop browser E2E suites against isolated DSH hosts without external model calls."
    preserves = [
        ref.invariant("agent_e2e_runs_without_external_models")
        ref.invariant("model_tools_public_flows")
        ref.invariant("settings_persist_after_reload")
    ]
}

impl.Bind(ref.component("agent_verification")) {
    owns = [
        impl.glob("tests/**")
        impl.glob("e2e.config.ts")
    ]
}

ael.Invariant("model_verification_is_complete") {
    title = "Model checks preserve positive and negative evidence"
    statement = "Every TLA-ts model is registered once. Each worker checks its models sequentially and must exit successfully with the complete set of results. Baselines must finish with no queued states and meet their state bounds. Faults must change the input and produce a trace for the intended invariant. A worker error or per-model timeout fails the affected check and restarts the remaining models. Parallel execution cannot bypass these checks."
    category = "safety"
    scope = [ref.component("repository_scripts")]
}

impl.Bind(ref.invariant("model_verification_is_complete")) {
    verified_by = [
        impl.file("scripts/check-models.ts", purpose = "Reconciles model files, registrations, completed workers and returned model identities.")
        impl.file("scripts/tla-runner.ts", purpose = "Checks translation, state counts, invariants and counterexamples for the real policies and each mutation.")
        impl.file("scripts/tla/partitions.tla.ts", purpose = "Models partition ownership, run identity, completeness and coverage union.")
        impl.file("scripts/check-partitions.ts", purpose = "Preserves state counts and requires seven counterexamples for partition and coverage faults.")
        impl.file("tests/quality-checks.e2e.ts", purpose = "Observes real worker scheduling and rejects incomplete worker evidence at the public command.")
        impl.file("tests/tla.e2e.ts", purpose = "Checks the CLI inventory, counterexample counts, serial and parallel parity, recovery after timeout and crash, failed injection and an unsafe policy through isolated files.")
    ]
    unverified = [
        impl.Gap { reason = "The bounded models do not prove completeness of the production state space. Resource contention across worker threads depends on host scheduling." }
    ]
}

ael.Invariant("agent_e2e_runs_without_external_models") {
    title = "Agent E2E runs without external models"
    statement = "Logic and desktop E2E tests execute deterministically against isolated hosts without requiring an external LLM API key."
    category = "consistency"
    scope = [ref.component("agent_verification")]
}

impl.Bind(ref.invariant("agent_e2e_runs_without_external_models")) {
    verified_by = [
        impl.file("tests/settings.e2e.ts", purpose = "Drives settings UI with deterministic screen input instead of agent.act.")
        impl.file("tests/web-tools.e2e.ts", purpose = "Drives chat input deterministically against a scenario-based mock model.")
        impl.file("tests/standards-cli.e2e.ts", purpose = "Rejects missing or conflicting material and verifies profile isolation with a local model endpoint.")
        impl.file("tests/research-evidence.e2e.ts", purpose = "Checks requested editions against recorded HTTP destinations and citation evidence.")
    ]
    unverified = [
        impl.Gap { reason = "Mock model scripts do not evaluate live LLM tool-choice quality; live model behavior is intentionally outside CI gates." }
    ]
}

ael.Invariant("settings_persist_after_reload") {
    title = "Settings persist after reload"
    statement = "Saved settings remain readable after a browser reload without changing unrelated service capabilities."
    category = "consistency"
    scope = [ref.component("settings_page")]
}

impl.Bind(ref.invariant("settings_persist_after_reload")) {
    verified_by = [
        impl.file("tests/settings.e2e.ts", purpose = "Saves settings, reloads the browser, and verifies persisted values and unchanged sibling capabilities.")
    ]
}

ael.Invariant("model_tools_public_flows") {
    title = "Model tools support public user flows"
    statement = "Real DSH sessions expose web_search and web_fetch, return public results, and refuse loopback targets."
    category = "safety"
    scope = [ref.component("agent_verification")]
}

impl.Bind(ref.invariant("model_tools_public_flows")) {
    verified_by = [
        impl.file("tests/web-tools.e2e.ts", purpose = "Runs real DSH conversations for web_search and web_fetch and checks loopback refusal.")
        impl.file("tests/web-preset.e2e.ts", purpose = "Checks direct and programmatic search, fetch and loopback refusal within one DSH session.")
    ]
    unverified = [
        impl.Gap { reason = "Live search providers and real account billing are not exercised in CI E2E." }
    ]
}

ael.Invariant("unofficial_endpoints_never_receive_keys") {
    title = "Unofficial endpoints never receive keys"
    statement = "Provider API keys and account guards are never sent to non-official base URLs or lookalike domains."
    category = "security"
    scope = [
        ref.component("providers")
        ref.component("core_runtime")
    ]
}

impl.Bind(ref.invariant("unofficial_endpoints_never_receive_keys")) {
    verified_by = [
        impl.file("tests/providers.e2e.ts", purpose = "Asserts outbound Authorization and key headers for official and non-official base URLs across providers.")
        impl.file("tests/support/providers-e2e.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by providers.e2e.ts.")
        impl.file("tests/providers/host-boundaries.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by providers.e2e.ts.")
        impl.file("tests/safety.e2e.ts", purpose = "Property-tests official base URL matching and account guard domain allowlists.")
        impl.file("tests/support/safety-e2e.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by safety.e2e.ts.")
        impl.file("tests/network-security.e2e.ts", purpose = "Asserts non-official custom base URLs and lookalike domains never receive TinyFish, Crawl4AI, Zhihu, Tavily, Firecrawl, or AnySearch API keys, and never contact custom endpoints with TinyFish or Crawl4AI keys.")
        impl.file("tests/network-security/cloud-isolation.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by network-security.e2e.ts.")
        impl.file("tests/network-security/direct-http.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by network-security.e2e.ts.")
        impl.file("tests/network-security/host-fetch.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by network-security.e2e.ts.")
        impl.file("tests/network-security/key-isolation.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by network-security.e2e.ts.")
        impl.file("tests/support/network-security-runtime.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by network-security.e2e.ts.")
        impl.file("tests/support/network-security-fixtures.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by network-security.e2e.ts.")
    ]
}

ael.Invariant("gate_survives_provider_outage") {
    title = "Gate survives provider outage"
    statement = "Plugin apply registers search and fetch providers, including auto, without invoking the credential resolver."
    category = "liveness"
    scope = [ref.component("host_entry")]
}

impl.Bind(ref.invariant("gate_survives_provider_outage")) {
    verified_by = [
        impl.file("tests/safety.e2e.ts", purpose = "Loads the plugin through a real Context host whose credential resolver throws if invoked, and asserts provider registration completes with zero resolver calls.")
        impl.file("tests/support/safety-e2e.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by safety.e2e.ts.")
        impl.file("tests/host-selection.e2e.ts", purpose = "Confirms missing optional host capabilities do not prevent tool registration or force host settings.")
        impl.file("tests/provider-health.e2e.ts", purpose = "Exercises the health route through an isolated HTTP host and checks outbound effects.")
        impl.file("tests/support/quota-host.ts", purpose = "Supplies isolated host management and probe requests.")
        impl.file("tests/support/packed-startup.ts", purpose = "Checks a real packed consumer still searches with a missing optional adapter.")
    ]
}

ael.Invariant("release_never_leaves_half_published_lock") {
    title = "Release recovers from partial publish"
    statement = "Release retries resume half-published states, reject conflicting artifacts, and verify npm parity with GitHub release sha256."
    category = "consistency"
    scope = [ref.component("repository_scripts")]
}

impl.Bind(ref.invariant("release_never_leaves_half_published_lock")) {
    verified_by = [
        impl.file("tests/release.e2e.ts", purpose = "Covers fresh publish, resume after tag or release creation, npm auth preflight, conflict rejection, and sha256 verification.")
        impl.file("tests/support/release-e2e.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by release.e2e.ts.")
        impl.file("tests/release/install-boundary.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by release.e2e.ts.")
        impl.file("tests/release/published-verification.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by release.e2e.ts.")
        impl.file("scripts/tla/release.tla.ts", purpose = "Checks retry decisions from partial release states, with at most two missing assets.")
        impl.file("scripts/check-tla.ts", purpose = "Requires counterexamples for unsafe or incomplete recovery.")
        impl.file("scripts/tla-runner.ts", purpose = "Checks model compilation, state bounds, completed exploration and counterexamples.")
    ]
    unverified = [
        impl.Gap { reason = "publish=true execution against the real npm registry is only run with explicit human release approval." }
    ]
}

ael.Invariant("repository_stays_lean_and_comment_free") {
    title = "Repository stays lean and comment-free"
    statement = "Tracked files stay within the repository whitelist, source and scripts stay comment-free, and bundle budgets hold."
    category = "budget"
    scope = [
        ref.component("repository_scripts")
        ref.component("build_config")
    ]
}

impl.Bind(ref.invariant("repository_stays_lean_and_comment_free")) {
    verified_by = [
        impl.file("tests/coverage-ratchet.e2e.ts", purpose = "Rejects reduced or missing coverage thresholds against the trusted base.")
        impl.file("tests/standards.e2e.ts", purpose = "Runs the real standards, comment, AST boundary, and green-zone classifier checks.")
        impl.file("tests/agent-context.e2e.ts", purpose = "Checks offline test command discovery without a package manager cache.")
        impl.file("tests/wiki.e2e.ts", purpose = "Detects stale maintenance commands and broken documentation entry points.")
        impl.file("tests/standards-cli.e2e.ts", purpose = "Runs the real coverage and bundle-budget CLIs to verify runtime-only coverage merging, artifact correspondence, and gzip and raw budgets.")
        impl.file("tests/readme-generation.e2e.ts", purpose = "Regenerates installation constraints from the package manifest and runtime settings.")
    ]
}
