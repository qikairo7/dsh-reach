### GitHub 仓库元信息

[仓库首页](https://github.com/qikairo7/dsh-reach)展示当前描述、主题和主页设置。维护者可以在仓库目录中用 GitHub CLI 核对线上值。

```sh
gh repo view --json description,repositoryTopics,homepageUrl
```

#### 维护原则

- 描述中写明产品名、DeepSeek Harness、`web_search` 和 `web_fetch`，说明如何免密钥体验。
- 主题围绕宿主、语言、核心能力和使用场景选择，避免堆叠无关热词。
- 主页建议指向 [README](https://github.com/qikairo7/dsh-reach#readme)。调整徽章前，核对 [包元信息](../package.json)、CI 结果和[包验证脚本](../scripts/verify-dshq.ts)。

#### 读者入口

初次安装请看[使用说明](https://github.com/qikairo7/dsh-reach/wiki/Usage)。调整来源前，先查[配置参考](https://github.com/qikairo7/dsh-reach/wiki/Configuration)和[安全边界](https://github.com/qikairo7/dsh-reach/wiki/Safety)。
