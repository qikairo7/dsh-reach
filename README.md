# DSH-Reach

DeepSeek Harness 的统一互联网访问层：向模型只暴露宿主的 `web_search` 与 `web_fetch`，在插件内部协调多来源搜索、正文读取、凭据轮换、额度查询与失败回退。当前版本 `v0.6.1`。

## 安装

需要 DSH `>=0.2.2-rc.5 <0.4.0-0 || 0.3.0-rc.2 || 0.3.0-rc.3 || 0.3.0-rc.4` 与 Node `^22.19.0 || >=24.0.0`：

```bash
dsh plugin --profile web add @qikairo7/dsh-reach
```

打开「插件 > 已安装插件 > DSH-Reach」配置来源与凭据。

## 安全与计费边界

- 已启用、具备能力且配置了 Key 的来源会直接调用对应官方业务端点，可能按服务商套餐扣费。
- 凭据只发往各来源的官方业务域名；非官方域名、本机/私网/保留地址、带凭据或受限参数的云端抓取链接会在请求前拦截。
- 带查询参数或片段的链接只在本机直连读取；目标站要求登录、人机验证或返回 401/403 时停止转发给其他云服务。

## 使用与开发文档

- 配置参考、安全边界、架构取舍与决策记录：[GitHub Wiki](https://github.com/qikairo7/dsh-reach/wiki)
- 行为事实源：`src/`；机器可验证约束：`.ael/`；外部行为验收：`tests/**/*.e2e.ts`
- 验证命令：`pnpm check`、`pnpm e2e`（详见 `AGENTS.md`）
- 问题反馈：https://github.com/qikairo7/dsh-reach/issues

## 许可证

[MIT](LICENSE)
