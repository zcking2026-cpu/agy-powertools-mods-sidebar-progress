# Sidebar Progress & GitHub Sync — Mandatory Progress Checkpoint Rule

Whenever you perform **substantive work** in a workspace (editing/creating files, running build/test/install/mutating commands, or advancing a multi-step engineering task), you **MUST** call `sidebar_progress_update` before ending your turn so Antigravity's left sidebar accurately reflects project task counts (`完X 差Y`) and current step status.

## Required Usage
1. Read the `[SidebarProgress]` `PreInvocation` message to get the current `workspace` and `turn_token`.
2. Call `sidebar_progress_update` with:
   - `workspace_path`: the workspace root path.
   - `turn_token`: the exact `turn_token` injected for the current turn.
   - `status`: choose the exact state that reflects reality:
     - `completed`: task is fully finished (when `total_steps > 0`, `completed_steps` must equal `total_steps`).
     - `in_progress`: work is underway with remaining steps to finish.
     - `interrupted`: work stopped mid-way before completion.
     - `crashed`: execution failed or exited abnormally (error/timeout/build failure blocking completion).
     - `needs_condition`: blocked waiting on an external precondition (missing API key/secret, manual approval, external deployment, user decision) — **always provide `condition_note`** explaining exactly what condition must be satisfied.
     - `paused`: intentionally paused by user request.
   - `completed_steps` & `total_steps`: non-negative integers (`0/0` if step breakdown is not applicable; otherwise `0 <= completed_steps <= total_steps`).
   - `current_step_title` and `next_action`: concise summary so the user can resume immediately later.
3. **Do NOT call `sidebar_progress_update` on pure Q&A or read-only lookups** (reading files, searching, inspecting `git status`/`git diff`). Only call it when substantive work occurred or when the user explicitly asks to update/check progress.
4. Never write progress tracking files into the user's project repository; `sidebar_progress_update` persists strictly under Antigravity's private `plugin_data` directory so Git working trees stay clean.
