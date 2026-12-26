import ael
import ael.impl
import ael.ref

ael.Invariant("review_matches_revision") {
    title = "Review decisions belong to the reviewed revision"
    statement = "Auto-merge requires an eligible current revision, a passing review without pending cleanup, and successful main verification. Routine exceptions require full E2E. Superseded evidence cannot justify a decision."
    category = "safety"
    scope = [ref.component("repository_scripts")]
}

impl.Bind(ref.invariant("review_matches_revision")) {
    verified_by = [
        impl.file("scripts/tla/review.tla.ts", purpose = "Interleaves review, target branch updates and merge decisions.")
        impl.file("scripts/check-review-model.ts", purpose = "Requires counterexamples for stale bases and bypassed cleanup vetoes.")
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
