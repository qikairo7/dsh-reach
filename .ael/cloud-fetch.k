import ael
import ael.impl
import ael.ref

ael.Invariant("cloud_fetch_private_isolation") {
    title = "Cloud fetch private isolation"
    statement = "Cloud fetch rejects private and credential-bearing URLs even when private direct HTTP debugging is enabled."
    category = "security"
    scope = [ref.component("cloud_fetch_guard")]
}

ael.Decision("restrict_private_debugging_to_direct_http") {
    title = "Private access for direct HTTP"
    statement = "DSH_WEB_HTTP_ALLOW_PRIVATE permits private access only for direct HTTP and leaves cloud fetch permissions unchanged."
    motivated_by = [ref.invariant("cloud_fetch_private_isolation")]
    governs = [ref.component("cloud_fetch_guard")]
    rationale = "Local debugging does not authorize sharing private URLs with cloud providers."
    rejected_alternatives = {
        share_private_flag_with_cloud: "A single private-access switch would let local debugging send internal URLs to external SaaS providers."
    }
}

impl.Bind(ref.invariant("cloud_fetch_private_isolation")) {
    verified_by = [
        impl.file("tests/security-boundaries.e2e.ts", purpose = "Exercises public cloud fetch status, content, redaction and rejection before network access.")
        impl.file("tests/security-boundaries.e2e.ts", purpose = "Checks cloud credential URLs are refused before sending a request.")
        impl.file("tests/security-boundaries.e2e.ts", purpose = "Verifies cloud fetch rejects loopback, RFC1918, link-local, credentials, and sensitive query parameters.")
        impl.file("tests/web-fetch-integration.e2e.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by safety.e2e.ts.")
        impl.file("tests/web-fetch-integration.e2e.ts", purpose = "Exercises web_fetch and web_search network policy in a real DSH browser session.")
        impl.file("tests/security-boundaries.e2e.ts", purpose = "Verifies offline cloud redirect chains to loopback, RFC1918, link-local, and metadata addresses are rejected without following, controllable lookup rebinding handling on direct fetch, and key isolation against local fake endpoints.")
        impl.file("tests/network-security/cloud-isolation.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by network-security.e2e.ts.")
        impl.file("tests/network-security/direct-http.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by network-security.e2e.ts.")
        impl.file("tests/network-security/host-fetch.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by network-security.e2e.ts.")
        impl.file("tests/network-security/key-isolation.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by network-security.e2e.ts.")
        impl.file("tests/support/network-security-runtime.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by network-security.e2e.ts.")
        impl.file("tests/support/network-security-fixtures.ts", purpose = "Preserves the behavioral checks and isolated fixtures used by network-security.e2e.ts.")
    ]
    unverified = [
        impl.Gap { reason = "Live DNS rebinding and redirect chains against external production cloud provider endpoints are not executed in offline local E2E." }
    ]
}
