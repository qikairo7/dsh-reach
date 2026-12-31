import ael
import ael.impl
import ael.ref

ael.Invariant("sentry_telemetry_is_opt_in_and_scrubbed") {
    title = "Opt-in and scrubbed Sentry error reporting"
    statement = "No telemetry is sent when disabled. Reported envelopes go only to official Sentry ingest hosts over HTTPS and exclude secrets, raw URLs with credentials, user home paths, and expected rate-limit, timeout, or abort failures. Reporter failures never replace or swallow the original thrown error."
    category = "security"
    scope = [ref.component("sentry_telemetry"), ref.component("host_entry")]
}

impl.Bind(ref.invariant("sentry_telemetry_is_opt_in_and_scrubbed")) {
    verified_by = [
        impl.file("tests/security-boundaries.e2e.ts", purpose = "Verifies through the public plugin entry that telemetry is disabled by default, scrubs secrets when enabled, skips expected aborts, and isolates intake failures.")
    ]
}
