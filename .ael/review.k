import ael
import ael.impl
import ael.ref

ael.Invariant("review_matches_revision") {
    title = "Review decisions belong to the reviewed revision"
    statement = "Auto-merge requires an eligible current revision, a signed independent review with no unresolved findings, and successful main verification. Every changed test path must be green. Security review or incremental verification does not authorize automatic merging of a red-line change. Superseded evidence cannot justify a decision."
    category = "safety"
    scope = [ref.component("repository_scripts")]
}

impl.Bind(ref.invariant("review_matches_revision")) {
    verified_by = [
        impl.file("tests/cloud-signing.e2e.ts", purpose = "Binds the isolated cloud signer to the workflow attempt, eligible pull request and current base and head.")
        impl.file("tests/merge-checks.e2e.ts", purpose = "Requires successful Windows QA, host compatibility and CodeQL evidence for the reviewed head.")
        impl.file("tests/ocr-action.e2e.ts", purpose = "Rejects incomplete file coverage, stale revisions and mismatched review engines before signing.")
        impl.file("tests/verification.e2e.ts", purpose = "Rejects stale behavior reports, incomplete QA suites and missing credential checks.")
        impl.file("tests/independent-review.e2e.ts", purpose = "Rejects untrusted signatures, incomplete reports, scope substitution, missing roles and outdated revisions.")
        impl.file("tests/reviewer-queue.e2e.ts", purpose = "Checks the delivery gate or the isolated signer against simulated PR events without sending code to a provider.")
        impl.file("tests/delivery-guard.e2e.ts", purpose = "Checks trusted Git revisions and signed evidence against mixed paths, stale runs, stale heads and mismatched merge plans.")
        impl.file("tests/review-behavior-cli.e2e.ts", purpose = "Keeps classification read-only and requires a green-only decision and a final guard before remote merge.")
        impl.file("tests/delivery.e2e.ts", purpose = "Checks the delivery gate or the isolated signer against simulated PR events without sending code to a provider.")
        impl.file("scripts/tla/delivery.tla.ts", purpose = "Checks that missing review, stale identity, incomplete verification and main failure prevent delivery.")
        impl.file("scripts/check-delivery.ts", purpose = "Requires each bypass mutation to have a counterexample.")
        impl.file("scripts/tla-runner.ts", purpose = "Checks model compilation, state bounds, completed exploration and counterexamples.")
        impl.file("scripts/tla/review.tla.ts", purpose = "Interleaves review, target branch updates and merge decisions.")
        impl.file("scripts/check-review-model.ts", purpose = "Requires counterexamples for stale bases and bypassed cleanup vetoes.")
        impl.file("scripts/tla/adaptive.tla.ts", purpose = "Models review confidence, thresholds and bounded cleanup for current revisions.")
        impl.file("scripts/check-adaptive.ts", purpose = "Requires counterexamples for bypassed confidence, threshold, permission and revision checks.")
        impl.file("tests/review-quality.e2e.ts", purpose = "Exercises classification, Jev vetoes, bounded cleanup and concurrent edits in isolated repositories.")
        impl.file("tests/jev-selection.e2e.ts", purpose = "Verifies the model and endpoint of incremental selection and preserves smoke tests.")
        impl.file("tests/review-calibration.e2e.ts", purpose = "Limits history replay to eligible commits and excludes unverified outcomes from error rates.")
        impl.file("tests/review-position.e2e.ts", purpose = "Requires localized review evidence for changed risks and removed safeguards.")
        impl.file("tests/review-cards.e2e.ts", purpose = "Rejects obsolete PR identities and rerun artifacts before publishing.")
        impl.file("tests/review-diagnosis.e2e.ts", purpose = "Compares job logs and invalidates stale run evidence.")
        impl.file("tests/review-evidence.e2e.ts", purpose = "Scopes static analysis to allowed paths at the actual merge base and head.")
    ]
    unverified = [
        impl.Gap { reason = "Offline fixtures do not establish model accuracy or GitHub branch protection settings." }
    ]
}
