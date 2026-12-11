# Unbound Conversations Top Box & Auto-Collapse Completed Projects Design

- **Date**: 2026-12-11
- **Scope**: Feature extension on `agy-powertools-mods-sidebar-progress` (V2 Sidecar-only plugin)
- **Base Specs**:
  - [2026-12-10-sidebar-progress-plugin-design.md](./2026-12-10-sidebar-progress-plugin-design.md)
  - [2026-12-10-sidebar-clean-theme-and-icons-design.md](./2026-12-10-sidebar-clean-theme-and-icons-design.md)

## 1. Intent & Why

Two workflow friction points remain in the Antigravity Desktop sidebar:
1. **Directoryless conversations are buried below folder projects**: Conversations without a bound local workspace directory (e.g. Playground / temporary chats / projects without a `folderUri`) currently sit at the bottom of the native sidebar list and are skipped by the plugin (`sidecar-main.mjs` drops conversations without a `workspaceKey`). The user has to scroll past all folder-backed projects to locate or monitor them.
2. **Completed project directories stay expanded and consume vertical space**: Projects whose effective status is `completed` keep their directory rows expanded, pushing active work further down the sidebar.

The user wants:
1. **A dedicated top box for all unarchived directoryless conversations**, placed directly **above** the folder-backed project list, using the plugin's clean color-layered status styling, Lucide icons, step counts, and click-to-open SPA navigation.
2. **Completed project directories automatically kept collapsed**, while respecting manual user expansion and active-conversation viewing so the plugin never fights the user.

## 2. Goals, Non-Goals & Anti-Goals

- **Goals**:
  - Aggregate all conversations with no resolved local workspace directory into a virtual bucket (`UNBOUND_WORKSPACE_KEY = '__unbound__'`), kept strictly isolated from folder discovery, native header resolution, filesystem probes, and Git inspection.
  - Render a collapsible, bounded-height scrollable **“无目录会话”** box in the Isolated World directly above `[data-testid="conversation-list-sidebar"]`, coexisting cleanly with `agy-powertools` (including its optional `sidebar-running-group`).
  - Support instant zero-reload SPA navigation when clicking a row in the top box via a new trusted Sidecar-mediated CDP action (`navigate_conversation`) that executes a one-shot, authorized Main-World route evaluation on the issuing Hub target without installing any persistent command listener.
  - Support full task quick-action popovers (`✓ 完成`, `⏳ 待条件`, `✕ 异常`, `恢复自动`, `归档`) on directoryless conversations via `overrides-store.mjs`, with stable plugin-owned anchor validation.
  - Automatically collapse visible expanded (`aria-expanded="true"` / `data-state="open"`) project headers when effective `headlineStatus === 'completed'`, respecting confirmed manual toggles, active-conversation membership (including plugin-archived conversations), overlays, and retry caps.
  - Surface `"无目录会话"` in the Aux Pane whenever it has visible OR archived tasks (preserving archive recovery even when the last unbound conversation is archived) and add two default-on boolean settings (`showUnboundBox: true`, `autoCollapseCompletedProjects: true`).
- **Non-Goals**:
  - Never mutate Antigravity's TanStack Virtualizer arrays, React hook state, or DOM row ordering inside `[data-testid="conversation-list-sidebar"]`.
  - Never add a persistent command listener, `CustomEvent` bridge, nonce, or write binding into `PAGE_WORLD_OBSERVER_EXPRESSION`.
  - Never allow `UNBOUND_WORKSPACE_KEY` into `convToWorkspace`, `discoveredWorkspaces`, `resolveHeaderIdentities`, `normalizeWorkspaceKey`, `isSafeLocalWorkspacePath`, workspace-scoped actions, or `gitInspector.inspect()`.
  - Never trigger full-document reloads (`location.assign()` or unguarded native anchor default navigation) that detach CDP or lose composer drafts.
- **Anti-Goals**:
  - Snapping a completed project shut immediately after the user manually expands it, or clearing that exemption when the user clicks a nested menu button inside the header.
  - Double-counting a folder-backed conversation inside both its real workspace and `__unbound__`, or dropping a disk-only row that has a real annotation binding.
  - Infinite programmatic click loops if a host header fails to toggle.
  - Orphaning plugin-archived directoryless conversations with no reachable restore UI.

## 3. Approaches Considered

1. **Approach A — Isolated-World Pinned Box + Sidecar-Mediated One-Shot CDP SPA Navigation + Guarded Native Header Click Collapse (Picked; recommended by both host and independent CrossVerify audit `aud_baf1c587a1cdd209`)**:
   - Sidecar aggregates directoryless conversations into `__unbound__` (`SharedSnapshot.unboundProject`), Isolated World renders a dedicated collapsible/scrollable box above `[data-testid="conversation-list-sidebar"]`, trusted clicks dispatch `navigate_conversation` through `ACTION_BINDING_NAME` so Sidecar runs a parameterized one-shot CDP `Runtime.evaluate` calling Antigravity's TanStack Router `navigate()`, and completed project headers collapse via a guarded programmatic click on `[data-testid="project-header"]`.
   - *Tradeoffs*: Adds one narrowly scoped authorized one-shot navigation evaluation (documented as an explicit V2 Main-World contract extension separate from the strictly read-only persistent observer) and collapses offscreen completed projects lazily on mount, in exchange for zero persistent Main-World command listeners, zero full-page reloads, and zero virtualizer corruption.
2. **Approach B — Page-World `CustomEvent` Command Bridge + Direct React/Virtualizer State Mutation (Rejected — Infeasible)**:
   - Installs a persistent command listener in Page World to call router/collapse hooks and filter virtualizer rows.
   - *Why rejected*: Violates the V2 read-only observer boundary (spoofable by untrusted page content) and couples to undocumented private React virtualizer hooks.
3. **Approach C — Pure Isolated-World Anchor/History Navigation + CSS Hiding (Rejected — Risky)**:
   - Uses `<a href="/c/...">` or `pushState` directly and hides completed child rows via CSS.
   - *Why rejected*: Plain anchor navigation reloads the Electron page (detaching CDP and losing state); CSS-hiding rows inside TanStack Virtualizer creates blank scroll gaps because absolute `translateY` offsets are not recalculated.

## 4. Architecture & Data Contracts

### 4.1 Sentinel Isolation, Merging & Conversation Lookup (`src/paths.mjs`, `src/workspace-inventory.mjs`, `src/sidecar-main.mjs`)
- Export `UNBOUND_WORKSPACE_KEY = '__unbound__'` from `src/paths.mjs`.
- **Hard Sentinel Rejection Before Filesystem/Path Resolution**:
  - In `src/paths.mjs`, both `isSafeLocalWorkspacePath(inputPath)` and `normalizeWorkspaceKey(inputPath)` MUST immediately return `false` / `''` when `String(inputPath || '').trim() === UNBOUND_WORKSPACE_KEY` (before `path.resolve()` can turn it into `<cwd>/__unbound__`).
  - In `src/overrides-store.mjs`, workspace-scoped actions (`set_project_override`, `clear_project_override`, `set_ignored`, `register_workspace`, `unregister_workspace`) explicitly reject `wsRaw === UNBOUND_WORKSPACE_KEY` before normalization (`INVALID_WORKSPACE`).
  - In `src/sidecar-main.mjs` (`refreshGit(targetWorkspacePath)` and `handleAction`) and `src/aux-pane-server.mjs` (`/api/refresh-git` and `/api/action` for `refresh_git`), explicitly reject `targetWorkspacePath === UNBOUND_WORKSPACE_KEY` before invoking `gitInspector.inspect()` (returning `{ ok: false, code: 'INVALID_WORKSPACE' }`), and skip `UNBOUND_WORKSPACE_KEY` / empty paths in batch `refreshGit()`.
- **Header-Facing Map Isolation & Zero Double-Counting**:
  1. `convToWorkspace` (returned to `cdp-client.mjs` via `getConversationMap` and used for native header Tier-2 fallback) MUST hold **real local workspace keys ONLY** — NEVER write `UNBOUND_WORKSPACE_KEY` into `convToWorkspace`. Thus a directoryless native header with one child can never resolve to `__unbound__` or feed back into folder discovery/Git.
  2. First pass in `mergeTelemetryAndDiskState()` collects all real local workspace bindings across all Hub targets (`resolvedHeaders`, `headers[].childConversationIds`, `projects`, `conversations[].workspaceUri`) and `hostScanned.conversationToWorkspace` (filtering out `UNBOUND_WORKSPACE_KEY` defensively).
  3. Second pass (CDP `tele.conversations`): for each non-excluded, non-`autocommit` conversation, resolve `realWsKey` from `conv.workspaceUri` or `convToWorkspace[cid]`. If `realWsKey` is found (and `!== UNBOUND_WORKSPACE_KEY`), record `convToWorkspace[cid] = realWsKey` and merge under `realWsKey`. Otherwise merge under `workspaceKey: UNBOUND_WORKSPACE_KEY` (WITHOUT writing into `convToWorkspace`) while preserving `conv.projectId || ''`. If a later Hub target provides a real folder binding for the same `cid`, `mergeConversationRecords` upgrades `workspaceKey` from `UNBOUND_WORKSPACE_KEY` to the real folder key.
  4. Disk fallback (`src/workspace-inventory.mjs`): keep the existing local-drive (`isLocalDiskWorkspacePath`) and directory-existence (`isExistingDirectory`) guards inside `registerDir()`. For any readable `conversations/<cid>.db` entry where `entry.ok === true` and `(entry.hasSteps || entry.lastGenError || entry.updatedAtMs > 0)`, if `registerDir(entry.workspacePath, 'host_db')` produces NO valid local workspace key (`!key` — whether `entry.workspacePath` is empty OR points to a deleted/non-existent/non-local path), still emit `{ id: cid, title: cid, workspaceKey: UNBOUND_WORKSPACE_KEY, workspacePath: '', status: 1, hasHistory: Boolean(entry.hasSteps), lastGenError: entry.lastGenError || '', lastModifiedMs: entry.updatedAtMs || 0 }` in `scannedConversations`.
  5. Disk supplement in `mergeTelemetryAndDiskState()`: for each `conv` in `hostScanned.scannedConversations` not already in `mergedConvsById` (and not excluded / `autocommit`):
     - Compute `realWsKey = (conv.workspaceKey && conv.workspaceKey !== UNBOUND_WORKSPACE_KEY ? conv.workspaceKey : '') || convToWorkspace[cid] || ''`.
     - If `realWsKey` is non-empty, merge the disk row under `realWsKey` (even if no transcript steps file exists in `brain/`!).
     - Else if `conv.workspaceKey === UNBOUND_WORKSPACE_KEY`, merge under `UNBOUND_WORKSPACE_KEY` (with `workspacePath: ''`).
  6. Never add `UNBOUND_WORKSPACE_KEY` to `cdpDiscovered` or `discoveredWorkspaces`.
- **Unified Current Conversation Lookup (`conversationLookupById`)**:
  - `mergeTelemetryAndDiskState()` returns `conversationLookupById` (`Map<cid, { workspaceKey, workspacePath, projectId }>`) built directly from the **final `mergedConvsById`** (covering live CDP, multi-Hub merged, real disk DB, annotation-only, AND disk-only unbound records!).
  - `sidecar-main.mjs`'s `resolveWorkspaceForConversation(cid)` resolves from `buildAggregatedState(overrides).conversationLookupById.get(cid)` (falling back to real `hostScanned.conversationToWorkspace[cid]` only if absent), ensuring every conversation rendered in the pinned box (including disk-only unbound rows) resolves identically for both `navigate_conversation` and task override/archive actions.

### 4.2 Snapshot & View-Model Contract (`src/view-model.mjs`, `src/cdp-client.mjs`)
- In `buildSharedSnapshot()`:
  - Keep `projects` strictly for folder-backed workspaces (explicitly skip `UNBOUND_WORKSPACE_KEY` from `allKeys`).
  - Separately classify & aggregate `nativeConversationsByWorkspace.get(UNBOUND_WORKSPACE_KEY) || []` into `unboundProject`:
    - Classify every conversation with `classifyTask(...)` and aggregate via `aggregateProject(...)`.
    - Sort unarchived visible `tasks` by `updatedAtMs` descending (tie-broken by `conversationId` ascending); keep `allTasks` (visible + archived, sorted with visible first then archived by recency) for Aux Pane recovery.
    - Return `unboundProject` with `workspaceKey: UNBOUND_WORKSPACE_KEY`, `workspacePath: ''`, `displayName: '无目录会话'`, `isUnbound: true`, `totalVisibleTasks`, `completedTaskCount`, `remainingTaskCount`, `unknownTaskCount`, `headlineStatus`, `progressBadge`, `compactProgress`, `git: null`, `compactGit: { visible: false, tone: 'muted', iconKind: 'none', text: '' }`, `tasks` (visible unarchived), `allTasks` (visible + archived), and `updatedAtMs`.
  - Keep `tasksByConversationId` strictly filtered to visible (non-archived, non-ignored) tasks (`INV-5` unchanged), including visible unbound tasks with `{ workspaceKey: UNBOUND_WORKSPACE_KEY, workspacePath: '', projectId: conv.projectId || '', projectDisplayName: '无目录会话' }`.
  - Emit a separate lightweight `conversationWorkspaceById` (`Record<cid, workspaceKey>`) containing **all** classified conversations (both visible AND plugin-archived/native-archived) across folder projects and `UNBOUND_WORKSPACE_KEY` so active-route protection works even while viewing a plugin-archived conversation.
  - In `buildRendererPayload(headerMap, mappingRevision, fullSnap)`: include `unboundProject` (with visible `tasks` + summary metadata), `conversationWorkspaceById`, `headersByHid`, `tasksByConversationId`, `settings`, and `mappingRevision`.

### 4.3 Settings, Overrides & Aux Pane (`src/overrides-store.mjs`, `src/aux-pane-server.mjs`)
- Extend `DEFAULT_SETTINGS`:
  - `showUnboundBox: true`
  - `autoCollapseCompletedProjects: true`
- Hydrate both booleans in `hydrateOverrides()` and persist updates in `applyOverrideAction()` (`update_settings`).
- In `applyOverrideAction()`:
  - For `set_task_override` / `set_task_steps`: if `action.workspaceKey === UNBOUND_WORKSPACE_KEY` and `!action.workspacePath`, store `workspaceKey: UNBOUND_WORKSPACE_KEY` cleanly without passing it to `normalizeWorkspaceKey()`.
  - `set_task_archived` and `clear_task_override` already key solely on `isValidConversationId(cid)` and work identically for unbound conversations.
- In `src/aux-pane-server.mjs`:
  - Add checkboxes for `无目录会话置顶框` (`showUnboundBox`) and `已完成目录自动折叠` (`autoCollapseCompletedProjects`).
  - Render the `"无目录会话"` Aux card above folder projects whenever `(snapshot.unboundProject?.allTasks?.length || 0) > 0` (so archiving the last visible unbound task STILL keeps the card and its archived recovery section visible!).
  - Render visible tasks from `unboundProject.tasks` and archived tasks from `unboundProject.allTasks.filter(t => t.archived)` using the existing `"恢复显示"` (`set_task_archived: false`) action, with zero Git/ignore/unregister controls on the unbound card.

### 4.4 V2 Main-World Security Contract Update & Trusted SPA Navigation (`src/cdp-client.mjs`, `README.md`)
- **Explicit V2 Main-World Contract Clarification** (specified here; updating `README.md` (`L45`) is a required implementation deliverable in Section 6, deferred until after design approval so no repo code/docs outside this spec are modified pre-approval):
  - The persistent Page-World script (`PAGE_WORLD_OBSERVER_EXPRESSION`) remains **100% strictly read-only telemetry**: zero nonces, zero action bindings, zero `CustomEvent`/DOM command listeners, zero host state writes.
  - Conversation navigation from the Isolated-World top box executes as a **separate, one-shot, Sidecar-authorized CDP `Runtime.evaluate`** strictly on the issuing Hub target (`entry.client`), only after `createBindingActionRouter` verifies:
    1. `targetId === expectedTargetId`
    2. `executionContextId === expectedContextId` (Isolated World)
    3. constant-time `nonce` match (`crypto.timingSafeEqual`)
    4. `isValidConversationId(msg.conversationId)`
    5. `resolveConversation(msg.conversationId)` matches an existing conversation in Sidecar's current `conversationLookupById` with `hit.workspaceKey === expectedWorkspaceKey`.
- **Action Router (`createBindingActionRouter`)**:
  - Add `'navigate_conversation'` to `ALLOWED_CDP_ACTIONS`.
  - For `navigate_conversation`: validate `isValidConversationId(cid)` and `resolveConversation(cid)` matching `expectedWorkspaceKey` (allowing both real workspaces and `UNBOUND_WORKSPACE_KEY`), and dispatch `{ type: 'navigate_conversation', targetId, conversationId: cid, projectId: hit.projectId || '', workspaceKey: hit.workspaceKey }` to the controller's target-scoped navigation handler (never forwarding to `overrides-store`).
  - For task override/archive actions (`set_task_override`, `clear_task_override`, `set_task_steps`, `set_task_archived`) with `msg.conversationId`: accept `hit.workspaceKey === expectedWorkspaceKey` when `hit.workspacePath` is non-empty OR `hit.workspaceKey === UNBOUND_WORKSPACE_KEY` (forwarding `workspaceKey: hit.workspaceKey`, `workspacePath: hit.workspacePath || ''`).
  - Header/project actions (`msg.hid` or workspace-scoped actions) remain unchanged and require a real non-empty `workspacePath` + current `mappingRevision`.
- **Zero-Reload SPA-Only Navigation (`buildNavigateConversationExpression(conversationId, projectId)`)**:
  - Parameters are strictly JSON-serialized (`JSON.stringify(cid)`, `JSON.stringify(pid)`).
  - Returns a structured result `{ ok: boolean, confirmed: boolean, method: string, reason?: string }` evaluated with `returnByValue: true, awaitPromise: true`:
    1. Walk committed React Context providers from `pageSource()` (reusing committed-Fiber resolution) to locate Antigravity's TanStack Router (`typeof v?.navigate === 'function' && typeof v?.buildRouteTree === 'function'`).
    2. Call `await router.navigate({ to: '/c/$cascadeId', params: { cascadeId: cid }, ...(pid ? { search: { project: pid } } : {}) })`.
    3. Distinguish a fulfilled router promise from a confirmed route transition by inspecting `location.pathname` after `await` (`const expectedPath = '/c/' + encodeURIComponent(cid); const confirmed = location.pathname === expectedPath || location.pathname === ('/c/' + cid);`): return `{ ok: true, confirmed, method: 'tanstack_router' }` (logging a non-fatal diagnostic if `!confirmed`).
    4. **No full-document fallback**: NEVER call `location.assign()`, NEVER dispatch an unguarded native `<a href>.click()` (which can fall through to full-document load), and NEVER mutate `history.pushState` without a verified router transition. If no supported TanStack Router provider is available or `navigate()` throws, return `{ ok: false, confirmed: false, method: 'none', reason: 'spa_router_unavailable' | 'navigate_error' }` and log a recoverable diagnostic entry in Sidecar while leaving the document, composer draft, and CDP attachment 100% intact.

### 4.5 Isolated-World Top Pinned Box (`src/sidebar-renderer.js`)
- **Mount anchor** (reconciled idempotently inside `renderDOM()`):
  1. Locate Sidebar `<nav>` (`SIDEBAR_ROOT_SELECTOR`).
  2. Prefer inserting `<section class="ptmod-sp-unbound-box" data-agy-ext-root="agy-powertools-mods-sidebar-progress" data-ptmod-sp-role="unbound-box">` immediately before `[data-testid="conversation-list-sidebar"]` inside its `parentElement`.
  3. Fallback if `[data-testid="conversation-list-sidebar"]` is absent: insert immediately after `[data-agy-powertools-root="sidebar-running-group"]` or `[data-testid="sidebar-navigation-items"]`, else as `firstChild` of Sidebar `<nav>`.
  4. Re-anchor only if detached or displaced; never remove or reorder Antigravity's native virtualizer children or `[data-agy-powertools-root]` elements.
- **Presentation & Anchor Identity**:
  - Removed cleanly when `settings.showUnboundBox === false`, `!unboundProject || unboundProject.tasks.length === 0`, or on `dispose()`.
  - **Header**: Collapsible `<button type="button">` (`aria-expanded="true"|"false"`, default expanded per session) with chevron + monochrome inbox Lucide SVG + `"无目录会话"` + right-side compact progress counter (`completed/total` or `✓`).
  - **Scrollable list body**: `max-height: 210px; overflow-y: auto;` (~5–6 rows), rendering each unarchived task in `unboundProject.tasks` (sorted by `updatedAtMs` desc):
    - Each row has `data-ptmod-sp-unbound-row="true"`, `data-ptmod-sp-conv-id="<cid>"`, and `data-ptmod-sp-task-status="<effectiveStatus>"` mirroring `.agy-sidebar-row` color-layered styling (`--ptmod-sp-row-bg` + `2.5px` left accent bar + leading 14x14 Lucide status SVG + truncated title + trailing tabular step count `3/7` or hover `⋯`).
    - Active route highlight (`data-ptmod-sp-active="true"`, `aria-current="page"`) when `doc.location?.pathname` matches `/c/<cid>`.
    - Trusted click on row body dispatches `{ type: 'navigate_conversation', conversationId: cid, expectedWorkspaceKey: UNBOUND_WORKSPACE_KEY }`.
    - Hovering the trailing step/action trigger shows the read-only task tooltip (`buildTaskFloatContent(task, false)`) and clicking opens the interactive action popover (`buildTaskFloatContent(task, true)`) with `anchorEl: unboundRowEl` (matching native conversation rows so casual hover never leaves sticky popovers open).
  - **Compatible Popover Anchor Validation**:
    - Update `extractConvIdFromRow(rowEl)` to check `rowEl.getAttribute?.('data-ptmod-sp-conv-id')` first (for plugin-owned unbound rows) before falling back to `a[href^="/c/"]` (for native rows).
    - Reconcile unbound rows in place keyed by `conversationId` (updating status/icon/step/active state without needlessly destroying unchanged row nodes, so an open popover stays mounted across unrelated snapshots and closes immediately via `validateActiveFloat()` when its row detaches, is archived/disappears from `tasksByConversationId`, or changes `workspaceKey`).

### 4.6 Guarded Auto-Collapse of Completed Project Directories (`src/sidebar-renderer.js`)
- Controlled by `settings.autoCollapseCompletedProjects !== false`.
- **Completion Qualification Rule**:
  - Follows the project's **effective `headlineStatus === 'completed'`** (and `!proj.ignored`).
  - This intentionally includes an active project-level manual `'completed'` override (including an empty overridden project or one whose older unfinished tasks were explicitly marked done at the project level). When a new live task starts and suspends the project override, `headlineStatus` leaves `'completed'`, which automatically clears any prior collapse/exemption state.
- **Confirmed Manual Toggle Precedence** (prevents nested menu/button false triggers AND same-node virtualizer recycling misattribution):
  - Maintain `userExpandedCompleted = new Set()`, `pendingManualGesture = new Map()` (`headerEl -> { hid, workspaceKey, prevExpanded, atMs, fromKey }`), `prevProjectStatusByKey = new Map()`, `collapseAttemptsByKey = new Map()`, and `isProgrammaticCollapse = false`.
  - Capture-phase delegated `'click'` and `'keydown'` (`Enter`/`Space`) listeners on `doc` (removed in `dispose()`):
    - Ignore if `isProgrammaticCollapse` or `!isTrustedUserEvent(ev)` or target is inside `[data-agy-ext-root]`.
    - Find closest `[data-testid="project-header"]`; ignore if target is inside a **nested interactive descendant** (`target.closest('button, a, [role="button"], [role="menuitem"], input')` exists and is NOT `headerEl` itself — so clicking native `⋮` or `+` buttons inside the header never records a toggle gesture!).
    - Look up `ctx = latestHeaderContext.get(headerEl)` and `liveHid = headerEl.getAttribute('data-ptmod-sp-hid') || ''`; if `ctx?.proj?.headlineStatus === 'completed'` and `liveHid && liveHid === ctx.hid`:
      - If a `keydown` gesture for the same `headerEl`, `hid`, and `workspaceKey` was just recorded within `150ms` and this event is its browser-generated `click`, treat them as **one gesture** (do not overwrite `prevExpanded`).
      - Otherwise record `pendingManualGesture.set(headerEl, { hid: liveHid, workspaceKey: ctx.proj.workspaceKey, prevExpanded: isProjectHeaderExpanded(headerEl, ctx.surfaceEl), atMs: Date.now(), fromKey: ev.type === 'keydown' })`.
  - **Confirming the gesture on real state flip (with rebind/recycle & cross-world ordering guard)**:
    - Whenever `restoreProjectHeader(headerEl)` runs OR `renderProjectHeader()` detects that `headerEl`'s `hid`/`workspaceKey` changed from an existing `pendingManualGesture`, immediately discard `pendingManualGesture.delete(headerEl)`.
    - **Deferred confirmation after mutation delivery**: Never commit a pending gesture synchronously inside `MutationObserver` / `renderDOM()`, because Isolated World's observer can run before Page World's observer refreshes `data-ptmod-sp-hid` on a recycled same-node header (`A -> B`). Instead, schedule a single deferred settlement pass (after current mutation-observer delivery, e.g., `setTimeout(..., 0)` / post-delivery task, cancelled in `dispose()`) BEFORE committing exemptions or scheduling auto-collapse:
      - Drop expired entries (`Date.now() - atMs > 1000`), detached headers, or headers that no longer match `[data-testid="project-header"]`.
      - Re-read `liveHid`, `ctx = latestHeaderContext.get(headerEl)` / current `headersByHid[liveHid]`, and verify `liveHid === gesture.hid`, `ctx?.proj?.workspaceKey === gesture.workspaceKey`, AND `ctx?.proj?.headlineStatus === 'completed'`; if any check fails, discard the pending gesture without mutating `userExpandedCompleted`.
      - Re-read `nowExpanded = isProjectHeaderExpanded(headerEl, getProjectSurfaceEl(headerEl))`.
      - ONLY when `nowExpanded !== gesture.prevExpanded`: commit the exemption (`nowExpanded ? userExpandedCompleted.add(gesture.workspaceKey) : userExpandedCompleted.delete(gesture.workspaceKey)`), reset `collapseAttemptsByKey.delete(gesture.workspaceKey)`, and clear the pending entry!
- **Active-Conversation Protection (including archived conversations)**:
  - Extract `activeCid` from `doc.location?.pathname` (`/c/<cid>`).
  - Resolve `activeWorkspaceKey = snapshot.conversationWorkspaceById?.[activeCid] || snapshot.tasksByConversationId?.[activeCid]?.workspaceKey || ''`.
  - Never auto-collapse a folder whose `workspaceKey === activeWorkspaceKey`.
- **Guarded Collapse Execution**:
  - When a project's `headlineStatus` transitions away from `'completed'`, delete its `workspaceKey` from `userExpandedCompleted` and `collapseAttemptsByKey`.
  - After `renderDOM()` finishes (`isRendering = false`) and any deferred gesture settlement has run, schedule eligible collapses ONLY when `autoCollapseCompletedProjects` is enabled and no blocking overlay is open (`!activeFloat` and no visible `[role="menu"], [role="dialog"]`):
    - Skip headers that are already collapsed, in `userExpandedCompleted`, have a fresh `pendingManualGesture`, match `activeWorkspaceKey`, or hit the retry cap (`count >= 2` or `(Date.now() - lastAtMs) < 2000`).
    - Increment `collapseAttemptsByKey`, set `isProgrammaticCollapse = true`, call `headerEl.click()`, and restore `isProgrammaticCollapse = false` in `finally`.

## 5. Verification & Acceptance Criteria

- **Automated Unit & Cross-World Tests** (`node --test "test/*.test.mjs"`):
  1. Sentinel isolation: `normalizeWorkspaceKey('__unbound__') === ''`, `isSafeLocalWorkspacePath('__unbound__') === false`, workspace actions & Aux `/api/refresh-git` / `refresh_git` reject `'__unbound__'` before probing, `convToWorkspace` never stores `'__unbound__'`, and a directoryless native header with one unbound child remains unresolved/neutral.
  2. Aggregation & lookup parity: multi-Hub merge upgrades `__unbound__` to real workspace when any source binds a folder; disk-only readable DBs with empty path OR with a stored path that fails local folder registration (e.g. deleted directory) appear in `unboundProject` AND resolve via `conversationLookupById` for navigation and task actions; disk rows with an independently resolved real annotation binding attach to their real folder even without a transcript file.
  3. SPA navigation contract: `createBindingActionRouter` validates `navigate_conversation` (nonce, target, context, valid ID, current lookup) and rejects forged/unknown IDs; `buildNavigateConversationExpression` invokes TanStack Router `navigate()` with serialized params, reports `confirmed: true|false` based on resulting `location.pathname`, and returns `{ ok: false, confirmed: false, reason: 'spa_router_unavailable' }` cleanly when absent (never calling `location.assign()` or clicking `<a href>`).
  4. Top box UI & popovers: mounts above `[data-testid="conversation-list-sidebar"]`, coexists with `[data-agy-powertools-root="sidebar-running-group"]`, sorts visible unbound tasks by `updatedAtMs` desc, preserves open task popover across unrelated snapshots via `data-ptmod-sp-conv-id` and closes on detach/archive/workspace change, and restores cleanly on `showUnboundBox: false` or `dispose()`.
  5. Aux Pane recovery: archiving the final unbound conversation keeps the `"无目录会话"` Aux card mounted with its archived `"恢复显示"` button working end-to-end.
  6. Auto-collapse guards: collapses expanded `completed` folders (including project-level completion overrides); skips nested menu/action button clicks without losing manual-expand exemption; defers gesture confirmation past mutation-observer delivery and commits exemption only when expanded state actually flips on the same `hid`/`workspaceKey` (including a same-node recycling fixture where `aria-expanded` changes before `data-ptmod-sp-hid` refreshes, asserting `A`'s exemption stays unchanged, plus treating `Enter`/`Space` + synthetic click as one gesture); protects folders containing the active conversation even when plugin-archived; skips while overlays/menus are open; enforces retry cap; resets when status leaves `'completed'`.
- **Host Acceptance Check (Post-Install in Antigravity Desktop)**:
  - Confirm and record the exact host TanStack Router provider shape and route transition in Antigravity Desktop for (a) a mounted unbound conversation row, (b) a scrolled-offscreen unbound conversation row, and (c) a disk-only unbound row without a `projectId` — verifying the target conversation renders, `confirmed === true`, document/CDP attachment remains intact, and unsaved composer input is preserved.
  - Verify completed folders collapse cleanly on startup/transition and stay open when manually expanded.

## 6. Files to Touch

- `src/paths.mjs`, `src/workspace-inventory.mjs`, `src/overrides-store.mjs`, `src/sidecar-main.mjs`, `src/view-model.mjs`, `src/cdp-client.mjs`, `src/sidebar-renderer.js`, `src/aux-pane-server.mjs`, `README.md`
- `test/overrides-store.test.mjs`, `test/status-classifier.test.mjs`, `test/sidebar-renderer-and-aux.test.mjs`
