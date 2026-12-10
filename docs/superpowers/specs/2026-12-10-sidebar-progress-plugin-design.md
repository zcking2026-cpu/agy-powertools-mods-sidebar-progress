# Antigravity 左侧栏项目进度与 GitHub 同步状态插件设计文档

- **日期**: 2026-12-10
- **插件 ID**: `agy-powertools-mods-sidebar-progress`
- **显示名称**: `Sidebar Progress & GitHub Sync`
- **项目规模**: 完整项目（多组件 Antigravity 2.0 伴生插件：本地 MCP 工具 + 生命周期 Hooks + 托管 Sidecar + 原生左侧栏双世界 CDP 徽标注入 + 官方右侧辅助面板 + 安装/卸载脚本 + 自动化测试）
- **状态**: 待用户最终确认批准（已纳入用户新增的「异常退出 / 需满足条件标识」「主目录内部任务完成数与剩余数汇总」「子会话任务行徽标」，以及 CrossVerify `aud_d379466e2488410e` 审校优化）

---

## 1. 意图与背景（Why）

在 Antigravity 2.0 桌面端同时推进多个项目时，原生左侧栏仅展示项目名称、会话标题和临时流式旋转动画，存在三个核心痛点：

1. **项目整体与内部任务进度不可见、容易漏看**：无法从左侧栏主目录一眼看出该项目内部**已经完成了几个任务、还差几个没完成**，也看不出未完成任务究竟是正常中断、**异常退出**、还是**等待外部条件满足**，以及具体卡在总步骤的第几步。
2. **代码同步状态不可见**：无法从左侧栏直接看出项目当前是否已关联 GitHub、是否存在未提交改动或本地未推送提交。
3. **仅靠被动猜测日志不准确且容易遗漏**：需要把**进度更新作为强制检查点直接嵌入会话模型工作流**，并建立**四层失败兜底保险**，确保即使 `Stop` 钩子未能唤起 AI、续写中途失败、模型拒绝补记或客户端异常退出，未完成任务依然会被明确标出且绝不静默丢失。

---

## 2. 目标、非目标与反目标

### 目标（Goals）
1. **原生左侧栏双层级直出状态（主目录 + 内部任务行，含空闲项目）**：
   - **主目录（项目分组头）进度汇总徽标**：按紧急度展示聚合状态图标 + **内部任务完成了几个、还差几个没完成**：
     - 全部完成：`✓ 完3`
     - 存在 1 个未完成任务且已拆步数：`{图标} 完2 差1 · 3/7`（不展开目录也能同时看到任务汇总与唯一未完成任务卡在第几步）
     - 存在多个未完成任务或未拆步数：`{图标} 完1 差2`
     - 状态聚合优先级：`✕`（异常退出）> `⏳`（需满足条件）> `⏸`（中断未完）> `⚠`（待核对）> `●`（实时运行中）> `⟳`（补记中）> `◐`（进行中·待续）> `✓`（全部完成）> `空闲`（无进度胶囊）。
   - **内部任务行（主目录下的单条会话 `.agy-sidebar-row`，默认开启、可在设置关闭）**：展示该单任务自身状态图标与步骤进度（已完成几步 / 还差几步）：
     - `✓`（已完成）
     - `✕ 异常 3/7`（异常退出：报错 / 超时 / 崩溃，红色 `--error`）
     - `⏳ 待条件 2/5`（需要满足前置条件：如缺密钥、待审批、待外部依赖，紫/琥珀色，悬停显示具体待满足条件）
     - `⏸ 3/7 剩4`（中断或暂停，琥珀色）
     - `⚠ 待核对` / `⚠ 3/7`（兜底未确认，琥珀色）
     - `● 2/5`（实时运行中，呼吸点）
     - `◐ 2/5`（进行中·待续，静态非动画）
   - **主目录 GitHub 同步徽标**：基于严格本地只读 Git 检测，以当前分支上游所属远端的**有效 Fetch URL** 判定 GitHub 归属，区分 `GH ✓`、`GH ↑N`、`GH ↓K`、`GH ↑N↓K`（分叉）、`GH ✎M`（工作区未提交，独立于领先/落后计数）、`无上游`、`非GH上游`、`游离HEAD`、`未绑GH`、`检测中/不可用`。
2. **模型强制更新闭环**：通过 `rules/AGENTS.md` + 极简本地 MCP 工具 + `PreInvocation` / `PostToolUse` / `Stop` 钩子，要求模型在完成实质开发工作后更新当前任务的结构化进度（含状态：`in_progress | completed | interrupted | crashed | needs_condition | paused`，已完成步数/总步数、当前步骤、待满足条件说明与下一步计划）。
3. **四层失败兜底保险**：覆盖 `Stop` 未能唤起 AI、续写启动后无终态、模型二次忽略、用户手动取消、报错/超时异常退出以及客户端崩溃未触发 `Stop` 等全部场景；每个活跃阶段均具有确定性终态上限。
4. **悬停详情与一键人工兜底**：
   - 悬停主目录徽标：展示**主目录任务总览（已完成 X 个 / 还差 Y 个）**、逐条未完成任务明细（状态、步数、卡点、待满足条件、异常退出原因）以及 Git 分支/Fetch/Push 详情；
   - 点击主目录或任务行徽标弹出轻量浮层：支持一键「标记已完成 ✓」、切换「待条件 / 异常退出 / 中断」、填写待满足条件说明、手动修正 `k/N`、恢复自动追踪、刷新 Git 状态、忽略项目或归档某条内部任务。
5. **无 CDP 完整的官方右侧辅助面板（Aux Pane）**：具备独立于 CDP 的项目发现与手工登记入口，保证全新无 CDP 安装下即可发现/登记本地项目、查看主目录与内部任务明细及 GitHub 状态并执行全部编辑操作。
6. **和平共存与零仓库污染**：遵守 `agy-powertools` 伴生插件规范，不修改 `app.asar` 或 `agy-powertools/`，不向目标项目目录写入进度文件。

### 视觉草图（左侧栏效果）
```text
▾ 左侧边栏进度展示          [✕ 完2 差1 · 3/7] [GH ↑2]   ← 主目录：完2个任务、差1个（含异常退出）
    ✓ 需求与架构设计          [✓]
    ✓ 本地Git检测模块         [✓]
    ✕ 侧栏CDP注入调试         [✕ 异常 3/7 剩4]           ← 异常退出，完3步还差4步
▾ 电商后台重构              [⏳ 完1 差2] [GH ✎3]         ← 主目录：完1个、差2个（含待满足条件）
    ✓ 数据库迁移脚本          [✓]
    ⏳ 微信支付回调联调       [⏳ 待条件 2/5]            ← 悬停：需先配置沙箱回调证书
    ⏸ 订单导出功能            [⏸ 1/4 剩3]                ← 中断，还差3步
▾ 个人博客                  [✓ 完3] [GH ✓]               ← 全部完成 + GitHub已同步
```

### 非目标（Non-Goals）
- 不执行自动 `git push` / `git commit` / `git fetch` 后台联网轮询（零外部网络访问）。
- 不接入 GitHub OAuth Token、PR/Issue/Actions 状态查询。
- 不替代 `agy-powertools` 的用量统计、多账号切换、翻译或流光动效功能。
- 不修改 Antigravity 原始项目名称、会话标题或客户端安装二进制文件。

### 反目标（Anti-Goals — 即使技术上能跑通也视为失败）
- **绝不死循环追问模型**：每个逻辑轮次最多触发 `1` 次 `Stop` 续写；纯问答与只读/未知效果命令轮次绝不触发续写，也不得被异常终止或后台自愈覆写项目进度。
- **绝不把项目卡死在“运行中”或“等待续写”**：所有活跃阶段（`running`、`awaiting_continuation`、`running_continuation`）均具备硬超时上界，超时必收敛到终态。
- **绝不张冠李戴**：无法证明规范工作区路径的侧栏项目头保持中性，绝不靠显示名猜测挂载其他项目的徽标或操作按钮。
- **绝不污染目标项目 Git 工作区**：不得在目标项目目录生成追踪文件。
- **绝不使用不安全 DOM 注入**：严禁 `innerHTML` / `outerHTML` / `insertAdjacentHTML` / `eval`；严禁在主页面世界暴露写操作桥接或遮挡 `[data-agy-management-page]`。

---

## 3. 平台约束、已核实接口与共存红线

1. **运行环境**：Windows 优先（同时兼容 macOS/Linux 路径处理），零第三方 npm 运行时依赖，仅使用 Node.js `>= 22.13` 内置模块（`node:fs`、`node:http`、`node:child_process`、`node:crypto`、原生 `WebSocket`、`node:test`），支持系统 Node 或 Antigravity 自带 `agy-node`；本地只读 Git 探测要求本机 Git `>= 2.38.0`（支持 `GIT_NO_LAZY_FETCH=1` 强隔离，不满足时 fail-closed 返回 `unavailable`）。
2. **安装与数据目录**：
   - 插件目录：`~/.gemini/config/plugins/agy-powertools-mods-sidebar-progress/`
   - 持久化数据目录：`~/.gemini/antigravity/plugin_data/agy-powertools-mods-sidebar-progress/`
3. **伴生共存规范（核自本机 `agy-powertools` v2.20.0 `docs/COMPANION_PLUGINS.md`）**：
   - 插件 ID 匹配 `^agy-powertools-mods-[a-z0-9][a-z0-9-]{0,47}$`，`plugin.json` 为普通文件且 `<= 32 KiB`。
   - 所有注入 DOM 根节点携带 `data-agy-ext-root="agy-powertools-mods-sidebar-progress"`，CSS 类前缀统一为 `.ptmod-sp-*`，注入 `<style id="ptmod-sp-style">`。
   - 主题变量复用 `--sidebar`、`--card`、`--border`、`--foreground`、`--muted-foreground`、`--primary`、`--success`、`--warning`、`--error` 及 `:root.dark` / `body[data-agy-theme]`。
   - 不写入 `agy-powertools/` 及其 `plugin_data/agy-powertools/`，不读取其他插件的系统凭据。
4. **Antigravity 2.0 宿主接口契约（核自本机 `agy-fast` / `crossverify` / `agy-powertools` 运行时清单）**：
   - `mcp_config.json` 支持 `${PLUGIN_ROOT}` 与 `tools.<name>.eager: true`。
   - `hooks.json` 中 `PreInvocation`、`Stop` 为扁平 handler 数组；`PostToolUse` 使用 `matcher` + `hooks` 嵌套结构；Hook `stdin` 提供 `conversationId`、`invocationNum`、`workspacePaths`、`transcriptPath`（`Stop` 额外提供 `terminationReason`）。
   - Sidecar Aux Pane 由 `sidecars/progress-monitor/sidecar.json` 声明 `SIDECAR_UI_ENTRYPOINT_AUX_PANE`，宿主注入 `ANTIGRAVITY_SIDECAR_WEB_PORT` 与 `ANTIGRAVITY_SIDECAR_UI_TOKEN`（`x-sidecar-token` Header 或 `?token=` 查询参数，`crypto.timingSafeEqual` 校验）。
   - 原生左侧栏 DOM 选择器与双世界 CDP 接入契约：`[role="navigation"][aria-label="Sidebar"]` / `[data-agy-original-aria-label="Sidebar"]`、`[data-testid="project-header-container"]`、`[data-testid="project-header"]`、`.agy-sidebar-row a[href^="/c/"]`；通过 `DevToolsActivePort` -> `http://127.0.0.1:<port>/json/list` 发现 Hub 页面 Target（独立多 CDP WebSocket 客户端共存）。
   - *注*：由于当前插件仓库尚无代码实现，宿主 DOM 选择器、双世界上下文与 Powertools 共存须通过第 11.2 节的实机宿主验收清单验证确认。

---

## 4. 方案比选（Approaches）

在编写设计前，我们对比了 3 套可行方案，并完成了 CrossVerify 独立跨模型盲评（`aud_a5162f36d0327c4f`，评审模型 `gpt-sol62`）：

| 方案 | 核心思路 | 优势 | 权衡与局限 |
| --- | --- | --- | --- |
| **方案 A（已选定）** | 原生左侧栏双世界 CDP 伴生插件 + 极简本地 MCP 工具 + `Stop` 强制钩子 + 无 CDP 完整 Aux Pane 看板 | 唯一同时满足原生左侧栏直显、模型中途实时持久化、轮次级强校验与项目 Git 零污染；无 CDP 时仍完整可用 | 多一个极轻量本地 MCP 进程（每次调用约 1–1.5s 桌面端审校耗时）；原生左侧栏依赖本机 CDP 与 DOM 选择器 |
| **方案 B** | 纯官方 API（仅 Aux Pane 看板，零 CDP）+ 极简 MCP + `Stop` 强制钩子 | 100% 官方接口，不受客户端 DOM 改版影响 | 左侧栏本身无任何图标变化，必须切开右侧面板查看，违背核心防遗忘诉求 |
| **方案 C** | 原生左侧栏伴生插件 + 零 MCP（靠 `update_steps` / 回复尾部结构化标记 + `Stop` 解析日志） | 无 MCP 进程与工具审校延迟 | 强依赖日志刷盘时机与模型输出格式稳定性；任务中途崩溃未走到 `Stop` 时易丢失本轮进度 |

**选定结论**：本方推荐与 CrossVerify 独立评审一致选择 **方案 A**。

---

## 5. 系统架构与组件边界

```text
~/.gemini/config/plugins/agy-powertools-mods-sidebar-progress/
├── plugin.json                        # 插件清单（<= 32 KiB）
├── mcp_config.json                    # 注册 2 个 eager 本地 MCP 工具
├── hooks.json                         # PreInvocation / PostToolUse / Stop 生命周期钩子
├── rules/
│   └── AGENTS.md                      # 注入会话模型的精简进度更新规则
├── sidecars/
│   └── progress-monitor/
│       └── sidecar.json               # Antigravity 托管后台服务 + Aux Pane 入口
├── src/
│   ├── paths.mjs                      # 路径规范化（Windows 大小写/斜杠归一、plugin_data 与 brain 路径校验）
│   ├── store.mjs                      # 统一状态契约、双层互斥锁与同实例围栏、原子写、.bak 快照恢复
│   ├── domain-actions.mjs             # 唯一共享领域校验、项目内多任务聚合与状态迁移函数
│   ├── command-classifier.mjs         # 参数感知的只读 / 实质 / 未知三态命令与工具分类器
│   ├── transcript-fallback.mjs        # 有界、按轮次水位线与任务归属过滤的二级兜底提取器
│   ├── git-inspector.mjs              # 严格本地只读 Git / GitHub 检测（Git >= 2.38 + GIT_NO_LAZY_FETCH=1 + Fetch URL 归属校验）
│   ├── workspace-inventory.mjs        # CDP 无关的项目清册（registeredWorkspaces + 本地只读宿主元数据扫描 + CDP 发现合并）
│   ├── view-model.mjs                 # 统一视图合成器（项目聚合计数 + 内部任务明细 + liveOverlay + gitStatus）
│   ├── mcp-server.mjs                 # 极简 stdio JSON-RPC MCP Server（支持带 token 原子提交与无 token 暂存）
│   ├── hook-handler.mjs               # PreInvocation / PostToolUse / Stop 统一入口（幂等重放与宿主 invocationNum 绑定）
│   ├── reconciler.mjs                 # 全阶段有界终态与共享终态判定的后台自愈调谐器
│   ├── cdp-client.mjs                 # DevToolsActivePort 发现、主世界只读探针 + 隔离世界渲染与写桥接、重注入与卸载清理
│   ├── sidebar-renderer.js            # 隔离世界纯 DOM 渲染器（项目头聚合徽标 + 子会话任务行徽标，零 innerHTML）
│   ├── aux-pane-server.mjs            # 官方 Aux Pane HTTP/API 服务（token 鉴权 + 项目登记 + 共享 domain-actions）
│   └── sidecar-main.mjs               # Sidecar 主入口（调度 inventory + reconciler + git + view-model + CDP + Aux）
├── scripts/
│   ├── install.mjs / install.ps1      # Windows/跨平台一键安装（解析并固化节点路径，保留已有 plugin_data）
│   └── uninstall.mjs / uninstall.ps1  # 完整卸载（支持 --keep-data）
└── test/                              # node:test 单元测试、并发交错测试与状态机集成测试
```

### 数据流向与单一权威边界
1. **持久化与领域权威（`store.mjs` + `domain-actions.mjs`）**：所有状态写入（Hooks、MCP、Reconciler、CDP 隔离世界浮层、Aux Pane）必须经由 `domain-actions.mjs` 的同一套校验、任务聚合与版本递增规则，通过 `store.mjs` 原子落盘至 `state.json`。
2. **CDP 无关的项目发现与统一视图（`workspace-inventory.mjs` + `view-model.mjs`）**：
   - 项目清册聚合 **4 个规范来源**（所有路径做 `path.resolve` + 目录存在校验，彼此去重）：`registeredWorkspaces`（Aux Pane 手动登记 + `PreInvocation` 自动登记）、`state.json` 已有 `projects`/`conversationToWorkspace`、只读扫描 `~/.gemini/antigravity/` 本地会话工作区元数据、以及 CDP 主世界只读探针上报的本地 `folderUri`。
   - `view-model.mjs` 为每个项目计算主目录汇总指标：
     - `completedTaskCount`：该项目下未归档内部任务中 `effectiveStatus === "completed"` 的数量；
     - `remainingTaskCount`：该项目下未归档内部任务中未完成任务数量（涵盖 `in_progress`、`interrupted`、`crashed`、`needs_condition`、`unconfirmed`、`paused`）；
     - `headlineStatus`：按最高紧迫优先级汇总主目录图标（`crashed` > `needs_condition` > `interrupted` > `unconfirmed` > `running` > `awaiting_continuation` > `in_progress` > `paused` > `completed` > `idle`）；
     - **实时运行态 `liveOverlay` 仅作为叠加层展示，绝不覆盖底层已保存的 `tasks` 进度**。

---

## 6. 统一状态契约、项目内多任务模型与并发安全

数据存储在 `~/.gemini/antigravity/plugin_data/agy-powertools-mods-sidebar-progress/state.json`（`schemaVersion: 1`），配套 `state.json.bak`（最近一次有效提交备份）与 `diagnostics.jsonl`（上限 200 行滚动错误日志）。

### 6.1 规范项目键（`workspaceKey`）与内部任务键（`taskKey`）
- `workspaceKey`：对绝对路径执行 `path.resolve`，统一转 `/`、去除尾部 `/`（盘符根 `d:/` 保留），Windows 下转小写；保留原始大小写 `workspacePath` 与目录名 `displayName`。
- `taskKey`：每个项目下通过 `projects[workspaceKey].tasks[taskKey]` 追踪其内部多个任务：
  - 来自会话模型与 Hooks 的任务，默认以 `conversationId` 作为 `taskKey`（一对一对应左侧栏主目录下的会话行，天然实现“展开主目录看到每个内部任务状态，收起主目录看到完成几个、还差几个”）；
  - 若用户在 Aux Pane 或模型显式传入自定义 `task_id`（例如在一个长会话里拆分多个子项目任务），也支持作为独立 `taskKey` 纳入同一主目录的 `completedTaskCount / remainingTaskCount` 汇总。

### 6.2 核心数据结构
```json
{
  "schemaVersion": 1,
  "updatedAtMs": 1796875200000,
  "registeredWorkspaces": {
    "d:/project/demo": {
      "workspaceKey": "d:/project/demo",
      "workspacePath": "d:\\Project\\demo",
      "displayName": "demo",
      "source": "aux_manual",
      "addedAtMs": 1796875000000
    }
  },
  "projects": {
    "d:/project/demo": {
      "revision": 7,
      "workspaceKey": "d:/project/demo",
      "workspacePath": "d:\\Project\\demo",
      "displayName": "demo",
      "ignored": false,
      "manualOverride": null,
      "tasks": {
        "conv-uuid-1": {
          "taskKey": "conv-uuid-1",
          "conversationId": "conv-uuid-1",
          "title": "需求与架构设计",
          "archived": false,
          "status": "completed",
          "completedSteps": 4,
          "totalSteps": 4,
          "currentStepIndex": 4,
          "currentStepTitle": "评审定稿",
          "conditionNote": "",
          "nextAction": "",
          "steps": [],
          "source": "mcp",
          "inferred": false,
          "failureReason": "",
          "failureDetail": "",
          "lastCheckpointId": "chk_1001",
          "lastLogicalTurnId": "lt_01",
          "lastTouchedFiles": ["docs/design.md"],
          "manualOverride": null,
          "updatedAtMs": 1796875100000
        },
        "conv-uuid-2": {
          "taskKey": "conv-uuid-2",
          "conversationId": "conv-uuid-2",
          "title": "微信支付回调联调",
          "archived": false,
          "status": "needs_condition",
          "completedSteps": 2,
          "totalSteps": 5,
          "currentStepIndex": 3,
          "currentStepTitle": "验证沙箱签名回调",
          "conditionNote": "等待用户配置微信商户沙箱证书与回调白名单",
          "nextAction": "拿到证书后运行回调集成测试",
          "steps": [
            { "title": "搭建回调路由", "status": "done" },
            { "title": "实现验签工具", "status": "done" },
            { "title": "验证沙箱签名回调", "status": "needs_condition" },
            { "title": "处理幂等入库", "status": "pending" },
            { "title": "补齐单测", "status": "pending" }
          ],
          "source": "mcp",
          "inferred": false,
          "failureReason": "",
          "failureDetail": "",
          "lastCheckpointId": "chk_1002",
          "lastLogicalTurnId": "lt_02",
          "lastTouchedFiles": ["src/pay/callback.mjs"],
          "manualOverride": null,
          "updatedAtMs": 1796875200000
        }
      },
      "recentDiagnostics": []
    }
  },
  "pendingCheckpoints": {},
  "activeTurns": {
    "conv-uuid-2": {
      "logicalTurnId": "lt_20261210_02",
      "conversationId": "conv-uuid-2",
      "taskKey": "conv-uuid-2",
      "originInvocationNum": 4,
      "currentInvocationNum": 4,
      "turnToken": "a1b2c3d4",
      "workspaceKey": "d:/project/demo",
      "workspacePath": "d:\\Project\\demo",
      "transcriptPath": "C:\\Users\\...\\brain\\conv-uuid-2\\.system_generated\\logs\\transcript.jsonl",
      "initialNumSteps": 12,
      "startedAtMs": 1796875100000,
      "lastActivityAtMs": 1796875180000,
      "hardDeadlineMs": 1796876900000,
      "expectedProjectRevision": 6,
      "phase": "running",
      "workRevision": 2,
      "checkpointedWorkRevision": 0,
      "substantiveWork": true,
      "unknownCommands": [],
      "touchedFiles": ["src/pay/callback.mjs"],
      "taskMdTouchedInTurn": false,
      "continuationCount": 0,
      "continuationRequestedAtMs": null,
      "awaitingDeadlineMs": null,
      "continuationStartedAtMs": null,
      "continuationHardDeadlineMs": null
    }
  },
  "retiredInvocations": {},
  "conversationToWorkspace": {
    "conv-uuid-1": "d:/project/demo",
    "conv-uuid-2": "d:/project/demo"
  },
  "settings": {
    "enforceStopCheckpoint": true,
    "showConversationBadges": true,
    "continuationGraceMs": 90000,
    "continuationRunMaxIdleMs": 180000,
    "staleRunningMs": 300000,
    "maxTurnLifetimeMs": 1800000
  }
}
```

### 6.3 任务状态枚举、共享领域契约与版本围栏（`domain-actions.mjs`）
所有端（MCP、Hooks、Reconciler、CDP 浮层、Aux Pane）共享同一状态枚举与校验逻辑：
- **标准任务状态枚举（8 种）**：
  1. `completed`（`✓` 绿）：任务已完结。
  2. `in_progress`（`◐` 主色）：正常推进中、尚未完结。
  3. `interrupted`（`⏸` 琥珀）：中途暂停或用户手动取消，停在某步待继续。
  4. `crashed`（`✕` 红）：**异常退出**（API 报错、执行超时、进程异常崩溃、错误中断），视觉上高优先级标红提醒排查。
  5. `needs_condition`（`⏳` 紫/琥珀）：**需要满足前置条件**（等待审批、缺少密钥/账号/外部资源、依赖其他任务完成），要求填写简短 `conditionNote`。
  6. `unconfirmed`（`⚠` 琥珀）：兜底待核对（Stop 续写未触发、模型二次未汇报、无 CDP 长时静默等）。
  7. `paused`（`⏸` 灰）：用户主动挂起。
  8. `idle`（中性）：尚未开始或无任务记录。
- **步数元组严格不变量**：
  - `totalSteps` 与 `completedSteps` 均为非负整数；
  - `totalSteps === 0` 时**必须满足 `completedSteps === 0`**（拒绝 `8/0`，返回 `INVALID_STEP_RANGE`）；
  - `totalSteps > 0` 时必须满足 `0 <= completedSteps <= totalSteps`（拒绝 `8/5`）；
  - 直接提交 `status === "completed"` 且 `totalSteps > 0` 时必须满足 `completedSteps === totalSteps`（否则返回 `INCONSISTENT_COMPLETED_STEPS`）；
  - 提交 `status === "needs_condition"` 时建议提供 `conditionNote`（若未传则自动回退 `currentStepTitle` 或 `"等待前置条件满足"`）。
- **一键「标记已完成 ✓」语义**：
  - 作用于单条任务：若该任务 `totalSteps > 0`，`task.manualOverride = { status: "completed", completedSteps: totalSteps, totalSteps, setAtMs }`（保留原 `saved` 步数供「恢复自动追踪」）；若 `totalSteps === 0`，置 `0/0`。
  - 作用于主目录（项目级一键完结）：设置 `project.manualOverride = { status: "completed", setAtMs }`，主目录直接显示 `✓ 完{totalTasks}`（保留各内部任务原始状态供「恢复自动追踪」无损恢复）。
- **`ignored` 与 `archived` 持久化语义**：
  - 忽略项目仅置 `projects[workspaceKey].ignored = true` 并递增 `revision`，绝不删除记录，后续新会话不自动复活，仅可在 Aux Pane 恢复追踪；
  - 归档某条旧内部任务仅置 `task.archived = true`（不计入主目录 `完X 差Y`），可随时在 Aux Pane 取消归档。
- **统一项目版本围栏（覆及 tokened MCP、staged `PostToolUse`、Stop 与 Reconciler）**：
  - 每次写入 `tasks` / `manualOverride` / `ignored` 均递增 `project.revision += 1`。
  - 无论 tokened 路径还是 tokenless staged `PostToolUse` 提交路径，均调用**同一个 `commitCheckpoint` 事务函数**：核验 `project.revision === activeTurn.expectedProjectRevision` 后更新目标 `task`、`project.revision += 1`、**同步推进 `activeTurn.expectedProjectRevision = project.revision`**。
  - 若 `project.revision > activeTurn.expectedProjectRevision`（已有并发会话或用户手工操作抢先提交）：拒绝覆写项目/任务状态，退役过期轮次并记录 `recentDiagnostics`。
  - 清除项目级或任务级手动「已完成」：仅当一条真正的新逻辑轮次在 `manualOverride.setAtMs` 之后启动、满足版本围栏、`substantiveWork === true` 且提交了有效 MCP `in_progress` 检查点时才自动解除。

### 6.4 双层互斥锁、同实例恢复围栏与故障分级（`store.mjs`）
1. **正常获取与死锁互斥回收**：
   - 正常获取锁：`open("state.lock", "wx")` 写入 `{ ownerToken, pid, createdAtMs }`；竞争退避最长 `2000ms`。
   - 仅当 `state.lock` 超过 `10000ms` 且 `process.kill(pid, 0)` 确认为 `ESRCH`（死亡 PID）时，先抢占排他回收锁 `open("state.reclaim.lock", "wx")`（记录自身 `{ ownerToken, pid, createdAtMs }`）；唯一胜者复核 `state.lock` 仍为同一个死 `ownerToken` 且进程已死后，替换成自己的新 `state.lock` 并释放 `state.reclaim.lock`；其余竞争者收到 `EEXIST` 直接退回重试，绝不误删新锁。若 `state.reclaim.lock` 自身持有者死亡且超过 `10000ms`，采用相同死亡 PID 核验后清理并重试。
   - 提交前复核 `state.lock` 的 `ownerToken` 与 `state.json` `stat` 一致后再 `rename(tmpPath, statePath)`。
2. **故障分级与 `.bak` 恢复**：
   - `ENOENT` 初始化空状态；瞬时 I/O 错误（`EBUSY`/`EACCES`/`EPERM`）指数退避重试 3 次，失败抛出 `TRANSIENT_IO_ERROR` 绝不以空状态覆写；`SyntaxError` 备份 `.corrupt.<ts>` 并从 `state.json.bak` 恢复。
   - `Stop` 预落盘失败时写入 `diagnostics.jsonl` + `stderr` 并返回 `{"decision":"allow_stop"}`。

---

## 7. 模型强制更新闭环与四层失败兜底保险

### 7.1 极简 MCP 工具契约（`src/mcp-server.mjs`）
暴露 **2 个 eager 工具**：
1. **`sidebar_progress_update`**
   - 必填：`workspace_path`、`status`（`in_progress | completed | interrupted | crashed | needs_condition | paused`）、`completed_steps`、`total_steps`、`current_step_title`。
   - 可选：`task_id`（默认绑定当前会话 `conversationId`）、`task_title`、`condition_note`（`needs_condition` 时说明需要满足什么条件）、`next_action`、`steps`（`[{ title, status }]`）、`turn_token`（推荐，由 `PreInvocation` 注入）、`conversation_id`。
   - **路径 A（带 `turn_token` — 主路径）**：单次原子事务校验 `turn_token`、规范 `workspaceKey`、`expectedProjectRevision` 与步数元组 -> 提交 `projects[workspaceKey].tasks[taskKey]` -> 冻结 `coveredWorkRevision = activeTurn.workRevision` -> 推进 `checkpointedWorkRevision` 与 `expectedProjectRevision` -> 返回 `{ ok: true, staged: false, checkpointId, workspaceKey, taskKey, coveredWorkRevision, projectRevision }`。
   - **路径 B（无 `turn_token` — 暂存后提交，零提前污染）**：MCP 校验参数后仅暂存至 `pendingCheckpoints[checkpointId]`（附创建时间戳，绝不提前改写 `projects`）；由宿主权威 `PostToolUse` 核验 `(hostConversationId, hostInvocationNum, workspaceKey, expectedProjectRevision)` 后调用同一 `commitCheckpoint` 函数原子提交并同步推进 `expectedProjectRevision` 与 `checkpointedWorkRevision`。
2. **`sidebar_progress_get`**
   - 可选 `workspace_path`，只读返回项目汇总（已完成几个、还差几个）及内部任务明细。

### 7.2 参数感知的三态命令/工具分类器（`src/command-classifier.mjs`）
将每次 `PostToolUse` 严格分为 `read_only` | `substantive` | `unknown`（仅 `substantive` 置 `substantiveWork = true` 且 `workRevision += 1`）：
- **强制 `read_only` 工具**：`read_file`、`batch_search`、`quick_outline`、`read_slices`、`search_web`、`list_resources`、`read_resource`、`sidebar_progress_get`。
- **强制 `substantive` 工具**：`edit_file`、`write_file`、`write_to_file`、`replace_file_content`、`multi_replace_file_content`、`apply_edits` / `mcp_agy-fast_fast_apply_edits`（若改写本会话 `task.md`，置 `activeTurn.taskMdTouchedInTurn = true`）。
- **Shell 命令类（`run_command` / `mcp_agy-fast_fast_run_checks`）**：
  - 按引号外 `&&` / `||` / `;` / `|` 拆分子命令；含未加引号重定向 `>`/`>>` 或命令替换 `` ` ``/`$()` 拒绝归为只读。
  - **按子命令 + 支持选项严格判定**：
    - `git`：仅当子命令为 `status`、`log`、`show`、`rev-parse`、`diff`（**明确排除 `--output` / `--output=*` 等写文件选项，命中即判 `substantive`**）、`remote`（仅无参 / `-v` / `--verbose` / `get-url`）、`branch`（无位置参数且仅含只读标志 `-a|-r|-v|-vv|-l|--list|--show-current|--contains|--merged|--no-merged`）且不出现未知写选项时判为 `read_only`；写子命令或文件输出选项判为 `substantive`；未支持选项归入 `unknown`。
    - 纯只读工具（`ls`, `dir`, `pwd`, `cat`, `type`, `head`, `tail`, `rg`, `grep`, `findstr`, `which`, `where`, `node -v|--version`, `npm -v|--version`, `python --version`）判为 `read_only`。
    - 已知变更/构建/测试命令（`npm|pnpm|yarn|bun install|build|test|run`, `node <file>`, `pytest`, `go test|build`, `cargo test|build`, `rm|del|mv|cp|mkdir|touch`）判为 `substantive`。
    - 其余未识别命令归为 `unknown`（记入诊断，不触发 `Stop` 续写）。

### 7.3 宿主轮次绑定、共享终态判定与四层兜底状态机
- **重复 `PreInvocation` 与延迟事件幂等**：
  - 若 `PreInvocation` 到达的 `invocationNum` 等于当前已活跃 `activeTurn.currentInvocationNum` -> **幂等空操作（no-op）**，不重置任何计数与状态；
  - 若 `invocationNum` 已存在于 `retiredInvocations[conversationId]`（环缓上限 16）-> 直接忽略；
  - `PostToolUse` / `Stop` 严格校验 `invocationNum === activeTurn.currentInvocationNum`；重复 `Stop` 命中 `awaiting_continuation` 且为原 `originInvocationNum` -> 幂等返回 `allow_stop`。
- **异常退出 vs 普通中断的精确映射（`Stop` 与 `reconciler` 共享同一 `resolveAbnormalOutcome` 函数）**：
  - 判定异常类型：
    - `terminationReason` 属于错误/崩溃/超时（`error`、`api_error`、`timeout`、`crash`、`max_steps`、`internal_error`）或 CDP 确认进程崩溃 -> 目标状态 **`crashed`（`✕ 异常退出`）**；
    - `terminationReason` 属于用户手动取消（`cancelled`、`user_cancelled`、`aborted`）-> 目标状态 **`interrupted`（`⏸ 中断`）**；
    - 续写未唤起 / 无存活信号静默 / 硬超时 -> 目标状态 **`unconfirmed`（`⚠ 待核对`）**（或已有未完多步且确认为异常时标 `interrupted`/`crashed`）。
  - **共享已覆盖终态保护（同时用于 `Stop` 与 `reconciler`，杜绝丢失 `Stop` 降级已完成任务）**：
    - 若 `turn.substantiveWork === false`：在 `reconciler` 崩溃收敛时先做一次有界当前轮次 `transcript.jsonl` 补查，若确认无任何写工具调用则仅退役 `activeTurn` 绝不改动 `tasks[taskKey]`；若发现未及触发 `PostToolUse` 的当前轮次写工具调用，则按实质中断处理并附带改动线索。
    - 若 `turn.substantiveWork === true` 且 `checkpointedWorkRevision === workRevision`（本轮改动已被检查点完整覆盖）：
      - 当前任务已报 `completed` / `needs_condition` / `paused` -> **严格保留原状态（绝不降级为 `crashed`/`interrupted`）**，仅将丢失 `Stop` 或异常信号记入 `recentDiagnostics`；
      - 当前任务仍为 `in_progress` / `interrupted` / `unconfirmed` / `idle` -> 按上述映射更新为 **`crashed`**（异常退出）或 **`interrupted`**（中断）并记录 `failureReason`。
    - 若 `checkpointedWorkRevision < workRevision`（存在未覆盖改动）：执行有界兜底提取并按映射写入 `crashed` 或 `interrupted`。
- **正常 `model_stop` 强制闭环与四层保险**：
  - 已覆盖（`checkpointedWorkRevision >= workRevision`）-> 退役 `activeTurn`，`allow_stop`；
  - 未覆盖且 `enforceStopCheckpoint === true && continuationCount === 0` -> 原子写入 `phase="awaiting_continuation", continuationCount=1, awaitingDeadlineMs=now+90s` 及改动快照，随后返回 `{"decision":"continue","reason":"[SidebarProgress] 本轮已完成实质改动，请先调用 sidebar_progress_update（附 turn_token=<token>）更新当前任务进度、状态（如 completed / in_progress / needs_condition / crashed）与下一步，再结束回复。"}`；
  - 二次仍未汇报（`continuationCount >= 1`）或关闭强制校验 -> 写入 `status="unconfirmed"`，退役 `activeTurn`，返回 `allow_stop`（严格最多 1 次，永不死循环）；
  - **后台 `reconciler` 全阶段硬超时**：`awaiting_continuation` 超过 `90s`（未成功唤起 AI -> `continuation_not_triggered`）、`running_continuation` 超过 `180s`、`running` 超过 `staleRunningMs`（无 CDP `5 分钟`）或绝对硬上界 `maxTurnLifetimeMs`（`30 分钟`）均保证确定性收敛到终态。

### 7.4 有界、具归属校验的轮次兜底提取器（`src/transcript-fallback.mjs`）
- 仅允许读取位于 `~/.gemini/antigravity/brain/<conversationId>/` 内的 `transcript.jsonl`（或最新分片）与 `task.md`，拒绝符号链接越界；单次预算 `<= 256 KiB` / `<= 500ms`，容忍末尾截断 JSONL 行。
- `update_steps` 仅采纳 `step_index >= activeTurn.initialNumSteps`；`task.md` 仅在 `activeTurn.taskMdTouchedInTurn === true` 或本轮 transcript 存在明确修改该 `task.md` 的工具调用时才采纳；所有兜底提取标注 `source: "transcript_fallback", inferred: true`。

---

## 8. 严格本地只读 Git 与 GitHub 同步检测（`src/git-inspector.mjs`）

### 8.1 Fail-Closed 本地只读子进程策略
- 启动校验 `git --version >= 2.38.0`（保证 `GIT_NO_LAZY_FETCH=1` 生效）；低于 `2.38.0` 或未安装 Git 时 fail-closed 返回 `state: "unavailable"`。
- 固定通过已解析 `git` 可执行文件，`shell: false`、`windowsHide: true`、超时 `5000ms`、并发上限 `3`、TTL 缓存 `15s`。
- 环境变量强制注入 `GIT_OPTIONAL_LOCKS=0`、`GIT_NO_LAZY_FETCH=1`、`GIT_TERMINAL_PROMPT=0`、`GCM_INTERACTIVE=never`；命令行注入 `--no-optional-locks -c core.fsmonitor=false -c core.untrackedCache=false`；局部克隆缺对象时 fail-closed 返回 `unavailable`，零联网传输。

### 8.2 有效 Fetch URL 归属解析与 NUL 分隔解析
1. `git rev-parse --show-toplevel` 确认仓库根路径。
2. `git status --porcelain=v1 -z -b` 按 NUL (`\0`) 解析分支、游离态与重命名/复制双路径字段，精确计算 `dirtyCount`。
3. 解析 `@{u}` 与 `branch.<branch>.remote`，以 **`git remote get-url <remote>`（有效 Fetch URL）** 判定是否为 `github.com` 远端，仅确认为 `github.com` 时计算 `ahead`/`behind`；另单独读取 `git remote get-url --push <remote>` 在悬停详情展示推送目标（如与 Fetch 主机不同）；额外读取 `git remote -v` 区分 `未绑GH` 与 `非GH上游`。

### 8.3 状态枚举与徽标映射（独立保留 `dirtyCount` / `ahead` / `behind` / `stale`）

| 状态值 | 条件 | 左侧栏徽标 | 悬停详情说明 |
| --- | --- | --- | --- |
| `loading` | 首次探测中 | `GH …`（淡灰） | 正在本地检测 Git/GitHub 状态 |
| `unavailable` | 探测失败/缺对象/Git 版本不满足且无缓存 | `GH ?`（灰） | 本地 Git 检测不可用（附原因） |
| `no_github_remote` | 非 Git 仓库或无 `github.com` 远端 | `未绑GH`（灰） | 未初始化 Git 或未关联 GitHub 远端 |
| `detached_head` | 有 GitHub 远端但游离 HEAD | `游离HEAD`（琥珀） | 处于游离提交（单列 `dirtyCount`） |
| `non_github_upstream` | 有 GitHub 远端但当前分支上游 Fetch 非 GitHub | `非GH上游`（琥珀） | 当前跟踪非 GitHub 上游（若 Push 指向 GitHub 另注） |
| `no_upstream` | 有 GitHub 远端但当前分支无上游跟踪分支 | `无上游`（琥珀） | 分支尚未关联上游（需 `git push -u`） |
| `dirty` | 有 GitHub 上游且 `dirtyCount > 0` | `GH ✎M`（同时领先/落后追加 `↑N`/`↓K`） | 工作区有 `M` 处未提交改动；单列 `ahead`/`behind` |
| `diverged` | 工作区干净且相对 GitHub 上游 `ahead > 0 && behind > 0` | `GH ↑N↓K`（紫/琥珀） | 与已记录 GitHub 跟踪分支分叉 |
| `ahead` | 工作区干净且相对 GitHub 上游 `ahead > 0` | `GH ↑N`（蓝/琥珀） | 本地领先已记录 GitHub 跟踪分支 `N` 次提交，待推送 |
| `behind` | 工作区干净且相对 GitHub 上游 `behind > 0` | `GH ↓K`（紫） | 本地落后已记录 GitHub 跟踪分支 `K` 次提交 |
| `synced` | 工作区干净且 `ahead === 0 && behind === 0` | `GH ✓`（绿） | 工作区干净，与本地记录的 GitHub 跟踪分支一致（纯本地只读检测） |

---

## 9. 双世界 CDP 左侧栏挂载、安全桥接与官方 Aux Pane

### 9.1 严格双世界 CDP 边界
1. **主世界只读发现探针（Page World — 零写权限、零桥接暴露）**：
   - Sidecar 在 Hub 主页面执行只读 `Runtime.evaluate`：遍历 `[data-testid="project-header"]`，有限层（`<= 10` 跳）读取 React Fiber 的 `folderUri` / `workspaceFolderAbsoluteUri`，并采集同分组下可见 `.agy-sidebar-row a[href^="/c/"]` 的子会话 ID；为每个项目头标记不透明查找键 `data-ptmod-sp-hid`，返回纯 JSON 映射给 Sidecar。主世界绝不接触 `bridgeNonce` 或写 Binding。
2. **隔离世界渲染与安全写桥接（Isolated World — `worldName: "agy-sidebar-progress"`）**：
   - Sidecar 通过 `Page.createIsolatedWorld` 创建隔离世界，注册仅绑定该 `executionContextId` 的 `Runtime.addBinding`，注入闭包私有 `bridgeNonce` 的 `sidebar-renderer.js`。
   - Sidecar 在服务端完成严格规范身份解析（一级权威 `folderUri`，二级严格一致子会话，**移除不安全的名称回退**），下发已验证的项目视图与子会话任务视图；隔离世界通过 `data-ptmod-sp-hid` 渲染**主目录徽标**，并通过 `.agy-sidebar-row a[href^="/c/<id>"]` 精确渲染**内部任务行徽标**（当 `showConversationBadges === true` 时）。
   - 所有点击交互经隔离世界 Binding（带 `bridgeNonce` + 白名单动作）回传 Sidecar，统一经 `domain-actions.mjs` 落盘。

### 9.2 安全 DOM 构建、悬停/点击交互与卸载清理
- 全程使用 `document.createElement` + `textContent`，零 `innerHTML` / `eval`；样式仅使用 `.ptmod-sp-*` 与宿主主题 CSS 变量。
- **主目录点击浮层**：支持一键「全部标为已完成 ✓」/「恢复自动追踪」、新增/编辑项目内手工任务、切换任务状态（已完成 / 进行中 / 中断 / 异常退出 / 需满足条件并填写条件说明）、刷新 Git、忽略项目。
- **单任务行点击浮层**：支持一键「标记该任务完成 ✓」、修改状态（含 `异常退出`、`待条件` + 条件说明）、修改 `k/N`、归档该任务。
- **幂等重注入与完整卸载**：重注入前执行 `globalThis.__ptmodSidebarProgressDispose?.()`；卸载/退出时清除所有 `[data-agy-ext-root="agy-powertools-mods-sidebar-progress"]`、`#ptmod-sp-style` 与 `data-ptmod-sp-hid`。

### 9.3 官方右侧辅助面板（Aux Pane — 无 CDP 完整可用）
- 监听 `127.0.0.1:${ANTIGRAVITY_SIDECAR_WEB_PORT}`，`crypto.timingSafeEqual` 校验 `ANTIGRAVITY_SIDECAR_UI_TOKEN`。
- 完整展示每个主目录的「已完成 X 个 / 还差 Y 个」汇总、展开全部内部任务（含异常退出原因、待满足条件详情、步数进度）与 GitHub 状态；提供「+ 添加本地项目目录」、本地清册重扫、已忽略项目恢复列表、CDP 连接诊断与插件设置。

---

## 10. 安装、卸载与安全披露

- **安装脚本**（`scripts/install.ps1` + `scripts/install.mjs`）：复制插件至 `~/.gemini/config/plugins/agy-powertools-mods-sidebar-progress/`（保留 `plugin_data`，不触碰 `agy-powertools/`），自动检测 Node.js `>= 22.13`（回退 `agy-node`）固化启动命令，提示重启 Antigravity。
- **卸载脚本**（`scripts/uninstall.ps1` + `scripts/uninstall.mjs`）：移除插件目录，默认清理（`--keep-data` 可保留）`plugin_data/agy-powertools-mods-sidebar-progress/`。
- **透明权限声明**：零外部网络访问；仅本地只读访问 `DevToolsActivePort`、`~/.gemini/antigravity/` 本地会话/目录元数据与项目 `.git` 元数据；仅写入本插件私有 `plugin_data`。

---

## 11. 验证与测试策略

### 11.1 自动化测试套件（Node.js 内置 `node:test`）
1. **`test/store.test.mjs`**：路径规范化、双竞争者死锁回收确定性交错测试、活跃慢写者不被回收、瞬时 I/O 重试、`.bak` 恢复、预续写失败返回 `allow_stop`。
2. **`test/domain-actions.test.mjs`**：步数元组全边界（拒绝 `8/5`、`8/0`、`completed` 配未满步数；允许 `0/0`）、主目录多任务聚合计数（`完X 差Y`、状态聚合优先级 `crashed > needs_condition > interrupted > unconfirmed > running > in_progress > completed`、归档任务排除计数）、一键完成保留原步数、`ignored` 持久化、统一版本围栏（含 staged 路径同步推进 `expectedProjectRevision`）。
3. **`test/hooks-and-reconciler.test.mjs`**：
   - 参数感知分类器（含 `git diff --output=a.txt` 判为实质、`git status && git diff` 判为只读、`git branch -D` 判为实质、未知选项归 `unknown`）；
   - `crashed`（报错/超时/崩溃）、`needs_condition`（待满足条件）、`interrupted`（取消/暂停）、`unconfirmed`（Stop 未唤起/二次遗漏）四类标识完整流转；
   - 重复 `PreInvocation` 幂等、乱序 `PostToolUse` 仅抵扣冻结 `coveredWorkRevision`、丢失 `Stop` 时 `reconciler` 复用共享规则不降级已报 `completed`/`needs_condition`/`paused`、全阶段硬超时收敛与 `transcript-fallback` 归属过滤。
4. **`test/git-inspector.test.mjs`**：真实临时仓库覆盖全部 11 种状态、Fetch/Push 双向分主机测试、游离 HEAD、分叉 `↑N↓K`、NUL 重命名解析、partial-clone 缺对象零传输 fail-closed 与超时缓存过期测试。
5. **`test/mcp-and-aux.test.mjs`**：stdio JSON-RPC 往返（含 `crashed` / `needs_condition` + `condition_note`）；无 CDP 安装下 Aux Pane 鉴权、本地项目发现/手动登记与任务/主目录全量编辑。
6. **`test/sidebar-renderer.test.mjs`**：双世界契约验证、主目录 `完X 差Y`（及单未完成任务附 `3/7`）与子会话行徽标渲染、重名未追踪项目保持中性、零 `innerHTML`、重复注入防叠与完整卸载清理。

### 11.2 实机宿主验收清单（与 `agy-powertools` 共存）
在本地 Antigravity 桌面端（已启 `agy-powertools` v2.20.0）安装后执行手工验收：
1. 主世界探针识别空闲项目 `folderUri` 并显示 GitHub 徽标，主目录正确显示内部任务「完X 差Y」，展开后子会话行显示 `✓` / `✕ 异常` / `⏳ 待条件` / `⏸` 等徽标；
2. 隔离世界点击操作正常回写，主世界 `window` 无任何 `bridgeNonce` 或写桥接泄露；
3. `Powertools -> 设置`（`[data-agy-management-page]`）正常打开无冲突；Hub 重载/重连后仅保留一份徽标；
4. 实测 1 次只读命令问答（不触发 `Stop` 续写）与 1 次实质改动（触发进度更新及悬停核对）；
5. 无 CDP 模式下全新打开官方 Aux Pane，验证鉴权、项目发现/添加目录、任务与 GitHub 看板全流程；
6. 执行 `uninstall.ps1` 卸载并重启，验证左侧栏、DOM 属性、`agy-powertools` 与所有项目仓库零残留。

---

## 12. 决策归属清单

- **由用户明确决定的核心项**：
  - 采用方案 A（原生左侧栏双世界 CDP 伴生插件 + 极简 MCP + `Stop` 强制钩子 + 无 CDP 完整 Aux Pane）。
  - 主目录直接显示**内部任务完成了几个、还差几个没完成**，以及 GitHub 同步状态；展开后可看单任务进度。
  - 状态标识明确区分：**已完成**、**进行中**、**中断在第 `k/N` 步**、**异常退出（报错/超时/崩溃）**、**需满足条件（附条件说明）**、**待核对（Stop 未唤起/未汇报）**。
  - 进度更新作为强制检查点接入会话模型，并为 `Stop` 唤起失败/异常提供四层兜底保险。
- **设计中由我拟定的默认项（可在批准前调整）**：
  - 左侧栏默认同时开启**主目录汇总徽标**与**子会话内部任务行徽标**（`showConversationBadges: true`，可在设置关闭）。
  - 主目录仅剩 1 个未完成任务且已拆步数时，直接把步数拼在后面（如 `✕ 完2 差1 · 3/7`），不展开也能一眼定位卡点；多于 1 个未完成任务时显示 `⏳ 完1 差2`（悬停看全部明细）。
  - GitHub 检测纯本地只读（Git `>= 2.38.0` + `GIT_NO_LAZY_FETCH=1`，零 Token、零联网）；`Stop` 最多重试 1 次，续写宽限 `90s`，续写运行上限 `180s`，无 CDP 静默待核对 `5 分钟`，单轮硬上限 `30 分钟`。
- **留给实现阶段决定的细节**：
  - 胶囊徽标的具体像素字号、悬停延迟毫秒数、图标 SVG 路径与 `diagnostics.jsonl` 轮转细节。
