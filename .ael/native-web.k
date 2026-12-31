import ael
import ael.impl
import ael.ref

ael.Invariant("native_site_routing") {
    title = "Native site routing and X session isolation"
    statement = "Guidance follows visible native auto tools. Explicit X session requests bypass shared public reuse and third-party fallback. Only the requested X document receives session credentials. Parsing is offline and an article must match the requested post ID. Public FxEmbed reads send a post identifier without login credentials. Exact GitHub source lines require a matching file and a complete range. Explicit X or GitHub site filters exclude Zhihu."
    category = "consistency"
    scope = [ref.component("host_entry"), ref.component("providers"), ref.component("core_runtime")]
}

impl.Bind(ref.invariant("native_site_routing")) {
    verified_by = [
        impl.file("tests/web-search-integration.e2e.ts", purpose = "Exercises public site routing, fallback and request isolation for Zhihu.")
        impl.file("tests/web-search-integration.e2e.ts", purpose = "Checks native prompt scope and optional skill registration.")
        impl.file("tests/web-search-integration.e2e.ts", purpose = "Checks site constraints and selection across configured search engines.")
        impl.file("tests/web-fetch-integration.e2e.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by host-search-routing.e2e.ts.")
        impl.file("tests/security-boundaries.e2e.ts", purpose = "Checks explicit cloud selection, rejection before dispatch and unusable page responses.")
        impl.file("tests/web-search-integration.e2e.ts", purpose = "Checks public post identity, disabled paths and failure isolation.")
        impl.file("tests/security-boundaries.e2e.ts", purpose = "Checks offline parsing with synthetic credentials and intercepted requests.")
        impl.file("tests/security-boundaries.e2e.ts", purpose = "Checks embedded timeline and article identity with isolated credentials.")
        impl.file("tests/settings-main-flow.e2e.ts", purpose = "Checks both X controls and persistence in an isolated DSH host.")
        impl.file("tests/web-search-integration.e2e.ts", purpose = "Checks line selection and incomplete source rejection.")
        impl.file("tests/web-search-integration.e2e.ts", purpose = "Rejects unrelated script payloads and checks code-cell text extraction.")
    ]
    unverified = [
        impl.Gap { reason = "Offline pages cannot establish live login validity, site availability or compatibility with subsequent DOM changes." }
    ]
}

ael.Invariant("native_search_rank") {
    title = "Quality fusion and passage ordering"
    statement = "A normalized URL contributes at most once per ranking. Quality fusion retains official-source preference. Extracted passages keep their original order within the summary budget."
    category = "consistency"
    scope = [ref.component("core_runtime")]
}

impl.Bind(ref.invariant("native_search_rank")) {
    verified_by = [
        impl.file("tests/web-search-integration.e2e.ts", purpose = "Checks ranking, aggregation, stable ties and source priority.")
        impl.file("tests/web-search-integration.e2e.ts", purpose = "Checks English, Chinese and mixed-language summaries through host tools.")
    ]
    unverified = [
        impl.Gap { reason = "Deterministic samples establish ordering behavior, not an aggregate relevance gain on live queries." }
    ]
}

ael.Invariant("shared_retry_deadline") {
    title = "Independent credentials and bounded shared cooldown"
    statement = "Only explicit 429 retry intervals can publish cooldown markers. The latest valid deadline wins for the same provider, method and key. Other credentials remain eligible. No raw credentials are persisted."
    category = "consistency"
    scope = [ref.component("core_runtime")]
}

impl.Bind(ref.invariant("shared_retry_deadline")) {
    verified_by = [
        impl.file("scripts/tla/cooldown.tla.ts", purpose = "Models two writers, an independent key and expiration.")
        impl.file("scripts/check-cooldown.ts", purpose = "Checks deadlines and requires counterexamples for three faulty policies.")
        impl.file("scripts/tla-runner.ts", purpose = "Checks model compilation, state bounds, completed exploration and counterexamples.")
        impl.file("tests/security-boundaries.e2e.ts", purpose = "Checks independent processes, expiry and absence of raw credentials.")
        impl.file("tests/web-fetch-integration.e2e.ts", purpose = "Executes a native tool with a synthetic credential in a fresh process.")
    ]
    unverified = [
        impl.Gap { reason = "The bounded model assumes atomic publication and a common clock. It does not prove file-system durability or model concurrent requests already in flight." }
    ]
}
