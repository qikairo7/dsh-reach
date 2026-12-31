# 为 DSH-Reach 选择 Clash 出口

什么时候读本文：需要为搜索或抓取 API 选择 Clash 代理出口、排查出口线路延迟或更新域名规则时阅读本文。先用同一条搜索和同一个公开网页比较候选线路，再为每个 API 主机选择出口。离你最近的节点可能很快建立连接，但搜索、渲染和回传正文仍可能很慢。优先看成功返回可用内容的比例，再看完整耗时。

## 在自己的电脑上配置

1. 在 Clash Verge Rev 中备份当前订阅的规则扩展和脚本，记下原来的策略组。确认内核处于规则模式，DSH 的流量会经过该内核。若 DSH 运行在另一台电脑或容器里，先查看实际发起请求的位置。
2. 打开「订阅」，右键当前订阅，进入「编辑规则」。先选一个要测试的主机。把下方第三列换成本机已有的策略组全名，再逐条添加到前置规则。直接测试可以使用 `DIRECT`。使用 YAML 扩展时，按客户端格式将规则加入现有列表，保留其他规则。
3. 保存并重新应用订阅。检查最终规则顺序，让精确的 `DOMAIN` 位于同域名的 `DOMAIN-SUFFIX`、通用分组和 `MATCH` 之前。增强脚本也能改变顺序，请以运行中的规则为准。
4. 在 DSH 中发起一次新请求，同时打开 Clash 的「连接」页。核对主机、实际命中的规则、策略组及最终出口。缓存命中不会产生新连接，已有长连接也可能沿用旧线路。

### 可复制的规则

下面是一次多地区实测选出的起点。地区名称都是占位符，需要换成自己的组名。只添加已启用且需要优化的服务。不要覆盖整份订阅，也不要把搜索结果中的任意网站加入 API 规则。

```text
DOMAIN,agent.tinyfish.ai,美国
DOMAIN,api.anysearch.com,日本
DOMAIN,api.crawl4ai.com,台湾
DOMAIN,api.exa.ai,香港
DOMAIN,api.fetch.tinyfish.ai,台湾
DOMAIN,api.firecrawl.dev,香港
DOMAIN,api.fxtwitter.com,DIRECT
DOMAIN,api.keenable.ai,台湾
DOMAIN,api.search.tinyfish.ai,台湾
DOMAIN,api.tavily.com,台湾
DOMAIN,developer.zhihu.com,DIRECT
DOMAIN,x.com,DIRECT
```

这些规则只匹配默认主机。自定义网关要单独核对实际域名与凭据策略。不要把官方 Key 转发给未经核实的代理服务。

## 怎么比较地区

- 选择直连和几个可用地区。在隔离的 DSH 配置里固定同一个来源，保持查询、网页、结果数量和认证方式相同。每个地区至少测 3 轮，交替测试顺序，避免某条线路总是受益于上游缓存。先检查可用额度，真实检索和抓取可能计费。
- 分开记录搜索、抓取、额度查询。统计有效响应次数、首字节时间、完整耗时的中位数和最慢一次。记录超时、限流、验证页或空正文，不能把快速失败计为成功。无凭据的 `HEAD` 返回 401、404 或 405 只能帮助检查连通性。
- 搜索和抓取共用主机时，普通域名规则看不到 HTTPS 路径。按自己更常用的操作选线路。TinyFish 的三个主机可以分别配置。额度查询很快也不能证明搜索很快。
- `CF-Ray`、`X-Amz-Cf-Pop` 等响应头可能标出接入点。同一个主机从不同出口访问，可能分别落在香港、东京和洛杉矶。接入点、节点标签和源站所在地是不同信息。没有供应商披露或其他可靠证据时，源站地区应记为未知。

## 核对请求类型

- AnySearch 使用 `/v1/search` 和 `/v1/extract`。Keenable 使用 `/v1/search` 和 `/v1/fetch`，匿名请求追加 `/public`。
- Exa 使用 `/search` 和 `/contents`。Tavily 使用 `/search` 和 `/extract`。
- Firecrawl 使用 `/v2/search` 和 `/v2/scrape`。Crawl4AI 使用 `/tools/search` 和 `/tools/scrape`。
- TinyFish 的搜索和抓取分别访问对应主机的根路径。`agent.tinyfish.ai` 只用于 `/v1/wallet` 额度查询。
- 知乎全网搜索和站内搜索分别使用 `/api/v1/content/global_search` 和 `/api/v1/content/zhihu_search`。
- Keenable、Tavily、Firecrawl 和知乎的额度查询与各自的业务请求共用主机。插件直接读取网页时连接的是目标网站，适用该网站自己的规则。
- X 登录态搜索和读取连接 `x.com`；FxEmbed 公开读取连接 `api.fxtwitter.com/status/<帖子 ID>`，可在网络需要时单独为该域名配置规则。

维护者可在仓库根目录运行 `node scripts/check-wiki.ts --hosts` 核对默认主机清单。

## 排查与恢复

找不到连接时，先核对 DSH 选择的来源、当前配置和是否命中缓存。要使用插件的自动选源，请将搜索和抓取都设为 `auto`。应用层直连仍可能经过系统 TUN。只设置浏览器代理不保证 DSH 进程使用它。

遇到私网或保留地址拦截时，检查系统解析、DNS 覆写和 fake-IP 配置。不要关闭插件的私网校验、绕过登录验证、解密 HTTPS 或把 Key 放入测试链接。分享诊断信息时只保留主机、地区、状态码和耗时。

如新规则导致访问失败，移除本次添加的精确规则或恢复备份，恢复原来的组选择并重新应用订阅。重新发起请求，确认连接已回到原路径。

参考 [Mihomo 规则文档](https://wiki.metacubex.one/config/rules/)和 [Clash Verge Rev 扩展配置](https://www.clashverge.dev/guide/extend.html)。
