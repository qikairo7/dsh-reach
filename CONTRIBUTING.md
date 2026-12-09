# 参与贡献

[English](CONTRIBUTING.en.md) | 中文

DSH-Reach 是 DeepSeek Harness 的搜索与抓取插件。这份指南讲三件事：怎么报问题、怎么把仓库跑起来、改动到哪里看。

## 贡献方式

- 报 Bug：用 [Bug 报告模板](https://github.com/qikairo7/dsh-reach/issues/new?template=bug_report.yml) 提交，写清复现步骤和环境。
- 提功能：用 [功能请求模板](https://github.com/qikairo7/dsh-reach/issues/new?template=feature_request.yml) 提交，描述使用场景和期望的行为。
- 改文档：文档有错、缺例子或者看不懂，直接提 PR，或者开 issue 指出是哪一页、哪一句。
- 提交代码：修 Bug、加功能、改性能，先把本地环境跑起来。

用法问题先读[配置文档](CONFIGURATION.md)。

## 搭建本地环境

Fork 仓库，克隆你的 fork：

```bash
git clone https://github.com/YOUR_USERNAME/dsh-reach.git
cd dsh-reach
pnpm install --frozen-lockfile
pnpm check
```

检查与合入条件见[贡献规则](docs/rules/CONTRIBUTING.md)。想装进 DeepSeek Harness 试一试，按 [README](README.md) 的“装”一节做一次。

## 更多

- 提交流程与提交规范见[贡献规则](docs/rules/CONTRIBUTING.md)。
- 安全问题走[漏洞报告](.github/SECURITY.md)，不要开公开 issue。
- 行为准则见[行为准则](CODE_OF_CONDUCT.md)。
- 许可证见 [LICENSE](LICENSE)。
