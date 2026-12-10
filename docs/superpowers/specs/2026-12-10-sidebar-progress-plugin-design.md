# Antigravity 左侧栏项目进度与 GitHub 同步状态插件设计文档（V2 纯内部状态驱动重构版）

- **日期**: 2026-12-10
- **插件 ID**: `agy-powertools-mods-sidebar-progress`
- **显示名称**: `Sidebar Progress & GitHub Sync`
- **架构模式**: 纯 Sidecar + 内部状态驱动的 Antigravity 2.0 伴生插件（**彻底移除 V1 的 `Stop` Hook、MCP 工具与 `rules/AGENTS.md`，零 AI 交互、零额外 Token 消耗**）
- **状态**: 待用户确认批准（已纳入 CrossVerify `aud_82966481aac2c435` 全部关键修订与 V1 -> V2 迁移切割方案）

---

## 1. 意图与背景（Why）

仓库中现有 V1 实现依赖 `PreInvocation / PostToolUse / Stop` Hook 与本地 MCP 工具让模型汇报进度，在实际使用中会引入额外工具审校延迟、Token 消耗及对话流打扰。

本次重构为 **V2 纯内部状态驱动架构**：直接采用与 Antigravity 页面自带 `step(1/5)` 相同的技术路线——只读监听与解析 Antigravity 客户端自身的内部状态变化（Redux Store、Project Service、活跃 Agent 状态、原生 `update_steps` / `task.md` 与只读会话元数据），结合严格本地只读 Git/GitHub 检测，在原生左侧栏实时呈现：

1. **主目录（项目分组头）**：内部任务**完成了几个、还差几个没完成**（以及单未完成任务卡在第几步）+ 紧迫状态图标 + GitHub 同步状态；
2. **内部任务行（子会话行）**：每条任务自身的 `✓`（已完成）、`✕ 异常`（异常退出）、`⏳ 待条件`（等待审批/条件满足）、`⏸ k/N 剩M`（中断未完）、`● k/N`（运行中）与 `？`（未知/待解析）；
3. **零 AI 交互**：全程不拦截 `Stop`、不发 `continue`、不挂 MCP、不注入提示词规则。

---

## 2. V1 -> V2 彻底切割与向后兼容迁移方案

因为当前仓库及用户本机可能已安装包含 Hook/MCP 的 V1 版本，本次重构执行明确的一次性 **Sidecar-Only 切割**：

1. **仓库移除项**：
   - 删除 `hooks.json`、`mcp_config.json`、`rules/AGENTS.md`；
   - 删除 `src/hook-handler.mjs`、`src/mcp-server.mjs`、`src/command-classifier.mjs`、`src/reconciler.mjs`、`src/transcript-fallback.mjs` 与 `src/store.mjs` / `src/domain-actions.mjs` 中仅服务于 Hook/MCP 轮次围栏的逻辑；
   - 删除 `test/hooks-and-reconciler.test.mjs`，并用新套件替代 `test/mcp-and-aux.test.mjs`；
   - 废止旧计划文档 `docs/superpowers/plans/2026-12-10-sidebar-progress-plugin.md`（由新 V2 实现计划取代）。
2. **安装器升级清理（`scripts/install.mjs`）**：
   - `COPY_ITEMS` 仅保留：`package.json`、`plugin.json`、`README.md`、`sidecars`、`src`；
   - `writeInstalledManifests` 仅重写 `sidecars/progress-monitor/sidecar.json`（固化本机 Node `>= 22.13` / `agy-node` 路径）；
   - 安装时清空目标插件安装目录 `~/.gemini/config/plugins/agy-powertools-mods-sidebar-progress/`，**确保从 V1 升级时彻底清除残留的 `hooks.json`、`mcp_config.json` 与 `rules/`**，同时**完整保留 `~/.gemini/antigravity/plugin_data/agy-powertools-mods-sidebar-progress/` 私有数据目录**。
3. **私有数据平滑迁移（`src/overrides-store.mjs`）**：
   - 首次读取 `overrides.json` 若不存在但存在 V1 遗留的 `state.json`，自动只读迁移其中的 `registeredWorkspaces`、`ignored`、`manualOverride`、`archived` 与 `settings` 字段写入 `overrides.json`（保留原 `state.json` 不删以防回滚）。

---

## 3. 目标、视觉预览与边界约束

### 目标（Goals）
1. **100% 内部状态自动驱动（零 AI 交互）**：通过版本化主世界只读适配器监听 Antigravity 的 3 个独立内部状态源，配合磁盘反向增量解析原生 `step(k/N)`，状态随内部变化自动更新。
2. **主目录与内部任务双层级呈现**：
   ```text
   ▾ 左侧边栏进度展示          [✕ 完2 差1 · 3/7] [GH ↑2]   ← 主目录：完2个、差1个（含异常退出）
       ✓ 需求与架构设计          [✓]
       ✓ 本地Git检测模块         [✓]
       ✕ 侧栏CDP注入调试         [✕ 异常 3/7 剩4]           ← 异常退出，完3步还差4步
   ▾ 电商后台重构              [⏳ 完1 差2] [GH ✎3]         ← 主目录：完1个、差2个（含待满足条件）
       ✓ 数据库迁移脚本          [✓]
       ⏳ 微信支付回调联调       [⏳ 待条件 2/5]            ← 原生待审批 / 可选手动备注待满足条件
       ⏸ 订单导出功能            [⏸ 1/4 剩3]                ← 空闲但步骤未完，还差3步
   ▾ 个人博客                  [✓ 完3] [GH ✓]               ← 全部完成 + GitHub已同步
   ```
3. **无 CDP 诚实降级与 Aux Pane 完整可用**：
   - 有 CDP 时：通过主世界 `projectManagementService` 自动发现侧栏**全部项目（含 0 对话的空闲项目）**；
   - 无 CDP 时：**明确告知覆盖边界**——自动本地扫描覆盖全部拥有历史会话元数据的项目（只读解析 `conversations/*.db` 与 `brain/`）及已登记项目；对于**从未发起过任何对话的全新空项目**（本地磁盘无会话数据库），用户可在官方 Aux Pane 点击「+ 添加本地项目目录」一键登记后立即纳入看板与 GitHub 检测。
4. **严格只读边界与零宿主/仓库污染**：
   - 零写入 `~/.gemini/antigravity/conversations/` 或 `~/.gemini/antigravity/brain/`（SQLite 采用临时快照拷贝只读，绝不在宿主目录生成 `-shm`/`-wal`）；
   - 零写入用户目标项目仓库；
   - 零网络传输（Git 探测同时禁用协议、SSH、凭据助手、fsmonitor、钩子与懒拉取）；
   - 严禁修改 `app.asar` 或 `agy-powertools/`，严禁使用 `innerHTML` / `eval` / 遮挡 `[data-agy-management-page]`。

---

## 4. 系统架构与模块边界

```text
~/.gemini/config/plugins/agy-powertools-mods-sidebar-progress/
├── package.json
├── plugin.json                         # 插件清单（<= 32 KiB，无 hooks / mcp / rules）
├── README.md
├── sidecars/
│   └── progress-monitor/
│       └── sidecar.json                # Antigravity 托管后台服务 + Aux Pane 入口
├── src/
│   ├── paths.mjs                       # 路径规范化（Windows 大小写/斜杠归一、file:// 解码、brain 边界校验）
│   ├── overrides-store.mjs             # 轻量私有存储（手动覆写/待条件备注/归档/忽略/手动目录/设置 + V1 state.json 迁移 + 互斥锁/原子写/.bak）
│   ├── step-reader.mjs                 # 原生 step(k/N) 增量只读解析器（反向分片尾扫 + 预算耗尽保留缓存 + 后台深扫 + task.md + 错误尾部检测）
│   ├── db-reader.mjs                   # 零写 SQLite 读取器（临时目录拷贝 .db/.wal 后只读解析 trajectory_metadata_blob 与 gen_metadata）
│   ├── status-classifier.mjs           # 全函数状态分类器（7 种明确态 + unknown，精准完X差Y汇总与项目覆写自动失效规则）
│   ├── git-inspector.mjs               # Fail-closed 本地只读 Git/GitHub 检测（Git >= 2.38 + GIT_ALLOW_PROTOCOL="" + Fetch URL 归属）
│   ├── workspace-inventory.mjs         # 项目清册（CDP 全部项目 + 无 CDP 本地会话扫描 + 手动登记目录合并）
│   ├── view-model.mjs                  # 统一视图合成器（有效汇总计数与悬停明细同源派生）
│   ├── cdp-client.mjs                  # DevToolsActivePort 发现、版本化主世界多源只读适配器 + 隔离世界渲染与受信任写桥接 + 心跳超时自清理
│   ├── sidebar-renderer.js             # 隔离世界纯 DOM 渲染器（event.isTrusted 校验、主目录与任务行徽标、心跳超时自卸载、零 innerHTML）
│   ├── aux-pane-server.mjs             # 官方 Aux Pane HTTP/API 服务（token 鉴权 + 项目登记 + 全部查看/微调操作）
│   └── sidecar-main.mjs                # Sidecar 主入口（事件驱动刷新 + 低频磁盘补偿巡检 + 断连快照失效）
├── scripts/
│   ├── install.mjs / install.ps1       # Sidecar-only 安装与 V1 升级清理脚本
│   └── uninstall.mjs / uninstall.ps1   # 完整卸载（支持 --keep-data）
└── test/                               # node:test 自动化测试套件
```

---

## 5. 关键子系统精确设计

### 5.1 版本化主世界多源只读适配器（`cdp-client.mjs`）
解决单一 `store.subscribe` 无法覆盖三个独立宿主状态源以及断连清理的问题：
- **三源独立订阅 + 初始快照**：注入主世界后立即采集并推送一次初始快照，同时分别绑定：
  1. Redux `store.subscribe(...)`（监听 `trajectorySummaries.summaries` 变更）；
  2. `projectManagementService.projectsStateProvider?.subscribe?.(...)` + 左侧栏 `MutationObserver`（监听项目增删、折叠展开与 DOM 重排）；
  3. 活跃会话 `agentStateProvider`（监听路由 `/c/<id>` 变化与输入框重新挂载并自动重绑新 provider，提供实时 `waitingSteps` / `step.status === 9` / `update_steps` / `errorMessage`）；
  - 当任一宿主 provider 未暴露 `.subscribe` 方法或版本结构变化时，自动启用 `2000ms` 轻量兜底轮询并在快照的 `capabilities` 字段上报降级原因（零静默失效）。
- **断连自愈与心跳 TTL（覆盖 CDP 突断与 Sidecar 崩溃）**：
  - Sidecar 每 `10s` 向已连接 Target 的主世界与隔离世界各发送一次轻量心跳；
  - 若任一世界超过 `35s` 未收到心跳，自动执行 `dispose()`：退订 `store`/`provider`/`MutationObserver`、移除所有 `[data-agy-ext-root="agy-powertools-mods-sidebar-progress"]`、`#ptmod-sp-style` 与 `data-ptmod-sp-hid`，保证 Hub 保持开启状态也能干净复原；
  - Sidecar 在 WebSocket 关闭或出错时立即清除该 Target 缓存的实时快照，避免滞留假“运行中”状态。

### 5.2 原生 `step(k/N)` 解析器与零写 SQLite 读取器（`step-reader.mjs` & `db-reader.mjs`）
- **与页面 `step(1/5)` 严格同口径**：
  - 分子 `completedSteps` 仅统计 `status === "done"` 的步骤数（与 Antigravity 页面及 `agy-powertools/lib/progress.mjs` 完全一致）；`skipped` 单独统计并在悬停详情展示；未完成步数 `remainingSteps = totalSteps - completedSteps - skippedSteps`（或页面待办数），`currentStepIndex` 指向首个 `failed` / `in_progress` / `pending` 步骤。
- **预算耗尽 ≠ 确认无步骤（防擦除有效进度）**：
  - 反向尾扫 `chunks/transcript/00000NNN.jsonl`（默认首轮预算 `8 个分片 / 512 KiB`）或 `transcript.jsonl`（尾部 `512 KiB`）：
    - 命中最新 `update_steps` -> `scanStatus: "found"`；
    - 扫完全部日志仍未出现 `update_steps` -> `scanStatus: "confirmed_none"`；
    - 触及首轮预算上限仍未命中 -> `scanStatus: "budget_exhausted"`，**绝不抹除该会话先前缓存的有效 `step(k/N)`**，而是保留旧可信步数（标 `staleSteps: true`）并排队执行一次有界后台深扫（上限 `24 分片 / 2 MiB`）。
  - `task.md` 仅在无 `update_steps` 或 `task.md` 的 `mtimeMs` 晚于最近一次 `update_steps` 时采纳。
- **零宿主目录写入的 SQLite 读取（`db-reader.mjs`）**：
  - 绝不直接对 `~/.gemini/antigravity/conversations/<cid>.db` 原位建连打开（防止 SQLite 在活跃 WAL 模式下向宿主目录写入 `-shm`/`-wal` 或触发 checkpoint）；
  - 改为仅在需要解析工作区元数据或回退错误时，将目标 `.db`（及若存在的 `-wal`、上限 `64 MiB`，超限则跳过并标 `metadataUnavailable`）复制到插件私有临时目录 `mkdtempSync`，在隔离临时目录内只读打开 `DatabaseSync(..., { readOnly: true })` 提取 `trajectory_metadata_blob` 与 `gen_metadata`，关闭后立即清理临时目录。

### 5.3 全函数状态分类与同源汇总（`status-classifier.mjs` & `view-model.mjs`）
- **全函数分类（覆盖 7 态 + `unknown`，永不把未知会话错算成已完成）**：
  对每条未归档顶层会话（过滤子智能体、`isSideQuestion`、`autoCommit`）：
  1. 实时态：`waiting === true` -> `needs_condition`（自动带待审批工具名）；`status ∈ {2, 4}` 或 `notFullyIdle`/`hasRunningSubagents` -> `running`；
  2. 会话级手动覆写（非运行态且未被更新的会话活动 `lastModifiedMs > override.setAtMs` 或原生崩溃推翻；`completed` 覆写一旦有新活动或崩溃自动解除；手工/V1 迁移的 `in_progress` 覆写展示为 `◐ k/N` / `◐ 进行中`，与宿主实时运行态 `●` 明确区分）；
  3. 非运行态自动判定：
     - `terminationReason ∈ {1, 3, 6, 11}` 或存在 `failed` 步骤或尾部有未恢复 `ERROR_MESSAGE` -> **`crashed`（`✕ 异常`）**；
     - `terminationReason === 2` 或空闲但原生步骤存在未完成项（`completedSteps + skippedSteps < totalSteps`）-> **`interrupted`（`⏸ k/N 剩M`）**；
     - 原生步骤全完成且无错误，或无步骤清单且明确正常终止（`terminationReason ∈ {4, 8, 10}` 或已确认完整历史回复且无错误）-> **`completed`（`✓`）**；
     - 元数据缺失、步骤扫描预算耗尽且无任何终态/历史证据 -> **`unknown`（`？`）**，单列计入 `unknownTaskCount`（绝不混入 `completedTaskCount`！）。
- **主目录同源汇总与项目级手动覆写失效规则**：
  - 主目录徽标与悬停详情从同一份有效任务列表派生：`completedTaskCount + remainingTaskCount + unknownTaskCount === totalVisibleTasks`；
  - 若项目设置了项目级手动完结 `projectOverride.status === "completed"`（记录 `setAtMs`）：当该项目下**任意任务**出现新活动（`lastModifiedMs > projectOverride.setAtMs`）或进入 `running`/`needs_condition`/`crashed` 时，自动挂起该过期项目完结覆写，防止新开的未完成任务被旧对勾掩盖；
  - 主目录徽标展示规则：
    - `totalVisibleTasks === 0`（空闲项目）-> 不显示进度胶囊，仅显示 GitHub 徽标；
    - `remainingTaskCount === 0 && unknownTaskCount === 0` -> `✓ 完{completedTaskCount}`；
    - `remainingTaskCount === 1` 且唯一未完成任务有 `totalSteps > 0` -> `{icon} 完{completedTaskCount} 差1 · {done}/{total}`；
    - 其余情况 -> `{icon} 完{completedTaskCount} 差{remainingTaskCount}`（若存在 `unknownTaskCount > 0` 在悬停卡片单列“未确认 X 个”）。

### 5.4 Fail-Closed 本地只读 Git/GitHub 检测（`git-inspector.mjs`）
- 启动校验 `git --version >= 2.38.0`（否则 fail-closed 返回 `unavailable`）。
- 每次调用均强制设置环境变量与参数：
  - 环境变量：`GIT_OPTIONAL_LOCKS=0`、`GIT_NO_LAZY_FETCH=1`、`GIT_ALLOW_PROTOCOL=""`（彻底阻断任何 Git 传输协议）、`GIT_SSH_COMMAND=false`、`GIT_TERMINAL_PROMPT=0`、`GCM_INTERACTIVE=never`；
  - 命令参数：`--no-optional-locks -c core.fsmonitor=false -c core.untrackedCache=false -c credential.helper= -c core.hooksPath=`（彻底阻断仓库内可执行 helper/hook）；
  - 其余规则保持与既有已验证设计一致：NUL 分隔 `git status --porcelain=v1 -z -b`、按有效 **Fetch URL** (`git remote get-url <upstreamRemote>`) 判定 GitHub 上游、独立读取 `--push` URL 作悬停展示、完整 11 态与 `stale` 过期保护。

### 5.5 隔离世界受信任用户事件与安全桥接（`sidebar-renderer.js` & `cdp-client.mjs`）
- 主世界仅通过只读遥测 Binding（`__ptmodSpTelemetry`）上报发现数据，Sidecar 在该通道上严格拒绝任何写操作。
- 隔离世界（`Page.createIsolatedWorld`）独享写 Binding（`__ptmodSpAction`）及闭包私有每连接随机 `bridgeNonce`；**所有点击/提交回调必须校验 `event.isTrusted === true`**，阻断主页面脚本在共享 DOM 上派发伪造 `click()` 跨越世界边界触发写操作；Sidecar 收到动作后始终按当前最新服务端 `hid -> workspaceKey / conversationId` 映射校验并写入 `overrides-store.mjs`。

---

## 6. 验证与测试策略

### 6.1 自动化测试套件（Node.js 内置 `node:test`）
1. **`test/step-reader.test.mjs`**：单文件与多 chunk 反向尾扫、严格 `done` 分子与 `skipped` 分离、预算耗尽保留旧缓存（不擦除有效步数）与后台深扫、`task.md` 优先级、未恢复 `ERROR_MESSAGE` vs 恢复后正常回复。
2. **`test/db-reader.test.mjs`**：真实活跃 WAL 模式 SQLite 夹具，验证通过隔离临时拷贝读取元数据后**原始目录文件列表与 mtime/size 零变化**。
3. **`test/status-classifier.test.mjs`**：全函数 7 态 + `unknown` 完备性、`completed + remaining + unknown === total` 不变量、主目录 `完X 差Y` 及单未完成任务附 `3/7`、新活动自动挂起过期项目级完结覆写、归档排除统计。
4. **`test/git-inspector.test.mjs`**：11 种状态、Fetch/Push 双向分主机、游离 HEAD、分叉、NUL 重命名、partial-clone 缺对象与配置恶意 `core.fsmonitor`/`core.hooksPath` 零执行零传输 fail-closed 验证。
5. **`test/overrides-store.test.mjs`**：V1 `state.json` 平滑迁移、并发互斥锁、`.bak` 恢复、步数元组校验。
6. **`test/sidebar-renderer-and-aux.test.mjs`**：双世界隔离（主世界遥测拒写 + 合成非 `isTrusted` 点击事件被忽略不改持久化状态）、心跳超时自清理、主目录与任务行渲染、Aux Pane 鉴权与无 CDP 发现/手动登记。
7. **`test/installer.test.mjs`**：全新 Sidecar-only 安装与**从 V1 遗留布局（含 `hooks.json`/`mcp_config.json`/`rules/`）升级安装**，验证旧 Hook/MCP 清单彻底移除且私有 `plugin_data` 完整保留。

### 6.2 实机宿主验收清单（与 `agy-powertools` v2.20.0 共存）
1. 从 V1 升级安装并重启 Antigravity，确认无任何 Hook/MCP 注册且原有 `plugin_data` 保留；
2. 观察主世界三源订阅正常工作：空闲项目显示 GitHub 徽标，主目录显示 `完X 差Y`，展开后单任务行与页面 `step(k/N)` 保持同步；
3. 实测多步任务从运行 (`●`) -> 审批弹窗 (`⏳ 待条件`) -> 取消 (`⏸`) / 报错 (`✕ 异常`) -> 完成 (`✓`)，全程零 AI 追问、零额外 Token；
4. 强制断开 Sidecar/CDP 同时保持 Hub 打开，验证 35 秒内左侧栏自动清理残留徽标与样式；
5. 无 CDP 模式打开 Aux Pane，验证本地会话项目自动展示与「+ 添加本地项目目录」登记空项目全流程；
6. 打开 `Powertools -> 设置` 无冲突；执行 `uninstall.ps1` 后零残留。

---

## 7. 决策归属清单

- **由用户明确决定的核心项**：
  - 不用 `Stop` Hook，不通过跟 AI 交互询问状态；改为直接复用 Antigravity 页面同源的 `step(k/N)` 与内部状态变化自动驱动。
  - 明确区分已完成、运行中、中断卡在 `k/N`、异常退出（`✕`）、需要条件满足（`⏳`）及 GitHub 同步状态；主目录显示内部任务完成了几个、还差几个没完成。
- **设计中由我拟定的默认项（可在批准前调整）**：
  - 升级时自动清理旧版 V1 的 `hooks.json` / `mcp_config.json` / `rules/`，并平滑保留迁移原有私有配置。
  - 左侧栏默认同时开启主目录汇总徽标与子会话任务行徽标（可在设置关闭任务行徽标）；保留纯本地的可选手动微调（如手动备注“待条件”或归档旧会话）。
  - 无 CDP 时自动扫描所有有历史会话的项目，0 对话空项目支持在 Aux Pane 一键手动登记（有 CDP 时自动全量发现）。
