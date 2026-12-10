# Sidebar Progress & GitHub Sync (`agy-powertools-mods-sidebar-progress`)

Antigravity 2.0 左侧栏项目进度与 GitHub 同步状态伴生插件（兼容并和平共存于 `agy-powertools`）。

## 主要功能

1. **主目录内部任务汇总（完成了几个 / 还差几个）**：
   - 在原生左侧栏每个可识别本地路径的项目分组头直接显示：`✓ 完3`、`✕ 完2 差1 · 3/7`、`⏳ 完1 差2` 等紧凑徽标。
   - 展开主目录后，每条内部任务行默认显示自身状态：`✓`（已完成）、`✕ 异常 3/7`（异常退出）、`⏳ 待条件 2/5`（等待外部条件满足）、`⏸ 3/7 剩4`（中断）、`⚠ 待核对`、`● 2/5`（实时运行中）、`◐ 2/5`（进行中待续）。
2. **会话模型强制更新闭环 + 四层失败兜底保险**：
   - 通过 `rules/AGENTS.md` + 2 个极简 eager MCP 工具（`sidebar_progress_update`、`sidebar_progress_get`）+ `PreInvocation` / `PostToolUse` / `Stop` 钩子强制在实质改动后更新进度。
   - 纯问答与只读命令（如 `git status && git diff`）直接放行，不打扰不刷额度。
   - `Stop` 返回 `continue` 前先原子落盘 `awaiting_continuation`（90 秒超时线）；若未唤起 AI、模型二次忽略、报错/超时或客户端闪退，后台调谐器均自动收敛为明确的 `crashed` / `interrupted` / `unconfirmed`，保留最近改动文件与步骤线索。
3. **严格本地只读 Git / GitHub 同步状态**：
   - 零 Token、零后台联网（强制要求 Git `>= 2.38.0` 并注入 `GIT_NO_LAZY_FETCH=1` + `core.fsmonitor=false`）。
   - 严格依据当前分支上游所属远端的**有效 Fetch URL** 判定 GitHub 归属，独立展示 Push 目标主机（若与 Fetch 不同），覆盖 `GH ✓`、`GH ↑N`、`GH ↓K`、`GH ↑N↓K`、`GH ✎M`、`无上游`、`非GH上游`、`游离HEAD`、`未绑GH`。
4. **官方右侧辅助面板（Aux Pane）无 CDP 完整可用**：
   - 当无调试端口时，打开右侧 **Sidebar Progress** 面板即可发现/手动登记本地项目目录，执行全部进度查看与人工编辑操作。

## 安装与卸载

- **环境要求**：Node.js `>= 22.13`、Git `>= 2.38.0`、Antigravity Desktop 2.0。

### Windows PowerShell 安装
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1
```
安装完成后**重启 Antigravity** 生效（不强杀客户端，不修改 `agy-powertools/` 或 `app.asar`）。

### 卸载
```powershell
# 完整卸载（含插件私有数据）
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\uninstall.ps1

# 卸载插件但保留历史进度数据
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\uninstall.ps1 -KeepData
```

## 权限与安全透明声明

- **网络请求**：零外部网络请求（所有通信仅限 `127.0.0.1` 本机 CDP 与 Sidecar Aux Pane）。
- **本地只读范围**：本机 `DevToolsActivePort`、`~/.gemini/antigravity/` 会话工作区元数据与当前会话日志、各项目本地 `.git` 元数据。
- **本地写入范围**：仅写入本插件私有数据目录 `~/.gemini/antigravity/plugin_data/agy-powertools-mods-sidebar-progress/`，**绝不向用户项目仓库写入任何文件**，绝不修改 `app.asar`、`agy-powertools/` 或读取其他插件凭据。
- **组件注册**：1 个本地 stdio MCP Server（`sidebar-progress`）、3 个生命周期 Hook（`PreInvocation`/`PostToolUse`/`Stop`）、1 个托管 Sidecar（`progress-monitor`）。
