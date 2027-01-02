import ael
import ael.impl
import ael.ref

ael.Invariant("review_policy_is_trusted_and_bounded") {
    title = "Review policy is trusted, concise, and honest"
    statement = "REVIEW.md stays within 60 lines and records trusted-base review, bounded decisions, diff reverse-checks, behavior and security review, refusal of incomplete OCR or HTTP 429 evidence, and R3 human authorization without claiming automated enforcement."
    category = "safety"
    scope = [ref.component("repository_scripts")]
}

impl.Bind(ref.invariant("review_policy_is_trusted_and_bounded")) {
    verified_by = [
        impl.file("tests/release-and-contract-smoke.e2e.ts", purpose = "Checks REVIEW.md coverage and verifies the document checker accepts 60 lines and rejects 61 lines in an isolated repository.")
    ]
    unverified = [
        impl.Gap { reason = "Independent reviewer adherence, trusted-base retrieval, OCR/429 rejection, and R3 human authorization are procedural controls, not automated gates in this repository." }
    ]
}
