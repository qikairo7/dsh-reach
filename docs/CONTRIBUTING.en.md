# Contributing to DSH-Reach

English | [中文](../CONTRIBUTING.md)

DSH-Reach adds search and fetch backends to DeepSeek Harness. This guide covers how to report a problem, set up the repository, and submit a change.

## Ways to contribute

- Report a bug with the [bug report template](https://github.com/qikairo7/dsh-reach/issues/new?template=bug_report.yml). Include the steps to reproduce and your environment.
- Request a feature with the [feature request template](https://github.com/qikairo7/dsh-reach/issues/new?template=feature_request.yml). Describe the use case and the expected behavior.
- Improve the documentation. Open a pull request, or open an issue naming the page and the sentence.
- Contribute code. Fix a bug, add a feature, or improve performance. The flow is below.

For a usage question, read the [configuration reference](https://github.com/qikairo7/dsh-reach/blob/main/docs/configuration.en.md) first.

## Repository layout

```text
dsh-reach/
├── .github/
├── .i18n/
├── assets/
├── config/
├── docs/
├── locale/
├── scripts/
├── src/
├── AGENTS.md
├── CONTRIBUTING.md
├── LICENSE
└── README.md
```

`src/` holds the plugin source. `scripts/` holds the gate and documentation scripts. `docs/` holds the configuration reference, the security notes, the vulnerability policy, and the English documents. `config/` holds the build configuration and the bundle patch. `.i18n/` holds the bilingual pairing records. `locale/` holds the interface strings. `assets/` holds the README images and the icon. `.github/` holds the issue and pull request templates and the workflows.

## Prerequisites

<!-- gen:facts start -->

Requires DSH `>=0.2.2-rc.5 <0.4.0-0`, Node `^22.19.0 || >=24.0.0`, and pnpm 11.28.5.
<!-- gen:facts end -->

To try the plugin inside the host, install the `dsh` command.

## Set up a local development environment

Fork the repository, then clone your fork:

```bash
git clone https://github.com/YOUR_USERNAME/dsh-reach.git
cd dsh-reach
pnpm install --frozen-lockfile
pnpm check
```

When `pnpm check` exits with code 0, the environment is ready. It runs the type check, the build, the syntax check, lint, format, the invariant gates, and the documentation check.

To try the plugin inside DeepSeek Harness, follow "Install from source" in the README. The [configuration reference](https://github.com/qikairo7/dsh-reach/blob/main/docs/configuration.en.md) describes every field.

## Live verification

`scripts/verify-live.mjs` turns "start an isolated instance and see the settings page and the two tools inside a real host" into one command. It runs the two offline layers by default; start the instance only after touching the settings page or the host contract.

```bash
node scripts/verify-live.mjs
node scripts/verify-live.mjs --live
node scripts/verify-live.mjs --verdict VERIFIED --evidence evidence.md
node scripts/verify-live.mjs --teardown <session file>
```

- The default run executes `scripts/check-invariants.mjs` and `e2e/replay.mjs`, prints one "baseline, treatment, delta, threshold" line per check, and ends with `VERIFIED`, `NOT VERIFIED`, or `INCONCLUSIVE`; the exit codes are 0, 1, and 2.
- `--live` creates an isolated home under `%TEMP%\dsh-reach-verify\<claim>\`, builds and packs the plugin, installs it into the isolated profile, starts `dsh web --no-open --port 0`, and writes the address, process id, and temporary directory to a session file whose path it prints. The smoke list is `verify-live/features.mjs` beside the script.
- `--verdict` writes the evidence and the conclusion into the artifact directory; `--teardown` reads the port recorded in the session file first: it stops the instance by process id only while that port is still listening, and treats an already released port as "the instance is gone" without ending any process; it then removes the temporary directory and the artifact directory and checks the port is released. Missing `dsh`, an occupied port, and a missing package each report the reason and end with `INCONCLUSIVE`.

## Submit a change

1. Fork the repository.
2. Create a branch from `main`: `git switch -c fix/short-description`.
3. Make the change and run `pnpm check`.
4. Commit. Write the title as described under Commit messages below, write the verification stamp as the last line of the body, and sign off the commit with `git commit -s`.
5. Push the branch to your fork.
6. Open a pull request against `main` in this repository with a title in the same `类型(范围): 摘要` shape.
7. Wait for CI and a maintainer review. A maintainer merges it once CI passes and the review is approved.

This repository accepts pull requests from anyone. Once CI passes and a maintainer has reviewed the change, the maintainer squash-merges it into `main`, and the commit keeps the author's attribution.

## Commit messages

Write the title as `类型(范围): 摘要`: the type is one of 修复, 功能, 优化, 重构, 文档, 维护, 验证, the scope is Chinese and names the area the change touches, and the summary is one sentence. Add an optional body, and end with the verification stamp and the DCO sign-off as two adjacent lines:

```text
<类型>(<范围>): <摘要>

<body>

Verified-by: <what you ran>
Signed-off-by: Your Name <your-email@example.com>
```

Write the verification stamp as the last line of the body in the form `Verified-by: what you ran`, such as `pnpm check`, the gates you ran, or one real request. If you verified nothing, write `Verified-by: none` and the reason. CI warns on a pull request when a commit carries no such line. The review rules are in [review rules](REVIEW.en.md).

### type

The type word is one of seven Chinese words. English keywords stay as aliases for dependency bots and outside contributors; both spellings are accepted and sort into the same release-note section.

| Type   | Use for                                    | English alias          |
| ------ | ------------------------------------------ | ---------------------- |
| `修复` | A bug fix                                  | `fix`                  |
| `功能` | A new feature                              | `feat`                 |
| `优化` | A performance improvement                  | `perf`                 |
| `重构` | A code change that keeps behavior the same | `refactor`             |
| `文档` | Documentation                              | `docs`                 |
| `维护` | Dependencies, build, and CI                | `chore`, `ci`, `build` |
| `验证` | Tests and gates                            | `test`                 |

### scope

Write the scope in Chinese and name the area the change touches, such as `设置页`, `搜索路由`, `质量管线`, or `贡献指南`. A title that uses an English alias may keep a scope of lower-case letters, digits, and hyphens, such as `search-routing` or `deps-dev`.

### Examples

```text
功能(搜索路由): 新增按语言选择后端顺序
修复(设置页): 保存失败后重开设置页不再残留横幅
docs(contributing): rewrite the guide for the fork flow
```

### Release notes

`scripts/release-notes.mjs` sorts every commit into one of four release-note sections by its type.

| Type                   | Section  |
| ---------------------- | -------- |
| `功能`                 | 新增功能 |
| `优化`, `重构`         | 体验优化 |
| `修复`                 | 问题修复 |
| `文档`, `维护`, `验证` | 其他变更 |

## Code style

Sources are guarded by oxlint, prettier, and tsc, and every command runs inside `pnpm check`.

- Write no code comments. Express intent through names, functions, and types.
- Write no unit tests. Put behavior and functional tests in `e2e/`, follow real user paths, and prefer real endpoints to stubs.
- Back every conclusion with data from a real run, and compare before and after in a table.
- Run `pnpm docs:gen` after you change `src/catalog.ts` or `src/settings.ts`.
- Keep the documentation bilingual. Change both sides in one pull request.

## DCO sign-off

Every commit needs a DCO sign-off, the line `Signed-off-by: Your Name <your-email@example.com>`. `git commit -s` adds it. A commit without the line is not merged.

Check the name and address in Git before you commit:

```bash
git config user.name "Your Name"
git config user.email "your-email@example.com"
```

## Security

Do not open a public issue for a vulnerability. A credential leak, a private network bypass, or page content treated as instructions is a security issue. Report it through GitHub private vulnerability reporting, as described in [Security](https://github.com/qikairo7/dsh-reach/blob/main/docs/SECURITY.en.md). The [security notes](https://github.com/qikairo7/dsh-reach/blob/main/docs/SAFETY.en.md) list the hosts that receive queries and what the direct fetch blocks.

## License

DSH-Reach uses the MIT license. A contribution is released under the same license, and there is no CLA. See [LICENSE](../LICENSE).
