# 操作指南

[English](GUIDE.en.md) | 中文

这页一步一步带你装上插件、配好凭据、打开登录态来源、提高摘要上限并升级。每一步做完都能看到一个可见的结果。字段、默认值与路由规则的说明在[配置参考](CONFIGURATION.md)。

## 装上插件

先看[README](README.md)“装”一节的版本范围，确认本机满足。

1. 从源码安装。在终端里依次跑下面三条命令：

```
git clone https://github.com/qikairo7/dsh-reach.git
cd dsh-reach && pnpm install --frozen-lockfile
dsh plugin --profile web add .
```

看到：三条命令都成功退出。安装时可能回一句 peer 依赖警告，因为 cordis、dsh-web 这些包由宿主提供，可以忽略。

2. 或从 Release 下载安装包。跑 `dsh plugin --profile web add <安装包路径>`。

看到：同一句成功回执。

3. 重启 DSH。打开“插件 > 已安装插件”。

看到：列表里出现“DSH-Reach”。

4. 打开 DSH-Reach 详情页，看“后端与凭据”卡。

看到：来源逐行出现。

让 agent 帮你装。把下面这句话发给已经装好 DSH 的 agent：

> 从源码装上 DSH-Reach：git clone https://github.com/qikairo7/dsh-reach.git。进目录跑 pnpm install --frozen-lockfile，再跑 dsh plugin --profile web add .。重启 DSH，最后在“插件 > 已安装插件”里确认 DSH-Reach 在列表中、详情页能打开。

看到：agent 回复确认重启完成，且详情页能打开。

## 配置凭据

打开详情页的“后端与凭据”卡。看到：每行一个后端，需要 Key 的行有密钥框。

1. 把各家的 Key 粘进对应密钥框，点保存。

看到：密钥框变空。已存的 Key 不回显，这是正常的。重填会覆盖旧值。

2. 把浏览器导出的整段 Cookie 粘进 `x`、`bilibili` 或 `xhs` 的 Cookie 框。整段放在一行里，分号和空格照原样保留。点保存。

看到：保存成功。只粘其中一个值会认证失败。

3. 点某一行的验证按钮。能搜索的行写“验证搜索”，只做抓取的行写“验证抓取”。

看到：行状态写“搜索已验证”或“抓取已验证”。

4. 点有“查额度”按钮的行。

看到：剩余额度数字。没有这个按钮的行本来就没有公开的额度接口。

5. 需要多把 Key 时，在多出的密钥框里依次填入。

看到：验证回包注明用的是第几把 Key。第 1 把填错、第 2 把兜底答话时，不会再看着像刚填的那把是对的。

在持续集成里给环境变量时，不用填密钥框，直接给同名环境变量。看到：界面里填过的优先；没填时读环境变量。解析顺序的说明在[配置参考](CONFIGURATION.md)。

保存被拒绝时，页面给出错误提示。能区分的情况写明是哪一种，分不清时只提示检查填写的值。整数项填错小数会当场标无效，保存按钮禁用。提示只属于当前这次打开的页面，关掉即消失。改动字段或保存成功才清。

## 打开登录态来源

1. 在设置页把 X、B 站或小红书那行的开关打开。

看到：开关状态变为开。

2. 把浏览器导出的整段登录 Cookie 粘进对应 Cookie 框并保存。

看到：保存成功。

3. 发一条带站点算子的查询。X 用 `site:x.com`，B 站用 `site:bilibili.com`，小红书用 `site:xiaohongshu.com`。

看到：结果来自该站。不带算子的查询不走这条路。关着时带算子也不生效。

这些来源有条款风险，结论见[安全边界](docs/requirements/SAFETY.md)。

## 提高 web_search 摘要上限

`web_search` 每条摘要的上限归宿主包 `dsh-tool-web` 的 `searchSummaryMaxChars`，默认 800 字符，以宿主文档为准。同包的 `fetchMaxOutputChars` 默认 200,000，以宿主文档为准。它与摘要上限是两件事。本插件设置页里的 `maxSnippetChars` 管插件喂给结果的摘要长度，改不了工具输出上限。

1. 拿现成的清单。用 `dsh <profile> --dump-config`，输出里找 `- id: preset-standard`。

看到：输出里有 preset-standard 这一段。

先注意：按 id 打补丁是整键替换。给这个条目写 `config` 时，`plugins` 这一整段会被换成你写的版本，旧子项先卸载，不做逐项深合并。所以下面这一步要把 preset 的 `plugins` 列表整段抄过去，只在 `tool-web` 那一段加上上限。

2. 把它的 `plugins` 整段复制进 profile 的 `cordis.patch.yml`，或复制进 `--patch` 指定的覆盖文件。

看到：文件里出现 preset-standard 整段。

3. 把 `tool-web` 的 `config` 改成下面这样。2000 是你要的上限。

```yaml
- id: preset-standard
  config:
    plugins:
      # Copy the rest from --dump-config; only the tool-web entry is shown here.
      - id: tool-web
        name: '@deepseek-ai/dsh-tool-web'
        config:
          fetch: true
          searchTimeoutMs: 60000
          searchSummaryMaxChars: 2000
```

看到：文件里 tool-web 段带有这一行。

4. 核对。不启动实例，跑 `dsh web --patch ./cordis.patch.yml --dump-config`。

看到：输出里 `- id: preset-standard` 段的 `tool-web` 出现 `searchSummaryMaxChars: 2000`。

5. 重启实例。

看到：新上限生效。

覆盖层的合成顺序是：各 bundle 的 patch，然后 profile 自己的 `cordis.patch.yml`。之后是 `$DSH_HOME/cordis.patch.yml`，机器级，压过 profile 层，`$DSH_HOME` 默认是 `~/.dsh`。最后是命令行 `--patch` 按参数顺序叠加。放在后面的一层赢。

## 升级

1. 升 DSH 本体前，先看 README“装”一节的版本范围。

看到：版本在范围内。

2. 在检出里 `git pull`，再跑一遍 `dsh plugin --profile web add .`。

看到：成功回执。

3. 重启 DSH，打开详情页确认。

看到：DSH-Reach 还在列表里，详情页能打开。
