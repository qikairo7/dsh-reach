# Review rules

English | [中文](REVIEW.md)

This page is for reviewers and authors: what a review covers, how to write a finding, the shape of this repository, the 31 rules with the path mount table, and how findings are ranked and reported. Rules are read from `main`, and one review answers to one commit.

## How to read

A review looks at the new side of the diff only. Context is for intent: code the diff does not touch is not reviewed, and neither is the correctness of code the diff deletes. Every finding states three things: the trigger, the actual behavior, and the evidence (file and line, command output, or the result after an injection). A finding without evidence is downgraded or dropped instead of mixed into the conclusion.

No adversarial code review. The target is design problems and verifiable code problems, not a pass over every style choice. A false positive is dropped silently: an unrelated passing test does not refute a finding, and neither does one failed attempt prove one.

Run every diff with a real change through these 13 questions first:

1. Is there code judo, a smaller change that removes the whole problem.
2. Can it become fewer concepts, branches, or helper layers.
3. Does the local architecture get better or worse.
4. Does it add a branch where the abstraction is missing.
5. Does a cohesive module become more coupled, carry more state, or get harder to scan.
6. Does the logic sit in the right file and the right layer.
7. Does it push a file past a healthy size.
8. Does a repeated condition point at a missing model or helper.
9. Is the implementation directly readable, or does it lean on special cases and accidental control flow.
10. Does the abstraction earn its place, or is it only a wrapper.
11. Does it introduce casts, optionality, or an ad hoc object shape to hide a real invariant.
12. Does the logic live in the canonical layer, or does it slip past a boundary.
13. Is the orchestration more sequential than it needs to be, or less atomic.

A structural problem is a structural problem. Renaming it does not settle it; when a simpler idea exists, write it out instead of polishing the same idea a little cleaner.

Prefer these shapes when proposing a fix: delete a whole layer of indirection instead of polishing it, rearrange the state model until a condition disappears, move the ownership boundary so a feature becomes a natural extension of an existing abstraction, fold a special case into a default flow with fewer exceptions, extract a helper or a pure function, split a large file, move the feature logic behind its own abstraction, replace a condition chain with a typed model or explicit dispatch, separate orchestration from the work, merge duplicate branches, delete a wrapper that does not make the API clearer, reuse a canonical helper, make the type boundary explicit so control flow gets simpler, move the logic to the layer that already owns the concept, parallelize independent work, and regroup related updates into one atomic flow.

Order the output by these seven priorities:

1. Structural regression.
2. Missed large simplification.
3. Spaghetti branching.
4. Boundary and type contract.
5. File size and splitting.
6. Modularity and abstraction.
7. Readability.

When a large structural problem exists, do not bury it under low-value small findings.

Four grades: critical and high block, medium is recorded, low is dropped, and pure style never blocks.

The levels in the rule table map onto them: Block means must fix, Record means suggested, and a problem that existed before the diff counts as pre-existing.

### Reviewers

A reviewer is a subagent that did not write the change. It gets three inputs: the diff, the full text of the changed files, and the path and conclusion of the verification artifacts. It reads the rules from the main branch, reviews one concrete commit at a time, and binds the result to the commit. Findings go into three groups: must fix, suggested, and pre-existing; the third group does not block a merge.

| Item                | Rule                                                                                                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Input               | The diff, the full text of the changed files, and the path and conclusion of the verification artifacts                                                                                                |
| What it reads       | This page, read from the main branch; the findings of the previous round and past failures                                                                                                             |
| What it does        | Match the triggered rows of the rule tables; rerun the verification the author claims, or check its artifacts; follow cross-file impact to the end; see whether the structure got messier              |
| What it does not do | No nitpicking, no style reports, no defects imagined from the code, no half-finished conclusions, no subagents                                                                                         |
| Output              | Grouped into must fix, suggested, and pre-existing, ordered by structural regression, missed large simplification, branch and coupling growth, boundary and type contract, and file size and splitting |

## Terrain and the canonical layer

The top level of `src/` holds the host wiring and the shared layer: `index.ts` registers the plugin and the providers, `host.ts` owns address checks and the private-network decision, `http.ts` owns outbound requests and response reads, `deadline.ts` owns the time budget, `errors.ts` owns the error codes, `catalog.ts` and `settings.ts` own the backend list and the configuration, `quality.ts` and `providerRunner.ts` own the retrieval pipeline, `health.ts` registers the host routes, and `client/index.ts` is the settings page.

`src/providers/` is the retrieval pipeline: one file per backend, `router.ts` runs automatic search and automatic fetch, and `shared.ts` holds the request and result wrappers shared by providers. `src/tools/` holds the site tools, with X, Bilibili, and Xiaohongshu each carrying their own transport, signing, and normalization. `src/client/` is the interface and state of the settings page. `scripts/` holds the deterministic gates and the documentation generation. `e2e/` is behavior verification: `replay.mjs` runs the recorded fixtures, and `live.mjs` calls the real endpoints.

### Canonical helpers

| Helper                   | Location                  | Responsibility                                                                                          |
| ------------------------ | ------------------------- | ------------------------------------------------------------------------------------------------------- |
| `joinURL`                | `src/http.ts`             | Join a base URL and a path; a base that is not http(s) fails immediately                                |
| `readResponseText`       | `src/http.ts`             | Read a response body under a byte cap; overflow, cancellation, and timeout all map to a coded error     |
| `requestJSON`            | `src/http.ts`             | One outbound request, owning the timeout, the redirect policy, and JSON parsing                         |
| `requestText`            | `src/http.ts`             | The text mode of `requestJSON`                                                                          |
| `webError`               | `src/errors.ts`           | Build a `WebError` with a code; the host injects the error class                                        |
| `parseOrder`             | `src/settings.ts`         | Parse a backend order, drop unknown ids, and fall back to the default                                   |
| `assertPublicHttpUrl`    | `src/host.ts`             | Resolve a host and refuse private networks; return the address table to pin                             |
| `settingsKeyForProvider` | `src/catalog.ts`          | Look up the settings key of a provider id                                                               |
| `providerOperation`      | `src/providers/shared.ts` | The shared wrapper for one provider request: timeout, error mapping, and result mapping go through here |
| `attemptTimeoutMs`       | `src/deadline.ts`         | Cap one attempt's timeout by the remaining deadline                                                     |
| `createProviders`        | `src/index.ts`            | Build the provider instances from the catalog and wrap the keyed backends with multi-key rotation       |

### What is not a finding

- `unknown` on the host boundary: a value handed in by the host contract is narrowed at the entry; the narrowing itself is not an A09 type escape.
- Vendored code: `src/tools/xhs/static/` and `src/tools/x/static/` carry platform scripts and static data kept as upstream ships them; their style and abstraction are not reviewed.

## Quality bar and rule tables

The 31 rules fall into four classes: A, structure and maintainability, 11 rules from the thermo-nuclear review skill; B, correctness and async, 10 rules from the TypeScript rules of OpenCodeReview; C, safety and boundaries, 2 rules from the cross-language and general rules of OpenCodeReview; and D, this repository's incident rules, 8 rules.

Rules mount by path: expand the group for the path a change touches. The mount table is at the end of this section.

### A Structure and maintainability (11 rules)

| ID  | Rule                                                                                              | Trigger                                                                                                                                                             | How to check or verify                                                                                                                                                                                                                  | Level                                                 |
| --- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| A01 | When a new layer or a whole class of branches appears, look for the rearrangement that deletes it | A new helper layer, mode switch, group of conditions, or the same decision in 3 or more places                                                                      | Write the concrete shape of the fewest concepts left without the layer; let it pass only when that shape cannot be written                                                                                                              | Record; block when a whole layer can go               |
| A02 | A refactor that only moves code without removing a concept does not pass                          | Self-described refactor whose diff is mostly moves, extractions, and renames                                                                                        | Compare the number of concepts a reader carries before and after (modules, state, booleans, parameters); when nothing is removed, say what stays                                                                                        | Record                                                |
| A03 | A file does not move from under a thousand lines to over a thousand                               | The file reaches 1000 lines after the change while it was under 1000 before; or a new file lands at 1000 lines                                                      | `git show HEAD:<file>` for the line count before, compared with after; give the split point, or have the author write the structural reason. The corresponding gate is in Gate handover; this row leaves the table when that gate lands | Block                                                 |
| A04 | A special case does not go into an unrelated flow                                                 | A new condition lands in an existing general flow such as `router`, `providerRunner`, `http`, `clean`, or `quality`, and serves one feature only                    | Name the original duty of that function and the layer the condition belongs to; give the shape after it moves to its own module                                                                                                         | Block                                                 |
| A05 | One-off booleans, nullable modes, and switch parameters do not enter an existing control flow     | A new boolean parameter, optional parameter, or nullable mode with no more than 2 call sites                                                                        | Count the call sites; when a type or the default flow replaces it, require the replacement                                                                                                                                              | Record; block when one call site serves a single case |
| A06 | Thin wrappers, identity abstractions, and pure forwarding helpers are not accepted                | A new function body with a single call, parameters passed through unchanged, or the value returned as it came                                                       | Read the body; give the call shape after deleting it                                                                                                                                                                                    | Record                                                |
| A07 | Feature logic does not leak into the shared layer                                                 | A concrete provider name, site name, or site branch appears in a shared module (the top level of `src`, `providers/shared.ts`, `http.ts`)                           | Check the layer rules of `scripts/check-architecture.mjs` and name the layer that owns the logic, `src/providers/` or `src/tools/`                                                                                                      | Block                                                 |
| A08 | Reuse a canonical helper before proposing a new one                                               | A new function overlaps the duty of `joinURL`, `readResponseText`, `attemptTimeoutMs`, `webError`, `parseOrder`, `assertPublicHttpUrl`, or `settingsKeyForProvider` | Grep the existing function names and list the replacements; when a new function is truly needed, state the difference                                                                                                                   | Block                                                 |
| A09 | Casts, optionality, and ad hoc object shapes do not hide an invariant                             | A new `as`, `as unknown as`, `as any`, `@ts-ignore`, `Promise<unknown>` return, or optional parameter used to get around the type                                   | Name the entry where the real invariant narrows; break the return value and run tsc to see whether it reports                                                                                                                           | Block when an invariant is hidden                     |
| A10 | Independent work does not run in sequence, and related updates leave no half state                | Consecutive awaits with no dependency; or a multi-step state write that can fail midway                                                                             | List the dependencies and give the parallel shape; give the write order that makes the update atomic                                                                                                                                    | Record                                                |
| A11 | Logic lives in the right layer                                                                    | Logic used by one provider or tool lands in a shared file; or a provider imports `src/index.ts` backwards                                                           | Run B10 of `check-architecture` for the dependency direction, then judge which module owns the concept                                                                                                                                  | Block                                                 |

### B Correctness and async (10 rules)

| ID  | Rule                                                                    | Trigger                                                                                                                                 | How to check or verify                                                                                                                                   | Level                           |
| --- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| B01 | A failure is not swallowed into a success or an empty result            | A new catch returns null, an empty array, or an empty string; `catch {}`; or `?? default` covers a failure path                         | Inject one failure (break the upstream response or the parser) and confirm a WEB error is thrown instead of an empty result; a rethrow carries the cause | Block                           |
| B03 | Controllers, timers, and listeners are released on every reachable path | A new AbortController, setTimeout, setInterval, addEventListener, or stream read                                                        | Walk the success, throw, early-return, and cancellation paths; the error path needs a finally; run B3 of `check-fetch-safety`                            | Block                           |
| B04 | Fire-and-forget has to name who observes the failure                    | `void promise`, an empty catch, an async event callback without a catch, or a background refresh without a stop switch                  | Have the author name the sink the error reaches; no sink means block; a background refresh on the settings page needs a stop point                       | Block                           |
| B05 | A retry states the count, the backoff, the budget, and the cancellation | A new retry loop, retry parameter, or 429 or 5xx handling                                                                               | Check all four items one by one; confirm Retry-After is read (A9 of `check-fetch-safety` covers it)                                                      | Block                           |
| B06 | An async path does no synchronous IO and no long CPU work               | readFileSync, execSync, a large JSON.parse, or a long loop inside an async function                                                     | Switch to the async equivalent, or load it at startup; on a request or fetch path this always blocks                                                     | Record; block on a request path |
| B09 | Nested ternaries and long condition chains become a table or a dispatch | A ternary inside a ternary; 4 or more if/else branches deciding one enum                                                                | Give the lookup table, switch, or explicit dispatch shape                                                                                                | Record                          |
| B10 | External keys and message wording are right                             | A new or renamed settings key, provider id, catalog field, or error code; a misspelling in a log or an error message                    | Compare with the naming of the same family; run `pnpm docs:gen` and A11, A12 of `check-error-vocabulary`                                                 | Record                          |
| B11 | A critical path carries e2e coverage                                    | A new fallback branch, failure class, cancellation path, or provider parsing branch without a matching e2e case                         | Compare with `e2e/lib/cases.mjs`; add a replay case, write no unit test; run `pnpm e2e`                                                                  | Record                          |
| B12 | Configuration, URLs, and limits do not scatter into literals            | A complete URL, domain, limit, timeout, concurrency count, or secret literal in the diff (interface copy and e2e fixtures do not count) | Put URLs and limits into `src/catalog.ts` or a setting; secrets go through a credential reference; compare with C65, C66 of `check-architecture`         | Record; block for a secret      |
| B13 | Shared mutable state names its concurrency boundary                     | A new module-level Map or let, shared state read and written across an await, or a read-then-write                                      | Name the writer and the reader; give a serial queue or an atomic replacement; compare with restingUntil in `keyring` and the readings in `quotaStore`    | Record                          |

### C Safety and boundaries (2 rules)

| ID  | Rule                                                                          | Trigger                                                                                                                                         | How to check or verify                                                                                                                                                                                                          | Level |
| --- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| C04 | External data does not reach an execution or HTML context                     | A new eval, new Function, string setTimeout, document.write, prototype assignment, innerHTML, or dangerouslySetInnerHTML fed with external data | Sandbox isolation is pinned by C69 of `check-architecture`; the single dangerouslySetInnerHTML on the settings page renders the in-module LOGOS constant, and `Object.prototype.hasOwnProperty.call` is not prototype pollution | Block |
| C06 | CI workflows carry a timeout, least privilege, pins, and injection protection | A new or changed workflow under `.github/workflows/`                                                                                            | Check timeout-minutes and permissions per job; whether uses is pinned to a commit; whether `${{ github.event.* }}` goes straight into run                                                                                       | Block |

### D Repository incident rules (8 rules)

| ID  | Rule                                                                  | Trigger                                                                                             | How to check or verify                                                                                                                                                                                                                                                                                                 | Level  |
| --- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| D03 | A provider return type does not hide behind `Promise<unknown>`        | A provider method returns `Promise<unknown>`, or the code writes a double `as unknown as` assertion | Break the return value and run `pnpm check:types`; when tsc stays silent the type boundary has already failed. The corresponding gate is in Gate handover; this row leaves the table when that gate lands                                                                                                              | Block  |
| D04 | A gate that scans source code is fed adversarial input                | A new or changed gate that scans .ts or .mjs source with a regular expression                       | Feed a template string, a regex literal, a regex after `=>`, and a split across lines; run `check-syntax` and that gate                                                                                                                                                                                                | Block  |
| D06 | Invariant ids are unique across the repository                        | A new check-script case entry or invariant                                                          | Scan both registration forms across the repository (`invariant('ID'` and `['ID', fn]`); a duplicate id fails. The corresponding gate is in Gate handover; this row leaves the table when that gate lands                                                                                                               | Block  |
| D07 | Site profiles, user agents, tiers, and the transport stay in step     | A change to the X, Bilibili, or Xiaohongshu profile, user agent, tier, or transport                 | Run E1 to E4 and D22 of `check-provider-contract`; align the user agent with the tier; run `pnpm e2e:live` once with real credentials                                                                                                                                                                                  | Block  |
| D11 | Only erasable syntax, .ts imports, and the public AST                 | A new .ts file, or an interface from the TypeScript package                                         | `erasableSyntaxOnly` and `allowImportingTsExtensions` in tsconfig have to pass; only the declarations under `typescript/unstable/ast` in node_modules are used; no tsc or createProgram call                                                                                                                           | Block  |
| D12 | A gate script shares the infrastructure before it enters observe mode | A new `scripts/check-*.mjs`                                                                         | No local assertions, stubs, or registries outside the shared layer: `ok`, `same`, `equal`, `Skipped`, and `withRecordingFetch` live only in `scripts/gates-lib.mjs`. Its gate, `check-gate-helpers`, is in Gate handover and still in observe mode; this row leaves the table when that gate lands                     | Block  |
| D13 | Four compatibility questions                                          | A change to the settings spec, the cache-key shape, the recorded response shape, or a backend id    | Does the old configuration still load safely; does the old cache go stale (the cache is an in-process Map, cleared on restart, so the risk is a hot reload); does the old fixture still replay (run `pnpm e2e`); is the switch of the old id still there (grep the old id across the repository)                       | Block  |
| D14 | A new export has a user                                               | A new export in src                                                                                 | Look for a reference in src, e2e, and scripts; a gate-only export goes on the allowlist; `ANYSEARCH_DEFAULT_BASE_URL`, `COOKIE_DOMAIN`, `EXA_DEFAULT_BASE_URL`, and `KEENABLE_DEFAULT_BASE_URL` have no reference anywhere. The corresponding gate is in Gate handover; this row leaves the table when that gate lands | Record |

### Gate handover

These five rows duplicate deterministic gates: when a gate lands, its row leaves the rule table, and the table drops from 31 rules to 26.

| Rule | Gate                                     | What the gate owns                                                                                       |
| ---- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| A03  | Thousand-line ratchet (observe mode)     | Files over the line stay frozen at their current size, and every other file stays at or under 1000 lines |
| D03  | Provider type exit (observe mode)        | Provider methods do not return `Promise<unknown>`                                                        |
| D06  | Unique ids (observe mode)                | Case ids are unique across the repository in both registration forms                                     |
| D12  | Duplicate gate assertions (observe mode) | No local assertions, stubs, or registries outside the shared layer                                       |
| D14  | Orphan exports (observe mode)            | A src export has a user in src or e2e; a gate-only export goes on the allowlist                          |

### Mount rules by path

| Path pattern                                                                                             | Rules to mount                                                                                  |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `src/providers/**`                                                                                       | A04 A07 A08 A11 B01 B05 B12 D03 D07                                                             |
| `src/tools/**` (x, bili, xhs)                                                                            | A07 A11 B01 B03 C04 D07                                                                         |
| `src/http.ts`, `src/pinnedFetch.ts`, `src/host.ts`, `src/deadline.ts`                                    | B03 B05 B06                                                                                     |
| `src/client/**`                                                                                          | A03 A05 A09 B04 B09 C04                                                                         |
| `src/settings.ts`, `src/catalog.ts`, `src/roles.ts`                                                      | A08 B10 B12 D13 D14                                                                             |
| `src/keyring.ts`, `src/credentials.ts`                                                                   | B05 B13 D13                                                                                     |
| `src/quality.ts`, `src/providerRunner.ts`, `src/providers/router.ts`, `src/health.ts`, `src/realtime.ts` | A01 A02 A04 A10 A11 B01 B04 B05 B13                                                             |
| `scripts/check-*.mjs`, `scripts/helpers/**`                                                              | D04 D06 D12                                                                                     |
| `e2e/**` (lib, fixtures)                                                                                 | B11 D13                                                                                         |
| `.github/workflows/**`                                                                                   | C06                                                                                             |
| `docs/**`, `README.md`, `AGENTS.md`, `CONTRIBUTING.md`                                                   | Review those by How to read alone; the documents themselves are held by the documentation gates |
| `config/cordis.patch.yml`                                                                                | A provider id clash is pinned by C131 to C133 of `check-host-constraints`                       |
| `src/**`                                                                                                 | A06 A09 A10 D11                                                                                 |
| `config/**`                                                                                              | D11                                                                                             |
| `scripts/**`                                                                                             | A03 A06 D12                                                                                     |

Repository root files (`package.json`, `pnpm-lock.yaml`, `.i18n/`, and so on) are not grouped; judge a change there case by case against How to read.

## Severity and output

Must fix covers correctness, safety, and structural regression. Suggested covers readability and a small simplification; it is recorded and does not block a merge. Pure style is not collected.

Every finding states the file and line, the class, the severity, the evidence, and the suggested action. Write the large structural problem first, then the boundary and type contract, then readability; do not bury a large problem under small ones.

The output has three groups: must fix, suggested, and pre-existing. A pre-existing problem does not block a merge.
