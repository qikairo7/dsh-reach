import ael
import ael.impl
import ael.ref

ael.Invariant("turn_isolation") {
    title = "Turn isolation and bounded reuse"
    statement = "Turns belong to one session and only the matching end event finishes a turn. Late reads cannot populate a later turn or another session. Only the active owning turn may reuse eligible public documents or HTTP 404 and 410 results before expiry. Other failures cannot suppress subsequent reads through missing-page reuse. Ineligible individual requests bypass the shared public cache without reading it, writing to it or invalidating existing public entries."
    category = "consistency"
    scope = [ref.component("core_runtime")]
}

impl.Bind(ref.invariant("turn_isolation")) {
    verified_by = [
        impl.file("scripts/tla/turn.tla.ts", purpose = "Models two sessions, two turns, distinct delayed reads and bounded reuse with runtime policies.")
        impl.file("scripts/check-turn.ts", purpose = "Explores the turn model and requires counterexamples for ownership, reuse, and cache isolation faults.")
        impl.file("scripts/tla-runner.ts", purpose = "Checks model compilation, state bounds, completed exploration and counterexamples.")
        impl.file("tests/session-and-state.e2e.ts", purpose = "Exercises turn boundaries, delayed reads, reuse restrictions and retries through host tools.")
        impl.file("tests/session-and-state.e2e.ts", purpose = "Checks same-turn missing-page reuse through the real DSH tool path.")
        impl.file("tests/security-boundaries.e2e.ts", purpose = "Verifies direct reads of credential URLs bypass shared cache without displacing public content.")
    ]
    unverified = [
        impl.Gap { reason = "The finite model covers two sessions, two turns, two slots, five distinct read identifiers and traces of at most five steps. It does not model AsyncLocalStorage scheduling, event-loop interleavings or network timing, and does not prove implementation-model refinement." }
        impl.Gap { reason = "The E2E bindings cover representative public host and DSH paths. They do not establish the invariant for every runtime configuration or provider." }
    ]
}
