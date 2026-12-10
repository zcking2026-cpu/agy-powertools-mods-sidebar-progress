# Sidebar Clean Color-Layered Theme & Native Icon Replacement Plan

**Spec:** [docs/superpowers/specs/2026-12-10-sidebar-clean-theme-and-icons-design.md](../specs/2026-12-10-sidebar-clean-theme-and-icons-design.md)
**Goal:** Replace bulky bordered sidebar pills with unified color-layered project rows, status-tinted child task rows with `2.5px` left accent bars, non-destructive custom SVG icon replacement (folder + status dot, child status SVGs, native spinner hiding), borderless compact inline counters, and Aux Pane toggles.

## Tasks

### Task 1: Settings, Compact View-Model Formatters & Aux Pane Toggles
- **Files:** `src/overrides-store.mjs`, `src/view-model.mjs`, `src/aux-pane-server.mjs`, `test/overrides-store.test.mjs`, `test/status-classifier.test.mjs`, `test/sidebar-renderer-and-aux.test.mjs`
- **Steps:**
  1. Add failing tests asserting `DEFAULT_SETTINGS.tintSidebarRows === true`, `DEFAULT_SETTINGS.replaceNativeIcons === true`, `update_settings` toggles both cleanly, `formatCompactProjectMeta` / `formatCompactGitMeta` / `formatCompactTaskStep` return compact borderless payloads (`2/3`, `✓`, `↑2`, `✎3`, `3/7`, blank when idle/no steps), and Aux Pane client JS renders both checkboxes.
  2. Implement the 2 boolean settings in `src/overrides-store.mjs`, compact formatters + snapshot attachment (`compactProgress`, `compactGit`, `compactStep`) in `src/view-model.mjs`, and 2 checkboxes in `src/aux-pane-server.mjs`.
  3. Run `node --test test/overrides-store.test.mjs test/status-classifier.test.mjs` -> GREEN.

### Task 2: Color-Layered Sidebar Renderer & Safe SVG Native Icon Replacement
- **Files:** `src/sidebar-renderer.js`, `test/sidebar-renderer-and-aux.test.mjs`
- **Steps:**
  1. Add failing DOM tests (zero `innerHTML`, `createElementNS` SVG support in `MockDocument`) verifying:
     - Project header gets `data-ptmod-sp-project-row="true"` + unified tint, replaces native folder SVG non-destructively (`data-ptmod-sp-native-icon="hidden"` while preserving collapse chevron when 2 leading SVGs exist and never hiding interactive `<button>`s), renders compact borderless `2/3` + GitHub icon/delta (`↑2`), and still opens trusted popover on click.
     - Child conversation row gets `data-ptmod-sp-task-status="<status>"`, hides native leading `<svg>` and native 4-dot spinner without touching `[data-agy-powertools-root]`, inserts unified 14px status SVG at leading edge of `a[href^="/c/"]`, and renders ONLY tabular `3/7` (blank when completed or no steps).
     - Toggling `tintSidebarRows: false` / `replaceNativeIcons: false` cleanly clears tint attributes / restores native icons.
     - `dispose()` removes all `data-ptmod-sp-project-row`, `data-ptmod-sp-project-tone`, `data-ptmod-sp-task-status`, `data-ptmod-sp-native-icon`, `data-ptmod-sp-hid`, injected nodes, and `#ptmod-sp-style`.
  2. Refactor `src/sidebar-renderer.js` with clean CSS rules, safe `createElementNS` SVG factory, non-destructive icon/spinner targeting, minimal inline triggers, and complete `dispose()` cleanup.
  3. Run `node --test "test/*.test.mjs"` -> ALL GREEN.

### Task 3: CrossVerify Review, Reinstall & Push to GitHub
- Run full `node --test "test/*.test.mjs"` and CrossVerify `code_delivery` audit on the UI refactor diff.
- Re-run `scripts/install.ps1` to update local Antigravity plugin folder and push updated branch to `origin/feat/sidebar-progress-plugin`.
