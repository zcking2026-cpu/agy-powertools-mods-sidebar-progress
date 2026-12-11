# Unbound Conversations Top Box & Auto-Collapse Completed Projects Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Surface all unarchived directoryless conversations in a collapsible, scrollable pinned top box above folder projects with zero-reload SPA navigation, and automatically keep completed project directories collapsed while honoring manual user expansion.

**Architecture:** Sidecar isolates directoryless conversations under sentinel `UNBOUND_WORKSPACE_KEY = '__unbound__'` (strictly excluded from folder discovery, `convToWorkspace`, and Git inspection), emits `unboundProject` + `conversationWorkspaceById` in `SharedSnapshot`, and handles trusted `navigate_conversation` actions via a one-shot Sidecar-authorized TanStack Router evaluation on the issuing Hub target. Isolated World (`src/sidebar-renderer.js`) mounts the pinned box above `[data-testid="conversation-list-sidebar"]` and enforces guarded auto-collapse with deferred post-mutation gesture settlement; Aux Pane renders archive recovery and two new settings toggles.

**Tech Stack:** Node.js 24 (`node:test`, `node:assert/strict`, `node:vm`, `node:crypto`), Electron CDP (`Runtime.evaluate`, `Runtime.addBinding`), zero-import Isolated-World DOM renderer (`src/sidebar-renderer.js`).

**Spec:** [docs/superpowers/specs/2026-12-11-unbound-box-and-auto-collapse-design.md](../specs/2026-12-11-unbound-box-and-auto-collapse-design.md)

## Global Constraints

- Test command on this Windows host: `node --test "test/*.test.mjs"` (and targeted `node --test test/<file>.test.mjs`).
- Zero `innerHTML`, `outerHTML`, or `insertAdjacentHTML` in `src/sidebar-renderer.js` and `src/aux-pane-server.mjs`.
- `src/sidebar-renderer.js` MUST stay zero-import (inlined via `buildIsolatedBootstrapSource` in `src/cdp-client.mjs`).
- `PAGE_WORLD_OBSERVER_EXPRESSION` remains 100% read-only telemetry (zero nonces, zero write bindings, zero `CustomEvent` command listeners).
- Every user-triggered renderer action verifies `event.isTrusted === true`.
- Never allow `UNBOUND_WORKSPACE_KEY` (`'__unbound__'`) into `convToWorkspace`, `discoveredWorkspaces`, `resolveHeaderIdentities`, `normalizeWorkspaceKey`, `isSafeLocalWorkspacePath`, workspace-scoped actions, or `gitInspector.inspect()`.
- Never mutate Antigravity's TanStack Virtualizer DOM rows, `[data-agy-powertools-root]` elements, `app.asar`, or `agy-powertools/`.

## Review Focus

1. Passing `'__unbound__'` to `normalizeWorkspaceKey`, `isSafeLocalWorkspacePath`, workspace-scoped override actions, or Aux `/api/refresh-git` must fail closed before `path.resolve()` or `gitInspector.inspect()` runs (pinned in Task 1 & Task 4).
2. Same-node virtualizer recycling (`A -> B`) while a manual toggle gesture is pending and `aria-expanded` flips before Page World updates `data-ptmod-sp-hid` must leave `A`'s exemption unchanged (pinned in Task 3).
3. Archiving the final visible unbound conversation removes it from the sidebar top box and `tasksByConversationId`, while keeping the `"无目录会话"` Aux card visible via `allTasks` with working `"恢复显示"` recovery (pinned in Task 1 & Task 4).
4. Viewing a plugin-archived conversation inside a completed folder still protects that folder from auto-collapse via `conversationWorkspaceById` without leaking archived tasks into `tasksByConversationId` (pinned in Task 1 & Task 3).
5. `navigate_conversation` when TanStack Router is unavailable, throws, or fulfills without updating `location.pathname` returns structured `{ ok, confirmed: false }` and never invokes `location.assign()`, clicks `<a href>`, or mutates `history.pushState` (pinned in Task 2).

---

### Task 1: Sentinel Isolation, Unbound Discovery, Overrides & Unified Snapshot

**Files:**
- Modify: `src/paths.mjs:6-162`
- Modify: `src/workspace-inventory.mjs:1-10,186-201`
- Modify: `src/overrides-store.mjs:1-21,90-118,494-661`
- Modify: `src/sidecar-main.mjs:1-10,40-260,326-406`
- Modify: `src/view-model.mjs:1-3,212-326`
- Test: `test/overrides-store.test.mjs`, `test/status-classifier.test.mjs`, `test/sidebar-renderer-and-aux.test.mjs`

**Interfaces:**
- Consumes: existing `classifyTask`, `aggregateProject`, `formatProjectBadge`, `formatCompactProjectMeta`, `formatTaskBadge`, `formatCompactTaskStep`, `collectAllWorkspaces`.
- Produces:
  - `UNBOUND_WORKSPACE_KEY = '__unbound__'` exported from `src/paths.mjs`.
  - `DEFAULT_SETTINGS.showUnboundBox = true` and `DEFAULT_SETTINGS.autoCollapseCompletedProjects = true` in `src/overrides-store.mjs`.
  - `mergeTelemetryAndDiskState(...)` returns `{ discoveredWorkspaces, nativeConversationsByWorkspace, stepInfoByConversationId, convToWorkspace, conversationLookupById }` where `convToWorkspace` holds ONLY real workspace keys and `conversationLookupById` is `Map<cid, { workspaceKey, workspacePath, projectId }>`.
  - `buildSharedSnapshot(...)` returns `{ ..., projects, unboundProject, tasksByConversationId, conversationWorkspaceById }` where `unboundProject` has `{ workspaceKey: '__unbound__', workspacePath: '', displayName: '无目录会话', isUnbound: true, totalVisibleTasks, completedTaskCount, remainingTaskCount, unknownTaskCount, headlineStatus, progressBadge, compactProgress, git: null, compactGit: { visible: false, tone: 'muted', iconKind: 'none', text: '' }, tasks, allTasks, updatedAtMs }`.

- [ ] **Step 1: Write failing tests for sentinel isolation, overrides/settings, unbound disk & multi-Hub aggregation, and `buildSharedSnapshot`**
  - In `test/overrides-store.test.mjs`: add test asserting `UNBOUND_WORKSPACE_KEY === '__unbound__'`, `isSafeLocalWorkspacePath('__unbound__') === false`, `normalizeWorkspaceKey('__unbound__') === ''`, `DEFAULT_SETTINGS.showUnboundBox === true`, `DEFAULT_SETTINGS.autoCollapseCompletedProjects === true`, `update_settings` toggles both, workspace-scoped actions (`set_project_override`, `clear_project_override`, `set_ignored`, `register_workspace`, `unregister_workspace`) reject `'__unbound__'` with `INVALID_WORKSPACE`, while `set_task_override` / `set_task_steps` / `set_task_archived` / `clear_task_override` preserve `workspaceKey: '__unbound__'` when `!workspacePath`.
  - In `test/status-classifier.test.mjs`: add test for `buildSharedSnapshot` with `UNBOUND_WORKSPACE_KEY` tasks (visible + archived) + folder tasks (visible + archived), asserting `projects` never includes `'__unbound__'`, `unboundProject.tasks` contains only unarchived rows sorted by `updatedAtMs` desc (tie-broken by `conversationId` asc), `unboundProject.allTasks` retains archived rows even when all unbound tasks are archived, `tasksByConversationId` omits archived rows (`INV-5`), and `conversationWorkspaceById` includes BOTH visible and archived conversations across folder projects and `'__unbound__'`.
  - In `test/sidebar-renderer-and-aux.test.mjs`: add test covering `createHostWorkspaceScanner` emitting `UNBOUND_WORKSPACE_KEY` when `registerDir()` yields no key (both empty `workspacePath` and non-existent/deleted directory path), `mergeTelemetryAndDiskState` keeping `convToWorkspace` real-only, upgrading `__unbound__` to a real folder when another Hub target or annotation binds one (even without a transcript file), building `conversationLookupById` from final `mergedConvsById` (including disk-only unbound rows & `projectId`), and `startSidecar` rejecting `refresh_git` on `'__unbound__'`.

- [ ] **Step 2: Run targeted tests to verify they fail (RED)**
  - Run: `node --test test/overrides-store.test.mjs test/status-classifier.test.mjs test/sidebar-renderer-and-aux.test.mjs`
  - Expected: FAIL (`UNBOUND_WORKSPACE_KEY` not exported / missing `unboundProject` / missing `conversationLookupById`).

- [ ] **Step 3: Implement Task 1 changes across `paths.mjs`, `workspace-inventory.mjs`, `overrides-store.mjs`, `sidecar-main.mjs`, and `view-model.mjs`**
  - `src/paths.mjs`: export `UNBOUND_WORKSPACE_KEY = '__unbound__'`; return `false` / `''` immediately in `isSafeLocalWorkspacePath` and `normalizeWorkspaceKey` when `trimmed === UNBOUND_WORKSPACE_KEY`.
  - `src/workspace-inventory.mjs`: import `UNBOUND_WORKSPACE_KEY`; in the `dbIndex` loop (`L186-201`), for readable entries (`entry.ok === true`), call `const key = entry.workspacePath ? registerDir(entry.workspacePath, 'host_db') : ''`; if `key`, keep existing real-folder behavior; else if `entry.hasSteps || entry.lastGenError || entry.updatedAtMs > 0`, push `{ id: cid, title: cid, workspaceKey: UNBOUND_WORKSPACE_KEY, workspacePath: '', status: 1, hasHistory: Boolean(entry.hasSteps), lastGenError: entry.lastGenError || '', lastModifiedMs: entry.updatedAtMs || 0 }` (never adding to `conversationToWorkspace`).
  - `src/overrides-store.mjs`: import `UNBOUND_WORKSPACE_KEY`; add `showUnboundBox: true` and `autoCollapseCompletedProjects: true` to `DEFAULT_SETTINGS`, `hydrateOverrides`, and `applyOverrideAction('update_settings')`; in `set_task_override`/`set_task_steps`, preserve `UNBOUND_WORKSPACE_KEY` when `action.workspaceKey === UNBOUND_WORKSPACE_KEY && !action.workspacePath`; before workspace-scoped `normalizeWorkspaceKey(wsRaw)`, explicitly reject `wsRaw === UNBOUND_WORKSPACE_KEY` with `INVALID_WORKSPACE`.
  - `src/sidecar-main.mjs`: import `UNBOUND_WORKSPACE_KEY`; strip `UNBOUND_WORKSPACE_KEY` defensively from `convToWorkspace`; update `mergeConversationRecords` so a real folder `workspaceKey` always beats `UNBOUND_WORKSPACE_KEY` regardless of timestamp; in pass 2 (`tele.conversations`), route unresolved conversations to `UNBOUND_WORKSPACE_KEY` without writing into `convToWorkspace`; in disk supplement, resolve `realWsKey` from non-sentinel `conv.workspaceKey` or `convToWorkspace[cid]` first (so annotation-bound disk rows attach to their real folder even without a transcript file), otherwise keep `UNBOUND_WORKSPACE_KEY` with `workspacePath: ''`; build `conversationLookupById` from final `mergedConvsById` (storing `{ workspaceKey, workspacePath, projectId }`); update `resolveWorkspaceForConversation(cid)` to look up `conversationLookupById.get(cid)` first (fallback to real `hostScanned.conversationToWorkspace[cid]`); reject `UNBOUND_WORKSPACE_KEY` in `refreshGit(targetWorkspacePath)` and skip non-real paths in batch `refreshGit()`.
  - `src/view-model.mjs`: import `UNBOUND_WORKSPACE_KEY`; exclude `UNBOUND_WORKSPACE_KEY` from `allKeys`; build `conversationWorkspaceById` across all classified folder + unbound conversations (visible and archived); build `unboundProject` with visible `tasks` sorted by `updatedAtMs` desc (tie-broken by `conversationId` asc) and `allTasks` (visible first then archived by recency), `git: null`, `compactGit: { visible: false, tone: 'muted', iconKind: 'none', text: '' }`, and add visible unbound tasks to `tasksByConversationId` with `workspaceKey: UNBOUND_WORKSPACE_KEY`, `workspacePath: ''`, `projectId: conv.projectId || ''`, `projectDisplayName: '无目录会话'`.

- [ ] **Step 4: Run tests to verify they pass (GREEN)**
  - Run: `node --test "test/*.test.mjs"`
  - Expected: All tests pass.

- [ ] **Step 5: Commit Task 1**
  - Commit `docs/superpowers/specs/2026-12-11-unbound-box-and-auto-collapse-design.md`, `docs/superpowers/plans/2026-12-11-unbound-box-and-auto-collapse.md`, and Task 1 source + test changes with `feat(sidecar): aggregate unbound conversations with strict sentinel isolation`.

---

### Task 2: Trusted Sidecar-Mediated SPA Navigation & Renderer Payload Contract

**Files:**
- Modify: `src/cdp-client.mjs:1-10,141-172,1047-1116,1273-1456`
- Modify: `src/sidecar-main.mjs:431-436` (pass diagnostic callback/hook if needed)
- Test: `test/sidebar-renderer-and-aux.test.mjs`

**Interfaces:**
- Consumes: `UNBOUND_WORKSPACE_KEY` and `isValidConversationId` from `src/paths.mjs`; `unboundProject`, `conversationWorkspaceById` from Task 1 `buildSharedSnapshot`; `resolveWorkspaceForConversation(cid)` returning `{ workspaceKey, workspacePath, projectId }` from Task 1 `src/sidecar-main.mjs`.
- Produces:
  - `buildRendererPayload(headerMap, mappingRevision, fullSnap)` includes `unboundProject` and `conversationWorkspaceById`.
  - `buildNavigateConversationExpression(conversationId, projectId = '')` exported from `src/cdp-client.mjs`, evaluating to `{ ok, confirmed, method, reason? }` using TanStack Router only (zero reload).
  - `createBindingActionRouter({ ..., onNavigate })` validates `'navigate_conversation'` and unbound task actions (`hit.workspaceKey === UNBOUND_WORKSPACE_KEY` allowed when `hit.workspacePath === ''`).
  - `createCdpController` executes `buildNavigateConversationExpression` on the issuing Hub target (`entry.client`) and reports non-fatal failures via optional `onDiagnostic`.

- [ ] **Step 1: Write failing tests for `buildRendererPayload`, `createBindingActionRouter` (`navigate_conversation` + unbound task actions), and `buildNavigateConversationExpression`**
  - In `test/sidebar-renderer-and-aux.test.mjs`:
    - Verify `buildRendererPayload` passes through `unboundProject` and `conversationWorkspaceById`.
    - Verify `createBindingActionRouter` accepts valid `navigate_conversation` (for both `__unbound__` and real workspace conversations, forwarding `projectId` and invoking `onNavigate`, NOT `onValidAction`), rejects forged nonce / wrong target / wrong context / invalid conversationId / mismatched `expectedWorkspaceKey` / unknown conversationId, accepts unbound `set_task_override` / `set_task_archived` / `clear_task_override` (`workspaceKey === '__unbound__'`, `workspacePath === ''`), and continues rejecting workspace-scoped/header actions without a real `workspacePath`.
    - Verify `buildNavigateConversationExpression` in a `vm` sandbox:
      1. Calls TanStack Router `router.navigate({ to: '/c/$cascadeId', params: { cascadeId }, search: { project } })` (and omits `search` when `projectId === ''`), returning `{ ok: true, confirmed: true, method: 'tanstack_router' }` when `location.pathname` updates to `/c/<cid>`.
      2. Returns `{ ok: true, confirmed: false, method: 'tanstack_router' }` when `router.navigate` fulfills without changing `location.pathname`.
      3. Returns `{ ok: false, confirmed: false, method: 'none', reason: 'spa_router_unavailable' }` when no router provider exists, and `{ ok: false, confirmed: false, method: 'none', reason: 'navigate_error' }` when `router.navigate` throws — asserting `location.assign` is never called, `history.pushState` is never called, and no `<a href>` `.click()` is dispatched.
    - Verify `PAGE_WORLD_OBSERVER_EXPRESSION` STILL contains zero nonces, zero `ACTION_BINDING_NAME`, and zero `CustomEvent` command listeners.

- [ ] **Step 2: Run targeted tests to verify they fail (RED)**
  - Run: `node --test test/sidebar-renderer-and-aux.test.mjs`
  - Expected: FAIL (`buildNavigateConversationExpression` not exported / `navigate_conversation` rejected).

- [ ] **Step 3: Implement Task 2 in `src/cdp-client.mjs` and wire `onDiagnostic` in `src/sidecar-main.mjs`**
  - Import `UNBOUND_WORKSPACE_KEY` and `isValidConversationId` from `./paths.mjs`.
  - Update `buildRendererPayload` to include `unboundProject: fullSnap?.unboundProject || null` and `conversationWorkspaceById: fullSnap?.conversationWorkspaceById || {}`.
  - Add `'navigate_conversation'` to `ALLOWED_CDP_ACTIONS`.
  - Update `createBindingActionRouter`:
    - Accept `onNavigate = null`.
    - When `msg.type === 'navigate_conversation'`: require `isValidConversationId(msg.conversationId)` and `expectedKey`, call `resolveConversation(msg.conversationId)`, verify `hit && hit.workspaceKey === expectedKey`, and call `onNavigate?.({ type: 'navigate_conversation', targetId: expectedTargetId, conversationId: String(msg.conversationId), projectId: String(hit.projectId || ''), workspaceKey: hit.workspaceKey })`; return `true` (never invoke `onValidAction`).
    - For `msg.conversationId` on task override/archive actions (`set_task_override`, `clear_task_override`, `set_task_steps`, `set_manual_status`, `set_manual_steps`, `clear_manual_override`, `set_task_archived`): validate `isValidConversationId(msg.conversationId)`, verify `hit && hit.workspaceKey === expectedKey && (Boolean(hit.workspacePath) || hit.workspaceKey === UNBOUND_WORKSPACE_KEY)`, and pass `workspaceKey: hit.workspaceKey`, `workspacePath: hit.workspacePath || ''` in `sanitized`.
  - Export `buildNavigateConversationExpression(conversationId, projectId = '')`: JSON-serialize `cid` & `pid`, walk committed React Context providers from `pageSource()` to locate TanStack Router (`typeof v?.navigate === 'function' && typeof v?.buildRouteTree === 'function'`), `await router.navigate({ to: '/c/$cascadeId', params: { cascadeId: cid }, ...(pid ? { search: { project: pid } } : {}) })`, compare `location.pathname` against `'/c/' + encodeURIComponent(cid)` / `'/c/' + cid` for `confirmed`, and catch/report errors without any full-document fallback.
  - In `createCdpController` (`attachTarget`): wire `onNavigate` to run `entry.client.send('Runtime.evaluate', { expression: buildNavigateConversationExpression(nav.conversationId, nav.projectId), returnByValue: true, awaitPromise: true })` and report `{ code: 'cdp_navigate_unconfirmed' | 'cdp_navigate_failed', ... }` via `onDiagnostic` (wired to `appendDiagnostic` in `src/sidecar-main.mjs`).

- [ ] **Step 4: Run tests to verify they pass (GREEN)**
  - Run: `node --test "test/*.test.mjs"`
  - Expected: All tests pass.

- [ ] **Step 5: Commit Task 2**
  - Commit `src/cdp-client.mjs`, `src/sidecar-main.mjs`, `test/sidebar-renderer-and-aux.test.mjs` with `feat(cdp): add trusted sidecar-mediated SPA conversation navigation`.

---

### Task 3: Isolated-World Pinned Unbound Box & Guarded Auto-Collapse

**Files:**
- Modify: `src/sidebar-renderer.js`
- Test: `test/sidebar-renderer-and-aux.test.mjs`

**Interfaces:**
- Consumes: `payload.unboundProject`, `payload.conversationWorkspaceById`, `payload.settings.showUnboundBox`, `payload.settings.autoCollapseCompletedProjects`; `sendAction({ type: 'navigate_conversation', conversationId, expectedWorkspaceKey: '__unbound__' })`.
- Produces:
  - Pinned `<section class="ptmod-sp-unbound-box" data-agy-ext-root="agy-powertools-mods-sidebar-progress" data-ptmod-sp-role="unbound-box">` mounted directly before `[data-testid="conversation-list-sidebar"]` (fallbacks: after `[data-agy-powertools-root="sidebar-running-group"]` / `[data-testid="sidebar-navigation-items"]`, else `firstChild` of sidebar `<nav>`).
  - Unbound rows with `data-ptmod-sp-unbound-row="true"`, `data-ptmod-sp-conv-id="<cid>"`, `data-ptmod-sp-task-status="<status>"`, `data-ptmod-sp-active="true"` + `aria-current="page"` when active, reconciled in place by `conversationId`.
  - Guarded auto-collapse with capture-phase `click`/`keydown` listeners, nested interactive ignore, `Enter`/`Space` + click 150ms single-gesture dedupe, deferred settlement timer (`setTimeout(..., 0)` cancelled in `dispose()`), active-route protection via `conversationWorkspaceById`, overlay guard, retry cap (`>= 2` or `< 2000ms` cooldown), and clean `dispose()`.

- [ ] **Step 1: Write failing tests for unbound top box and guarded auto-collapse**
  - Enhance `MockElement` / `MockDocument` in `test/sidebar-renderer-and-aux.test.mjs` as needed for capture-phase `doc.addEventListener(type, fn, capture)` / `removeEventListener`, `el.click()`, `doc.location`, and `nextSibling` / `nextElementSibling`.
  - Add unbound box tests:
    1. Mounts directly before `[data-testid="conversation-list-sidebar"]` and coexists untouched with `[data-agy-powertools-root="sidebar-running-group"]`; renders tasks sorted by `updatedAtMs` desc with color-layered attributes, Lucide SVG icons, active route highlight, and collapsible toggle (`aria-expanded`).
    2. Trusted row click dispatches `{ type: 'navigate_conversation', conversationId, expectedWorkspaceKey: '__unbound__' }` (untrusted click ignored); trailing trigger opens task popover whose `anchorEl` survives unrelated snapshots via `data-ptmod-sp-conv-id` + in-place row reconciliation and closes when archived/detached/reassigned.
    3. Cleanly removes box when `settings.showUnboundBox === false`, when `unboundProject.tasks` becomes empty, and on `dispose()`.
  - Add guarded auto-collapse tests:
    1. Automatically collapses expanded `completed` folder headers (both natural completed and project-level manual `completed` override) while leaving `in_progress`/`interrupted` folders untouched and respecting `autoCollapseCompletedProjects: false`.
    2. Manual user click (and keyboard `Enter`/`Space` followed by browser-generated `click` within 150ms as one gesture) expanding a completed folder sets `userExpandedCompleted` after deferred settlement so subsequent snapshots do NOT snap it shut; manual collapse clears the exemption; clicking nested `⋮` or `+` `<button>` inside the header NEVER records a toggle gesture or clears an existing exemption.
    3. **Same-node virtualizer recycling race (`F-005`)**: with a pending manual gesture on header `H` (`hid = A`, `workspaceKey = wsA`, `completed`), mutate `aria-expanded` on `H` BEFORE Page World updates `data-ptmod-sp-hid` to `B` and before the next snapshot arrives — assert deferred settlement after mutation delivery reads the refreshed `B` identity and leaves `wsA`'s exemption completely unchanged.
    4. Active-conversation protection: folder containing `doc.location.pathname === '/c/<cid>'` does NOT auto-collapse even when `<cid>` is plugin-archived (resolved via `conversationWorkspaceById`, absent from `tasksByConversationId`).
    5. Overlay guard (`activeFloat` or visible `[role="menu"]` / `[role="dialog"]`), retry cap (header that fails to toggle stops clicking after 2 attempts), reset when project leaves `'completed'`, and complete listener/timer cleanup on `dispose()`.

- [ ] **Step 2: Run targeted tests to verify they fail (RED)**
  - Run: `node --test test/sidebar-renderer-and-aux.test.mjs`
  - Expected: FAIL (no `.ptmod-sp-unbound-box` mounted / no auto-collapse click fired).

- [ ] **Step 3: Implement pinned unbound box & guarded auto-collapse in `src/sidebar-renderer.js`**
  - Keep zero imports (`const UNBOUND_WORKSPACE_KEY = '__unbound__';`).
  - Add clean CSS rules for `.ptmod-sp-unbound-box`, `.ptmod-sp-unbound-head`, `.ptmod-sp-unbound-list` (`max-height:210px;overflow-y:auto`), `.ptmod-sp-unbound-row` (mirroring color-layered `.agy-sidebar-row[data-ptmod-sp-task-status]` variables, left `2.5px` accent bar, hover, and `[data-ptmod-sp-active="true"]`).
  - Update `extractConvIdFromRow(row)` to check `row.getAttribute?.('data-ptmod-sp-conv-id')` first before `a[href^="/c/"]`.
  - Add `renderUnboundBox(snapshot, visualOpts)` with idempotent anchor placement (before `[data-testid="conversation-list-sidebar"]`, fallback after `[data-agy-powertools-root="sidebar-running-group"]` / `[data-testid="sidebar-navigation-items"]`, else sidebar `firstChild`), session collapse toggle, and in-place keyed row reconciliation by `conversationId`.
  - Add guarded auto-collapse state (`userExpandedCompleted`, `pendingManualGesture`, `prevProjectStatusByKey`, `collapseAttemptsByKey`, `isProgrammaticCollapse`, `settleTimer`), capture-phase `click`/`keydown` listeners with nested interactive check & 150ms keyboard+click single-gesture dedupe, immediate pending-gesture discard in `restoreProjectHeader` and on `hid`/`workspaceKey` rebind in `renderProjectHeader`, deferred settlement via `setTimeout(..., 0)` (re-reading `liveHid`, `latestHeaderContext`/`headersByHid`, `headlineStatus`, and `isProjectHeaderExpanded` before committing exemption or scheduling collapse), active-route protection via `conversationWorkspaceById`, overlay check, retry cap, and full cleanup in `dispose()`.

- [ ] **Step 4: Run tests to verify they pass (GREEN)**
  - Run: `node --test "test/*.test.mjs"`
  - Expected: All tests pass.

- [ ] **Step 5: Commit Task 3**
  - Commit `src/sidebar-renderer.js`, `test/sidebar-renderer-and-aux.test.mjs` with `feat(ui): render pinned unbound box and guarded auto-collapse for completed projects`.

---

### Task 4: Aux Pane Unbound Card + Archive Recovery, Settings Toggles & README Contract Update

**Files:**
- Modify: `src/aux-pane-server.mjs:1-10,153-284,410-423`
- Modify: `README.md:10-20,42-55`
- Test: `test/sidebar-renderer-and-aux.test.mjs`

**Interfaces:**
- Consumes: `UNBOUND_WORKSPACE_KEY` from `src/paths.mjs`; `snapshot.unboundProject` (with `tasks` and `allTasks`) and `snapshot.settings.{showUnboundBox, autoCollapseCompletedProjects}` from Task 1.
- Produces:
  - `/api/refresh-git` and `/api/action` (`refresh_git`) reject `UNBOUND_WORKSPACE_KEY` with HTTP `400` (`INVALID_WORKSPACE`).
  - Aux Pane settings bar renders 5 checkboxes including `showUnboundBox` (`无目录会话置顶框`) and `autoCollapseCompletedProjects` (`已完成目录自动折叠`).
  - Aux Pane renders `"无目录会话"` card above folder projects whenever `(snap.unboundProject?.allTasks?.length || 0) > 0`, with visible tasks from `tasks` and archived recovery from `allTasks.filter(t => t.archived)` and zero Git/ignore/unregister buttons.
  - `README.md` documents the pinned unbound box, auto-collapse setting, and explicit V2 Main-World one-shot authorized navigation contract (separate from strictly read-only `PAGE_WORLD_OBSERVER_EXPRESSION`).

- [ ] **Step 1: Write failing tests for Aux Pane unbound card, archive recovery, 5 settings checkboxes, and `/api/refresh-git` sentinel rejection**
  - In `test/sidebar-renderer-and-aux.test.mjs`:
    - Update the Aux Pane checkbox assertion (`checkboxes.length === 5`) and test toggling `showUnboundBox` and `autoCollapseCompletedProjects`.
    - Test `POST /api/refresh-git` with `{ workspacePath: '__unbound__' }` returns HTTP `400` (`{ ok: false, code: 'INVALID_WORKSPACE' }`) and NEVER invokes `onRefreshGit`.
    - Test rendered Aux Pane client (`aux-client.js`) with an `unboundProject` containing visible + archived tasks: renders `"无目录会话"` card BEFORE folder cards with NO Git/ignore buttons; archiving the final visible task keeps the `"无目录会话"` card mounted with `"已归档任务 (N)"` and clicking `"恢复显示"` dispatches `{ type: 'set_task_archived', workspacePath: '', conversationId, archived: false }`.

- [ ] **Step 2: Run targeted tests to verify they fail (RED)**
  - Run: `node --test test/sidebar-renderer-and-aux.test.mjs`
  - Expected: FAIL (`checkboxes.length` mismatch / `/api/refresh-git` returns 200 / no unbound card rendered).

- [ ] **Step 3: Implement Task 4 in `src/aux-pane-server.mjs` and `README.md`**
  - `src/aux-pane-server.mjs`:
    - Import `UNBOUND_WORKSPACE_KEY` from `./paths.mjs`.
    - Reject `String(body?.workspacePath || body?.workspaceKey || '').trim() === UNBOUND_WORKSPACE_KEY` with `400` (`{ ok: false, code: 'INVALID_WORKSPACE', message: 'Cannot refresh git for unbound conversations' }`) on `/api/refresh-git` and on `/api/action` when `body?.type === 'refresh_git'`.
    - Add `renderUnboundCard(unbound)` in `renderAuxClientScript()` (using `unbound.tasks` for visible rows and `(unbound.allTasks || []).filter(t => t.archived)` for archived recovery, with `workspaceKey: '__unbound__'` and `workspacePath: ''` in task actions, and zero Git/ignore/project-override buttons).
    - Render `renderUnboundCard(snap.unboundProject)` above folder cards whenever `(snap.unboundProject?.allTasks?.length || 0) > 0`; treat empty list as `(snap.projects || []).length === 0 && !(snap.unboundProject?.allTasks?.length > 0)`.
    - Add checkboxes for `无目录会话置顶框` (`showUnboundBox`) and `已完成目录自动折叠` (`autoCollapseCompletedProjects`).
  - `README.md`:
    - Document the `"无目录会话"` top box, completed-directory auto-collapse (with manual-expand precedence), and the 2 new Aux Pane toggles.
    - Update `L45` (`双世界隔离`) to state explicitly that `PAGE_WORLD_OBSERVER_EXPRESSION` stays strictly read-only (zero nonces, zero write bindings, zero persistent listeners), while clicking a row in the Isolated-World `"无目录会话"` box triggers a separate, one-shot, Sidecar-authorized CDP `Runtime.evaluate` on the issuing Hub target after `targetId + executionContextId + bridgeNonce + conversationLookup` verification to invoke Antigravity's in-app SPA router with zero document reload.
    - Add the post-install host acceptance checks (mounted/offscreen/disk-only unbound clicks with zero reload + completed directory auto-collapse).

- [ ] **Step 4: Run full test suite to verify everything passes (GREEN)**
  - Run: `node --test "test/*.test.mjs"`
  - Expected: 100% pass across all 7 test files with zero failures/warnings.

- [ ] **Step 5: Commit Task 4**
  - Commit `src/aux-pane-server.mjs`, `README.md`, `test/sidebar-renderer-and-aux.test.mjs` with `feat(aux): add unbound card with archive recovery, settings toggles, and updated V2 security docs`.

---

### Final Verification & Delivery (After All Tasks)

- [ ] Run full test suite `node --test "test/*.test.mjs"` and capture fresh output.
- [ ] Run independent CrossVerify `code_delivery` audit (`diff_base: "a466e97"`, `plan_path: "docs/superpowers/plans/2026-12-11-unbound-box-and-auto-collapse.md"` + spec reference) and resolve any blocking findings via TDD.
- [ ] Push `feat/sidebar-progress-plugin` to `origin` and install locally via `powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1`.
- [ ] Remind the user to restart Antigravity Desktop once and report host acceptance checklist.
