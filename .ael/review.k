import ael
import ael.impl
import ael.ref

ael.Invariant("review_policy_is_trusted_and_bounded") {
    title = "Review policy is trusted, concise, and honest"
    statement = "REVIEW.md stays within 60 lines and records trusted-base review, owner-scoped R3 authorization, deterministic admission, and write rules: R0 is limited to provably deterministic generated, harmless changes that pass deterministic checks, are verified live against the trusted baseline, and do not match R1, R2, or R3; only R0 may write, through explicit --apply on trusted local main after live verification passes. R1 only evaluates eligibility for independent valid approval of the current exact SHA by a real person with repository write permission who did not implement the change, plus deterministic evidence; independent approval identities are not configured, so eligibility assessment does not mean configured identities or completed server-side approval. Because GitHub does not enforce approvals server-side, approval withdrawal creates a race; current R1 --apply is always blocked with or without approval and performs no write. R2 and R3 are blocked, never run automatically, and use the manual process. Native auto-merge stays disabled. Merge writes occur only through explicit execution of scripts/pr-review/auto-merge.ts on trusted local main, read-only by default, and only for R0 when the exact commit satisfies every applicable condition; this is not an unattended cloud service. GitHub Actions merge-gate.ts stays read-only without write permission, and Actions always refuses --apply. PR-body, model self-report, author or commit signature approval, incomplete OCR and HTTP 429 evidence are refused. Pull request event feedback is advisory and trusted workflow_run checks live metadata, exact SHA, and trusted base."
    category = "safety"
    scope = [ref.component("repository_scripts")]
}

impl.Bind(ref.invariant("review_policy_is_trusted_and_bounded")) {
    verified_by = [
        impl.file("tests/release-and-contract-smoke.e2e.ts", purpose = "Checks REVIEW.md coverage and verifies the document checker accepts 60 lines and rejects 61 lines in an isolated repository.")
        impl.file("tests/pr-review-governance.e2e.ts", purpose = "Checks that pull_request jobs only produce read-only feedback and trusted workflow_run jobs verify live PR API data and exact head and base without granting write permission.")
    ]
    unverified = [
        impl.Gap { reason = "Remote GitHub behavior, local merge executor writes against GitHub, branch protection, independent approver adherence, trusted-base retrieval, OCR/429 rejection, and R3 owner authorization are not fully reproduced by local static assertions." }
    ]
}
