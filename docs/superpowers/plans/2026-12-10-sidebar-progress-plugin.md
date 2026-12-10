# Sidebar Progress & GitHub Sync Implementation Plan

> **SUPERSEDED:** This V1 Hook/MCP implementation plan has been superseded by [docs/superpowers/plans/2026-12-10-v2-internal-state-cutover.md](./2026-12-10-v2-internal-state-cutover.md) (V2 pure internal-state-driven Sidecar-only architecture). Retained for historical context only.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended when subagents are available) or superpowers:executing-plans (native inline execution) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build `agy-powertools-mods-sidebar-progress`, an Antigravity 2.0 companion plugin that enforces conversation-model progress updates with 4-layer failure/crash/Stop-omission safeguards and displays per-project internal task counts (`完X 差Y`), detailed task statuses (`completed`, `in_progress`, `interrupted`, `crashed`, `needs_condition`, `unconfirmed`, `paused`), and local read-only GitHub sync badges in the native left sidebar and official Aux Pane.

**Architecture:** Zero-dependency Node.js `>= 22.13` ESM plugin split into a single shared storage/domain core (`store.mjs` + `domain-actions.mjs`), lifecycle enforcement (`command-classifier.mjs` + `transcript-fallback.mjs` + `hook-handler.mjs` + `mcp-server.mjs` + `reconciler.mjs`), local read-only Git/GitHub + project discovery (`git-inspector.mjs` + `workspace-inventory.mjs` + `view-model.mjs`), and a managed Sidecar driving both a two-world CDP left-sidebar renderer (`cdp-client.mjs` + `sidebar-renderer.js`) and an authenticated official Aux Pane server (`aux-pane-server.mjs`).

**Tech Stack:** Node.js `>= 22.13` ESM (built-in `node:fs`, `node:http`, `node:child_process`, `node:crypto`, global `WebSocket`, `node:test`, `node:assert/strict`), Git `>= 2.38.0` (`GIT_NO_LAZY_FETCH=1`), PowerShell 5.1+ / Node cross-platform install scripts. Zero runtime npm dependencies.

**Spec:** [docs/superpowers/specs/2026-12-10-sidebar-progress-plugin-design.md](../specs/2026-12-10-sidebar-progress-plugin-design.md)

## Global Constraints

- Plugin ID & installed folder: `agy-powertools-mods-sidebar-progress` (`~/.gemini/config/plugins/agy-powertools-mods-sidebar-progress/`); `plugin.json` regular file `<= 32 KiB`.
- Persistent state isolated exclusively under `~/.gemini/antigravity/plugin_data/agy-powertools-mods-sidebar-progress/`; never write inside target project repositories, `agy-powertools/`, or `app.asar`.
- Runtime: pure Node.js `>= 22.13` ESM with zero third-party runtime dependencies; local Git inspection fail-closed unless Git `>= 2.38.0` (`GIT_NO_LAZY_FETCH=1`).
- DOM & CSS safety: zero `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `eval`; root attribute `data-agy-ext-root="agy-powertools-mods-sidebar-progress"`, class prefix `.ptmod-sp-*`, style `#ptmod-sp-style`, reuse host theme variables (`--sidebar`, `--card`, `--border`, `--foreground`, `--muted-foreground`, `--primary`, `--success`, `--warning`, `--error`); never hide `[data-agy-management-page]`.
- Security boundaries: zero outbound network requests; `crypto.timingSafeEqual` for Aux Pane token (`ANTIGRAVITY_SIDECAR_UI_TOKEN`); Page World strictly read-only with zero `bridgeNonce`/binding exposure; Isolated World holds mutation binding + closure-private `bridgeNonce`.
- Hook safety: all hook handlers always exit `0` with valid JSON; max `1` `Stop` continuation per logical turn; read-only and unknown-effect turns never trigger continuation or overwrite saved progress.

## Review Focus

1. **Windows non-ASCII / URI-encoded paths & drive-letter casing** (`D:\Project\agy-插件\左侧边栏进度展示` vs `file:///d%3A/Project/agy-%E6%8F%92%E4%BB%B6/...`): must normalize to one identical `workspaceKey` without case split or encoding mismatch (pinned in Task 1).
2. **Filenames with spaces, Unicode, and Git renames (`R`/`C`)**: `git status --porcelain=v1 -z -b` must count a renamed file with spaces as 1 dirty change rather than misparsing paths (pinned in Task 4).
3. **Out-of-order / replayed hook delivery across back-to-back turns**: duplicate `PreInvocation`, duplicate `Stop` during `awaiting_continuation`, and late `PostToolUse` for retired `invocationNum`s must be idempotent no-ops (pinned in Task 3).
4. **Antigravity Hub virtualized sidebar re-renders**: repeated `MutationObserver` callbacks and reinjections must never stack duplicate `.ptmod-sp-*` badge groups or leak listeners (pinned in Task 6).
5. **Windows install paths containing spaces / non-ASCII characters**: installed `hooks.json`, `mcp_config.json`, and `sidecar.json` must quote/serialize resolved Node and plugin paths safely while preserving existing `plugin_data` (pinned in Task 7).

---

### Task 1: Repo Scaffolding, Path Normalization & Crash-Safe State Store

**Files:**
- Create: `package.json`, `.gitignore`, `src/paths.mjs`, `src/store.mjs`
- Test: `test/store.test.mjs`

**Interfaces:**
- Consumes: Node.js built-ins only (`node:fs`, `node:path`, `node:os`, `node:crypto`, `node:url`).
- Produces:
  - `src/paths.mjs`:
    - `PLUGIN_ID = 'agy-powertools-mods-sidebar-progress'`
    - `normalizeWorkspaceKey(inputPath: string, platform?: string): string` (returns `''` if empty/invalid; resolves path, forward slashes, strips trailing slash except drive root `d:/` or `/`, lowercases on `win32`)
    - `decodeFileUri(uri: string, platform?: string): string` (decodes `file:///` URIs including percent-encoded UTF-8 & Windows `/d%3A/...`)
    - `getPluginDataDir(env?: NodeJS.ProcessEnv, home?: string): string` (supports override `SIDEBAR_PROGRESS_DATA_DIR` for tests)
    - `getAntigravityDataDir(env?: NodeJS.ProcessEnv, home?: string): string` (supports `ANTIGRAVITY_APP_DATA_DIR`)
    - `assertSafeBrainPath(targetPath: string, conversationId: string, appDataDir?: string): string | null` (rejects symlinks & path escape outside `<appDataDir>/brain/<conversationId>/`)
  - `src/store.mjs`:
    - `DEFAULT_SETTINGS` (`enforceStopCheckpoint: true`, `showConversationBadges: true`, `continuationGraceMs: 90000`, `continuationRunMaxIdleMs: 180000`, `staleRunningMs: 300000`, `maxTurnLifetimeMs: 1800000`)
    - `createEmptyState(now?: number): State`
    - `readState(dataDir?: string, opts?: { retryTransient?: boolean }): State`
    - `updateState(mutator: (state: State) => any, opts?: { dataDir?: string, now?: () => number, isPidAlive?: (pid: number) => boolean, lockTimeoutMs?: number, staleLockMs?: number, onBeforeReclaim?: () => void }): { state: State, result: any }`
    - `appendDiagnostic(entry: object, dataDir?: string): void` (appends JSONL capped at 200 lines)

- [ ] **Step 1: Initialize `package.json`, `.gitignore`, and write failing `test/store.test.mjs`**

Tests to include in `test/store.test.mjs`:
- `normalizeWorkspaceKey` & `decodeFileUri` unify `D:\Project\agy-插件\左侧边栏进度展示`, `d:/Project/agy-插件/左侧边栏进度展示/`, and `file:///d%3A/Project/agy-%E6%8F%92%E4%BB%B6/%E5%B7%A6%E4%BE%A7%E8%BE%B9%E6%A0%8F%E8%BF%9B%E5%BA%A6%E5%B1%95%E7%A4%BA` to one identical key on `win32`; preserves drive root `d:/`.
- `assertSafeBrainPath` allows `<brain>/<cid>/.system_generated/logs/transcript.jsonl` and rejects `..` traversal or another conversation's directory.
- `updateState` atomic write creates `state.json` and `state.json.bak`; corrupt JSON in `state.json` is quarantined to `state.json.corrupt.*` and restored from `state.json.bak`.
- Live slow-writer lock (`isPidAlive => true`, age > 10s) is NOT forcibly removed and returns `LOCK_BUSY` instead of corrupting state.
- Deterministic 2-contender dead-lock recovery: both observe dead PID in `state.lock`, contender 1 acquires `state.reclaim.lock` and replaces `state.lock`, contender 2 fails `state.reclaim.lock` (`EEXIST`) and never unlinks contender 1's fresh lock; both writes succeed serially with zero lost updates.
- Transient I/O read failure (`EBUSY` simulated) retries and throws `TRANSIENT_IO_ERROR` without overwriting `state.json` with empty state.
- `appendDiagnostic` rolls over cleanly and never exceeds 200 lines.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/store.test.mjs`
Expected: FAIL with module not found (`src/paths.mjs` / `src/store.mjs`).

- [ ] **Step 3: Implement `src/paths.mjs` and `src/store.mjs`**

Implement exact exported signatures above:
- `src/store.mjs` uses two-tier lock (`state.lock` via `openSync(..., 'wx')` + `state.reclaim.lock` via `openSync(..., 'wx')` when dead PID confirmed by `isPidAlive`), pre-rename lock-owner & `state.json` `stat` fencing, atomic `.tmp.<pid>.<rand>` -> `renameSync`, copy valid previous `state.json` to `state.json.bak`, and transient error backoff retries (`50 / 120 / 250ms`).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/store.test.mjs`
Expected: PASS (all assertions green).

- [ ] **Step 5: Initialize git repo and commit Task 1**

```bash
git init
git add package.json .gitignore src/paths.mjs src/store.mjs test/store.test.mjs docs/superpowers/specs/2026-12-10-sidebar-progress-plugin-design.md docs/superpowers/plans/2026-12-10-sidebar-progress-plugin.md
git commit -m "feat: scaffold plugin paths and crash-safe state store"
```

---

### Task 2: Shared Domain Actions, Multi-Task Project Model & Unified View Model

**Files:**
- Create: `src/domain-actions.mjs`, `src/view-model.mjs`
- Test: `test/domain-actions.test.mjs`

**Interfaces:**
- Consumes: `src/paths.mjs` (`normalizeWorkspaceKey`), `src/store.mjs` (`DEFAULT_SETTINGS`, `createEmptyState`).
- Produces:
  - `src/domain-actions.mjs`:
    - `TASK_STATUSES = ['completed', 'in_progress', 'interrupted', 'crashed', 'needs_condition', 'unconfirmed', 'paused', 'idle']`
    - `validateStepTuple({ status, completedSteps, totalSteps }): { ok: true } | { ok: false, code: 'INVALID_STEP_RANGE' | 'INCONSISTENT_COMPLETED_STEPS' | 'INVALID_STATUS', message: string }`
    - `ensureProject(state, workspacePath, opts?: { displayName?: string, now?: number }): ProjectRecord`
    - `commitCheckpoint(state, params: { workspacePath, taskKey?, taskTitle?, conversationId?, status, completedSteps, totalSteps, currentStepTitle, conditionNote?, nextAction?, steps?, source?, inferred?, failureReason?, failureDetail?, touchedFiles?, activeTurn?, now? }): { ok: true, checkpointId, workspaceKey, taskKey, projectRevision, coveredWorkRevision } | { ok: false, code, message, currentRevision? }`
    - `resolveAbnormalOutcome(state, activeTurn, params: { terminationReason, isCrash: boolean, fallback?: object | null, now?: number }): { updatedProject: boolean, outcomeStatus: string }`
    - `applyManualAction(state, action: { type: 'set_manual_status' | 'set_manual_steps' | 'clear_manual_override' | 'set_ignored' | 'set_task_archived' | 'register_workspace' | 'update_settings', workspacePath?, taskKey?, status?, completedSteps?, totalSteps?, title?, conditionNote?, note?, ignored?, archived?, settings?, now? }): { ok: true, workspaceKey?, projectRevision? } | { ok: false, code, message }`
  - `src/view-model.mjs`:
    - `aggregateProjectTasks(project, activeTurnsForProject): { completedTaskCount, remainingTaskCount, totalTaskCount, headlineStatus, activeSingleTask, taskViews }`
    - `formatProjectBadge(agg, projectManualOverride): { visible: boolean, tone: string, icon: string, text: string }` (`✓ 完3`, `✕ 完2 差1 · 3/7`, `⏳ 完1 差2`, etc.)
    - `formatTaskBadge(taskView): { visible: boolean, tone: string, icon: string, text: string }` (`✓`, `✕ 异常 3/7`, `⏳ 待条件 2/5`, `⏸ 3/7 剩4`, `⚠ 待核对`, `● 2/5`, `◐ 2/5`)
    - `buildSharedSnapshot({ state, discoveredWorkspaces, gitByWorkspaceKey, cdpStatus }): SharedSnapshot`

- [ ] **Step 1: Write failing `test/domain-actions.test.mjs`**

Tests to include:
- `validateStepTuple`: accepts `0/0` for any valid status; rejects `8/0`, `8/5`, negative counts, non-integers (`INVALID_STEP_RANGE`); rejects `status='completed'` with `3/7` (`INCONSISTENT_COMPLETED_STEPS`); accepts `needs_condition` and `crashed`.
- Multi-task project aggregation: project with 2 `completed` tasks + 1 `crashed` task at `3/7` -> `completedTaskCount=2`, `remainingTaskCount=1`, `headlineStatus='crashed'`, `formatProjectBadge` produces `✕ 完2 差1 · 3/7`; adding a 2nd unfinished `needs_condition` task -> `✕ 完2 差2`; removing `crashed` leaves `needs_condition` -> `⏳ 完2 差1 · 2/5`; archiving a task excludes it from counts.
- Priority order verified across all states: `crashed > needs_condition > interrupted > unconfirmed > running > awaiting_continuation > in_progress > paused > completed > idle`.
- One-click `set_manual_status(status='completed')` on a task at `3/7` sets `task.manualOverride` to `7/7` while preserving original `task.completedSteps=3, totalSteps=7` so `clear_manual_override` restores `3/7`; on `0/0` sets `0/0`; on project level sets `project.manualOverride` and displays `✓ 完N`.
- `set_ignored(ignored=true)` persists flag without deleting project; subsequent `ensureProject` keeps `ignored=true`.
- Unified revision fence in `commitCheckpoint`: rejects when `project.revision > activeTurn.expectedProjectRevision` (`STALE_PROJECT_REVISION`) and logs diagnostic; on success increments `project.revision` AND advances `activeTurn.expectedProjectRevision`.
- Manual `completed` override cleared ONLY when a new turn (`startedAtMs > manualOverride.setAtMs`) with matching `expectedProjectRevision` and `substantiveWork=true` commits `in_progress`.
- `resolveAbnormalOutcome` maps error/timeout/crash -> `crashed` and user cancel -> `interrupted`, while preserving `completed`, `needs_condition`, and `paused` when `checkpointedWorkRevision === workRevision` (logging diagnostic instead of downgrading).
- `buildSharedSnapshot` includes idle discovered workspaces with `gitStatus: 'loading'` and separates `liveOverlay` (`●`) from saved `in_progress` (`◐`).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/domain-actions.test.mjs`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `src/domain-actions.mjs` and `src/view-model.mjs`**

Implement exact domain rules, aggregation, and badge formatting per Spec Sections 2, 6, 7.3, and 9.2.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/domain-actions.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit Task 2**

```bash
git add src/domain-actions.mjs src/view-model.mjs test/domain-actions.test.mjs
git commit -m "feat: add shared domain actions, multi-task aggregation, and view model"
```

---

### Task 3: Command Classifier, Transcript Fallback, Hook Handler & Reconciler

**Files:**
- Create: `src/command-classifier.mjs`, `src/transcript-fallback.mjs`, `src/hook-handler.mjs`, `src/reconciler.mjs`
- Test: `test/hooks-and-reconciler.test.mjs`

**Interfaces:**
- Consumes: `src/paths.mjs`, `src/store.mjs`, `src/domain-actions.mjs`.
- Produces:
  - `src/command-classifier.mjs`:
    - `classifyCommand(commandText: string): { kind: 'read_only' | 'substantive' | 'unknown', reason: string }`
    - `classifyToolEvent(toolName: string, toolInput: any): { kind: 'read_only' | 'substantive' | 'unknown' | 'progress_checkpoint', touchedFiles: string[], taskMdTouched: boolean }`
  - `src/transcript-fallback.mjs`:
    - `extractTurnFallback({ conversationId, transcriptPath, initialNumSteps, taskMdTouchedInTurn, appDataDir?, maxBytes?, budgetMs? }): { steps, completedSteps, totalSteps, currentStepTitle, source, inferred, unobservedWrites: string[] } | null`
  - `src/hook-handler.mjs`:
    - `handleHookEvent(eventName: 'PreInvocation' | 'PostToolUse' | 'Stop', payload: object, opts?: { dataDir?, appDataDir?, now? }): object` (returns exact Antigravity stdout JSON)
    - CLI entrypoint when invoked directly as `node src/hook-handler.mjs <EventName>` (reads stdin JSON, always outputs valid JSON and exits `0`).
  - `src/reconciler.mjs`:
    - `reconcileActiveTurns(state, opts?: { now?, appDataDir?, cdpLiveConversationIds?: Set<string> | null }): { changed: boolean, transitions: Array<{ conversationId, from, to, reason }> }`

- [ ] **Step 1: Write failing `test/hooks-and-reconciler.test.mjs`**

Tests to include:
- Classifier: `git status`, `git status && git diff`, `git branch --show-current`, `ls -la`, `rg foo src` -> `read_only`; `git diff --output=out.patch`, `git branch -D tmp`, `git branch new-feat`, `npm test`, `edit_file` -> `substantive`; `custom-cli --flag` or unknown git flags -> `unknown` (does NOT trigger continuation).
- Duplicate `PreInvocation` for same active `invocationNum` -> idempotent no-op (preserves `workRevision`, `continuationCount`); retired `invocationNum` replayed -> ignored.
- Read-only / unknown turns: normal `Stop`, abnormal `Stop` (cancelled/error), and `reconciler` timeout ALL retire `activeTurn` without altering `savedProgress` and never return `decision: "continue"`.
- Early checkpoint + subsequent edit + out-of-order `PostToolUse`: `PostToolUse` credits only committed `coveredWorkRevision` (not newer live `workRevision`); abnormal `Stop` after uncovered edit writes `crashed` (on `error`/`timeout`) or `interrupted` (on `cancelled`); abnormal `Stop` after fully covered `completed`/`needs_condition`/`paused` preserves that status and logs diagnostic.
- Tokenless staged checkpoint: MCP stages into `pendingCheckpoints` (zero project mutation); `PostToolUse` verifies `(hostConversationId, hostInvocationNum, workspaceKey, expectedProjectRevision)` and commits atomically advancing `expectedProjectRevision`; cross-conversation or next-turn late observation is rejected with zero mutation.
- 4-layer Stop failsafe:
  1. First omission on substantive `model_stop`: persists `phase='awaiting_continuation'`, `continuationCount=1`, `awaitingDeadlineMs=now+90s`, returns `decision: 'continue'`.
  2. Duplicate `Stop` while `awaiting_continuation` for `originInvocationNum`: idempotent `allow_stop` (does NOT enter 2nd-omission or drop waiting turn).
  3. Host starts continuation (`PreInvocation` with `invocationNum+1`): attaches to same logical turn (`phase='running_continuation'`, keeps `continuationCount=1`).
  4. Second `Stop` omission -> writes `status='unconfirmed'` (`model_omitted_after_retry`), retires turn, returns `allow_stop`.
  5. `enforceStopCheckpoint=false` -> never returns `continue`, writes `unconfirmed` directly.
  6. Storage failure on pre-continue write -> fails open with `allow_stop` + diagnostic.
- Reconciler bounded deadlines:
  - `awaiting_continuation` past `awaitingDeadlineMs` -> `interrupted`/`unconfirmed` (`continuation_not_triggered`).
  - `running_continuation` past `continuationHardDeadlineMs` even with stale CDP active -> `unconfirmed` (`continuation_stalled_unknown_liveness`).
  - `running` with CDP confirming inactive > 30s -> `crashed` (`process_crash_confirmed`, preserving already-covered `completed`/`needs_condition`/`paused`!).
  - `running` without CDP quiet > `staleRunningMs` -> `unconfirmed` (`stale_no_liveness_signal`), NOT downgraded on Sidecar restart.
  - `running` past `hardDeadlineMs` (30m) with stale CDP active -> `unconfirmed` (`turn_hard_timeout`).
  - Crash with lost `PostToolUse` -> `transcript-fallback` recovers unobserved current-turn edit clues from `transcript.jsonl`.
- `transcript-fallback`: filters `update_steps` by `step_index >= initialNumSteps`, tolerates truncated final JSONL line, respects `256 KiB` cap, ignores `task.md` when only `mtime` changed without `taskMdTouchedInTurn` or current-turn transcript edit reference.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/hooks-and-reconciler.test.mjs`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `src/command-classifier.mjs`, `src/transcript-fallback.mjs`, `src/hook-handler.mjs`, and `src/reconciler.mjs`**

Implement exact contracts from Spec Section 7.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/hooks-and-reconciler.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit Task 3**

```bash
git add src/command-classifier.mjs src/transcript-fallback.mjs src/hook-handler.mjs src/reconciler.mjs test/hooks-and-reconciler.test.mjs
git commit -m "feat: add command classifier, transcript fallback, hooks, and reconciler"
```

---

### Task 4: Strict Local Read-Only Git/GitHub Inspector & Workspace Inventory

**Files:**
- Create: `src/git-inspector.mjs`, `src/workspace-inventory.mjs`
- Test: `test/git-inspector.test.mjs`

**Interfaces:**
- Consumes: `src/paths.mjs` (`normalizeWorkspaceKey`, `decodeFileUri`, `getAntigravityDataDir`), `node:child_process`.
- Produces:
  - `src/git-inspector.mjs`:
    - `MIN_GIT_VERSION = [2, 38, 0]`
    - `parseGitHubHost(remoteUrl: string): { isGitHub: boolean, host: string, slug: string }`
    - `parsePorcelainV1Z(stdout: string): { branch: string, detached: boolean, dirtyCount: number, stagedCount: number, unstagedCount: number, untrackedCount: number }`
    - `createGitInspector(opts?: { gitBin?, ttlMs?, timeoutMs?, maxConcurrency?, env? }): { checkGitVersion(), inspect(workspacePath, { force? }), inspectMany(workspacePaths, { force? }), getCached(workspaceKey), clearCache() }`
      - Returns `{ state, badgeText, badgeTone, isGitRepo, branch, detached, dirtyCount, ahead, behind, upstreamRef, upstreamRemote, fetchHost, pushHost, pushDiffersFromFetch, hasAnyGitHubRemote, githubRepoSlug, stale, probeValid, probeError, checkedAtMs }`.
  - `src/workspace-inventory.mjs`:
    - `scanLocalHostWorkspaces(appDataDir?: string): Array<{ workspaceKey, workspacePath, displayName, source }>` (strictly read-only bounded scan of existing local dirs referenced in Antigravity local metadata)
    - `collectAllWorkspaces({ state, cdpDiscovered?, hostScanned? }): Map<string, { workspaceKey, workspacePath, displayName, sources: string[] }>`

- [ ] **Step 1: Write failing `test/git-inspector.test.mjs`**

Tests to include (using real temp Git repos + bare remotes):
- All 11 states: `no_github_remote` (non-git dir & non-GitHub remote), `detached_head`, `no_upstream`, `non_github_upstream`, `dirty` (including `GH ✎M ↑N`), `diverged` (`GH ↑N↓K`), `ahead` (`GH ↑N`), `behind` (`GH ↓K`), `synced` (`GH ✓`), `unavailable` (timeout / version < 2.38.0), and `stale: true` retention when refresh fails after prior success.
- Both split-host directions on a single remote:
  - Fetch=`https://gitlab.example.com/team/repo.git` + Push=`https://github.com/user/repo.git` -> `non_github_upstream` (never `GH ✓`) with independent `pushHost='github.com'`.
  - Fetch=`https://github.com/user/repo.git` + Push=`https://gitlab.example.com/team/repo.git` -> GitHub upstream comparison (`synced`/`ahead`) + `pushDiffersFromFetch=true, pushHost='gitlab.example.com'`.
- NUL-delimited `-z` rename with spaces & Unicode (`"dir with space/旧名.txt"` renamed to `"dir with space/新名 2.txt"`) counted as exactly `1` dirty entry.
- Fail-closed partial-clone / missing-object test: repo with a missing promised object returns `state='unavailable', probeValid=false` with zero transport spawned (`GIT_NO_LAZY_FETCH=1`).
- `workspace-inventory.mjs` merges `registeredWorkspaces`, `projects`, `conversationToWorkspace`, local scanned existing dirs, and CDP discovered folders without duplicates and drops non-existent paths from local scan.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/git-inspector.test.mjs`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `src/git-inspector.mjs` and `src/workspace-inventory.mjs`**

Implement exact local-only git policy (`GIT_NO_LAZY_FETCH=1`, `GIT_OPTIONAL_LOCKS=0`, `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`, `--no-optional-locks -c core.fsmonitor=false -c core.untrackedCache=false`), cached `git --version >= 2.38.0` check, and bounded concurrency pool (`maxConcurrency = 3`).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/git-inspector.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit Task 4**

```bash
git add src/git-inspector.mjs src/workspace-inventory.mjs test/git-inspector.test.mjs
git commit -m "feat: add local read-only Git/GitHub inspector and workspace inventory"
```

---

### Task 5: Lightweight Eager MCP Server & Authenticated Aux Pane Server

**Files:**
- Create: `src/mcp-server.mjs`, `src/aux-pane-server.mjs`
- Test: `test/mcp-and-aux.test.mjs`

**Interfaces:**
- Consumes: `src/paths.mjs`, `src/store.mjs`, `src/domain-actions.mjs`, `src/view-model.mjs`.
- Produces:
  - `src/mcp-server.mjs`:
    - `handleMcpMessage(msg, opts?: { dataDir?, now? }): object | null` (handles `initialize`, `notifications/initialized`, `tools/list`, `tools/call` for `sidebar_progress_update` and `sidebar_progress_get`)
    - `startStdioMcpServer(opts?)` when run directly as CLI (`Content-Length` framed or newline-delimited JSON-RPC stdio support matching standard MCP SDK clients).
  - `src/aux-pane-server.mjs`:
    - `startAuxPaneServer({ port, token, getSnapshot, onAction, onRefreshGit, onRescanInventory }): Promise<{ port, url, close() }>`
    - Auth: `crypto.timingSafeEqual` on `x-sidecar-token` header or `?token=` query param for all `/api/*` endpoints; `/` serves self-contained HTML shell whose inline JS uses exclusively `document.createElement` / `textContent` (zero `innerHTML`) and reads token from URL query/meta to call `/api/snapshot` and `POST /api/action`.

- [ ] **Step 1: Write failing `test/mcp-and-aux.test.mjs`**

Tests to include:
- MCP `initialize` and `tools/list` return exactly 2 tools (`sidebar_progress_update`, `sidebar_progress_get`) with complete schemas (including `crashed`, `needs_condition`, `condition_note`, `task_id`, `turn_token`).
- MCP `tools/call` `sidebar_progress_update` with valid `turn_token` commits atomically; mismatched workspace+token returns `WORKSPACE_TURN_MISMATCH` with zero mutation; tokenless call stages in `pendingCheckpoints` without touching `projects`; invalid step tuple `8/0` returns `INVALID_STEP_RANGE`.
- MCP `tools/call` `sidebar_progress_get` returns project `completedTaskCount`, `remainingTaskCount`, and task details.
- Aux Pane HTTP server (started on ephemeral port `0`):
  - Missing or wrong token on `GET /api/snapshot` and `POST /api/action` returns `401`.
  - Valid token returns `200` with full snapshot including newly registered workspace via `POST /api/action` (`register_workspace`), `set_manual_status` (`completed` / `needs_condition` / `crashed`), `set_manual_steps`, `clear_manual_override`, `set_ignored`, `set_task_archived`, and `update_settings` — verifying full fresh no-CDP workflow.
  - Served HTML contains zero `innerHTML` / `outerHTML` / `insertAdjacentHTML` / `eval`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/mcp-and-aux.test.mjs`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `src/mcp-server.mjs` and `src/aux-pane-server.mjs`**

Implement stdio JSON-RPC MCP server (auto-detecting both LSP `Content-Length` framing and newline JSON framing cleanly) and self-contained zero-`innerHTML` Aux Pane UI + API.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/mcp-and-aux.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit Task 5**

```bash
git add src/mcp-server.mjs src/aux-pane-server.mjs test/mcp-and-aux.test.mjs
git commit -m "feat: add eager MCP server and authenticated Aux Pane dashboard"
```

---

### Task 6: Dual-World CDP Client, Safe Sidebar Renderer & Sidecar Orchestrator

**Files:**
- Create: `src/sidebar-renderer.js`, `src/cdp-client.mjs`, `src/sidecar-main.mjs`
- Test: `test/sidebar-renderer.test.mjs`

**Interfaces:**
- Consumes: `src/paths.mjs`, `src/store.mjs`, `src/domain-actions.mjs`, `src/reconciler.mjs`, `src/git-inspector.mjs`, `src/workspace-inventory.mjs`, `src/view-model.mjs`, `src/aux-pane-server.mjs`.
- Produces:
  - `src/sidebar-renderer.js`:
    - Pure browser/isolated-world IIFE (also testable in Node via export/factory wrapper `createSidebarRenderer(doc, env)`) with:
      - `applySnapshot(snapshot: { headersByHid, tasksByConversationId, settings })`
      - `dispose()` (exposed on `globalThis.__ptmodSidebarProgressDispose` inside the isolated world only; disconnects `MutationObserver`, clears timers, removes all `[data-agy-ext-root="agy-powertools-mods-sidebar-progress"]` and `#ptmod-sp-style`).
      - Zero `innerHTML` / `outerHTML` / `insertAdjacentHTML` / `eval`; uses `.ptmod-sp-*` classes and Antigravity theme variables; renders project header badges (`完X 差Y` + GitHub pill), child `.agy-sidebar-row` task badges, hover card, and click popover calling closure-private `sendAction(action)` bound to `bridgeNonce`.
  - `src/cdp-client.mjs`:
    - `PAGE_WORLD_PROBE_EXPRESSION`: strictly read-only main-world expression walking `[data-testid="project-header"]` React Fiber (`<= 10` hops) for `folderUri` / `workspaceFolderAbsoluteUri` + visible child `.agy-sidebar-row a[href^="/c/"]` IDs, tagging opaque `data-ptmod-sp-hid`, returning plain JSON (zero `bridgeNonce`, zero binding).
    - `resolveHeaderIdentities(probeResults, conversationToWorkspace)`: Tier 1 `folderUri` -> Tier 2 consistent child conversations (rejects mixed/unresolved headers, zero display-name fallback).
    - `createCdpController({ onDiscoveredWorkspaces, onAction, onLiveConversations, onStatusChange, ... })`: discovers `DevToolsActivePort`, attaches to Hub targets, runs periodic read-only page-world probe, creates `Page.createIsolatedWorld({ frameId, worldName: 'agy-sidebar-progress' })`, registers scoped `Runtime.addBinding` validating `targetId` + `executionContextId` + `bridgeNonce`, pushes snapshots, and performs clean teardown (including removing `data-ptmod-sp-hid`).
  - `src/sidecar-main.mjs`:
    - `startSidecar(opts?)`: wires `store`, `reconciler` (`15s` timer + startup), `workspace-inventory`, `git-inspector`, `cdp-client`, `aux-pane-server`, and `fs.watch` on `plugin_data` -> pushes unified snapshots.

- [ ] **Step 1: Write failing `test/sidebar-renderer.test.mjs`**

Tests to include:
- `resolveHeaderIdentities`: Tier 1 `folderUri` resolves idle project; Tier 2 resolves when all child conversations map to same `workspaceKey`; rejects conflicting child conversations; leaves same-name untracked header unresolved (`null`).
- Renderer safe DOM tests (lightweight mock DOM):
  - Renders project header badge (`✕ 完2 差1 · 3/7` + `GH ↑2`) and child `.agy-sidebar-row` task badge (`✕ 异常 3/7 剩4`, `⏳ 待条件 2/5`, `✓`) with `data-agy-ext-root="agy-powertools-mods-sidebar-progress"`.
  - Repeated `applySnapshot` and reinjection never duplicate badge containers or `#ptmod-sp-style`.
  - `dispose()` removes all injected nodes and style tags cleanly.
  - Static source check verifies `src/sidebar-renderer.js` contains zero `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `eval`.
  - Dual-world security contract test: Page-world probe source contains zero `bridgeNonce` / `addBinding`; CDP action router rejects wrong `executionContextId`, wrong `targetId`, wrong `bridgeNonce`, or non-allowlisted action names.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/sidebar-renderer.test.mjs`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `src/sidebar-renderer.js`, `src/cdp-client.mjs`, and `src/sidecar-main.mjs`**

Implement exact two-world CDP boundary, safe DOM renderer, and Sidecar orchestrator per Spec Section 9.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/sidebar-renderer.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit Task 6**

```bash
git add src/sidebar-renderer.js src/cdp-client.mjs src/sidecar-main.mjs test/sidebar-renderer.test.mjs
git commit -m "feat: add dual-world CDP controller, safe sidebar renderer, and sidecar"
```

---

### Task 7: Antigravity Plugin Manifests, Rules, Installer/Uninstaller & Documentation

**Files:**
- Create: `plugin.json`, `mcp_config.json`, `hooks.json`, `rules/AGENTS.md`, `sidecars/progress-monitor/sidecar.json`, `scripts/install.mjs`, `scripts/install.ps1`, `scripts/uninstall.mjs`, `scripts/uninstall.ps1`, `README.md`
- Test: `test/installer.test.mjs`

**Interfaces:**
- Consumes: `src/paths.mjs`, `src/mcp-server.mjs`, `src/hook-handler.mjs`, `src/sidecar-main.mjs`.
- Produces:
  - Valid Antigravity 2.0 companion plugin bundle ready to install into `~/.gemini/config/plugins/agy-powertools-mods-sidebar-progress/`.
  - `scripts/install.mjs`: `installPlugin({ sourceDir, targetHome, nodeExec?, dryRun? })` -> copies files cleanly (excluding `.git`, `docs`, `test`), resolves Node `>= 22.13` (fallback `agy-node`), rewrites installed `hooks.json` / `mcp_config.json` / `sidecar.json` with properly escaped paths (safe for spaces and non-ASCII dirs), preserves existing `plugin_data`, never touches `agy-powertools/`.
  - `scripts/uninstall.mjs`: `uninstallPlugin({ targetHome, keepData? })` -> removes installed plugin dir and optionally removes `plugin_data/agy-powertools-mods-sidebar-progress/`.

- [ ] **Step 1: Write failing `test/installer.test.mjs`**

Tests to include:
- Validates `plugin.json` matches companion naming regex `^agy-powertools-mods-[a-z0-9][a-z0-9-]{0,47}$` and size `<= 32 KiB`.
- Validates `hooks.json` structure (`PreInvocation` and `Stop` flat arrays; `PostToolUse` matcher+hooks), `mcp_config.json` eager tool declarations, and `sidecars/progress-monitor/sidecar.json` (`SIDECAR_UI_ENTRYPOINT_AUX_PANE`).
- Installs into a temp home path containing **spaces and Chinese characters** (`temp/测试 目录`), verifies all generated JSON manifests parse cleanly, preserve pre-existing `plugin_data/state.json`, leave sibling `agy-powertools/` untouched, and that `uninstallPlugin({ keepData: true })` preserves data while `uninstallPlugin({ keepData: false })` removes both cleanly.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/installer.test.mjs`
Expected: FAIL with missing manifest/installer files.

- [ ] **Step 3: Create manifests, `rules/AGENTS.md`, install/uninstall scripts, and `README.md`**

- `rules/AGENTS.md`: concise always-on rules instructing the model to call `sidebar_progress_update` (passing `turn_token` from `[SidebarProgress]` PreInvocation message) after substantive work, explicitly covering `completed`, `in_progress`, `interrupted`, `crashed`, and `needs_condition` (+ `condition_note`), and exempting trivial Q&A / read-only lookups.
- `README.md`: transparent disclosure of read/write paths, zero network usage, installation/uninstallation instructions, and coexistence with `agy-powertools`.

- [ ] **Step 4: Run full test suite to verify everything passes**

Run: `node --test test/*.test.mjs`
Expected: PASS (100% of test files and test cases passing, 0 skipped, 0 failures).

- [ ] **Step 5: Commit Task 7**

```bash
git add plugin.json mcp_config.json hooks.json rules/AGENTS.md sidecars/progress-monitor/sidecar.json scripts/install.mjs scripts/install.ps1 scripts/uninstall.mjs scripts/uninstall.ps1 README.md test/installer.test.mjs
git commit -m "feat: add Antigravity manifests, rules, installer, and docs"
```
