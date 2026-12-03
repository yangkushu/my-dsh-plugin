# 开发与调试

本插件是纯 JavaScript，没有构建步骤，也没有运行时依赖（只声明 peer）。

## 目录

| 文件 | 作用 |
| --- | --- |
| `cordis.patch.yml` | bundle patch：Host 行、预设声明、内置工具行（含收紧后的上限）、压缩组 |
| `index.js` | Host 服务：按 Agent 和预设修订绑定内置工具、管理写入状态、`llm/stream` 发送前检查、执行守卫、命令 |
| `policy.mjs` | 纯逻辑：写入状态机、工具名白名单、请求工具声明校验（可单测） |
| `preset.js` | 预设内插件：呈现和执行已获准的工具、切写后开新请求系列 |
| `client.js` | 浏览器半：输入框左侧工具栏的写入开关（`conversation.input.left`），空白和普通会话共用。`conversation.composer.dock` 不在空白会话渲染。 |
| `locale/*.json`、`icon.svg` | 插件清单的显示信息 |

工具本身由 DSH 内置的 `@deepseek-ai/dsh-tool-fs` 与 `@deepseek-ai/dsh-tool-fs-search` 提供，本仓库不含文件工具实现。

## 动态加载（不重启 Desktop）

### 浏览器半：编辑即生效

`dsh.client` 声明的 `client.js` 由 `@deepseek-ai/dsh-client-hmr` 按 Artifact 变化轮询并重载 Bundle，普通 JS 无需构建或 `dev:web`。修改 `client.js`、`locale/*.json` 保存后，已打开的页面应自动重载该 Bundle。

**限制**：这是安装态行为；本仓库尚未在 Desktop 中验证。

### Host 半：本机实测需要重启

2026-12-02 在 Desktop（0.2.2-rc.1）实测：通过 `plugin_manager` 对 bundle 或单个行启用/停用，均返回
`restart-required`，`restartReason: unmanaged-plugin`。即使只是禁用 `local-lite-host` 这一行也一样。

`dsh-app-boot` 的判定条件是「受影响条目数少于先前运行的条目数」（`entries.length < running.length`）：
正在运行的条目里有无法由 Loader 条目重建的部分。Agent 预设实例属于运行期创建、不在管理器发现范围内，
因此**本 bundle 的 Host 代码或预设声明改动，目前必须重启 Desktop 才生效**。`dsh-hmr` 文档所说
「链接包在重组时替换已变化文件」在本机没有绕过这个判定。

后续可尝试：给 `hmr` 行配置源码监视根（见下节），验证文件监听触发的模块替换能否绕开该判定；
在验证成功之前，不要把「改完即生效」当作既定行为。

### 可选：保存即重组

若不想手动触发，可在 profile patch 给 `hmr` 行加源码监视根（需要改 Profile 配置，属用户环境改动）：

```yaml
- id: hmr
  config:
    root: ["<本插件目录的绝对路径>"]
```

未验证是否覆盖链接包的实时重建；没有把握时用上一节的触发方式。

## 测试

```
node --test
```

覆盖：写入状态机、请求工具声明校验、客户端注册与清单，以及空白 Agent 切换预设或切换同名预设修订时的工具绑定、清理和写入授权复位。预设切换测试使用 Node.js 22.15+ 的模块钩子替换 DSH 服务，不启动 Desktop，也不发送模型请求。

另用 Desktop 0.2.2-rc.1 随附的 Cordis、工具注册表、内置文件工具和原生执行器做过隔离验证：切换同名预设修订不再重复注册；关 → 开 → 关时分别得到 3 → 5 → 3 个工具声明，关写后携带旧写工具声明的请求会在 Host 拦截。该验证模拟预设切换和请求接收端，不代表已在 Desktop 界面或模型端实测。

Desktop 验收仍需单独进行：在已选择工作目录的空白会话从其他预设切入「本地轻量」，确认输入框底部左侧工具栏出现开关并显示「文件只读」，无需发送首条消息。打开写入后，在发送首条消息前切出再切回，确认恢复只读。核对实际请求工具声明时，只用用户指定的本地模型，并先确认辅助请求不会走云端。

## 安装

```
plugin_manager install_bundle target=<本目录绝对路径>
```

安装后新会话可选「本地轻量」；默认只读。
