import ael
import ael.impl
import ael.ref

ael.Invariant("local_verification_preserves_gates") {
    title = "Bounded verification preserves required gates"
    statement = "Development commands select the exact installed project Node version. Each requested check runs once within the concurrency bound, dependencies succeed before use, packaging follows compilation, and failures or interruption stop new dispatch. Evidence records all requested outcomes and rejects input drift."
    category = "safety"
    scope = [ref.component("repository_scripts")]
}

impl.Bind(ref.invariant("local_verification_preserves_gates")) {
    verified_by = [
        impl.file("tests/developer-runtime.e2e.ts", purpose = "Uses the real runtime command to check exact Node selection, pnpm execution and failure diagnostics.")
        impl.file("tests/local-verification.e2e.ts", purpose = "Runs the public verification CLI against isolated script processes to check dependencies, failures, cancellation and drift.")
        impl.file("tests/verification-cancellation.e2e.ts", purpose = "Checks child group cleanup when direct script processes exit before descendants on POSIX and after timeout.")
        impl.file("tests/workspace-state.e2e.ts", purpose = "Checks current input identity through the digest CLI, including ignored local configuration and nested source paths.")
        impl.file("tests/workspace-nested-git.e2e.ts", purpose = "Checks that non-repository directories nested inside a parent Git repository hash their own inputs.")
        impl.file("scripts/tla/verification.tla.ts", purpose = "Explores bounded dependency scheduling and interruption with the production dispatch policy.")
        impl.file("scripts/check-verification-models.ts", purpose = "Declares bounded dispatch and lease ownership mutations for the shared model runner.")
        impl.file("scripts/check-models.ts", purpose = "Runs every declared model with counterexample evidence and rejects unregistered model files.")
    ]
    unverified = [
        impl.Gap { reason = "The finite model contains three independent checks, compilation and packaging. It assumes atomic state transitions and does not prove operating-system process cleanup. Real CLI regressions exercise representative failures." }
    ]
}

ael.Invariant("development_cache_matches_inputs") {
    title = "Development caches preserve current input identity"
    statement = "Cached installation packages bind current inputs and immutable verified tarball bytes. Concurrent callers share one workspace pack operation, failed or changed builds do not publish entries, and unknown locks or output files are not overwritten. Format checks retain native content-cache invalidation."
    category = "consistency"
    scope = [ref.component("repository_scripts")]
}

impl.Bind(ref.invariant("development_cache_matches_inputs")) {
    verified_by = [
        impl.file("tests/pack-cache.e2e.ts", purpose = "Runs the real package-cache CLI to check reuse, invalidation, corruption, competing callers and failed builds.")
        impl.file("tests/pack-toolchain.e2e.ts", purpose = "Checks Corepack pnpm resolution and offline packing without package manager version bootstrap requests.")
        impl.file("tests/format-cache.e2e.ts", purpose = "Runs native content-cached formatting and rejects content, configuration and plugin changes without modifying inputs.")
        impl.file("tests/developer-runtime.e2e.ts", purpose = "Exercises the development runtime used by cached verification commands.")
    ]
    unverified = [
        impl.Gap { reason = "Cache digests detect accidental changes rather than authenticate publishers. The cache is local and is not a release artifact or a shared trust boundary." }
    ]
}

ael.Invariant("e2e_optimization_preserves_evidence") {
    title = "Fast and parallel E2E keep complete evidence"
    statement = "Fast runs keep isolated host networking but cannot replace full coverage-gated acceptance. Run metadata invalidates previous success before execution and binds the worktree, report identity and coverage summary; only the owning process releases its worktree lock. Cleanup and native merge failures reject success. Duration scheduling executes each selected test once, keeps serial groups intact and uses native report merging. Compatibility requires every configured host version and both presets from the exact workflow attempt."
    category = "safety"
    scope = [ref.component("repository_scripts"), ref.component("agent_verification")]
}

impl.Bind(ref.invariant("e2e_optimization_preserves_evidence")) {
    verified_by = [
        impl.file("tests/e2e-fast.e2e.ts", purpose = "Runs the wrapper to check coverage modes, isolated host preloads, output safety, locks, input drift and formal evidence rejection.")
        impl.file("tests/e2e-coverage.e2e.ts", purpose = "Requires runtime coverage samples before the full coverage gate can succeed.")
        impl.file("tests/e2e-cancellation.e2e.ts", purpose = "Checks real runner-tree cancellation through the public wrapper, using POSIX SIGTERM or an injected Node event on Windows, plus lease release and formal evidence rejection.")
        impl.file("tests/e2e-orchestration.e2e.ts", purpose = "Runs native test and merge CLIs against isolated host boundaries and rejects startup, coverage, cleanup and merge failures.")
        impl.file("tests/e2e-host-startup.e2e.ts", purpose = "Drives the real host orchestration through the wrapper and requires teardown after unreadable sessions or failed startup.")
        impl.file("tests/e2e-scheduling.e2e.ts", purpose = "Runs real native shards and the record and merge CLIs to check exact test ownership, serial groups and report preservation.")
        impl.file("tests/e2e-selection.e2e.ts", purpose = "Checks deterministic exact selection and Windows command-length fallback through the wrapper.")
        impl.file("tests/compatibility-ci.e2e.ts", purpose = "Rejects incomplete, duplicate, failed or stale matrix evidence through the public compatibility CLI.")
        impl.file("tests/e2e-ci.e2e.ts", purpose = "Checks partition input identity and merged verification metadata binding for report, coverage and worktree inputs.")
        impl.file("tests/verification.e2e.ts", purpose = "Rejects mismatched behavior reports, coverage summaries, worktree inputs and incomplete QA evidence.")
        impl.file("scripts/tla/verification-lease.tla.ts", purpose = "Interleaves two lock owners with the production token-matching release policy.")
        impl.file("scripts/check-verification-models.ts", purpose = "Injects a non-owner release mutation into the shared model runner.")
    ]
    unverified = [
        impl.Gap { reason = "Offline matrix fixtures do not establish hosted GitHub scheduling or real compatibility outcomes. Catchable POSIX signals are distinct from Windows process termination or hard kills; an uncatchable termination leaves invalid metadata and may require identity-checked cleanup. Startup cancellation waits for bounded host startup before teardown. The lock model assumes exclusive atomic creation and no manual replacement of an active lock." }
    ]
}
