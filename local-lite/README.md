# 本地轻量（`local-lite`）

DSH Desktop 的独立 Agent 预设：短系统提示词、文件只读，支持网页搜索。设计依据见 [DESIGN.md](DESIGN.md)。

## 提供什么

所有工具均复用 DSH 内置实现：

- `read`：每次最多 100 行、每行最多 320 字符、正文最多 4 KiB，附续读位置。
- `grep`：每次最多 16 条匹配、每条预览最多 192 字节。
- `glob`：每次最多 50 个路径。
- `web_search`：默认开放，遵循 DSH 的可用性判断；每次最多 2 条查询，合计最多返回 4 个来源，每个来源的摘要最多 400 字符。

没有文件写入或搜索开关；不开放 `edit`、`write`、`apply_patch`、`read_image`、`web_fetch`、Shell、MCP、技能、子代理、任务编排或插件管理。

### 搜索凭据和用量

搜索使用 DSH 网页搜索设置中选定的后端，不单独配置；是否可用由 DSH 按当前聊天路由和凭据判断。所选后端报告凭据不足时，模型只会获得三个文件工具。

即使用本地模型，搜索查询也会发到配置的搜索服务，可能产生用量。不要把私密数据放进查询；预设的提示词会提醒模型，但不会自动过滤查询。

## 与 DSH 内置工具保持一致的部分

按「优先使用现成工具」的取舍，以下行为直接沿用内置实现，本预设不再额外限制：

- `read` 不限于当前工作区，由 DSH 的文件系统后端与沙箱策略决定可读范围。
- 不额外跳过 `.env`、私钥或 `.git`；`.git` 只在 `grep` 的 VCS 排除中生效。

## 安装

需要 DSH `0.3.0-rc.2` 或兼容的 `0.3.x` 版本（`engines.dsh` 为 `^0.3.0-rc.2`）。

在 DSH 中安装本目录（需要 Full access 或审批）：

```
plugin_manager install_bundle target=<本目录绝对路径>
```

安装后在新会话中把预设选为「本地轻量」。开发时可通过 [Host 源码热重载](DEVELOPMENT.md#host-源码热重载) 调试策略，无需每次重启 Desktop。

## 已知限制

- **不是离线模式**：模型由 DSH 选择。选云模型时，读到的文件内容会随对话发给它。
- `grep` 的总输出没有独立字节上限，4 KiB 是按「16 条 × 192 字节 + 路径」近似控制。
- 其它插件若把工具注册进 Agent 自身作用域并绕过 `llm/stream` 直接发请求，本预设无法拦截；本预设会在发送前拒绝包含额外工具声明的请求。

## 开发与验证

见 [DEVELOPMENT.md](DEVELOPMENT.md)。离线测试：

```
node --test
```

用本机 Ollama 批量对比模型与预设，见 [批跑工具](bench/README.md)。

## 验证状态

已通过 `plugin_manager` 以 `link` 方式安装到 Desktop 的 `desktop` profile；在 DSH `0.3.0-rc.2` 下 bundle 已启用，`local-lite-host` 与 `preset-local-lite` 两行均为 active。

已用 Desktop 随附的 DSH 运行时、临时 profile、本地模拟端点与本地模拟模型验证：文件工具只读，批跑在无搜索时声明 3 项工具；保存策略后同一 Agent 立即从 4 项降为 3 项，不重放旧搜索声明。未调用真实搜索服务或真实模型；Desktop 界面待验收。
