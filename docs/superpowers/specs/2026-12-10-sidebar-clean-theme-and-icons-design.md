# Sidebar Clean Color-Layered Theme & Native Icon Replacement Design

- **Date**: 2026-12-10
- **Scope**: Small UI/UX refinement on `agy-powertools-mods-sidebar-progress` (V2 Sidecar-only plugin)
- **Base Spec**: [2026-12-10-sidebar-progress-plugin-design.md](./2026-12-10-sidebar-progress-plugin-design.md)

## 1. Intent & Why

After live testing in Antigravity Desktop, the V2 progress and GitHub sync data works accurately, but appending two bordered text capsules (`✕ 完2 差1 · 3/7` + `GH ↑2`) to every project header and another text capsule to every child row crowds the ~240px sidebar, squeezes titles, breaks vertical alignment, and duplicates Antigravity's native folder/chat/spinner icons.

The user wants:
1. **Clean visual hierarchy**: tint project directory rows with one unified calm color, and tint child task rows with distinct colors according to each task's status.
2. **Direct native icon replacement**: replace Antigravity's native project folder icon and child conversation/spinner icons with crisp, unified custom SVG icons instead of stacking extra badges.

## 2. Goals, Non-Goals & Constraints

- **Goals**:
  - Eliminate bordered pill clutter on both project headers and child conversation rows.
  - Render a unified calm surface tint on tracked project directory rows (`[data-testid="project-header-container"]` / `[data-testid="project-header"]`) and status-driven soft background tint + `2.5px` left accent bar on child rows (`.agy-sidebar-row`).
  - Non-destructively replace native sidebar icons (project folder SVG, child row leading SVG, native 2x2 dot spinners) with safe DOM-constructed (`document.createElementNS`) custom vector SVG icons.
  - Keep right-side metadata ultra-minimal and borderless (`2/3` / `✓` + tiny GitHub status SVG/delta on project headers; tabular `3/7` only when steps exist on child rows), preserving full details and quick actions in the hover/click card.
  - Provide Aux Pane toggles (`tintSidebarRows`, `replaceNativeIcons`, both `true` by default) alongside `showConversationBadges`.
- **Non-Goals**:
  - No changes to CDP security boundaries, read-only Page-World observer, step/DB readers, Git inspector, or status classification logic.
  - No modification to `app.asar`, `agy-powertools/`, or sidebar top navigation icons.
  - Never delete or mutate React-managed `<svg>` nodes directly.
- **Constraints**:
  - Antigravity's sidebar uses a virtualized flat list (`TanStack Virtualizer`), so project headers and child rows are independent DOM nodes; styling is applied per-row via scoped `data-ptmod-sp-*` attributes so virtual scrolling stays flicker-free.
  - Zero `innerHTML` / `outerHTML` / `insertAdjacentHTML`; all SVGs built strictly via `document.createElementNS('http://www.w3.org/2000/svg', ...)`.
  - Never hide interactive child `<button>` elements or `[data-agy-powertools-root]` / `[data-agy-management-page]` elements.
  - `dispose()` must remove all `data-ptmod-sp-*` attributes, injected SVG slots, and `#ptmod-sp-style`, restoring 100% of native Antigravity icons and row backgrounds cleanly.

## 3. Approaches Considered

1. **Approach A — Minimal Color-Layered Rows + Direct Icon Replacement (Picked)**:
   - Unified calm tint on project directory rows; status-colored soft tint + left accent bar on child rows; non-destructive custom SVG icon replacement; borderless compact counters (`2/3` + tiny GitHub indicator on headers, `3/7` only on child rows); full details on hover/click.
   - *Tradeoff*: Full Chinese text (`完2 差1`, `非GH上游`) moves to hover tooltip in exchange for maximum title space and native-grade tidiness.
2. **Approach B — Color-Layered Rows + Short Inline Chinese Text**:
   - Keeps `完2 差1` and `GH↑2` inline on project headers; cleaner than pills, but still squeezes long project names on narrow sidebars.
3. **Approach C — High-Contrast Card Blocks**:
   - Heavy rounded borders and stronger fill saturation; visually louder and clashes with Antigravity's restrained light/dark themes.

## 4. Detailed UI & DOM Design

### 4.1 Project Directory Row (`[data-testid="project-header"]`)
- **Row surface** (`tintSidebarRows === true`): apply `data-ptmod-sp-project-row="true"` to `[data-testid="project-header-container"]` (falling back to `[data-testid="project-header"]` when standalone) giving one consistent calm elevated header surface (`color-mix(in srgb, var(--primary, #60a5fa) 12%, var(--sidebar-accent, var(--secondary, #1e2330)))`) with a crisp `1px` inset outline hairline (`color-mix(in srgb, var(--primary, #60a5fa) 16%, var(--sidebar-border, var(--border, rgba(148,163,184,0.16))))`) and transparent nested `[data-testid="project-header"]`.
- **Native folder icon replacement** (`replaceNativeIcons === true`):
  - Locate leading non-interactive native `<svg>` inside `headerEl` (if 2 leading SVGs exist—collapse chevron + folder—target the 2nd folder SVG so chevron rotation remains intact; if 1 leading SVG exists, replace it).
  - Mark native `<svg>` with `data-ptmod-sp-native-icon="hidden"` (`display: none !important`), and insert a sibling `<span class="ptmod-sp-icon-slot" data-agy-ext-root="agy-powertools-mods-sidebar-progress">` containing a crisp 15x15 custom vector folder SVG with a subtle colored status corner dot reflecting `headlineStatus` (so collapsed folders still signal urgent states at a glance).
- **Compact right-side indicator**:
  - Borderless inline flex group `.ptmod-sp-meta` (interactive hover/click trigger with `event.isTrusted === true` guard preserved):
    - Task progress fraction: `completedTaskCount/totalVisibleTasks` (e.g. `2/3`), or crisp `✓` when all completed (`remainingTaskCount === 0 && unknownTaskCount === 0 && completedTaskCount > 0`), colored subtly by `headlineStatus` tone; hidden when idle.
    - Compact GitHub indicator: tiny 13x13 Lucide git-branch SVG icon + ultra-short delta only when actionable (`↑2`, `↓1`, `↑2↓1`, `✎3`, `!` for detached/non-GH/no-upstream, subtle green check when synced, faint `git-branch-off` outline when untracked/loading so it never clashes with adjacent `⋮`). Full status text stays in hover/click card.

### 4.2 Child Conversation Row (`.agy-sidebar-row`)
- **Row surface** (`tintSidebarRows === true`): apply `data-ptmod-sp-task-status="<effectiveStatus>"` on `.agy-sidebar-row` using opaque `--sidebar`-blended row surface colors (`--ptmod-sp-row-bg`) so native `.agy-row-actions` hover fade matches seamlessly without dark patches:
  - `completed`: soft green tint (`8%`) + green left accent bar (`2.5px`)
  - `running`: soft blue tint (`11%`) + steady blue left accent bar (harmonizing cleanly with `agy-powertools`'s running beam)
  - `needs_condition`: soft purple tint (`12%`) + purple left accent bar
  - `interrupted`: soft amber tint (`11%`) + amber left accent bar
  - `crashed`: soft red tint (`13%`) + red left accent bar
  - `in_progress` / `paused`: soft blue/muted tint (`8%`/`7%`) + subtle left accent bar
  - `unknown`: subtle neutral muted tint (`5%`) + muted left accent bar
- **Native icon & spinner replacement** (`replaceNativeIcons === true`):
  - Mark any native non-interactive leading `<svg>` inside `a[href^="/c/"]` and any native 4-dot/spinner element inside `.agy-sidebar-row` (skipping interactive buttons and `[data-agy-powertools-root]` / `[data-agy-management-page]`) with `data-ptmod-sp-native-icon="hidden"`.
  - Mount a crisp 14x14 Lucide open-stroke status SVG icon (`✓`, `✕`, `⏳`, `⏸`, smooth-rotating Loader2 arc for `running`, `◐`, `？`) directly at the leading flex edge of `.agy-sidebar-row` (`rowEl.firstChild`, outside `a[href^="/c/"]` so inner link layouts never overlap title text). Render updates are signature-gated and idempotent so CSS animations never reset on host mutations or chat streaming.
- **Compact right-side indicator**:
  - Show ONLY borderless tabular step count `3/7` when `totalSteps > 0 && effectiveStatus !== 'completed'` (colored subtly to match status); omit text completely otherwise. Clicking the right-side compact hit target opens the existing trusted quick-action popover (`✓ 完成`, `⏳ 待条件`, `✕ 异常`, `恢复自动`, `归档`).

### 4.3 Settings & Compatibility
- Add `tintSidebarRows: true` and `replaceNativeIcons: true` to `DEFAULT_SETTINGS` in `src/overrides-store.mjs`, supported in `update_settings` and rendered as checkboxes in `src/aux-pane-server.mjs`.
- Keep existing `formatProjectBadge` / `formatTaskBadge` intact for Aux Pane cards and hover popovers; add compact formatting helpers (`formatCompactProjectMeta`, `formatCompactGitMeta`, `formatCompactTaskStep`) in `src/view-model.mjs` for the sidebar's minimal inline presentation.

## 5. Files to Touch
- `src/overrides-store.mjs` (2 new boolean settings in `DEFAULT_SETTINGS` + `update_settings`)
- `src/view-model.mjs` (compact inline formatting helpers)
- `src/sidebar-renderer.js` (color-layered CSS, safe `createElementNS` SVG icon factory, non-destructive native icon/spinner hiding, minimal inline counters, full `dispose()` cleanup)
- `src/aux-pane-server.mjs` (2 checkboxes for `tintSidebarRows` and `replaceNativeIcons`)
- `test/overrides-store.test.mjs`, `test/status-classifier.test.mjs`, `test/sidebar-renderer-and-aux.test.mjs` (TDD tests for new settings, compact formatters, native icon hiding & `dispose()` restoration, zero `innerHTML`, and row tint attributes)
