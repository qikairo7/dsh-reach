# 命题清单

由 `scripts/gen-propositions.mjs` 从门禁脚本里的用例编号与 `scripts/proposition-labels.json` 生成，不要手改。
改了说明或增删用例后跑 `node scripts/gen-propositions.mjs --write` 重新生成。
`pnpm docs:check` 会用 `--check` 验新鲜度。

共 474 条命题：手写说明 118 条，待补 356 条。待补条数只降不升，新加用例必须同时补一句说明。
要查一个文件依赖谁，见[代码地图](CODE-MAP.md)。

| 编号         | 说明                                                                                                                               | 所在脚本                                   |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| A1           | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| A2           | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| A3           | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| A4           | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| A5           | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| A6           | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| A7           | 读环境变量与宿主配置只允许出现在凭据与宿主两个文件里。                                                                             | scripts/check-architecture.mjs             |
| A8           | （待补）                                                                                                                           | scripts/check-error-vocabulary.mjs         |
| A9           | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| A10/C68      | （待补）                                                                                                                           | scripts/check-architecture.mjs             |
| A11          | （待补）                                                                                                                           | scripts/check-error-vocabulary.mjs         |
| A12          | （待补）                                                                                                                           | scripts/check-error-vocabulary.mjs         |
| A13          | 只有落在回退名单里的失败才换下一家，名单外的失败原样抛出，终止类错误一次都不换。                                                   | scripts/check-routing-tables.mjs           |
| A14          | （待补）                                                                                                                           | scripts/check-error-vocabulary.mjs         |
| A15          | （待补）                                                                                                                           | scripts/check-error-vocabulary.mjs         |
| A16          | （待补）                                                                                                                           | scripts/check-settings-spec.mjs            |
| A17          | （待补）                                                                                                                           | scripts/check-settings-spec.mjs            |
| A18          | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| A19          | （待补）                                                                                                                           | scripts/check-settings-spec.mjs            |
| A20          | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| A21          | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| A22          | 目录里每家后端都声明编号、能力、档位、操作符与设置键五个字段，新闻加成只归一家且取值固定。                                         | scripts/check-routing-tables.mjs           |
| A23          | 后端声明的额外能力必须真的实现，只在实现时才暴露，调用前先探测。                                                                   | scripts/check-routing-tables.mjs           |
| B1           | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| B2           | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| B3           | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| B4           | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| B5           | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| B6           | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| B7           | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| B8           | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| B9           | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| B10          | 分层只许单向依赖，共享层不依赖管线与入口，管线不依赖入口。                                                                         | scripts/check-architecture.mjs             |
| B10_OUTBOUND | （待补）                                                                                                                           | scripts/check-architecture.mjs             |
| B11          | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| C1           | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| C2           | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| C4           | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| C5           | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| C6           | 影响结果的所有设置都进缓存指纹，改任一设置就换一条缓存。                                                                           | scripts/check-cache-keys.mjs               |
| C7           | 缓存时长与容量不进指纹，搜索与抓取各有自己的键，抓取键还带实际后端顺序。                                                           | scripts/check-cache-keys.mjs               |
| C8           | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| C9           | 只有额度与鉴权类失败换下一把 Key，其余失败原样抛出，按 HTTP 状态换 Key 的表也固定。                                                | scripts/check-keyref-ring.mjs              |
| C10          | Key 环在第一个缺口处停下，连续编号的引用按顺序读全，解不出的引用不算候选。                                                         | scripts/check-keyref-ring.mjs              |
| C11          | 单把 Key 的冷却会反映到后端是否可用，只要还有一把能答就仍算可用。                                                                  | scripts/check-keyref-ring.mjs              |
| C12          | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| C13          | （待补）                                                                                                                           | scripts/check-error-vocabulary.mjs         |
| C14          | 私网与保留地址在发出请求前就被拒，一个字节都不发。                                                                                 | scripts/check-fetch-safety.mjs             |
| C15          | 域名在发送前解析到私网就拒，防住 DNS 重绑定。                                                                                      | scripts/check-fetch-safety.mjs             |
| C16          | 四跳重定向每一跳都重新校验，返回最后一跳的地址。                                                                                   | scripts/check-fetch-safety.mjs             |
| C17          | 校验阶段解析失败按私网拒，抛错前先取消重定向正文。                                                                                 | scripts/check-fetch-safety.mjs             |
| C18          | 连接只使用本次校验过的地址，不会自己再解析一次。                                                                                   | scripts/check-fetch-safety.mjs             |
| C19          | 走宿主代理只换传输方式，不换私网守卫。                                                                                             | scripts/check-fetch-safety.mjs             |
| C20          | 逃生开关只在显式打开时放行回环与私网，关掉后本地名仍被拒。                                                                         | scripts/check-fetch-safety.mjs             |
| C21          | 私网拦截属于终止失败，不再换下一家抓取后端。                                                                                       | scripts/check-fetch-safety.mjs             |
| C22          | 抓取入口先拒私网与本地名字面量，公网地址照常交给第一家。                                                                           | scripts/check-fetch-safety.mjs             |
| C23          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C24          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C25          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C26          | 弱结果与空壳页面不进缓存，强结果才复用，下一次仍会重试弱链。                                                                       | scripts/check-cache-keys.mjs               |
| C27          | （待补）                                                                                                                           | scripts/check-error-vocabulary.mjs         |
| C28          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C29          | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| C30          | 回退名单缺省或为 null 时放行全部失败类型，空名单表示任何失败都停。                                                                 | scripts/check-routing-tables.mjs           |
| C31          | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| C32          | （待补）                                                                                                                           | scripts/check-error-vocabulary.mjs         |
| C33          | 不在回退名单里的失败不喂熔断器，名单里的失败按阈值触发熔断。                                                                       | scripts/check-routing-tables.mjs           |
| C34          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C35          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C35B         | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C36          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C37          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C38          | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| C39          | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| C40          | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| C41          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C42          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C43          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C44          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C45          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C46          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C47          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C48          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C49          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C50          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C51          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C52          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C53          | 语义去重只在一个可注册域内合并，跨站不并，拿不到向量时原样返回。                                                                   | scripts/check-cache-keys.mjs               |
| C54          | （待补）                                                                                                                           | scripts/check-settings-spec.mjs            |
| C55          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C56          | （待补）                                                                                                                           | scripts/check-doc-guards.mjs               |
| C58          | （待补）                                                                                                                           | scripts/check-doc-guards.mjs               |
| C59          | （待补）                                                                                                                           | scripts/check-doc-guards.mjs               |
| C61          | （待补）                                                                                                                           | scripts/check-doc-guards.mjs               |
| C62          | （待补）                                                                                                                           | scripts/check-doc-guards.mjs               |
| C63          | （待补）                                                                                                                           | scripts/check-doc-guards.mjs               |
| C64          | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| C65          | （待补）                                                                                                                           | scripts/check-architecture.mjs             |
| C66          | （待补）                                                                                                                           | scripts/check-architecture.mjs             |
| C67          | （待补）                                                                                                                           | scripts/check-architecture.mjs             |
| C69          | （待补）                                                                                                                           | scripts/check-architecture.mjs             |
| C70          | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| C73          | （待补）                                                                                                                           | scripts/check-doc-guards.mjs               |
| C74          | （待补）                                                                                                                           | scripts/check-doc-guards.mjs               |
| C75          | （待补）                                                                                                                           | scripts/check-doc-guards.mjs               |
| C76          | （待补）                                                                                                                           | scripts/check-doc-guards.mjs               |
| C77          | （待补）                                                                                                                           | scripts/check-doc-guards.mjs               |
| C78          | （待补）                                                                                                                           | scripts/check-doc-guards.mjs               |
| C79          | （待补）                                                                                                                           | scripts/check-doc-guards.mjs               |
| C80          | （待补）                                                                                                                           | scripts/check-doc-guards.mjs               |
| C82          | 角色表里的搜索后端都是免费档，而且真能搜索。                                                                                       | scripts/check-routing-tables.mjs           |
| C83          | 中文通用行保留知乎，英文行不含知乎，AI 新闻两语言都从 AIHOT 领队，未映射的意图回落到通用行。                                       | scripts/check-routing-tables.mjs           |
| C84          | 默认搜索与抓取顺序的免费段排在前，目录声明的付费兜底只出现在末尾。                                                                 | scripts/check-routing-tables.mjs           |
| C85          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C86          | 默认搜索顺序从角色表派生，设置默认值不另手写一份。                                                                                 | scripts/check-routing-tables.mjs           |
| C87          | 六种模式组合下首家后端按设置开关与意图选择，质量模式不读快速链的设置。                                                             | scripts/check-routing-tables.mjs           |
| C88          | 运行期注册的后端顺序与目录声明顺序一致，目录里每家都注册到。                                                                       | scripts/check-routing-tables.mjs           |
| C90          | 路由决策只依赖查询与设置，不读时钟、不碰随机数、不改入参。                                                                         | scripts/check-routing-tables.mjs           |
| C91          | 技术词、仓库名与标准 id 的识别按词边界，普通词不会被误判成技术或 GitHub 意图。                                                     | scripts/check-routing-tables.mjs           |
| C92          | 额度耗尽触发的熔断在冷却到期或换 Key 引用后立刻恢复，429 不算额度耗尽。                                                            | scripts/check-keyref-ring.mjs              |
| C93          | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| C94          | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| C95          | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| C96          | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| C97          | 后端档位只取免费、免密、付费三档，付费与免密名单以及能力名单都钉死。                                                               | scripts/check-routing-tables.mjs           |
| C98          | 付费与免密兜底列表写成冻结字面量，按声明顺序排列，不从目录顺序推导。                                                               | scripts/check-routing-tables.mjs           |
| C99          | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| C100         | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| C101         | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| C102         | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| C103         | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| C104         | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| C105         | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| C108         | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| C109         | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| C110         | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| C111         | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| C112         | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| C113         | （待补）                                                                                                                           | scripts/check-commit-title.mjs             |
| C114         | （待补）                                                                                                                           | scripts/check-commit-title.mjs             |
| C115         | （待补）                                                                                                                           | scripts/check-commit-title.mjs             |
| C116         | （待补）                                                                                                                           | scripts/check-commit-title.mjs             |
| C117         | （待补）                                                                                                                           | scripts/check-commit-title.mjs             |
| C118         | （待补）                                                                                                                           | scripts/check-pr-contract.mjs              |
| C119         | （待补）                                                                                                                           | scripts/check-pr-contract.mjs              |
| C120         | （待补）                                                                                                                           | scripts/check-pr-contract.mjs              |
| C121         | （待补）                                                                                                                           | scripts/check-pr-contract.mjs              |
| C122         | （待补）                                                                                                                           | scripts/check-pr-contract.mjs              |
| C123         | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| C124         | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| C125         | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| C126         | （待补）                                                                                                                           | scripts/check-architecture.mjs             |
| C127         | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| C128         | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| C129         | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| C130         | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C131         | （待补）                                                                                                                           | scripts/check-host-constraints.mjs         |
| C132         | （待补）                                                                                                                           | scripts/check-host-constraints.mjs         |
| C133         | （待补）                                                                                                                           | scripts/check-host-constraints.mjs         |
| C134         | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| C135         | （待补）                                                                                                                           | scripts/check-settings-spec.mjs            |
| C136         | （待补）                                                                                                                           | scripts/check-invariant-ids.mjs            |
| C137         | （待补）                                                                                                                           | scripts/check-invariant-ids.mjs            |
| C138         | （待补）                                                                                                                           | scripts/check-orphan-exports.mjs           |
| C139         | （待补）                                                                                                                           | scripts/check-provider-types.mjs           |
| C140         | （待补）                                                                                                                           | scripts/check-provider-types.mjs           |
| C141         | （待补）                                                                                                                           | scripts/check-workflows.mjs                |
| C142         | （待补）                                                                                                                           | scripts/check-workflows.mjs                |
| C143         | （待补）                                                                                                                           | scripts/check-workflows.mjs                |
| C144         | （待补）                                                                                                                           | scripts/check-workflows.mjs                |
| C145         | （待补）                                                                                                                           | scripts/check-workflows.mjs                |
| C146         | （待补）                                                                                                                           | scripts/check-dangerous-apis.mjs           |
| C147         | （待补）                                                                                                                           | scripts/check-dangerous-apis.mjs           |
| C148         | （待补）                                                                                                                           | scripts/check-file-size.mjs                |
| C149         | （待补）                                                                                                                           | scripts/check-file-size.mjs                |
| C150         | （待补）                                                                                                                           | scripts/check-ui-dictionary.mjs            |
| C151         | （待补）                                                                                                                           | scripts/check-ui-dictionary.mjs            |
| C152         | （待补）                                                                                                                           | scripts/check-workflows.mjs                |
| C160         | （待补）                                                                                                                           | scripts/check-deadline-scan.mjs            |
| C161         | （待补）                                                                                                                           | scripts/check-deadline-scan.mjs            |
| C162         | （待补）                                                                                                                           | scripts/check-deadline-scan.mjs            |
| C163         | （待补）                                                                                                                           | scripts/check-deadline-scan.mjs            |
| C164         | （待补）                                                                                                                           | scripts/check-effect-cleanup.mjs           |
| C165         | （待补）                                                                                                                           | scripts/check-effect-cleanup.mjs           |
| C166         | （待补）                                                                                                                           | scripts/check-effect-cleanup.mjs           |
| C167         | （待补）                                                                                                                           | scripts/check-effect-cleanup.mjs           |
| C168         | （待补）                                                                                                                           | scripts/check-effect-cleanup.mjs           |
| C169         | （待补）                                                                                                                           | scripts/check-translation-pairs.mjs        |
| C170         | （待补）                                                                                                                           | scripts/check-translation-pairs.mjs        |
| C171         | （待补）                                                                                                                           | scripts/check-translation-pairs.mjs        |
| C172         | （待补）                                                                                                                           | scripts/check-translation-pairs.mjs        |
| C173         | （待补）                                                                                                                           | scripts/check-gate-helpers.mjs             |
| C174         | （待补）                                                                                                                           | scripts/check-gate-helpers.mjs             |
| C175         | （待补）                                                                                                                           | scripts/check-gate-helpers.mjs             |
| C176         | （待补）                                                                                                                           | scripts/check-gate-helpers.mjs             |
| C177         | （待补）                                                                                                                           | scripts/check-translation-pairs.mjs        |
| C178         | （待补）                                                                                                                           | scripts/check-translation-pairs.mjs        |
| C179         | （待补）                                                                                                                           | scripts/check-orphan-exports.mjs           |
| C180         | （待补）                                                                                                                           | scripts/check-provider-types.mjs           |
| C181         | （待补）                                                                                                                           | scripts/check-dangerous-apis.mjs           |
| C182         | （待补）                                                                                                                           | scripts/check-ui-dictionary.mjs            |
| C183         | （待补）                                                                                                                           | scripts/check-file-size.mjs                |
| C184         | （待补）                                                                                                                           | scripts/check-workflows.mjs                |
| C185         | （待补）                                                                                                                           | scripts/check-invariant-ids.mjs            |
| C186         | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C187         | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C188         | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C189         | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C190         | （待补）                                                                                                                           | scripts/check-gate-helpers.mjs             |
| C191         | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C192         | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| C193         | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| C194         | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| C195         | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| C196         | （待补）                                                                                                                           | scripts/check-ui-contract.mjs              |
| C197         | （待补）                                                                                                                           | scripts/check-gate-helpers.mjs             |
| C198         | （待补）                                                                                                                           | scripts/check-error-vocabulary.mjs         |
| C199         | （待补）                                                                                                                           | scripts/check-invariant-ids.mjs            |
| C200         | （待补）                                                                                                                           | scripts/check-pr-contract.mjs              |
| C201         | （待补）                                                                                                                           | scripts/check-pr-contract.mjs              |
| C202         | 每个未被执行的行都在覆盖率基线里，新增未执行行必须补用例或带日期理由登记。                                                         | scripts/check-coverage.mjs                 |
| C203         | 嵌套代码块的零覆盖计数不会被外层已执行计数盖掉。                                                                                   | scripts/check-coverage.mjs                 |
| C204         | 新增未执行行、整文件变化与过长的行列表都报得出来，已登记和干净文件不吵。                                                           | scripts/check-coverage.mjs                 |
| C205         | （待补）                                                                                                                           | scripts/check-pr-contract.mjs              |
| C206         | （待补）                                                                                                                           | scripts/check-pr-contract.mjs              |
| C207         | （待补）                                                                                                                           | scripts/check-workflows.mjs                |
| C208         | （待补）                                                                                                                           | scripts/check-pr-contract.mjs              |
| C209         | （待补）                                                                                                                           | scripts/check-pr-contract.mjs              |
| C210         | （待补）                                                                                                                           | scripts/check-doc-style.mjs                |
| C211         | （待补）                                                                                                                           | scripts/check-doc-style.mjs                |
| C212         | （待补）                                                                                                                           | scripts/check-doc-style.mjs                |
| C213         | （待补）                                                                                                                           | scripts/check-doc-style.mjs                |
| C214         | （待补）                                                                                                                           | scripts/check-doc-style.mjs                |
| C215         | （待补）                                                                                                                           | scripts/check-doc-style.mjs                |
| C216         | （待补）                                                                                                                           | scripts/check-doc-style.mjs                |
| C217         | （待补）                                                                                                                           | scripts/check-doc-style.mjs                |
| C218         | （待补）                                                                                                                           | scripts/check-doc-style.mjs                |
| C219         | （待补）                                                                                                                           | scripts/check-doc-style.mjs                |
| C220         | （待补）                                                                                                                           | scripts/check-doc-budgets.mjs              |
| C221         | （待补）                                                                                                                           | scripts/check-doc-budgets.mjs              |
| C222         | （待补）                                                                                                                           | scripts/check-doc-budgets.mjs              |
| C223         | （待补）                                                                                                                           | scripts/check-doc-budgets.mjs              |
| C224         | （待补）                                                                                                                           | scripts/check-doc-budgets.mjs              |
| C225         | （待补）                                                                                                                           | scripts/check-pr-contract.mjs              |
| C226         | （待补）                                                                                                                           | scripts/check-pr-contract.mjs              |
| C227         | （待补）                                                                                                                           | scripts/check-pr-contract.mjs              |
| C228         | （待补）                                                                                                                           | scripts/check-pr-contract.mjs              |
| C229         | （待补）                                                                                                                           | scripts/check-pr-contract.mjs              |
| C230         | （待补）                                                                                                                           | scripts/check-doc-budgets.mjs              |
| C231         | （待补）                                                                                                                           | scripts/check-doc-style.mjs                |
| C232         | （待补）                                                                                                                           | scripts/check-doc-budgets.mjs              |
| C233         | （待补）                                                                                                                           | scripts/check-doc-budgets.mjs              |
| C234         | （待补）                                                                                                                           | scripts/check-pr-contract.mjs              |
| C235         | （待补）                                                                                                                           | scripts/check-pr-contract.mjs              |
| C236         | （待补）                                                                                                                           | scripts/check-pr-contract.mjs              |
| C237         | （待补）                                                                                                                           | scripts/check-pr-contract.mjs              |
| C238         | （待补）                                                                                                                           | scripts/check-pr-contract.mjs              |
| C240         | （待补）                                                                                                                           | scripts/check-open-pr.mjs                  |
| C241         | （待补）                                                                                                                           | scripts/check-open-pr.mjs                  |
| C242         | （待补）                                                                                                                           | scripts/check-open-pr.mjs                  |
| C243         | （待补）                                                                                                                           | scripts/check-open-pr.mjs                  |
| C244         | （待补）                                                                                                                           | scripts/check-open-pr.mjs                  |
| C245         | （待补）                                                                                                                           | scripts/check-open-pr.mjs                  |
| C246         | （待补）                                                                                                                           | scripts/check-open-pr.mjs                  |
| C247         | （待补）                                                                                                                           | scripts/check-open-pr.mjs                  |
| C248         | （待补）                                                                                                                           | scripts/check-land-pr.mjs                  |
| C249         | （待补）                                                                                                                           | scripts/check-land-pr.mjs                  |
| C250         | （待补）                                                                                                                           | scripts/check-land-pr.mjs                  |
| C251         | （待补）                                                                                                                           | scripts/check-land-pr.mjs                  |
| C252         | （待补）                                                                                                                           | scripts/check-land-pr.mjs                  |
| C253         | （待补）                                                                                                                           | scripts/check-land-pr.mjs                  |
| C254         | （待补）                                                                                                                           | scripts/check-land-pr.mjs                  |
| C255         | （待补）                                                                                                                           | scripts/check-land-pr.mjs                  |
| C256         | （待补）                                                                                                                           | scripts/check-land-pr.mjs                  |
| C257         | （待补）                                                                                                                           | scripts/check-land-pr.mjs                  |
| C260         | （待补）                                                                                                                           | scripts/check-review-eval.mjs              |
| C261         | （待补）                                                                                                                           | scripts/check-review-eval.mjs              |
| C262         | （待补）                                                                                                                           | scripts/check-review-eval.mjs              |
| C263         | （待补）                                                                                                                           | scripts/check-review-eval.mjs              |
| C264         | （待补）                                                                                                                           | scripts/check-review-eval.mjs              |
| C265         | （待补）                                                                                                                           | scripts/check-review-eval.mjs              |
| C266         | （待补）                                                                                                                           | scripts/check-review-eval.mjs              |
| C267         | （待补）                                                                                                                           | scripts/check-review-eval.mjs              |
| C268         | （待补）                                                                                                                           | scripts/check-review-eval.mjs              |
| C270         | 覆盖率基线的放宽理由从独立参数读，缺失或空白拒绝，理由记在基线顶部。                                                               | scripts/check-coverage.mjs                 |
| C271         | （待补）                                                                                                                           | scripts/check-coverage.mjs                 |
| C272         | 没有理由的放宽被拒，有理由的放宽带日期追加，收紧永远放行。                                                                         | scripts/check-coverage.mjs                 |
| C273         | 设置页目录按前缀整体排除在覆盖率基线外，其余 src 文件都在内。                                                                      | scripts/check-coverage.mjs                 |
| C274         | （待补）                                                                                                                           | scripts/check-coverage.mjs                 |
| C275         | （待补）                                                                                                                           | scripts/check-coverage.mjs                 |
| C280         | 管理接口只认同源请求，缺 host、跨站 origin 或跨站取源方式一律 403。                                                                | scripts/check-fetch-safety.mjs             |
| C281         | 有认证插件时同源判定交给它，拒绝映射成 401、403 或 503，卸下插件后复位成不可用。                                                   | scripts/check-fetch-safety.mjs             |
| C282         | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| C283         | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| C284         | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| C285         | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| C286         | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| C287         | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| C288         | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| C289         | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| C290         | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| C291         | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| C292         | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| C293         | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| C294         | 响应体超过上限时先取消正文再抛错，不把超大响应读进内存。                                                                           | scripts/check-fetch-safety.mjs             |
| C310         | （待补）                                                                                                                           | scripts/check-architecture.mjs             |
| C311         | 核心白名单里的文件不许运行期 import 外壳或外部模块，类型导入放行。                                                                 | scripts/check-architecture.mjs             |
| C312         | 核心文件之间的运行期 import 边必须扫得到，白名单静默失效会红。                                                                     | scripts/check-architecture.mjs             |
| C313         | 类型导入、运行期导入、require 与动态 import 的区分判得对，外壳文件不误报。                                                         | scripts/check-architecture.mjs             |
| C314         | 还在 import 宿主模块的文件留在核心白名单外，拆掉依赖前不许收回。                                                                   | scripts/check-architecture.mjs             |
| C320         | （待补）                                                                                                                           | scripts/check-quality-pipeline.mjs         |
| C321         | （待补）                                                                                                                           | scripts/check-quality-pipeline.mjs         |
| C322         | （待补）                                                                                                                           | scripts/check-quality-pipeline.mjs         |
| C323         | （待补）                                                                                                                           | scripts/check-quality-pipeline.mjs         |
| C324         | （待补）                                                                                                                           | scripts/check-quality-pipeline.mjs         |
| C325         | （待补）                                                                                                                           | scripts/check-quality-pipeline.mjs         |
| C326         | （待补）                                                                                                                           | scripts/check-quality-pipeline.mjs         |
| C327         | （待补）                                                                                                                           | scripts/check-quality-pipeline.mjs         |
| C328         | （待补）                                                                                                                           | scripts/check-quality-pipeline.mjs         |
| C329         | （待补）                                                                                                                           | scripts/check-cache-keys.mjs               |
| C330         | （待补）                                                                                                                           | scripts/check-property-laws.mjs            |
| C331         | （待补）                                                                                                                           | scripts/check-property-laws.mjs            |
| C332         | （待补）                                                                                                                           | scripts/check-property-laws.mjs            |
| C333         | （待补）                                                                                                                           | scripts/check-property-laws.mjs            |
| C334         | （待补）                                                                                                                           | scripts/check-property-laws.mjs            |
| C335         | （待补）                                                                                                                           | scripts/check-property-laws.mjs            |
| C340         | 设置页点验证时，没配置、被禁用、就绪检查不过与不支持该能力的后端都明确报不可用，不会拿空结果冒充成功。                             | scripts/check-fetch-safety.mjs             |
| C341         | 设置页的抓取探测按声明的探测地址发请求并带回状态码与 Key 槽位，模型列表探测的地址与缺 Key 拒绝都按文档口径来，列表去空值后排序。   | scripts/check-fetch-safety.mjs             |
| C342         | 搜索路由按设置的优先后端与站点限定排顺序，路由自身的可用性、就绪状态与能力说明如实给到调用方。                                     | scripts/check-fetch-safety.mjs             |
| C343         | 搜索的回退按四种理由跳过不合格的后端，弱结果只回填一次，连续失败的后端进冷却不再重试。                                             | scripts/check-fetch-safety.mjs             |
| C344         | B 站视频页的站点抓取失败不会拖死整条抓取，超时与跳过都换直连兜底继续，用户取消时立刻停止。                                         | scripts/check-fetch-safety.mjs             |
| C345         | 设置页的管理接口在请求体损坏、超大或类型混淆时照样给出可读的失败说明，单家配额查询失败不拖垮整条响应。                             | scripts/check-fetch-safety.mjs             |
| C346         | GitHub 撞上限流时按重试指引进入冷却并把错误归类为限流，冷却期内不再撞墙，非限流错误原样透出。                                      | scripts/check-fetch-safety.mjs             |
| C360         | （待补）                                                                                                                           | scripts/check-propositions.mjs             |
| C361         | （待补）                                                                                                                           | scripts/check-propositions.mjs             |
| C362         | （待补）                                                                                                                           | scripts/check-propositions.mjs             |
| C363         | （待补）                                                                                                                           | scripts/check-propositions.mjs             |
| C364         | （待补）                                                                                                                           | scripts/check-propositions.mjs             |
| C365         | （待补）                                                                                                                           | scripts/check-propositions.mjs             |
| C366         | （待补）                                                                                                                           | scripts/check-propositions.mjs             |
| C367         | （待补）                                                                                                                           | scripts/check-propositions.mjs             |
| C368         | （待补）                                                                                                                           | scripts/check-propositions.mjs             |
| C369         | （待补）                                                                                                                           | scripts/check-propositions.mjs             |
| C381         | （待补）                                                                                                                           | scripts/check-review-eval.mjs              |
| C382         | （待补）                                                                                                                           | scripts/check-review-eval.mjs              |
| C383         | （待补）                                                                                                                           | scripts/check-review-eval.mjs              |
| C384         | （待补）                                                                                                                           | scripts/check-review-eval.mjs              |
| C385         | （待补）                                                                                                                           | scripts/check-review-eval.mjs              |
| C386         | PR 行数统计排除由脚本生成的命题清单与代码地图，只算手写改动。                                                                      | scripts/check-pr-contract.mjs              |
| C390         | 汇率查询能认中英文货币名与代码形式，先写的作基准币，只写一种时自动对人民币或美元，没写货币就不猜。                                 | scripts/check-realtime-and-x-normalize.mjs |
| C391         | 天气查询先按城市定位再取五日预报，城市、语言、经纬度、时区与预报窗口都带进请求，回答只引 Open-Meteo 且标题带城市名。               | scripts/check-realtime-and-x-normalize.mjs |
| C392         | 预报天数不够时取最后一天，缺字段写未知与破折号，缺时区让上游自动定时区，不编造数值。                                               | scripts/check-realtime-and-x-normalize.mjs |
| C393         | 定位不到城市、预报没有日期或没有每日块时，实时查询放空交给普通搜索，不抛错也不硬编结果。                                           | scripts/check-realtime-and-x-normalize.mjs |
| C394         | 主汇率源只回了别的币时改用 Frankfurter 兜底，回答引兜底源、保留币对标题与数据日期，并把日期转成发布时间。                          | scripts/check-realtime-and-x-normalize.mjs |
| C395         | 主汇率源报错时仍走完兜底，回答由兜底源给出，不把上游故障暴露给用户。                                                               | scripts/check-realtime-and-x-normalize.mjs |
| C396         | 两个汇率源都拿不到目标币时放空交给普通搜索，兜底日期解析不了时用当前时间顶上并把原文写进句子。                                     | scripts/check-realtime-and-x-normalize.mjs |
| C397         | 汇率查询中途被调用方取消时报已取消，不伪装成没有数据。                                                                             | scripts/check-realtime-and-x-normalize.mjs |
| C398         | 带图的推文归一成图片帖，尺寸取原图信息，封面取第一张图，没有作者时链接回退到 i/status 形式。                                       | scripts/check-realtime-and-x-normalize.mjs |
| C399         | 新版媒体字段缺失时改用旧字段，缺尺寸就留空，封面统一升级成 https。                                                                 | scripts/check-realtime-and-x-normalize.mjs |
| C400         | 含视频的推文选最高码率的 mp4 作媒体地址，时长换算成秒，帖子判成视频，封面仍取第一条媒体。                                          | scripts/check-realtime-and-x-normalize.mjs |
| C401         | 只有流媒体清单没有可播 mp4 时不算媒体条目，帖子仍是文字帖，协议相对的封面地址补成 https。                                          | scripts/check-realtime-and-x-normalize.mjs |
| C402         | 纯文字帖没有媒体与封面，仍判文字帖，正文为空归一成空值而不是空串。                                                                 | scripts/check-realtime-and-x-normalize.mjs |
| C403         | 翻页游标默认取底部，要顶部时找不到就回空，藏在条目内容里的顶部游标也能找到，值为空的游标忽略。                                     | scripts/check-realtime-and-x-normalize.mjs |
| C404         | 包了一层可见性结果的推文仍能取出编号，长文正文优先于被截断的全文，时间转 ISO，千分位计数转数字，空计数归一成空，作者回退到旧字段。 | scripts/check-realtime-and-x-normalize.mjs |
| C410         | 进公开仓库的夹具里，请求头的凭据一律只剩占位符，授权、Cookie、签名、会话、CSRF 与各家 Key 名都算。                                 | scripts/check-e2e-fixtures.mjs             |
| C411         | 查询串里的密钥参数进夹具前就被抹掉，只差 Key 值的两次请求在回放里算同一笔，普通参数不同则仍算两笔。                                | scripts/check-e2e-fixtures.mjs             |
| C412         | 夹具不存响应里的 set-cookie，回放要用的限流与内容类型这类头照常保留。                                                              | scripts/check-e2e-fixtures.mjs             |
| C413         | 每份夹具进库前都过一遍凭据形状扫描，JWT 三段、Tavily 的 tvly- 前缀、B 站与知乎 Cookie 的值都拦得下，夹具目录为空时判定失效。       | scripts/check-e2e-fixtures.mjs             |
| C414         | 录制器只在明确要求时才读机器上的 Key，读到也只报条数；隔离用例看不到机器 Key，单 Key 用例不会被后续编号的 Key 灌进来。             | scripts/check-e2e-fixtures.mjs             |
| C415         | Tavily 额度优先报套餐口径的余量与上限，套餐没有数字时退回按 Key 口径，缺口径时不编数字。                                           | scripts/check-quota-behavior.mjs           |
| C416         | 知乎额度把逐行配额相加成一条读数，没有数字的行不加也不污染合计，空表不编数字。                                                     | scripts/check-quota-behavior.mjs           |
| C417         | Firecrawl 额度只收数字形态的余量，字符串与缺失字段报未知而不是强转。                                                               | scripts/check-quota-behavior.mjs           |
| C418         | GitHub 额度只取 search 桶的余量与上限，桶缺失或数字无效时报未知。                                                                  | scripts/check-quota-behavior.mjs           |
| C419         | 不在配额名单里的 provider、被禁用的 provider 与不报读数的 SiliconFlow 都给出明确报错而不是空结果。                                 | scripts/check-quota-behavior.mjs           |
| C420         | keenable 与 Crawl4AI 还没有用量读数时报引导性错误，Crawl4AI 优先报上一次调用记下的余量。                                           | scripts/check-quota-behavior.mjs           |
| C421         | 配额探测在没配 Key 时明确报缺 Key，而不是拿空字符串继续打上游。                                                                    | scripts/check-quota-behavior.mjs           |
| C422         | 凭据库抛错或返回空白时回退读环境变量，库里的值完好时优先于环境变量。                                                               | scripts/check-quota-behavior.mjs           |
| C423         | 凭据库解不出引用时回退读环境变量，没有凭据库时也直接读环境变量。                                                                   | scripts/check-quota-behavior.mjs           |
| C424         | requireKey 对缺失的 Key 给出点名 label 的报错，在场的 Key 原样返回。                                                               | scripts/check-quota-behavior.mjs           |
| C425         | Exa、知乎与 Crawl4AI 在没配 Key 时用人话报错指名缺的是哪家的 Key。                                                                 | scripts/check-quota-behavior.mjs           |
| C426         | X cookie 缺 auth_token 与缺 ct0 分别给出指明缺哪一项的中文报错。                                                                   | scripts/check-quota-behavior.mjs           |
| C427         | 小红书 a1 长度不对时报出实际长度与期望长度。                                                                                       | scripts/check-quota-behavior.mjs           |
| C428         | X provider 在 cookie 凭据没配时报错并点名引用名，而不是拿空 cookie 继续。                                                          | scripts/check-quota-behavior.mjs           |
| C429         | 小红书 provider 在 cookie 凭据没配时报错点名引用名，而不是拿空 cookie 继续。                                                       | scripts/check-quota-behavior.mjs           |
| C430         | GitHub discussions 搜索只返回真正的 discussion，页面改版或字段缺失时报错而不是静默返回空结果。                                     | scripts/check-provider-adapters.mjs        |
| C431         | 查询一个 owner/repo 时直接读仓库本身，仓库不存在才回退到搜索接口。                                                                 | scripts/check-provider-adapters.mjs        |
| C432         | GitHub 仓库与 issue 结果只保留可引用条目，状态与评论数取自上游字段，issue 搜索默认不混进 PR。                                      | scripts/check-provider-adapters.mjs        |
| C433         | anysearch 出错时错误信息带上操作名、HTTP 状态、请求编号与鉴权方式，且不回显凭据被拒的上游原文。                                    | scripts/check-provider-adapters.mjs        |
| C434         | anysearch 返回的条目逐条校验，坏条目被丢弃并在元数据里记数，上游原文不是 JSON 时错误摘要也不空着。                                 | scripts/check-provider-adapters.mjs        |
| C435         | Tavily 高级搜索的域名与日期过滤真的进了请求体，提取失败时保留原因，没取到内容时明确报错。                                          | scripts/check-provider-adapters.mjs        |
| C436         | 知乎的额度错误映射成限流，正文里的嵌套标签被清掉，日期过滤用闭区间，站内补充不重复且按条数截断。                                   | scripts/check-provider-adapters.mjs        |
| C437         | 上游响应按声明的字符集解码，拿不到正文流时退回 text()，报错信息里带上游原文里最有用的一句。                                        | scripts/check-provider-adapters.mjs        |
| C438         | X 搜索验证在未启用、没凭据、cookie 不完整时直接说清原因，正常时只发一次搜索并带上登录 cookie。                                     | scripts/check-provider-adapters.mjs        |
| C439         | 待补条数超过侧车上限时拒绝重新生成并点名还没写说明的编号，侧车缺上限或上限非法也拒绝。                                             | scripts/check-propositions.mjs             |
| C440         | 保存等待期间输入的编辑在保存被接受后留在草稿里，下一次保存带着保存后的版本号做冲突围栏。                                           | scripts/check-ui-contract.mjs              |
| C441         | 只写密钥的干净保存不动设置草稿，之后产生的设置编辑不被清掉。                                                                       | scripts/check-ui-contract.mjs              |
| C442         | 保存被拒绝时，等待期间输入的编辑原样保留，重试带着两次编辑和宿主当前版本号。                                                       | scripts/check-ui-contract.mjs              |
| C443         | 保存写丢时，等待期间输入的编辑原样保留，重试沿用原有版本号围栏。                                                                   | scripts/check-ui-contract.mjs              |
| C444         | 保存进行中的再次保存被拦下不发变更，等待期间输入的编辑不被任何一次保存清掉。                                                       | scripts/check-ui-contract.mjs              |
| C445         | 保存等待期间把这次保存排进操作的同一个键改成另一个值，接受后新值留在草稿里并由下次保存提交。                                       | scripts/check-ui-contract.mjs              |
| C446         | 保存被接受且草稿清空后宿主版本号再被推高，下一个编辑的围栏取推高后的版本号而不是保存后的那一个。                                   | scripts/check-ui-contract.mjs              |
| D1           | （待补）                                                                                                                           | scripts/check-settings-spec.mjs            |
| D2           | （待补）                                                                                                                           | scripts/check-settings-spec.mjs            |
| D3           | （待补）                                                                                                                           | scripts/check-settings-spec.mjs            |
| D4           | （待补）                                                                                                                           | scripts/check-settings-spec.mjs            |
| D5           | 兜底列表里的每个后端都能在目录里解析到，遇到未知 id 直接报错。                                                                     | scripts/check-routing-tables.mjs           |
| D6           | （待补）                                                                                                                           | scripts/check-keyref-ring.mjs              |
| D7           | 同一个 Key 在环里登记两次也只试一次，应答槽位按去重后的下标算。                                                                    | scripts/check-keyref-ring.mjs              |
| D8           | 所有 Key 都在冷却时仍把整环再试一遍才失败。                                                                                        | scripts/check-keyref-ring.mjs              |
| D9           | 各类失败的冷却时长各自固定，429 与额度、鉴权的休息时间不同，retryAfter 有上限。                                                    | scripts/check-keyref-ring.mjs              |
| D10          | 应答槽位从 1 起算，落到后面 Key 时报告那把 Key 的位置，无 Key 调用不报槽位。                                                       | scripts/check-keyref-ring.mjs              |
| D11          | （待补）                                                                                                                           | scripts/check-keyref-ring.mjs              |
| D12          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| D13          | （待补）                                                                                                                           | scripts/check-error-vocabulary.mjs         |
| D14          | （待补）                                                                                                                           | scripts/check-error-vocabulary.mjs         |
| D15          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| D16          | 缓存时长非正或非数时不命中，容量非法时不写入，超容量按最旧淘汰。                                                                   | scripts/check-cache-keys.mjs               |
| D16b         | （待补）                                                                                                                           | scripts/check-cache-keys.mjs               |
| D17          | （待补）                                                                                                                           | scripts/check-settings-spec.mjs            |
| D18          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| D19          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| D20          | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| D21          | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| D22          | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| D23          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| D24          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| D25          | （待补）                                                                                                                           | scripts/check-settings-spec.mjs            |
| D26          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| D26B         | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| D27          | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| D28          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| D29a         | （待补）                                                                                                                           | scripts/check-properties.mjs               |
| D29b         | （待补）                                                                                                                           | scripts/check-properties.mjs               |
| D29c         | （待补）                                                                                                                           | scripts/check-properties.mjs               |
| D29d         | （待补）                                                                                                                           | scripts/check-properties.mjs               |
| D30          | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| D31          | （待补）                                                                                                                           | scripts/check-fetch-safety.mjs             |
| D32          | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| D33          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| D34          | （待补）                                                                                                                           | scripts/check-routing-tables.mjs           |
| E1           | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| E2           | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| E3           | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| E4           | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| E5           | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| E6           | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| E7           | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| E8           | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| F1           | （待补）                                                                                                                           | scripts/check-provider-contract.mjs        |
| L1           | （待补）                                                                                                                           | scripts/check-credential-leaks.mjs         |
| L2           | （待补）                                                                                                                           | scripts/check-credential-leaks.mjs         |
| L3           | （待补）                                                                                                                           | scripts/check-credential-leaks.mjs         |
| L4           | （待补）                                                                                                                           | scripts/check-credential-leaks.mjs         |
| L5           | （待补）                                                                                                                           | scripts/check-credential-leaks.mjs         |
| LOCALE       | （待补）                                                                                                                           | scripts/check-doc-guards.mjs               |
| Q01          | （待补）                                                                                                                           | scripts/check-property-laws.mjs            |
| Q02          | （待补）                                                                                                                           | scripts/check-property-laws.mjs            |
| Q03          | （待补）                                                                                                                           | scripts/check-property-laws.mjs            |
| Q04          | （待补）                                                                                                                           | scripts/check-property-laws.mjs            |
| Q05          | （待补）                                                                                                                           | scripts/check-property-laws.mjs            |
| Q06          | （待补）                                                                                                                           | scripts/check-property-laws.mjs            |
| Q07          | （待补）                                                                                                                           | scripts/check-property-laws.mjs            |
| Q08          | （待补）                                                                                                                           | scripts/check-property-laws.mjs            |
| R01          | （待补）                                                                                                                           | scripts/check-review-identifiers.mjs       |
| R02          | （待补）                                                                                                                           | scripts/check-review-identifiers.mjs       |
| R03          | （待补）                                                                                                                           | scripts/check-review-identifiers.mjs       |
| R04          | （待补）                                                                                                                           | scripts/check-review-identifiers.mjs       |
| R05          | （待补）                                                                                                                           | scripts/check-review-identifiers.mjs       |
| S1           | （待补）                                                                                                                           | scripts/check-method-signatures.mjs        |
| S2           | 多 Key 轮换在枚举出的并发放行顺序下尊重冷却、成功即停、槽位归属正确。                                                              | scripts/check-scheduling.mjs               |
| S3           | 熔断在枚举出的交错下，刚失败的引擎不会被判成未熔断继续打。                                                                         | scripts/check-scheduling.mjs               |
| S4           | 并发额度刷新在枚举出的放行顺序下，后发起刷新带回的新读数不被先发起刷新的旧读数盖掉。                                               | scripts/check-scheduling.mjs               |
| S5           | 额度存储按观测序号拒绝更旧的写入，序号相同照常写入，读数不回退。                                                                   | scripts/check-scheduling.mjs               |
| S6           | keenable 真提供方经 onUsage 透传的并发额度刷新，在枚举出的放行顺序下读数同样不回退。                                               | scripts/check-scheduling.mjs               |
