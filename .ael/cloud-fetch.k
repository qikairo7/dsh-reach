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
        impl.file("tests/safety.e2e.ts", purpose = "Verifies cloud fetch rejects loopback, RFC1918, link-local, credentials, and sensitive query parameters.")
        impl.file("tests/web-tools-network.e2e.ts", purpose = "Exercises web_fetch and web_search network policy in a real DSH browser session.")
    ]
    unverified = [
        impl.Gap { reason = "Cloud provider redirect chains to private addresses and live DNS rebinding against external providers are not executed against production endpoints in local E2E." }
    ]
}
