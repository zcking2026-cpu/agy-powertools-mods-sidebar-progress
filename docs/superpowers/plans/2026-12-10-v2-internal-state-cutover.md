# Sidebar Progress V2 (Pure Internal-State Cutover) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refactor the existing V1 Hook/MCP plugin into a pure internal-state-driven Sidecar companion plugin (`agy-powertools-mods-sidebar-progress`) that reads Antigravity's native `step(k/N)` (`update_steps`/`task.md`), Redux/Project/Agent internal state, zero-write SQLite metadata, and local read-only Git/GitHub status—with zero `Stop` hooks, zero MCP tools, and zero AI interaction.

**Architecture:** A single Antigravity-managed Node.js Sidecar combines (1) a versioned Page-World read-only observer over Redux `trajectorySummaries`, `projectManagementService`, and active `agentStateProvider` communicating via a read-only telemetry CDP binding, (2) incremental reverse-chunk `step(k/N)` and temp-staged zero-write SQLite readers for collapsed/historical/no-CDP conversations, (3) a fail-closed local-only Git/GitHub inspector, (4) a private `overrides.json` store with V1 `state.json` migration, and (5) an Isolated-World DOM renderer (`event.isTrusted` + `bridgeNonce` + heartbeat self-cleanup) plus authenticated Aux Pane dashboard.

**Tech Stack:** Node.js `>= 22.13` pure ESM (`node:fs`, `node:http`, `node:child_process`, `node:crypto`, `node:sqlite`, global `WebSocket`, `node:test`), zero third-party npm dependencies, Git `>= 2.38.0`.

**Spec:** [docs/superpowers/specs/2026-12-10-sidebar-progress-plugin-design.md](file:///d:/Project/agy-插件/左侧边栏进度展示/docs/superpowers/specs/2026-12-10-sidebar-progress-plugin-design.md)

## Global Constraints

- Plugin ID: `agy-powertools-mods-sidebar-progress`; install dir: `~/.gemini/config/plugins/agy-powertools-mods-sidebar-progress/`; private data dir: `~/.gemini/antigravity/plugin_data/agy-powertools-mods-sidebar-progress/`.
- Zero third-party runtime npm dependencies; Node.js `>= 22.13.0`; Git `>= 2.38.0` (fail-closed `unavailable` if lower or missing).
- Zero `hooks.json`, zero `mcp_config.json`, zero `rules/AGENTS.md` in final repo and installed bundle; zero AI re-invocation or prompt injection.
- Never modify `app.asar`, `agy-powertools/`, target project Git repositories, or `~/.gemini/antigravity/conversations/` & `brain/` (strictly read-only host inspection).
- DOM safety: zero `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `eval`; root marker `data-agy-ext-root="agy-powertools-mods-sidebar-progress"`; CSS prefix `.ptmod-sp-*`; style tag `#ptmod-sp-style`; reuse host theme CSS variables; never obscure `[data-agy-management-page]`.
- Exact native `step(k/N)` numerator: `completedSteps` counts `status === "done"` only (`skipped` tracked separately).
- Total task classification invariant: `completedTaskCount + remainingTaskCount + unknownTaskCount === totalVisibleTasks`.
- CDP boundaries: Page World has read-only telemetry binding `__ptmodSpTelemetry` only (zero `bridgeNonce`, zero write access); Isolated World (`agy-sidebar-progress`) owns `__ptmodSpAction` with closure-private `bridgeNonce` and requires `event.isTrusted === true`; both worlds self-dispose after `35s` without Sidecar heartbeat (`10s` interval).

## Review Focus

- **Huge noisy transcript chunks hiding an earlier `update_steps`**: Reverse tail scan hitting the `8 chunks / 512 KiB` cap must return `scanStatus: "budget_exhausted"` and retain previously cached valid `step(k/N)` rather than erasing progress to `0/0` (pinned in Task 2).
- **Active WAL SQLite sidecar creation in `~/.gemini/antigravity/conversations/`**: Opening a WAL-mode `.db` in-place can create `-shm`/`-wal` in the host folder; `db-reader.mjs` must stage copies into a private temp directory and leave the native directory bit-for-bit untouched (pinned in Task 2).
- **Stale manual "completed" override masking newly started or crashing work**: A project-level or task-level `completed` override must automatically suspend when any task inside that project gets `lastModifiedMs > override.setAtMs` or transitions to `running`/`needs_condition`/`crashed` (pinned in Task 3).
- **Malicious repo-local Git helpers or network transport triggers**: A target repo with configured `core.fsmonitor`, `core.hooksPath`, or partial-clone promisor remote must never execute repo helpers or initiate network transports (pinned in Task 4).
- **Synthetic DOM clicks or abrupt CDP disconnect leaving orphan badges**: Page-world scripts dispatching untrusted `click()` events must be ignored (`event.isTrusted !== true`), and losing CDP transport abruptly with Hub open must trigger `35s` heartbeat auto-cleanup in both worlds (pinned in Task 5).

---

### File Structure Map

- **Keep unchanged**: `package.json`, `src/paths.mjs`, `sidecars/progress-monitor/sidecar.json`, `scripts/install.ps1`, `scripts/uninstall.mjs`, `scripts/uninstall.ps1`
- **Create**:
  - `src/overrides-store.mjs` — Private `overrides.json` persistence, V1 `state.json` one-way migration, lock/backup safety, step-tuple validation
  - `src/step-reader.mjs` — Incremental reverse-chunk `update_steps` + `task.md` + trailing unrecovered `ERROR_MESSAGE` reader with LRU cache & deep-scan continuation
  - `src/db-reader.mjs` — Temp-staged zero-write SQLite reader for `conversations/*.db` (`trajectory_metadata_blob` + `gen_metadata`)
  - `src/status-classifier.mjs` — Total 7-state + `unknown` task classifier, override invalidation, and project `完X 差Y` aggregator
  - `test/overrides-store.test.mjs`, `test/step-reader.test.mjs`, `test/db-reader.test.mjs`, `test/status-classifier.test.mjs`, `test/sidebar-renderer-and-aux.test.mjs`
- **Modify**:
  - `src/view-model.mjs` — Rewire to `status-classifier.mjs` & V2 snapshot shape (`unknownTaskCount`, `capabilities`, `noCdpNotice`)
  - `src/git-inspector.mjs` — Add `GIT_ALLOW_PROTOCOL=""`, `GIT_SSH_COMMAND=false`, `-c credential.helper= -c core.hooksPath=`
  - `src/workspace-inventory.mjs` — Add zero-write `conversations/*.db` + `brain/` discovery alongside `annotations/` & `registeredWorkspaces`
  - `src/cdp-client.mjs` — Versioned Page-World 3-source observer (`store`, `projectsStateProvider`, `agentStateProvider`), read-only `__ptmodSpTelemetry`, `10s` heartbeat / `35s` TTL, disconnect live-snapshot invalidation
  - `src/sidebar-renderer.js` — `event.isTrusted === true` guard, `35s` heartbeat TTL auto-dispose, V2 `unknown`/`crashed`/`needs_condition`/`完X 差Y · 3/7` rendering
  - `src/aux-pane-server.mjs` — Rewire to `overrides-store.mjs` actions, show V2 task statuses & honest no-CDP empty-project enrollment prompt
  - `src/sidecar-main.mjs` — Pure event-driven + low-frequency disk refresh coordinator (zero hooks/reconciler)
  - `scripts/install.mjs`, `plugin.json`, `README.md`, `test/git-inspector.test.mjs`, `test/installer.test.mjs`
- **Delete (Task 6 cutover)**:
  - `hooks.json`, `mcp_config.json`, `rules/AGENTS.md`
  - `src/hook-handler.mjs`, `src/mcp-server.mjs`, `src/command-classifier.mjs`, `src/reconciler.mjs`, `src/transcript-fallback.mjs`, `src/store.mjs`, `src/domain-actions.mjs`
  - `test/hooks-and-reconciler.test.mjs`, `test/store.test.mjs`, `test/domain-actions.test.mjs`, `test/mcp-and-aux.test.mjs`, `test/sidebar-renderer.test.mjs`

---

### Task 1: Private Overrides Store & V1 Migration (`src/overrides-store.mjs`)

**Files:**
- Create: `src/overrides-store.mjs`
- Test: `test/overrides-store.test.mjs`

**Interfaces:**
- Consumes: `normalizeWorkspaceKey`, `displayNameFromWorkspacePath`, `getPluginDataDir` from `src/paths.mjs`
- Produces (exported from `src/overrides-store.mjs`):
  - `OVERRIDES_SCHEMA_VERSION` (`2`), `DEFAULT_SETTINGS` (`{ showConversationBadges: true, gitRefreshIntervalMs: 60000, diskScanIntervalMs: 15000 }`)
  - `MANUAL_OVERRIDE_STATUSES` (`['completed', 'in_progress', 'interrupted', 'crashed', 'needs_condition', 'paused']`)
  - `validateStepTuple({ status, completedSteps, totalSteps }) -> { ok: boolean, code?: string, message?: string }`
  - `createEmptyOverrides(now?) -> OverridesState`
  - `readOverrides(dataDir?, opts?) -> OverridesState` (auto-migrates legacy `state.json` on first read when `overrides.json` is absent, without deleting `state.json`)
  - `updateOverrides(mutator, opts?) -> { state: OverridesState, result: any }` (atomic `.tmp` rename + `.bak` snapshot + two-tier dead-PID reclaim lock + transient I/O retries)
  - `applyOverrideAction(state, action) -> { ok: boolean, code?: string, message?: string, ... }` supporting: `set_project_override`, `clear_project_override`, `set_task_override`, `clear_task_override`, `set_task_steps`, `set_ignored`, `set_task_archived`, `register_workspace`, `unregister_workspace`, `update_settings`
  - `appendDiagnostic(entry, dataDir?)`

- [ ] **Step 1: Write failing tests in `test/overrides-store.test.mjs`**
  Cover:
  1. `validateStepTuple` rejects `8/5`, `8/0`, negative/non-integer counts, and `completed` with `3/7`; accepts `0/0`, `3/7` for `interrupted`/`needs_condition`/`crashed`, and `7/7` for `completed`.
  2. One-click `set_task_override` with `status: 'completed'` and existing `currentTotalSteps: 7` persists `completedSteps: 7, totalSteps: 7, setAtMs`; `clear_task_override` removes it cleanly.
  3. `set_ignored` persists `ignoredWorkspaces[key] = true` (non-destructive) and `set_task_archived` persists `archivedTasks[conversationId] = true`.
  4. Automatic one-way V1 migration: given a temp `dataDir` containing only V1 `state.json` (with `registeredWorkspaces`, `projects[key].ignored`, `projects[key].manualOverride`, `projects[key].tasks[cid].manualOverride`, `projects[key].tasks[cid].archived`, `settings.showConversationBadges`), `readOverrides(dataDir)` migrates all fields into `overrides.json` while leaving `state.json` intact on disk.
  5. Lock & resilience: two-contender dead-PID reclaim interleaving (only one reclaims; live replacement lock untouched), transient `EBUSY` read retry without wiping `overrides.json`, corrupt JSON quarantined to `.corrupt.<ts>` and restored from `overrides.json.bak`.

- [ ] **Step 2: Run test to verify it fails**
  Run: `node --test test/overrides-store.test.mjs`
  Expected: FAIL (`ERR_MODULE_NOT_FOUND` for `src/overrides-store.mjs`).

- [ ] **Step 3: Implement `src/overrides-store.mjs`**
  Reuse the proven two-tier lock (`overrides.lock` + `overrides.reclaim.lock`), pre-rename ownerToken + stat fencing, transient I/O retry (`[50, 120, 250]`), `.bak` recovery, and `diagnostics.jsonl` rotation (200 lines) from V1 `src/store.mjs`, slimmed down to store only `{ schemaVersion: 2, updatedAtMs, registeredWorkspaces, projectOverrides, taskOverrides, ignoredWorkspaces, archivedTasks, settings }`. Implement `migrateLegacyV1State(rawV1, now)` invoked inside `readOverrides` when `overrides.json` is `ENOENT` and `state.json` exists.

- [ ] **Step 4: Run test to verify it passes**
  Run: `node --test test/overrides-store.test.mjs`
  Expected: PASS (all tests green).

- [ ] **Step 5: Commit**
  Run: `git add src/overrides-store.mjs test/overrides-store.test.mjs && git commit -m "feat(v2): add private overrides store with V1 state migration"`

---

### Task 2: Native `step(k/N)` Reader & Zero-Write SQLite Reader (`src/step-reader.mjs` & `src/db-reader.mjs`)

**Files:**
- Create: `src/step-reader.mjs`
- Create: `src/db-reader.mjs`
- Test: `test/step-reader.test.mjs`
- Test: `test/db-reader.test.mjs`

**Interfaces:**
- Consumes: `assertSafeBrainPath`, `decodeFileUri`, `isValidConversationId`, `normalizeWorkspaceKey`, `getAntigravityDataDir` from `src/paths.mjs`
- Produces (`src/step-reader.mjs`):
  - `parseChecklistMarkdown(markdown) -> Array<{ title: string, status: 'done'|'in_progress'|'pending' }>` (leaf items only)
  - `normalizeNativeSteps(rawSteps) -> { steps, completedSteps, skippedSteps, totalSteps, remainingSteps, hasFailedStep, currentStepIndex, currentStepTitle }` (`completedSteps` counts `done` ONLY; `remainingSteps = totalSteps - completedSteps - skippedSteps`)
  - `createStepReader({ appDataDir?, maxCacheEntries = 512, defaultMaxChunks = 8, defaultMaxBytes = 512 * 1024, deepMaxChunks = 24, deepMaxBytes = 2 * 1024 * 1024 })` returning:
    - `readConversationSteps(conversationId, { deep?: boolean }?) -> StepReadResult`:
      `{ conversationId, scanStatus: 'found'|'confirmed_none'|'budget_exhausted'|'missing', source: 'update_steps'|'task.md'|'none', steps, completedSteps, skippedSteps, totalSteps, remainingSteps, hasFailedStep, currentStepIndex, currentStepTitle, trailingError: { hasError: boolean, message: string }, staleSteps: boolean, updatedAtMs: number|null, lastTranscriptMs: number|null }`
    - `scheduleDeepScan(conversationId, onComplete)` (bounded async queue, deduped per `conversationId`)
    - `clearCache()`
- Produces (`src/db-reader.mjs`):
  - `MAX_STAGE_DB_BYTES = 64 * 1024 * 1024`
  - `readConversationDbMetadata(conversationId, { appDataDir?, maxStageBytes? }?) -> { ok: boolean, skippedReason?: string, workspaceUri: string, workspacePath: string, workspaceKey: string, lastGenError: string, hasSteps: boolean, updatedAtMs: number|null }`

- [ ] **Step 1: Write failing tests in `test/step-reader.test.mjs` and `test/db-reader.test.mjs`**
  `test/step-reader.test.mjs` covers:
  1. Single `transcript.jsonl` with multiple `update_steps` calls returns the latest list; `done: 2, skipped: 1, in_progress: 1, pending: 1` yields `completedSteps: 2, skippedSteps: 1, totalSteps: 5, remainingSteps: 2, currentStepIndex: 4`.
  2. Multi-chunk `chunks/transcript/00000000.jsonl..00000010.jsonl` reverse-scans from highest chunk first and stops on first valid `update_steps`; tolerates a truncated final JSONL line.
  3. **Review Focus — Budget exhaustion preserves cached steps**: populate cache with valid `3/5` steps from chunk `00000000.jsonl`, then append 9 noisy chunks (`00000001..00000009.jsonl`) without `update_steps`; verify default 8-chunk read returns `scanStatus: 'budget_exhausted'`, preserves `completedSteps: 3, totalSteps: 5`, sets `staleSteps: true`, and `deep: true` recovers `scanStatus: 'found', staleSteps: false`.
  4. `task.md` used when no `update_steps` exists or `task.md` `mtimeMs` is newer than the latest `update_steps` timestamp; ignored when older than `update_steps`.
  5. Unrecovered trailing `ERROR_MESSAGE` sets `trailingError.hasError = true`, whereas `ERROR_MESSAGE` followed by a valid non-empty `PLANNER_RESPONSE` sets `trailingError.hasError = false`.
  6. Path safety: invalid `conversationId` or symlinked transcript inside `brain/` is rejected (`scanStatus: 'missing'`).

  `test/db-reader.test.mjs` covers:
  1. **Review Focus — Active WAL SQLite zero host-directory writes**: create a real SQLite DB in `PRAGMA journal_mode = WAL` with uncheckpointed WAL data containing `trajectory_metadata_blob` (encoded workspace `file:///d:/Project/demo` URI) and `gen_metadata` (error text), snapshot exact directory entries + `mtimeMs`/`size` of `.db`, `.db-wal`, `.db-shm` BEFORE and AFTER calling `readConversationDbMetadata`, and assert: extracted `workspaceKey` and `lastGenError` match, AND the native `conversations/` directory files, mtimes, and sizes are 100% unchanged!
  2. Oversized `.db` (`maxStageBytes` exceeded) returns `{ ok: false, skippedReason: 'db_too_large' }` without copying or opening.

- [ ] **Step 2: Run tests to verify they fail**
  Run: `node --test test/step-reader.test.mjs test/db-reader.test.mjs`
  Expected: FAIL (`ERR_MODULE_NOT_FOUND`).

- [ ] **Step 3: Implement `src/step-reader.mjs` and `src/db-reader.mjs`**
  - In `src/step-reader.mjs`: implement safe bounded reverse-chunk reader (`chunks/transcript/` sorted descending + `transcript.jsonl` fallback), `update_steps` parser (handling both array and JSON-stringified `args.steps`), `task.md` leaf checklist parser, trailing `ERROR_MESSAGE` scanner, and stamp-keyed LRU cache (preserving previous `found` step snapshot when a later scan hits `budget_exhausted`).
  - In `src/db-reader.mjs`: stage `.db` (+ `-wal` if present and total `<= maxStageBytes`) via `fs.mkdtempSync(path.join(os.tmpdir(), 'ptmod-sp-db-'))` + `fs.copyFileSync`, open with `new DatabaseSync(stagedDb, { readOnly: true })` (`node:sqlite`), parse minimal protobuf varint/length-delimited strings from `trajectory_metadata_blob` (for `file://` workspace URI) and `gen_metadata` (field 5 error string), close DB, and remove temp dir in `finally`.

- [ ] **Step 4: Run tests to verify they pass**
  Run: `node --test test/step-reader.test.mjs test/db-reader.test.mjs`
  Expected: PASS.

- [ ] **Step 5: Commit**
  Run: `git add src/step-reader.mjs src/db-reader.mjs test/step-reader.test.mjs test/db-reader.test.mjs && git commit -m "feat(v2): add reverse-chunk native step reader and zero-write WAL sqlite reader"`

---

### Task 3: Total Status Classifier, Project Aggregator & V2 View Model (`src/status-classifier.mjs` & `src/view-model.mjs`)

**Files:**
- Create: `src/status-classifier.mjs`
- Modify: `src/view-model.mjs`
- Test: `test/status-classifier.test.mjs`

**Interfaces:**
- Consumes: `StepReadResult` from `src/step-reader.mjs`, `OverridesState` from `src/overrides-store.mjs`, `displayNameFromWorkspacePath` from `src/paths.mjs`
- Produces (`src/status-classifier.mjs`):
  - `TASK_STATUS_PRIORITY` (`['crashed', 'needs_condition', 'interrupted', 'running', 'paused', 'unknown', 'completed', 'idle']`)
  - `TERMINATION_CRASH_REASONS` (`new Set([1, 3, 6, 11])`), `TERMINATION_CANCEL_REASON = 2`, `TERMINATION_COMPLETE_REASONS` (`new Set([4, 8, 10])`)
  - `classifyTask({ conversationId, title, nativeSummary, stepInfo, taskOverride, archived }) -> ClassifiedTask` (total function: `effectiveStatus` always one of `'running'|'needs_condition'|'crashed'|'interrupted'|'completed'|'paused'|'unknown'`)
  - `aggregateProject({ workspaceKey, workspacePath, displayName, tasks, projectOverride, ignored }) -> ProjectAggregation` (guarantees `completedTaskCount + remainingTaskCount + unknownTaskCount === totalVisibleTasks`, computes `headlineStatus`, `singleRemainingTask`, `projectOverrideActive`, `projectOverrideSuspendedReason`)
- Produces (`src/view-model.mjs`):
  - `getStatusMeta(status)`, `formatTaskBadge(classifiedTask)`, `formatProjectBadge(agg)`
  - `buildSharedSnapshot({ overrides, discoveredWorkspaces, nativeConversationsByWorkspace, stepInfoByConversationId, gitByWorkspaceKey, cdpStatus }) -> SharedSnapshot`

- [ ] **Step 1: Write failing tests in `test/status-classifier.test.mjs`**
  Cover:
  1. Live signals: `waiting === true` -> `needs_condition` (with waiting tool `conditionNote`); `status: 2` or `notFullyIdle: true` -> `running` (`● 2/5` or `● 运行中`).
  2. Crash signals: `terminationReason: 1|3|6|11`, `hasFailedStep: true`, and `trailingError.hasError: true` -> `crashed` (`✕ 异常 3/7` / `✕ 异常`).
  3. Interrupted signals: `terminationReason: 2` (user cancel) OR idle with `completedSteps < totalSteps` (`1/5`) -> `interrupted` (`⏸ 1/5 剩4` / `⏸ 中断`).
  4. Completed vs Unknown: `5/5` done idle -> `completed` (`✓`); no steps + `terminationReason: 4` -> `completed`; no steps + missing termination + `budget_exhausted` (no evidence) -> `unknown` (`？`), counted in `unknownTaskCount` and NEVER in `completedTaskCount`.
  5. **Review Focus — Stale override invalidation**: task-level `completed` override suspends when `lastModifiedMs > override.setAtMs`; project-level `completed` override suspends when ANY child task enters `running`/`needs_condition`/`crashed` or has `lastModifiedMs > projectOverride.setAtMs`.
  6. Project aggregation invariant & badge formatting: `completedTaskCount + remainingTaskCount + unknownTaskCount === totalVisibleTasks`; archived tasks excluded; 2 done + 1 crashed at `3/7` -> `✕ 完2 差1 · 3/7`; 1 done + 2 remaining (1 `needs_condition`, 1 `interrupted`) -> `⏳ 完1 差2`; 3 done + 0 remaining + 0 unknown -> `✓ 完3`; idle 0 tasks -> empty progress badge.

- [ ] **Step 2: Run test to verify it fails**
  Run: `node --test test/status-classifier.test.mjs`
  Expected: FAIL (`ERR_MODULE_NOT_FOUND`).

- [ ] **Step 3: Implement `src/status-classifier.mjs` and refactor `src/view-model.mjs`**
  Keep `src/status-classifier.mjs` pure and deterministic; update `src/view-model.mjs` so both project badge text and hover breakdown read from the exact same `ProjectAggregation` object, and include `noCdpNotice` + `capabilities` in `SharedSnapshot`.

- [ ] **Step 4: Run test to verify it passes**
  Run: `node --test test/status-classifier.test.mjs`
  Expected: PASS.

- [ ] **Step 5: Commit**
  Run: `git add src/status-classifier.mjs src/view-model.mjs test/status-classifier.test.mjs && git commit -m "feat(v2): add total internal-state task classifier and unified view model"`

---

### Task 4: Fail-Closed Local-Only Git Runner & No-CDP Inventory (`src/git-inspector.mjs` & `src/workspace-inventory.mjs`)

**Files:**
- Modify: `src/git-inspector.mjs:98-133`
- Modify: `src/workspace-inventory.mjs`
- Test: `test/git-inspector.test.mjs`

**Interfaces:**
- Consumes: `readConversationDbMetadata` from `src/db-reader.mjs`, `decodeFileUri`/`normalizeWorkspaceKey`/`displayNameFromWorkspacePath`/`getAntigravityDataDir` from `src/paths.mjs`
- Produces:
  - `src/git-inspector.mjs`: `createGitInspector(...)` (unchanged public API; hardened subprocess env & args)
  - `src/workspace-inventory.mjs`:
    - `scanLocalHostWorkspaces(appDataDir?, { maxDbScan = 80 }?) -> { workspaces: Array<WorkspaceEntry>, conversationToWorkspace: Record<string, string>, scannedConversationIds: string[] }`
    - `collectAllWorkspaces({ overrides, cdpDiscovered, hostScanned }) -> Map<string, WorkspaceEntry>`

- [ ] **Step 1: Add failing tests to `test/git-inspector.test.mjs`**
  Add test cases covering:
  1. **Review Focus — Helper & transport blocking**: create a real temp Git repo with `core.fsmonitor` pointing to a sentinel command that would write a marker file and `core.hooksPath` pointing to a custom hook dir; inspect with `createGitInspector()` and verify the marker file is NEVER created and the inspected env/args include `GIT_ALLOW_PROTOCOL=""`, `GIT_SSH_COMMAND="false"`, `GIT_NO_LAZY_FETCH="1"`, `-c credential.helper=`, `-c core.hooksPath=`, `-c core.fsmonitor=false`.
  2. Local inventory scan via temp `appDataDir` containing a WAL `conversations/<cid>.db` with workspace URI (and NO `annotations/`) discovers that project and maps `conversationToWorkspace[cid]` without modifying the host `conversations/` folder.

- [ ] **Step 2: Run test to verify new assertions fail**
  Run: `node --test test/git-inspector.test.mjs`
  Expected: FAIL on missing `GIT_ALLOW_PROTOCOL` / `core.hooksPath` / new inventory assertion.

- [ ] **Step 3: Harden `src/git-inspector.mjs` and upgrade `src/workspace-inventory.mjs`**
  - In `src/git-inspector.mjs:98-133`: add `GIT_ALLOW_PROTOCOL: ''`, `GIT_SSH_COMMAND: 'false'` to `env`, and `-c`, `credential.helper=`, `-c`, `core.hooksPath=` to `fullArgs`.
  - In `src/workspace-inventory.mjs`: scan `annotations/` AND `conversations/*.db` (sorted by mtime descending, capped at `maxDbScan`, using zero-write `readConversationDbMetadata`) to build both `workspaces` and `conversationToWorkspace` for complete no-CDP history coverage; update `collectAllWorkspaces` to accept `overrides` (plus backward-compatible `state`).

- [ ] **Step 4: Run test to verify it passes**
  Run: `node --test test/git-inspector.test.mjs`
  Expected: PASS.

- [ ] **Step 5: Commit**
  Run: `git add src/git-inspector.mjs src/workspace-inventory.mjs test/git-inspector.test.mjs && git commit -m "feat(v2): harden local-only git runner and add zero-write db workspace discovery"`

---

### Task 5: Dual-World Multi-Source CDP Adapter, Trusted Renderer, Aux Pane & Sidecar Main (`src/cdp-client.mjs`, `src/sidebar-renderer.js`, `src/aux-pane-server.mjs`, `src/sidecar-main.mjs`)

**Files:**
- Modify: `src/cdp-client.mjs`
- Modify: `src/sidebar-renderer.js`
- Modify: `src/aux-pane-server.mjs`
- Modify: `src/sidecar-main.mjs`
- Create: `test/sidebar-renderer-and-aux.test.mjs`

**Interfaces:**
- Consumes: `src/overrides-store.mjs`, `src/step-reader.mjs`, `src/db-reader.mjs`, `src/status-classifier.mjs`, `src/view-model.mjs`, `src/git-inspector.mjs`, `src/workspace-inventory.mjs`
- Produces:
  - `src/cdp-client.mjs`:
    - `TELEMETRY_BINDING_NAME = '__ptmodSpTelemetry'`, `ACTION_BINDING_NAME = '__ptmodSpAction'`, `HEARTBEAT_INTERVAL_MS = 10000`, `HEARTBEAT_TTL_MS = 35000`
    - `PAGE_WORLD_OBSERVER_EXPRESSION` (versioned read-only 3-source observer: initial snapshot + Redux `store.subscribe`, `projectsStateProvider` + `MutationObserver`, active `agentStateProvider` route rebind + `2000ms` fallback + `35s` heartbeat TTL auto-dispose; pushes read-only snapshots over `__ptmodSpTelemetry`, ZERO `bridgeNonce` / write access)
    - `createTelemetryRouter({ expectedTargetId, onTelemetry })` (strictly rejects any payload containing mutation keys / non-telemetry envelope)
    - `createBindingActionRouter({ expectedTargetId, expectedContextId, expectedNonce, resolveHid, resolveConversation, onAction })`
    - `createCdpController({ getConversationMap, resolveWorkspaceForConversation, onTelemetry, onTargetDisconnected, onAction, ... })` (invalidates disconnected target live snapshot on socket close; sends `10s` heartbeats to both worlds)
  - `src/sidebar-renderer.js`:
    - `createSidebarRenderer(doc, { sendAction, globalObj, heartbeatTtlMs = 35000 })` returning `{ applySnapshot, heartbeat, dispose, getState }` — enforces `event.isTrusted === true` on all interactive clicks/submits; self-disposes if no `heartbeat()` arrives within `heartbeatTtlMs`; zero `innerHTML`.
  - `src/aux-pane-server.mjs`:
    - `startAuxPaneServer({ port, token, getSnapshot, onAction, onRefreshGit, onRescanInventory })` — constant-time token check, V2 task/project override endpoints, explicit no-CDP notice + "+ 添加本地项目目录" enrollment UI.
  - `src/sidecar-main.mjs`:
    - `startSidecar(opts?)` — orchestrates `overrides-store`, `step-reader`, `workspace-inventory`, `git-inspector`, `cdp-client`, `aux-pane-server`, and `buildSharedSnapshot` (zero hooks, zero reconciler).

- [ ] **Step 1: Write failing tests in `test/sidebar-renderer-and-aux.test.mjs`**
  Cover:
  1. Telemetry boundary: `createTelemetryRouter` accepts valid read-only telemetry snapshots (`projects`, `conversations`, `headers`, `capabilities`) and rejects any write-action payload or wrong `targetId`; `createBindingActionRouter` rejects wrong `targetId`, wrong `executionContextId`, wrong `nonce`, or non-allowlisted action.
  2. **Review Focus — Trusted user events**: in `createSidebarRenderer`, clicking a project/task override button with a synthetic event (`{ isTrusted: false }`) leaves `sendAction` uncalled; clicking with `{ isTrusted: true }` dispatches the exact allowlisted action.
  3. **Review Focus — Abrupt CDP disconnect auto-cleanup**: create renderer with `heartbeatTtlMs: 80`, apply a snapshot (verifying injected badges & `#ptmod-sp-style` exist), stop calling `heartbeat()`, wait `130ms`, and assert badges, `#ptmod-sp-style`, and `data-ptmod-sp-hid` are completely removed from the DOM.
  4. Renderer output & coexistence: renders `[✕ 完2 差1 · 3/7] [GH ↑2]` on project header and `[✕ 异常 3/7 剩4]` / `[⏳ 待条件 2/5]` / `[？]` on conversation rows; unresolved/same-name headers remain neutral; idempotent re-injection produces single badge set; zero `innerHTML` calls.
  5. Aux Pane HTTP server (no CDP): rejects missing/wrong token with `401`; with valid token serves `GET /api/snapshot` (including `noCdpNotice` and locally discovered projects), `POST /api/action` (`register_workspace`, `set_task_override`, `set_project_override`, `set_task_archived`, `set_ignored`), and persists changes via `overrides-store.mjs`.

- [ ] **Step 2: Run test to verify it fails**
  Run: `node --test test/sidebar-renderer-and-aux.test.mjs`
  Expected: FAIL (`createTelemetryRouter` not exported / `isTrusted` not enforced / `heartbeat` not implemented).

- [ ] **Step 3: Implement updates in `src/cdp-client.mjs`, `src/sidebar-renderer.js`, `src/aux-pane-server.mjs`, and `src/sidecar-main.mjs`**
  - `src/cdp-client.mjs`: implement `PAGE_WORLD_OBSERVER_EXPRESSION` (3-source subscription + initial snapshot + `2000ms` fallback + `capabilities` + `35s` TTL self-dispose via `__ptmodSpPageHeartbeat`), `createTelemetryRouter`, `10s` dual-world heartbeat loop, and socket-close live snapshot invalidation (`onTargetDisconnected`).
  - `src/sidebar-renderer.js`: add `event.isTrusted === true` guard on popover/action click handlers, `heartbeat()` + `heartbeatTtlMs` timer self-disposal, and V2 badge/tooltip rendering (including `unknown` `？`, `crashed` `✕`, `needs_condition` `⏳`, `skippedSteps` tooltip details, and project `完X 差Y` counts).
  - `src/aux-pane-server.mjs` & `src/sidecar-main.mjs`: wire exclusively to V2 modules (`overrides-store.mjs`, `step-reader.mjs`, `workspace-inventory.mjs`, `status-classifier.mjs`, `view-model.mjs`, `git-inspector.mjs`, `cdp-client.mjs`), triggering incremental `step-reader` refreshes when Redux telemetry reports changed `lastModifiedMs` or `stepCount` plus low-frequency disk refresh (`15s`) for no-CDP mode.

- [ ] **Step 4: Run test to verify it passes**
  Run: `node --test test/sidebar-renderer-and-aux.test.mjs`
  Expected: PASS.

- [ ] **Step 5: Commit**
  Run: `git add src/cdp-client.mjs src/sidebar-renderer.js src/aux-pane-server.mjs src/sidecar-main.mjs test/sidebar-renderer-and-aux.test.mjs && git commit -m "feat(v2): add multi-source native CDP observer, trusted renderer, and V2 sidecar"`

---

### Task 6: V1 -> V2 Sidecar-Only Cutover, Legacy File Removal, Installer & Docs

**Files:**
- Modify: `scripts/install.mjs`, `plugin.json`, `README.md`, `test/installer.test.mjs`
- Delete: `hooks.json`, `mcp_config.json`, `rules/AGENTS.md`, `src/hook-handler.mjs`, `src/mcp-server.mjs`, `src/command-classifier.mjs`, `src/reconciler.mjs`, `src/transcript-fallback.mjs`, `src/store.mjs`, `src/domain-actions.mjs`, `test/hooks-and-reconciler.test.mjs`, `test/store.test.mjs`, `test/domain-actions.test.mjs`, `test/mcp-and-aux.test.mjs`, `test/sidebar-renderer.test.mjs`
- Modify (mark superseded): `docs/superpowers/plans/2026-12-10-sidebar-progress-plugin.md`

**Interfaces:**
- Consumes: `getPluginInstallDir`, `getPluginDataDir`, `PLUGIN_ID` from `src/paths.mjs`
- Produces: `installPlugin({ sourceDir?, targetHome?, nodeExec? }) -> { ok: true, pluginId, installDir, nodeExec, removedLegacyManifests: boolean }`

- [ ] **Step 1: Update `test/installer.test.mjs` with V2 cutover assertions (failing first)**
  Test:
  1. Fresh install copies `package.json`, `plugin.json`, `README.md`, `sidecars/progress-monitor/sidecar.json`, and `src/`, rewrites `sidecar.json` with resolved `nodeExec` and absolute `sidecar-main.mjs` path, and produces ZERO `hooks.json`, `mcp_config.json`, or `rules/`.
  2. Upgrade from legacy V1 install dir (pre-populated with `hooks.json`, `mcp_config.json`, `rules/AGENTS.md` AND pre-populated `plugin_data/agy-powertools-mods-sidebar-progress/state.json`) removes all legacy Hook/MCP/rules files from the install dir while preserving `plugin_data` and sibling `agy-powertools/` untouched.
  3. `uninstallPlugin` removes the install dir cleanly and supports `--keep-data`.

- [ ] **Step 2: Run installer test to verify it fails against V1 installer**
  Run: `node --test test/installer.test.mjs`
  Expected: FAIL (V1 `install.mjs` expects/copies `hooks.json` & `mcp_config.json`).

- [ ] **Step 3: Perform V1 -> V2 Sidecar-only cutover**
  - Update `scripts/install.mjs`: shrink `COPY_ITEMS` to `['package.json', 'plugin.json', 'README.md', 'sidecars', 'src']`; rewrite only `sidecars/progress-monitor/sidecar.json`; report `removedLegacyManifests` if old `hooks.json`/`mcp_config.json`/`rules/` were present prior to cleanup.
  - Update `plugin.json`: remove MCP-centric `suggestedPrompts`, keep concise metadata `<= 32 KiB`.
  - Update `README.md`: document pure internal-state architecture (zero Stop hook, zero MCP, zero AI interaction), honest no-CDP empty-project coverage, transparent read-only permission scope, and V1 -> V2 upgrade/uninstall commands.
  - Mark `docs/superpowers/plans/2026-12-10-sidebar-progress-plugin.md` at the top as `SUPERSEDED by docs/superpowers/plans/2026-12-10-v2-internal-state-cutover.md`.
  - Delete all obsolete V1 Hook/MCP source, manifest, rule, and test files listed above.

- [ ] **Step 4: Run full test suite and verify zero stale references**
  Run: `npm test`
  Expected: ALL 7 V2 test suites (`overrides-store`, `step-reader`, `db-reader`, `status-classifier`, `git-inspector`, `sidebar-renderer-and-aux`, `installer`) PASS with 0 failures, and repository search confirms zero imports of deleted V1 modules.

- [ ] **Step 5: Commit**
  Run: `git add -A && git commit -m "refactor(v2): complete sidecar-only cutover and remove Hook/MCP/rules"`
