# Sidebar Progress & GitHub Sync (`agy-powertools-mods-sidebar-progress`)

Antigravity 2.0 左侧栏项目进度与 GitHub 同步状态伴生插件（**V2 纯原生内部状态驱动架构**，与 `agy-powertools` 和平共存）。

## 核心特性（零 Hook · 零 MCP · 零额外 AI Token）

1. **纯内部状态驱动（与页面原生 `step(k/N)` 同源）**：
   - 不注册 `Stop` / `PreInvocation` / `PostToolUse` Hook，不注册 MCP Server，不注入 `rules/AGENTS.md`，**零 AI 追问、零额外 Token 消耗**。
   - 直接订阅 Antigravity 原生内部运行态（Redux `trajectorySummaries.summaries`、`projectManagementService.projectsStateProvider` 与当前活跃 `agentStateProvider`），并只读解析本地 `brain/<cid>/.system_generated/logs/` 中的原生 `update_steps` 与 `task.md`，以及经临时副本零写入读取的 `conversations/<cid>.db` 元数据。
2. **主目录内部任务汇总（完成了几个 / 还差几个）+ 子任务行徽标**：
   - **主目录分组头**：按紧急度展示状态图标（`✕ 异常` > `⏳ 待条件` > `⏸ 中断` > `● 运行中` > `◐ 暂停` > `？ 待确认` > `✓ 已完成`），同时直接展示内部任务统计：`✓ 完3`、`✕ 完2 差1 · 3/7`、`⏳ 完1 差2`、`？ 完1 未确1`（`unknown` 独立计数，绝不误判为已完成）。
   - **展开后的内部任务行**（默认开启，可在 Aux Pane 开关）：展示每条任务的精细状态与步数——`✓`、`✕ 异常 3/7`、`⏳ 待条件 2/5`、`⏸ 3/7 剩4`、`● 2/5`、`◐ 暂停`、`？`。
   - **防误报与轻量手工覆写**：原生 `skipped` 步骤独立计数而不虚增完成分子；在左侧栏徽标弹出菜单或右侧 Aux Pane 中可手工标记 `✓ 完成` / `⏳ 待条件` / `✕ 异常` / `归档`；若任务或项目在手工标记完成后出现更新的原生执行或异常子任务，原手工完成标记会自动挂起并恢复实时状态。
3. **严格本地只读 Git / GitHub 同步状态**：
   - 零 Token、零后台联网：要求 Git `>= 2.38.0`，注入 `GIT_NO_LAZY_FETCH=1`、`GIT_ALLOW_PROTOCOL=`、`GIT_SSH_COMMAND=false`、`GIT_OPTIONAL_LOCKS=0` 及 `-c core.fsmonitor=false -c core.untrackedCache=false -c credential.helper= -c core.hooksPath=`，确保不触发远端访问或恶意仓库钩子。
   - 严格依据当前分支上游所属远端的**有效 Fetch URL** 判定 GitHub 归属，独立展示 Push 目标主机（若与 Fetch 不同），覆盖 `GH ✓`、`GH ↑N`、`GH ↓K`、`GH ↑N↓K`、`GH ✎M`、`无上游`、`非GH上游`、`游离HEAD`、`未绑GH`、`GH …`、`GH ?`。
4. **官方右侧辅助面板（Aux Pane）无 CDP 可用**：
   - 当 Antigravity 未开启本地 CDP 调试端口时，打开右侧 **Sidebar Progress** 面板即可查看所有含本地会话记录的项目及进度/Git 状态；对于从未发起过对话的空项目目录，可点击上方 **“+ 添加本地项目目录”** 纳入监控。

## 安装、从 V1 升级与卸载

- **环境要求**：Node.js `>= 22.13`（推荐 Node 24）、Git `>= 2.38.0`、Antigravity Desktop 2.0。

### Windows PowerShell 安装（兼容从 V1 平滑升级）
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1
```
- 安装脚本仅部署 Sidecar 所需文件；若检测到旧版 V1 遗留的 `hooks.json`、`mcp_config.json`、`rules/`，会自动清理。
- 已有 `plugin_data/agy-powertools-mods-sidebar-progress/state.json` 会完整保留，并在首次启动 V2 Sidecar 时自动以只读方式单向迁移其中的手工覆写、忽略列表与登记目录到 `overrides.json`。
- 安装完成后**重启 Antigravity Desktop** 生效（不强杀客户端，不修改 `agy-powertools/` 或 `app.asar`）。

### 卸载
```powershell
# 完整卸载（含插件私有数据）
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\uninstall.ps1

# 卸载插件但保留历史手工覆写与登记目录数据
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\uninstall.ps1 -KeepData
```

## 权限与安全透明声明

- **网络请求**：零外部网络请求（所有通信仅限 `127.0.0.1` 本机 CDP 与 Sidecar Aux Pane）。
- **双世界隔离**：Page World 仅运行只读观察器（通过 `__ptmodSpTelemetry` 单向回传遥测，严禁持有写通道或 `bridgeNonce`）；Isolated World 负责纯 DOM 渲染（零 `innerHTML`），点击事件强制校验 `event.isTrusted === true`，所有变更通过 `targetId + executionContextId + bridgeNonce` 校验；Sidecar 断开后 35 秒双世界心跳 TTL 自动卸载并清理全部 DOM 节点与监听器。
- **本地只读范围**：本机 `DevToolsActivePort`、`~/.gemini/antigravity/` 下的 `annotations/`、`brain/<cid>/`、`conversations/*.db`（复制至临时目录只读打开，绝不在原生目录产生 `-wal`/`-shm` 写入），以及各项目本地 `.git` 元数据。
- **本地写入范围**：仅写入插件私有数据目录 `~/.gemini/antigravity/plugin_data/agy-powertools-mods-sidebar-progress/`（`overrides.json`、`overrides.json.bak`、`diagnostics.jsonl`），**绝不向用户项目仓库写入任何文件**，绝不修改 `app.asar`、`agy-powertools/` 或读取其他插件凭据。
- **组件注册**：仅注册 1 个托管 Sidecar（`sidecars/progress-monitor/sidecar.json`）。

## 宿主验收清单

1. 重启 Antigravity 后，左侧栏各项目分组头显示 `完X 差Y` / `✓ 完X` 汇总徽标与 `GH ...` 本地同步徽标；未解析出明确路径的分组头保持中性无误标。
2. 在任意会话中发起会调用 `update_steps` 的多步任务，左侧栏任务行与主目录徽标随原生步骤变化实时更新（如 `● 2/5`），点击停止后立即切换为 `⏸ 2/5 剩3`，需要确认审批时切换为 `⏳ 待条件`，出错终止时切换为 `✕ 异常`。
3. 在项目仓库本地执行一次未推送提交或修改文件，主目录 Git 徽标在无需联网的情况下更新为 `GH ↑1` / `GH ✎1`。
4. 停止或卸载插件后，左侧栏注入徽标与样式自动清除，原有页面与 `agy-powertools` 功能完全不受影响。
