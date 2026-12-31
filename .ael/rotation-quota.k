import ael
import ael.impl
import ael.ref

ael.Invariant("credential_cooldown") {
    title = "Concurrent credential cooldown"
    statement = "Authentication and quota failures rest the affected key until expiry. A success cannot clear a failure recorded after that request started."
    category = "consistency"
    scope = [ref.component("core_runtime")]
}

impl.Bind(ref.invariant("credential_cooldown")) {
    verified_by = [
        impl.file("scripts/tla/keyRotation.tla.ts", purpose = "Interleaves two requests and two credentials for up to five steps.")
        impl.file("scripts/check-tla.ts", purpose = "Checks the cooldown policy and requires traces for injected faults.")
        impl.file("scripts/tla-runner.ts", purpose = "Checks model compilation, state bounds, completed exploration and counterexamples.")
        impl.file("tests/security-boundaries.e2e.ts", purpose = "Exercises rotation and per-key isolation through provider calls.")
    ]
    unverified = [
        impl.Gap { reason = "The model assumes classified errors and discrete expiry times. It does not simulate network timing." }
    ]
}

ael.Invariant("quota_observation_order") {
    title = "Concurrent quota observations"
    statement = "Stale observations cannot replace newer readings for a credential. Accepted balances are nonnegative and cannot raise the shared minimum within a period."
    category = "consistency"
    scope = [ref.component("core_runtime")]
}

impl.Bind(ref.invariant("quota_observation_order")) {
    verified_by = [
        impl.file("scripts/tla/quota.tla.ts", purpose = "Checks out-of-order arrivals for two credentials in one pool.")
        impl.file("scripts/check-tla.ts", purpose = "Requires counterexamples for stale, negative, and inflated readings.")
        impl.file("scripts/tla-runner.ts", purpose = "Checks model compilation, state bounds, completed exploration and counterexamples.")
        impl.file("tests/web-fetch-integration.e2e.ts", purpose = "Completes requests in reverse order and reads the resulting cache.")
        impl.file("tests/web-search-integration.e2e.ts", purpose = "Reorders quota probes and management requests across slots, expiry and invalidation.")
        impl.file("tests/web-search-integration.e2e.ts", purpose = "Checks pool sharing and isolation across buckets and periods.")
    ]
    unverified = [
        impl.Gap { reason = "Balance observations do not reserve credits or constrain provider billing." }
    ]
}
