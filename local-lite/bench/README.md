# 本地轻量批跑

使用已安装的 **macOS DSH Desktop 0.3.0-rc.2** 随附的 headless 运行时和本机 Ollama。需要 Node.js 24.22.3+ 或 26.13.1+；不需要 Harbor、Docker、云端 API key，也不需要打开 Desktop。不会安装插件到用户 Profile，也不会改默认模型。运行命令才开始真实本地推理。

```bash
# 从仓库根目录执行；default 跑 R01/W01，lite 只跑 R01（两模型共 6 次）
node local-lite/bench/run.mjs --smoke

# 只用 Qwen（3 次）；不带 --smoke 则选全部题，lite 跳过写入题
node local-lite/bench/run.mjs --smoke --model qwen

# 仅复跑一组；每次都新建工作区和会话，超时按每次运行计
node local-lite/bench/run.mjs --model qwen --mode lite --task R01 --repeat 3 --timeout 240
```

`--model qwen` 是本地 `huihui_ai/qwen3.5-abliterated:9b`，`--model mimo` 是本地 `mimo-v2.6:latest`。脚本先确认每个所选模型都有本地权重，不会替你下载模型。DSH 侧配置为 Qwen 64K、MiMo 32K；这是比较现用配置，不把结果归因于权重本身。报告会记录 Ollama 可观测的实际上下文（未取到则为 `null`）；脚本不修改 Ollama 的 `num_ctx` 或采样参数。

## 测的是什么

- `lite`：实际运行当前仓库的 `local-lite`，只跑 R01/R02。评测把搜索后端替换为始终不可用、不会联网的占位实现；模型只看到 3 个只读文件工具。
- `default`：**headless 文件工具基线**（`headless-fs`），保留 DSH headless 的默认提示词和文件工具默认上限，不是桌面 UI 的完整默认预设。只读题声明 3 个文件工具；写入题只在这里跑，声明 5 个工具。两个配置均关闭 Shell、联网工具、子代理及标题等辅助模型调用。只在两边都运行的只读题上比较两个模式，不能拿包含写入题的总分直接对比。
- R01/R02：日志和代码证据定位，判答复 JSON 及文件无变化。W01/W02：修改现有配置和新建文件，直接判文件内容与副作用。不运行生成的代码。可在 `tasks.mjs` 增加同类题；这 4 道是起步样本，不是正式排行榜。
- runner 使用新建的临时 `DSH_HOME`，环境不继承云凭据和网络代理，模型适配器只指向 `127.0.0.1:11434`。评测启动钩子会在分发前验证每次模型请求的会话、路由和工具声明，并将文件工具限制于当前合成题工作区；这不是独立的 OS 安全容器，不应用它跑不可信第三方仓库或带真实数据的题。

## 报告

结果目录在开始时打印，默认位于系统临时目录。`Ctrl+C` 取消批跑，已经保存的结果仍在；要长期保存请复制该目录。

- `summary.json`：按模型 × 模式汇总；成功率是 `passed / valid`。模型失败、判题失败、超时入分母；环境错误或人工取消单列，配置异常时停止后续试跑。
- `results.jsonl`：逐题结果、首请求及累计 tokens、工具调用次数、耗时。输入包括 DSH 上报的缓存读写量；某次主请求没有用量时，不用部分之和冒充整题用量。延迟列 `turnMs` 不含 CLI 启动时间，`wallMs` 包含启动和退出。大部分效率统计只纳入正常结束的运行，无论判题是否通过。
- 每次运行目录还保存 `events.jsonl`（轨迹和最终答复）、`requests.jsonl`（主请求路由、工具及用量）、`stderr.log`、`result.json` 和最终 `workspace/`。`run.json` 记录题集和预设版本摘要、模型 digest、量化和预算。

开发验收（不调用真实模型）：`node --test local-lite/bench/batch.integration.mjs` 使用本地模拟端点连接真实 DSH，核对实际模型请求，并让 DSH 执行真实 `read` / `grep` / `edit` / `write` 后判分。普通 `node --test` 不要求安装 DSH 或 Ollama。
