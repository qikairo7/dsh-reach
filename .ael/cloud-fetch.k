import ael
import ael.impl
import ael.ref

ael.Invariant("cloud_fetch_private_isolation") {
    title = "Cloud fetch private address isolation"
    statement = "Cloud fetch rejects private request and result URLs even when DSH_WEB_HTTP_ALLOW_PRIVATE enables private access for direct HTTP."
    category = "security"
    scope = [ref.component("cloud_fetch_guard")]
}

ael.Decision("restrict_private_debugging_to_direct_http") {
    title = "Private access for direct HTTP"
    statement = "DSH_WEB_HTTP_ALLOW_PRIVATE permits private access only for direct HTTP and leaves cloud fetch permissions unchanged."
    motivated_by = [ref.invariant("cloud_fetch_private_isolation")]
    governs = [ref.component("cloud_fetch_guard")]
    rationale = "Local debugging does not authorize sharing private URLs with cloud providers."
}

impl.Bind(ref.component("cloud_fetch_guard")) {
    code = [
        impl.symbol("assertCloudFetchUrl", file = "src/cloudPolicy.ts", purpose = "Rejects private cloud fetch targets during direct HTTP debugging.")
        impl.symbol("CloudFetchGuard::commit", file = "src/cloudPolicy.ts", purpose = "Rejects cloud results with private URLs.")
    ]
}

impl.Bind(ref.invariant("cloud_fetch_private_isolation")) {
    verified_by = [
        impl.file("e2e/oracles/anysearch-private-matrix.test.ts", purpose = "C585 checks AnySearch requests and outcomes for public and loopback IPs across all combinations of anysearchFetchEnabled and DSH_WEB_HTTP_ALLOW_PRIVATE. It accepts a missing or empty data.url and requires each nonempty echo to be equivalent to the original HTTP(S) URL.")
    ]
    unverified = [
        impl.Gap { reason = "AnySearch data.url echoes the request URL and cannot reveal the final redirect target. TinyFish C588 separately checks a simulated final_url through auto. Real redirects to private addresses, private DNS answers and host integration for other providers remain unverified." }
    ]
}
