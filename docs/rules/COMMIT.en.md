# Commit message format

English | [中文](COMMIT.md)

This page is the reference for commit messages. It covers the title shape, the type table, scope, examples, release-note sections, and sign-off. For the submit flow, see [Contributing rules](CONTRIBUTING.en.md).

## Title format

Write the title as `类型(范围): 摘要`. The type is one of 修复, 功能, 优化, 重构, 文档, 维护, 验证. The scope is Chinese. It names the area the change touches. The summary is one sentence. Add an optional body. End with the verification stamp and the DCO sign-off as two adjacent lines:

```text
<类型>(<范围>): <摘要>

<body>

Verified-by: <what you ran>
Signed-off-by: Your Name <your-email@example.com>
```

Write the verification stamp as the last line of the body in the form `Verified-by: what you ran`. Examples are `pnpm check`, the gates you ran, or one real request. If you verified nothing, write `Verified-by: none` and the reason. CI warns on a pull request when a commit carries no such line.

## Type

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

The type decides the version: marking a change `功能` bumps the minor version, so internal changes such as gates, check scripts, and the code map use `验证`, not `功能`.

## Scope

Write the scope in Chinese and name the area the change touches, such as `设置页`, `搜索路由`, `质量管线`, or `贡献指南`. A title that uses an English alias may keep a scope of lower-case letters, digits, and hyphens, such as `search-routing` or `deps-dev`.

## Examples

```text
功能(搜索路由): 新增按语言选择后端顺序
修复(设置页): 保存失败后重开设置页不再残留横幅
docs(contributing): rewrite the guide for the fork flow
```

## Release notes

Every commit sorts into one of four release-note sections by its type.

| Type                   | Section  |
| ---------------------- | -------- |
| `功能`                 | 新增功能 |
| `优化`, `重构`         | 体验优化 |
| `修复`                 | 问题修复 |
| `文档`, `维护`, `验证` | 其他变更 |

## DCO sign-off

Every commit needs a DCO sign-off, the line `Signed-off-by: Your Name <your-email@example.com>`. `git commit -s` adds it. A commit without the line is not merged.
