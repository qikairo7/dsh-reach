# Contributing rules

English | [中文](CONTRIBUTING.md)

This file covers only the submit flow and merge conditions. The commit message format is in [Commit message format](COMMIT.en.md). The [contributing guide](../../CONTRIBUTING.en.md) at the repository root only covers how to run the repository locally.

Issue entry points are in the [contributing guide](../../CONTRIBUTING.en.md).

## How to submit a change

1. Fork the repository.
2. Create a branch from `main`. Run `git switch -c fix/short-description`.
3. Make the change and run `pnpm check`.
4. Write the commit message. The format is in [Commit message format](COMMIT.en.md). It covers the title shape and the verification stamp.
5. Commit with `git commit -s`. Add a DCO sign-off to each commit.
6. Push the branch to your fork.
7. Open a pull request against `main` in this repository with a title in the same `类型(范围): 摘要` shape.
8. Wait for CI and a maintainer review. A maintainer merges it once CI passes and the review is approved.

This repository accepts pull requests from anyone. Once CI passes and a maintainer has reviewed the change, the maintainer squash-merges it into `main`. The commit keeps the author's attribution.

## Flow scripts in this repository

Changes made in this repository go through two commands that perform the fixed steps. `pnpm pr:open` creates the child issue, sets it to the Task type, attaches it to the tracking issue, and opens the pull request. It prints the issue number, the pull request number, and both links. `pnpm pr:land` checks that the pull request is OPEN with `mergeStateStatus` CLEAN and green checks. It then merges as a squash locked to the head commit. The same command fast-forwards the local `main` afterwards.

```bash
pnpm pr:open --title '功能(范围): 摘要' --body-file body.md --label gates --milestone '里程碑名' --tracking 107 --branch fix/short-description
pnpm pr:land --pr 512 --body-file merge.md
pnpm pr:land --pr 512 --body-file merge.md --what-if
```

Add `--what-if` to `pr:land` to check without merging.

## Checks before merge

Run `pnpm check` after a change. Exit code 0 is the finish line. Merge waits for every required CI check to pass and for a maintainer review.

- Do not start a code review until lint, type checks, and tests pass.
- Write a failing test before fixing a defect, and keep it until the fix turns it green.
- Keep a pull request to at most 400 changed lines, or add a section titled `超出行数` with the overage reasons and red and green evidence.
- The reviewer's model vendor must differ from the author's vendor, so blind spots do not overlap.

## Code style

Code style and test conventions are in [AGENTS.md](../../AGENTS.md) at the repository root.

## Live verification

After changing the settings page, the host contract, or the outbound path, run live verification. See `node scripts/verify-live.mjs --help` for how to run it. UI smoke for `src/client/` changes runs `pnpm e2e:ui <session file>` (the same script's `--live` run prints the session file).

## Security

Do not open a public issue for a vulnerability. Report it through GitHub private vulnerability reporting, as described in [Security](https://github.com/qikairo7/dsh-reach/blob/main/.github/SECURITY.en.md).

## License

DSH-Reach uses the MIT license. A contribution is released under the same license, and there is no CLA. See [LICENSE](../../LICENSE).
