import ael
import ael.impl
import ael.ref

ael.Component("host_entry") {
    title = "Host entry point"
    statement = "Builds the provider registry and registers search and fetch with the host."
    uses = [ref.component("core_runtime"), ref.component("providers")]
}

impl.Bind(ref.component("host_entry")) {
    owns = [impl.glob("src/index.ts")]
}

ael.Component("core_runtime") {
    title = "Core runtime"
    statement = "Provides settings, quota, caching, and the shared search and fetch pipeline."
}

impl.Bind(ref.component("core_runtime")) {
    owns = [impl.glob("src/[!i]*.ts"), impl.glob("src/intent.ts")]
}

ael.Component("cloud_fetch_guard") {
    parent = ref.component("core_runtime")
    preserves = [ref.invariant("cloud_fetch_private_isolation")]
    title = "Cloud fetch guard"
    statement = "Uses enabled fetch services for public URLs and rejects requests when the service or its fetch capability is disabled."
}

impl.Bind(ref.component("cloud_fetch_guard")) {
    code = [
        impl.symbol("DEFAULT_SETTINGS", file = "src/settings.ts", purpose = "Declares fetch defaults for each service.")
        impl.symbol("CloudFetchGuard", file = "src/cloudPolicy.ts", purpose = "Defines the cloud fetch policy guard.")
        impl.symbol("CloudFetchGuard::begin", file = "src/cloudPolicy.ts", purpose = "Checks each service and its fetch capability before checking the target URL.")
    ]
}

ael.Component("providers") {
    title = "Provider adapters"
    statement = "Implements individual web search and fetch providers plus their shared routing layer."
    uses = [ref.component("core_runtime")]
}

impl.Bind(ref.component("providers")) {
    owns = [impl.glob("src/providers/**")]
}

ael.Component("settings_page") {
    title = "Settings page"
    statement = "Renders the plugin settings page and manages its client-side drafts and probes."
    preserves = [ref.invariant("settings_persist_after_reload")]
    uses = [ref.component("core_runtime")]
}

impl.Bind(ref.component("settings_page")) {
    owns = [impl.glob("src/client/**")]
}

ael.Component("site_tools") {
    title = "Site tools"
    statement = "Provides a request sender and a Sec-CH-UA header generator exercised by contract tests."
    uses = [ref.component("core_runtime")]
}

impl.Bind(ref.component("site_tools")) {
    owns = [impl.glob("src/tools/**")]
}

ael.Component("build_config") {
    title = "Build config"
    statement = "Configures the project TypeScript bundle build and client artifact output."
}

impl.Bind(ref.component("build_config")) {
    owns = [impl.glob("config/**")]
}

ael.Component("verification_support") {
    title = "Shared verification utilities"
    statement = "Provides check runners, fixtures, Markdown helpers, and evidence redaction for repository scripts and behavior tests."
    uses = [ref.component("core_runtime")]
}

impl.Bind(ref.component("verification_support")) {
    owns = [
        impl.glob("scripts/gates-lib.ts")
        impl.glob("scripts/helpers/**")
        impl.glob("scripts/verify-live/shared.ts")
        impl.glob("e2e/lib/redaction-rules.ts")
    ]
}

ael.Component("repository_scripts") {
    title = "Repository scripts"
    statement = "Runs project invariants, safety checks, documentation checks, and release helpers."
    uses = [
        ref.component("core_runtime")
        ref.component("providers")
        ref.component("settings_page")
        ref.component("host_entry")
        ref.component("verification_support")
        ael.Use(ref.component("behavior_verification")) {
            purpose = "Checks fixture recording through the E2E recorder and recording entry point."
        }
    ]
}

impl.Bind(ref.component("repository_scripts")) {
    owns = [
        impl.glob("scripts/acceptance-run.ts")
        impl.glob("scripts/benchmark-relative.ts")
        impl.glob("scripts/check-*.ts")
        impl.glob("scripts/gen-*.ts")
        impl.glob("scripts/module-syntax.ts")
        impl.glob("scripts/pr-artifacts/*.ts")
        impl.glob("scripts/publish-release.ts")
        impl.glob("scripts/release-notes.ts")
        impl.glob("scripts/verify.ts")
        impl.glob("scripts/verify-dshq.ts")
        impl.glob("scripts/verify-compat.ts")
        impl.glob("scripts/verify-published.ts")
        impl.glob("scripts/verify-live.ts")
        impl.glob("scripts/verify-live/features.ts")
    ]
}

ael.Component("behavior_verification") {
    title = "Behavior verification"
    statement = "Contains offline replay cases and contract checks for provider and host behavior."
    uses = [
        ref.component("core_runtime")
        ref.component("providers")
        ref.component("site_tools")
        ref.component("host_entry")
        ref.component("verification_support")
    ]
}

impl.Bind(ref.component("behavior_verification")) {
    owns = [
        impl.glob("e2e/*.ts")
        impl.glob("e2e/contracts/**")
        impl.glob("e2e/oracles/**")
        impl.glob("e2e/quality/**")
        impl.glob("e2e/lib/{cases,harness,network-guard,offline-guard,recorder,run}.ts")
    ]
}
