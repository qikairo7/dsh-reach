import ael
import ael.impl
import ael.ref

ael.Component("agent_verification") {
    title = "Agent verification"
    uses = [ref.component("build_config")]
    statement = "Runs deterministic logic and desktop browser E2E suites against isolated DSH hosts without external model calls."
    preserves = [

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



ael.Invariant("settings_persist_after_reload") {
    title = "Settings persist after reload"
    statement = "Saved settings remain readable after a browser reload without changing unrelated service capabilities."
    category = "consistency"
    scope = [ref.component("settings_page")]
}

impl.Bind(ref.invariant("settings_persist_after_reload")) {
    verified_by = [
        impl.file("tests/settings-main-flow.e2e.ts", purpose = "Saves settings, reloads the browser, and verifies persisted values and unchanged sibling capabilities.")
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
        impl.file("tests/web-fetch-integration.e2e.ts", purpose = "Runs real DSH conversations for web_search and web_fetch and checks loopback refusal.")
        impl.file("tests/web-fetch-integration.e2e.ts", purpose = "Checks direct and programmatic search, fetch and loopback refusal within one DSH session.")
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
        impl.file("tests/security-boundaries.e2e.ts", purpose = "Asserts outbound Authorization and key headers for official and non-official base URLs across providers.")
        impl.file("tests/web-fetch-integration.e2e.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by providers.e2e.ts.")
        impl.file("tests/web-fetch-integration.e2e.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by providers.e2e.ts.")
        impl.file("tests/security-boundaries.e2e.ts", purpose = "Property-tests official base URL matching and account guard domain allowlists.")
        impl.file("tests/web-fetch-integration.e2e.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by safety.e2e.ts.")
        impl.file("tests/security-boundaries.e2e.ts", purpose = "Asserts non-official custom base URLs and lookalike domains never receive TinyFish, Crawl4AI, Zhihu, Tavily, Firecrawl, or AnySearch API keys, and never contact custom endpoints with TinyFish or Crawl4AI keys.")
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
        impl.file("tests/security-boundaries.e2e.ts", purpose = "Loads the plugin through a real Context host whose credential resolver throws if invoked, and asserts provider registration completes with zero resolver calls.")
        impl.file("tests/web-fetch-integration.e2e.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by safety.e2e.ts.")
        impl.file("tests/settings-main-flow.e2e.ts", purpose = "Confirms missing optional host capabilities do not prevent tool registration or force host settings.")
        impl.file("tests/web-search-integration.e2e.ts", purpose = "Exercises the health route through an isolated HTTP host and checks outbound effects.")
        impl.file("tests/session-and-state.e2e.ts", purpose = "Supplies isolated host management and probe requests.")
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
        impl.file("tests/web-search-integration.e2e.ts", purpose = "Covers fresh publish, resume after tag or release creation, npm auth preflight, conflict rejection, and sha256 verification.")
        impl.file("tests/release-and-contract-smoke.e2e.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by release.e2e.ts.")
        impl.file("tests/release-and-contract-smoke.e2e.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by release.e2e.ts.")
        impl.file("tests/release-and-contract-smoke.e2e.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by release.e2e.ts.")
        impl.file("scripts/tla/release.tla.ts", purpose = "Checks retry decisions from partial release states, with at most two missing assets.")
        impl.file("scripts/check-tla.ts", purpose = "Requires counterexamples for unsafe or incomplete recovery.")
        impl.file("scripts/tla-runner.ts", purpose = "Checks model compilation, state bounds, completed exploration and counterexamples.")
    ]
    unverified = [
        impl.Gap { reason = "publish=true execution against the real npm registry is only run with explicit human release approval." }
    ]
}


ael.Invariant("manifest_consistency_rule_bindings") {
    title = "Rule manifest matches executable checks"
    statement = "Rules declared in config/rule-manifest.ts stay synchronized with docs/rule-manifest.json, and every rule maps to an existing enforcement anchor."
    category = "consistency"
    scope = [ref.component("repository_scripts")]
}

impl.Bind(ref.invariant("manifest_consistency_rule_bindings")) {
    verified_by = [
        impl.file("tests/release-and-contract-smoke.e2e.ts", purpose = "Runs rule-manifest checks and the oxlint contract plugin in isolated fixtures without rewriting AGENTS.md.")
    ]
}
