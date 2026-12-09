# Contributing rules

English | [中文](CONTRIBUTING.md)

This file holds the stable rules for contributing. The submit flow, commit messages, and merge conditions are here. The [contributing guide](../../CONTRIBUTING.en.md) at the repository root only covers how to run the repository locally.

Issue entry points are in the [contributing guide](../../CONTRIBUTING.en.md).

## How to submit a change

1. Fork the repository.
2. Create a branch from `main`. Run `git switch -c fix/short-description`.
3. Make the change and run `pnpm check`.
4. Write the commit message. Write the title as described under Commit messages below. Write the verification stamp as the last line of the body.
5. Commit with `git commit -s`. Add a DCO sign-off to each commit.
6. Push the branch to your fork.
7. Open a pull request against `main` in this repository with a title in the same `类型(范围): 摘要` shape.
8. Wait for CI and a maintainer review. A maintainer merges it once CI passes and the review is approved.

This repository accepts pull requests from anyone. Once CI passes and a maintainer has reviewed the change, the maintainer squash-merges it into `main`. The commit keeps the author's attribution.

## Commit messages

Write the title as `类型(范围): 摘要`. The type is one of 修复, 功能, 优化, 重构, 文档, 维护, 验证. The scope is Chinese. It names the area the change touches. The summary is one sentence. Add an optional body. End with the verification stamp and the DCO sign-off as two adjacent lines:

```text
<类型>(<范围>): <摘要>

<body>

Verified-by: <what you ran>
Signed-off-by: Your Name <your-email@example.com>
```

Write the verification stamp as the last line of the body in the form `Verified-by: what you ran`, such as `pnpm check`, the gates you ran, or one real request. If you verified nothing, write `Verified-by: none` and the reason. CI warns on a pull request when a commit carries no such line.

### Type

The type word is one of seven Chinese words. English keywords stay as aliases. Both spellings are accepted. Both sort into the same release-note section.

| Type   | Use for                                    | English alias          |
| ------ | ------------------------------------------ | ---------------------- |
| `修复` | A bug fix                                  | `fix`                  |
| `功能` | A new feature                              | `feat`                 |
| `优化` | A performance improvement                  | `perf`                 |
| `重构` | A code change that keeps behavior the same | `refactor`             |
| `文档` | Documentation                              | `docs`                 |
| `维护` | Dependencies, build, and CI                | `chore`, `ci`, `build` |
| `验证` | Tests and gates                            | `test`                 |

### Scope

Write the scope in Chinese and name the area the change touches, such as `设置页`, `搜索路由`, `质量管线`, or `贡献指南`. A title that uses an English alias may keep a scope of lower-case letters, digits, and hyphens, such as `search-routing` or `deps-dev`.

### Examples

```text
功能(搜索路由): 新增按语言选择后端顺序
修复(设置页): 保存失败后重开设置页不再残留横幅
docs(contributing): rewrite the guide for the fork flow
```

### Release notes

Every commit sorts into one of four release-note sections by its type.

| Type                   | Section  |
| ---------------------- | -------- |
| `功能`                 | 新增功能 |
| `优化`, `重构`         | 体验优化 |
| `修复`                 | 问题修复 |
| `文档`, `维护`, `验证` | 其他变更 |

### DCO sign-off

Every commit needs a DCO sign-off, the line `Signed-off-by: Your Name <your-email@example.com>`. `git commit -s` adds it. A commit without the line is not merged.

## Checks before merge

Run `pnpm check` after a change. Exit code 0 is the finish line. Merge waits for every required CI check to pass and for a maintainer review.

## Code style

Code style and test conventions are in [AGENTS.md](../../AGENTS.md) at the repository root.

## Live verification

After changing the settings page, the host contract, or the outbound path, run live verification. See `node scripts/verify-live.mjs --help` for how to run it.

## Security

Do not open a public issue for a vulnerability. Report it through GitHub private vulnerability reporting, as described in [Security](https://github.com/qikairo7/dsh-reach/blob/main/.github/SECURITY.en.md).

## License

DSH-Reach uses the MIT license. A contribution is released under the same license, and there is no CLA. See [LICENSE](../../LICENSE).
