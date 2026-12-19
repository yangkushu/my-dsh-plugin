# My DSH Plugins

个人使用的 DeepSeek Harness（DSH）插件与 Agent 预设集合。每个插件单独放在一个子目录中，仓库根目录不是可安装的 bundle。

## 插件

| 插件 | 用途 | 状态 |
| --- | --- | --- |
| [本地轻量（`local-lite`）](local-lite/README.md) | 面向本地小模型，减少固定上下文，文件只读，支持网页搜索 | 已安装（link），DSH 0.3.0-rc.2 下已激活并通过离线/集成验证；Desktop 界面待验收 |
| [本地深度搜索（`deepsearch`）](deepsearch/README.md) | 独立网页搜索预设：自动检索、按证据补搜、核对引用；用 schema 工具提交决定，适配任意支持函数调用的路由 | 已安装（link），DSH 0.3.0-rc.2 下已激活并通过离线/集成验证；Desktop 界面待验收 |
| [Local Pro（`local-pro`）](local-pro/README.md) | 独立工程助手预设，沿用 Standard 工具和计划审批，强调最小改动与实际验证 | DSH Web 0.3.0-rc.3 离线测试通过；未安装，待界面验收 |

## 跨设备使用

1. 从 GitHub 克隆本仓库；已有副本用 `git pull` 更新。
2. 插件实现并打包为 bundle 后，在各自设备的 DSH 中从对应子目录安装。是否需要重新安装，以该插件的更新说明为准。

仓库只保留可公开的源码、文档和示例配置。不要提交密钥、真实服务端点、会话日志或含有私密数据的测试样例。
