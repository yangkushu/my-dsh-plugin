# 本地深度搜索（`deepsearch`）

独立的 DSH Desktop 预设，适合用本地模型查证一个明确的公开问题。它不改默认预设或「本地轻量」，不提供本地文件、Shell 或 `web_fetch`。

## 安装与使用

1. 在 DSH 安装此目录（修改个人 profile 需要审批）：

   ```text
   plugin_manager install_bundle target=<deepsearch 目录绝对路径>
   ```

2. 新建会话，选择 **本地深度搜索**。如果插件管理器报告 `restart-required`，先重启 Desktop，再新建会话。
3. 提一个不超过 400 字符的公开问题，例如「核对某产品当前正式版的默认缓存时长；不要采用预览版的说明」。不要附文件、图片、代码块或私密信息。建议一条消息只问一件事。

复用 DSH 中已配置的网页搜索后端和凭据。即使用 Ollama，本轮搜索问题仍会发给搜索服务，可能产生用量。没有可用的网页搜索时不会改搜本地。

## 检索与核对

- DSH 用用户问题自动发起首轮 `web_search`。此后由模型决定引用证据结束、提出新查询继续，还是因证据不足停止。每轮最多两条查询，合并后最多四个来源；整次调查最多 **15 轮、30 条查询**，任一上限先到即停止检索。由于首轮只有一条查询，这个流程最多实际发出 29 条。单轮工具超时仍为 60 秒。
- 证据判断是**独立、不带工具**的模型请求：只发送本次问题、已搜查询和证据包，不携带会话历史、系统提示词或工具声明。模型只能返回决定，不能调用工具。
- 标准 DSH 路由：请求通过 DSH 流式接口，JSON 只靠提示词约束；不合规时程序说明原因，并用现有结果请求修复一次。llama.cpp 路由见下节，改用严格 JSON Schema。
- 无法给出已核对的结论时，展示本次实际搜到的最多四个候选链接。只有标题和 URL 的结果也能作为线索，但不算结论证据，也不默认认定为上游或权威来源。
- 程序校验来源编号属于本次调查且摘要已交给模型，再呈现原摘要摘录和实际链接。结果是**搜索摘要摘录**，不是原文核验；来源相关性仍由模型判断，校验不保证权威性、时效或真伪。没有合格结论就返回「未查证」。每次决策输出有 2,048-token 上限。
- 检索走 DSH 的原生工具流水线，会话内可查看搜索轨迹。后续问题独立检索，旧会话的来源不能替本轮通过引用校验。

### 本地 llama.cpp（可选）

实测 llama.cpp `b12977`：**`response_format` 与 `tools` 不能同时使用**（400 `Cannot use response_format or json_schema with tools`），而 DSH 的 OpenAI-compatible 适配器又会丢弃 `response_format`。因此 `deepsearch` 对指定路由直接请求 `127.0.0.1` / `[::1]` 上的 llama.cpp，用严格 JSON Schema 约束决定格式；其他路由保持 DSH 原路径。

在 **Desktop profile 的 `cordis.patch.yml`**（个人环境层，不要写进 bundle）按 id 覆盖：

```yaml
- id: deepsearch-host
  name: "@local/dsh-deepsearch"
  config:
    llamaCpp:
      provider: qwen4-local
      model: qwen4-35B-A3B-GGUF:UD-IQ2_XXS
      endpoint: http://127.0.0.1:8081/v1/chat/completions
```

只有会话所选模型**正好匹配** `provider` 与 `model` 时走本地直连；端点只接受回环地址的 `/v1/chat/completions`。本地请求不经过 DSH 适配器，因此不继承该路由的请求头、代理和用量统计；这部分 token 不进入 DSH 报告。删除这段配置即回到标准路由。

## 测试

在此目录运行 `node --test` 检查查询边界、引用校验、Schema 边界，以及本地直连的请求格式与失败处理。macOS 如已安装 Desktop `0.2.2-rc.1`，运行 `node --test integration.mjs` 用临时 profile、模拟搜索和本地模型端点验证整条流程；不安装到个人 profile，也不调用真实搜索或模型服务。
