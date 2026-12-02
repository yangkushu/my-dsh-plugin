# 开发与调试

本插件是纯 JavaScript，没有构建步骤，也没有运行时依赖（只声明 peer）。

## 目录

| 文件 | 作用 |
| --- | --- |
| `cordis.patch.yml` | bundle patch：Host 行、预设声明、内置工具行（含收紧后的上限）、压缩组 |
| `index.js` | Host 服务：写入状态、`llm/stream` 发送前检查、执行守卫、命令 |
| `policy.mjs` | 纯逻辑：写入状态机、工具名白名单、请求工具声明校验（可单测） |
| `preset.js` | 预设内插件：捕获内置工具定义、按写入状态限制可见工具、执行器白名单、切写后开新请求系列 |
| `client.js` | 浏览器半：输入框下方的写入开关（`conversation.composer.dock`） |
| `locale/*.json`、`icon.svg` | 插件清单的显示信息 |

工具本身由 DSH 内置的 `@deepseek-ai/dsh-tool-fs` 与 `@deepseek-ai/dsh-tool-fs-search` 提供，本仓库不含文件工具实现。

## 动态加载（不重启 Desktop）

### 浏览器半：编辑即生效

`dsh.client` 声明的 `client.js` 由 `@deepseek-ai/dsh-client-hmr` 按 Artifact 变化轮询并重载 Bundle，普通 JS 无需构建或 `dev:web`。修改 `client.js`、`locale/*.json` 保存后，已打开的页面应自动重载该 Bundle。

**限制**：这是安装态行为；本仓库尚未在 Desktop 中验证。

### Host 半：需要一次重组触发

Host 代码（`index.js`、`preset.js`、`policy.mjs`）是普通 ESM，没有构建步骤。两份宿主文档的说法并不完全一致：

- `@deepseek-ai/dsh-hmr`：profile 重组时比较已加载文件（含链接包的**真实目标**），变化即替换模块并重启相关 Loader 行，不需要重启。
- `@deepseek-ai/dsh-plugin-manager`：链接安装的包「代码变更后需要重建并重启」。

两者尚未在本机实测统一，因此按保守流程操作：

1. 先触发一次重组：在 Plugins 页面对本 bundle 启用/停用/重装，或修改 profile patch。
2. 若管理端报告 `restart-required`，或行为没有变化，再重启 Desktop。
3. 以实测结果为准，验证后再更新本节。

`preset` 声明变化同样在重组时生效，但**已有会话保留启动时的预设版本**——验证请用新会话。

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

覆盖：写入状态机（新视图复位、空闲限制、沙箱只读、过期 close）、工具名白名单、请求声明校验（额外工具、重复、`deferLoading`、历史声明）、客户端注册与清单。

## 安装

```
plugin_manager install_bundle target=<本目录绝对路径>
```

安装后新会话可选「本地轻量」；默认只读。
