import ael
import ael.impl
import ael.ref

ael.Invariant("attempt_budget") {
    title = "Search and cloud fetch request budgets"
    statement = "Only dispatched requests count against the route limit. Preflight rejection stops further dispatch. Only fast mode prefers eligible fast sources."
    category = "budget"
    scope = [ref.component("core_runtime")]
}

impl.Bind(ref.invariant("attempt_budget")) {
    verified_by = [
        impl.file("scripts/tla/attempts.tla.ts", purpose = "Models bounded dispatch sequences using the runtime policy.")
        impl.file("scripts/check-tla.ts", purpose = "Explores reachable states and requires counterexamples for faulty policies.")
        impl.file("scripts/tla-runner.ts", purpose = "Checks model compilation, state bounds, completed exploration and counterexamples.")
        impl.file("tests/session-and-state.e2e.ts", purpose = "Checks dispatch counts for concurrent searches, reversed responses and preflight cancellation.")
        impl.file("tests/session-and-state.e2e.ts", purpose = "Checks shared breaker accounting, skipped requests and cancellation before supplemental results can enter the cache.")
        impl.file("tests/web-search-integration.e2e.ts", purpose = "Exercises failure reporting and red-line classification through the public commands.")
    ]
    unverified = [
        impl.Gap { reason = "The sequential model does not cover concurrent calls or network I/O." }
    ]
}
