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
        impl.file("scripts/tla/rotation-state.tla.ts", purpose = "Calls the production rest transition across superseded failures, active rests and recoveries.")
        impl.file("scripts/check-tla.ts", purpose = "Checks the cooldown policy and requires traces for injected faults.")
        impl.file("scripts/tla-runner.ts", purpose = "Checks model compilation, state bounds, completed exploration and counterexamples.")
        impl.file("tests/key-cooldown-properties.e2e.ts", purpose = "Drives public web_search with randomized HTTP faults and virtual time and checks rotation, isolation and expiry.")
    ]
    unverified = [
        impl.Gap { reason = "The model assumes classified errors and discrete expiry times. It does not simulate network timing." }
        impl.Gap { reason = "The rotation policy expires a default HTTP 429 rest after 30 seconds. The public account guard independently retains quota failures for 300 seconds, so public calls can observe the longer interval." }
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
    ]
    unverified = [
        impl.Gap { reason = "Balance observations do not reserve credits or constrain provider billing." }
        impl.Gap { reason = "No public management-route integration test currently exercises out-of-order quota observations." }
    ]
}
