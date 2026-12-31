import ael
import ael.impl
import ael.ref

ael.Invariant("portable_maintenance_evidence") {
    title = "Maintenance evidence remains independently recoverable"
    statement = "Deployment and network inventories derive from implementation. Decision summaries preserve revision and discussion relationships without retaining raw text or authors. Offline recovery rejects invalid snapshots and never replaces existing destinations."
    category = "consistency"
    scope = [ref.component("repository_scripts")]
}

impl.Bind(ref.invariant("portable_maintenance_evidence")) {
    verified_by = [
        impl.file("tests/web-search-integration.e2e.ts", purpose = "Checks the generated topology and rejects unsafe drift.")
        impl.file("tests/web-search-integration.e2e.ts", purpose = "Recreates tagged Git and Wiki histories without a network connection and rejects damaged bundles.")
        impl.file("tests/web-search-integration.e2e.ts", purpose = "Checks pagination, record links, redaction, integrity and offline recovery of Forge records.")
    ]
    unverified = [
        impl.Gap { reason = "Snapshots cannot recover inaccessible or deleted records. Local checksums do not authenticate the publisher." }
    ]
}
