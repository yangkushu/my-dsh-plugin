# Local Pro

独立的 DSH Web 工程助手预设。基于 **0.3.0-rc.3** 的 Standard 快照，插件列表中只改了 `persona` 的 `config.prefix`：先给结果，区分讨论和执行，尽量小改并报告实际验证情况。工具、计划审批和权限机制不变，不覆盖 Standard，也不自动选择本地模型。

## 安装与验收

1. 在 DSH 的「插件 → 添加插件」中选择本地目录 `local-pro/`，不要选仓库根目录。确认 `preset-local-pro` 已激活。
2. **新建会话**，在内置模式之后选择 **Local Pro**。旧会话继续使用原预设。
3. 试问「只讨论如何测试这个项目，不改文件」，确认只得到建议；再要求运行一项已有测试，核对回复与实际输出。进入计划模式后，确认审批前不会实施修改。另开会话确认 Standard 仍可选。

## 自定义与升级

在 `cordis.patch.yml` 的 `plugins` 下编辑 `id: persona` 的 `config.prefix`，保留 `{{model}}`。更新后重新安装并用新会话验证。

快照不会自动跟随 DSH 升级。升级时对照 `$DSH_INSTALL_DIR/node_modules/@deepseek-ai/dsh-web-app/presets/standard.patch.yml` 同步 `plugins`，保留自定义前缀，复核排序与 `engines.dsh`，再重新验收。

在仓库根目录运行 `node --test local-pro/preset.test.mjs`。测试使用本机 DSH 的 Cordis 解析器，无需安装依赖。若在外部终端运行，请先将 `DSH_INSTALL_DIR` 指向 DSH CLI 安装目录（不是 profile 目录）。离线测试只检查配置，不激活预设。

## 来源

配置改编自 `@deepseek-ai/dsh-web-app` 0.3.0-rc.3 的 `presets/standard.patch.yml`（MIT，Copyright (c) 2026 DeepSeek）。上游许可全文见 [LICENSE.upstream](LICENSE.upstream)。
