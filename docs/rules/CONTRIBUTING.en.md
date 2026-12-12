# Contributing rules

English | [中文](CONTRIBUTING.md)

This file covers only the submit flow and merge conditions. The commit message format is in [Commit message format](COMMIT.en.md). The [contributing guide](../../CONTRIBUTING.en.md) at the repository root only covers how to run the repository locally.

Issue entry points are in the [contributing guide](../../CONTRIBUTING.en.md).

## Three channels

A change is judged by what a mistake in it would cost, so pick the channel before the first edit. The channel is set by the `internal` label on the pull request. The person who opens the pull request decides, and an unclear case goes to the high-risk channel.

- The internal channel holds internal work only: extra tests, extra proposition notes, dead code removal, and typo fixes in docs.
- The public channel holds user-visible changes, public contracts, releases, and rule changes.
- The high-risk channel touches a high-risk surface. A change that fits two channels takes the higher one.

High-risk surfaces:

- Outbound requests and fetch exits.
- Credentials and keys.
- Settings page state and the host contract.
- Concurrency, caches, and quotas.
- Routing tables.
- Release and publish scripts.
- The `scripts/check-*.mjs` gate scripts themselves.
- The rule documents under `docs/rules/`.

| Step               | Internal                                                           | Public                                        | High risk                                                                      |
| ------------------ | ------------------------------------------------------------------ | --------------------------------------------- | ------------------------------------------------------------------------------ |
| Typical work       | extra tests, extra proposition notes, dead code removal, doc typos | new behavior, settings, error codes, releases | outbound requests, credentials, concurrency, settings page state, gate scripts |
| Child issue        | no                                                                 | yes                                           | yes                                                                            |
| Pull request body  | user-visible changes and verification                              | plus description and independent review       | plus risk                                                                      |
| Independent review | no, a maintainer reads the diff                                    | yes                                           | yes                                                                            |
| Live verification  | no                                                                 | when needed                                   | on runtime surfaces                                                            |
| Batching           | one pull request per day                                           | no batching                                   | no batching                                                                    |

On the internal channel a maintainer reads the diff and checks three things. The change stays inside that channel, every assertion was really run, and no high-risk edit rides along. A high-risk edit sends the change back to the public channel.

## How to submit a change

1. Outside contributors fork the repository first. A maintainer creates the branch from `main` and pushes it to this repository.
2. Create a branch from `main`. Run `git switch -c fix/short-description`.
3. Make the change and run `pnpm check`.
4. Write the commit message. The format is in [Commit message format](COMMIT.en.md). It covers the title shape and the verification stamp.
5. Commit with `git commit -s`. Add a DCO sign-off to each commit.
6. Push the branch to your fork or to this repository.
7. Open a pull request against `main` in this repository with a title in the same `类型(范围): 摘要` shape.
8. Before the merge, finish what the channel requires. The public and high-risk channels open a child issue and ask for an independent review, and the high-risk channel also runs live verification. On the internal channel a maintainer reads the diff. The merge is a squash and keeps the author's attribution.

This repository accepts pull requests from anyone. Once the required checks pass and the channel steps are done, a maintainer squash-merges the change into `main`.

## Flow scripts in this repository

Changes made in this repository go through two commands.

- `pnpm pr:open --title <标题> --body-file <文件> --label <标签> --milestone <里程碑名> --tracking <跟踪议题号> --branch <分支名>` creates the child issue, sets it to the Task type, attaches it to the tracking issue, and opens the pull request.
- `pnpm pr:land --pr <PR 号> --body-file <合入正文> [--what-if]` checks OPEN, CLEAN, and green checks, then merges as a squash locked to the head commit and fast-forwards the local `main`.

On the internal channel the first command takes `--internal` instead. The script adds the `internal` label and skips the child issue, the Task type, and the tracking issue. The body carries no `Closes` line, and the tracking issue number may be left out.

## Checks before merge

Run `pnpm check` after a change. Exit code 0 is the finish line. Merge waits for every required CI check to pass and for the channel steps to finish.

- Do not start a code review until lint, type checks, and tests pass.
- Write a failing test before fixing a defect, and keep it until the fix turns it green.
- Keep a pull request to at most 400 changed lines, and code counts. Changes under `e2e/` and `test/` and the three generated documents do not count: `docs/requirements/GLOSSARY.md`, `docs/requirements/SAFETY.md` and `docs/requirements/SAFETY.en.md`. `CODE-MAP.md`, `PROPOSITIONS.md`, lock files, and pairing records do not count either. When the count still exceeds the limit, add a section titled `超出行数` with the reasons and the red and green evidence.
- The reviewer's model vendor must differ from the author's vendor, so blind spots do not overlap.

## Code style

Code style and test conventions are in [AGENTS.md](../../AGENTS.md) at the repository root.

## Live verification

A runtime surface needs live verification. The runtime surfaces are the settings page, the host contract, outbound requests and fetch, credentials and keys, concurrency, caches and quotas, routing tables, and release scripts. Start an isolated instance with `node scripts/verify-live.mjs --live`, add `pnpm e2e:ui <session file>` when the settings page changes, and get all three smoke runs through. Then paste the result into the verification section of the pull request. Changes to docs, rule text, or gate scripts skip it. See `node scripts/verify-live.mjs --help` for how to run it.

## Security

Do not open a public issue for a vulnerability. Report it through GitHub private vulnerability reporting, as described in [Security](https://github.com/qikairo7/dsh-reach/blob/main/.github/SECURITY.en.md).

## License

DSH-Reach uses the MIT license. A contribution is released under the same license, and there is no CLA. See [LICENSE](../../LICENSE).
