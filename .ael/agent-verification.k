import ael
import ael.impl
import ael.ref

ael.Component("agent_verification") {
    title = "Agent verification"
    statement = "Runs agent-driven desktop user flows against an isolated DSH host and replays confirmed actions without model access."
    preserves = [
        ref.invariant("agent_e2e_replay_is_deterministic")
        ref.invariant("model_tools_public_flows")
    ]
    uses = [
        ref.component("verification_support")
    ]
}

impl.Bind(ref.component("agent_verification")) {
    owns = [
        impl.glob("tests/**/*.e2e.ts")
        impl.glob("tests/support/**")
        impl.glob("e2e.config.ts")
        impl.glob("scripts/e2e-*.ts")
    ]
}

ael.Invariant("agent_e2e_replay_is_deterministic") {
    title = "Agent E2E replay is deterministic"
    statement = "Confirmed agent actions replay in CI without external model access and stale or missing recordings fail closed."
    scope = [ref.component("agent_verification")]
}

impl.Bind(ref.invariant("agent_e2e_replay_is_deterministic")) {
    verified_by = [
        impl.file("tests/settings.e2e.ts", purpose = "Opens an isolated desktop settings page and verifies persisted user changes after browser reloads.")
    ]
    unverified = [
        impl.Gap { reason = "CI replay does not measure live model quality, external provider availability, external DNS or manual visual judgement. Live runs and real-provider acceptance are recorded separately." }
    ]
}

ael.Invariant("settings_persist_after_reload") {
    title = "Settings persist after reload"
    statement = "Saved settings remain readable after a browser reload without changing unrelated service capabilities."
    scope = [ref.component("settings_page")]
}

impl.Bind(ref.invariant("settings_persist_after_reload")) {
    verified_by = [
        impl.file("tests/settings.e2e.ts", purpose = "Saves fast fallbacks and the second service capability, reloads the browser, and checks the values and the first service remain correct.")
    ]
}

ael.Invariant("model_tools_public_flows") {
    title = "Model tools support public user flows"
    statement = "Real DSH sessions expose web_search and web_fetch, return usable public results and reject loopback targets before dispatch."
    scope = [ref.component("agent_verification")]
}

impl.Bind(ref.invariant("model_tools_public_flows")) {
    verified_by = [
        impl.file("tests/web-tools.e2e.ts", purpose = "Drives real DSH conversations through web_fetch and web_search and checks public results, official sources and loopback refusal.")
    ]
    unverified = [
        impl.Gap { reason = "The deterministic mock replaces model decisions only. Live model quality, provider availability and real account billing require separate live acceptance." }
    ]
}
