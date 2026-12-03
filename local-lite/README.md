# 本地轻量（`local-lite`）

DSH Desktop 的独立 Agent 预设：短系统提示词、默认只读、按会话开启写入。设计依据见 [DESIGN.md](DESIGN.md)。

## 提供什么

工具全部使用 DSH 内置的实现（`@deepseek-ai/dsh-tool-fs`、`@deepseek-ai/dsh-tool-fs-search`），本预设只负责挂载、收紧上限和按会话开关写入。

| 状态 | 模型可见工具 |
| --- | --- |
| 默认（只读） | `read`、`glob`、`grep` |
| 用户在当前会话开启写入 | `read`、`glob`、`grep`、`edit`、`write` |

收紧后的上限：

- `read`：每次最多 100 行、每行最多 320 字符、正文最多 4 KiB，附续读位置。
- `grep`：每次最多 16 条匹配、每条预览最多 192 字节。
- `glob`：每次最多 50 个路径。

写入状态只保存在 Host 进程内：重新打开会话即恢复只读；关闭开关不会撤销已写入的文件。状态切换只允许在会话空闲时进行，且只有用户能切换（模型没有任何开启写入的工具）。

未挂载：`apply_patch`、`read_image`、Shell、联网、MCP、技能、子代理、任务编排、插件管理。

## 与 DSH 内置工具保持一致的部分

按「优先使用现成工具」的取舍，以下行为直接沿用内置实现，本预设不再额外限制：

- `write` 可以覆盖已有文件（不是只新建）；写前是否需要先读，取决于是否挂载 `fs-observation-policy`，本预设未挂载。
- `read` 不限于当前工作区，由 DSH 的文件系统后端与沙箱策略决定可读范围。
- 不额外跳过 `.env`、私钥或 `.git`；`.git` 只在 `grep` 的 VCS 排除中生效。

## 安装

在 DSH 中安装本目录（需要 Full access 或审批）：

```
plugin_manager install_bundle target=<本目录绝对路径>
```

安装后在新会话中把预设选为「本地轻量」。已有会话保持它启动时的预设版本。

## 已知限制

- **不是离线模式**：模型由 DSH 选择。选云模型时，读到的文件内容会随对话发给它。
- 界面开关通过 Host 命令通道调用，命令生命周期会以短小的命令行出现在聊天流中；参数已隐藏，结果文本是紧凑 JSON。
- `grep` 的总输出没有独立字节上限，4 KiB 是按「16 条 × 192 字节 + 路径」近似控制。
- 其它插件若把工具注册进 Agent 自身作用域并绕过 `llm/stream` 直接发请求，本预设无法拦截；本预设会在发送前拒绝包含额外工具声明的请求。

## 开发与验证

见 [DEVELOPMENT.md](DEVELOPMENT.md)。离线测试：

```
node --test
```

## 验证状态

已通过 `plugin_manager` 以 `link` 方式安装到 Desktop 的 `desktop` profile：bundle 已启用，`local-lite-host` 与 `preset-local-lite` 两行均为 active，profile 依赖与软链已写入。

已用 Desktop 随附的 DSH 工具服务做隔离验证，确认关 → 开 → 关时的工具声明为 3 → 5 → 3 项。尚未在 Desktop 界面或模型端实测：仍需确认预设可选、写入开关与实际请求一致、首轮输入 Token，以及 Client 界面热加载。
