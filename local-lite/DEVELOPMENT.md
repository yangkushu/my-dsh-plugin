# 开发与调试

本插件是纯 JavaScript，没有构建步骤；运行时能力由 DSH 提供。没有浏览器端插件。

| 文件 | 作用 |
| --- | --- |
| `cordis.patch.yml` | 挂载 Host、预设、内置工具和压缩组 |
| `index.js` | Host 策略：捕获步骤工具声明，校验模型请求、历史重放和实际执行 |
| `policy.mjs` | 仅由 Host 加载的工具白名单和请求声明校验 |
| `preset.js` | 薄适配层：安装按白名单过滤的 native 工具根，并转发策略调用；不导入本地策略模块 |
| `locale/*.json`、`icon.svg` | 插件清单的显示信息 |

搜索复用 `@deepseek-ai/dsh-tool-web`。不要把 `web_search` 重新注册到 Agent 作用域，否则会覆盖 DSH 自己的凭据检查条件。文件工具沿用 `@deepseek-ai/dsh-tool-fs` 和 `@deepseek-ai/dsh-tool-fs-search` 的实现。预设作用域的 `setRoot()` 使用过滤后的 native 根，仅暴露白名单工具，并拒绝同名替换定义。

## 安装与重载

```text
plugin_manager install_bundle target=<本目录绝对路径>
```

### Host 源码热重载

在 Desktop profile 的 `cordis.patch.yml`（不是本 bundle 的 patch）添加或合并源码监听，只监听本 bundle 的真实目录：

```yaml
- id: hmr
  config:
    root: ["<本插件目录的绝对路径>"]
```

首次迁移薄适配层后重启一次 Desktop，确保加载新适配层和监听器。之后在会话空闲时保存 `index.js` 或 `policy.mjs`，DSH 会重新加载 Host，现有预设的适配层会调用新的服务。可从 Host 日志确认 `reload plugin`。回滚监听：从 profile patch 删除这个目录。

- **改预设参数**（提示词、工具上限等）：在 Desktop profile patch 按 `preset-local-lite` 覆盖。配置重组后用新会话测试，已有 Agent 保留原预设修订。
- **改适配层或 bundle 声明**：`preset.js`、插件包自身的 `cordis.patch.yml`、`package.json`（含 `engines.dsh`）不属于这条日常源码热更路径；需要时重启，不要用 `hmr.root` 兜底。

## 测试

在本目录运行：

```sh
node --test
```

离线单测覆盖工具声明、执行守卫、同名定义替换、搜索可用性变化导致的旧声明清理，以及预设切换。需要 Node.js 24.22.3+ 或 26.13.1+（与 DSH 0.3.0 一致），不启动 Desktop 或发送模型请求。

在仓库根目录运行：

- `node --test local-lite/bench/hmr.integration.mjs`：用 macOS Desktop 自带的 DSH 和临时 profile 验证，保存链接包的策略后，同一个 Agent 不用重启就能使用新策略。不调用模型或搜索服务。
- `node --test local-lite/bench/batch.integration.mjs`：用本地模拟模型端点验证实际工具声明与文件读写基线。批跑关闭搜索，只在基线模式测试写入。
