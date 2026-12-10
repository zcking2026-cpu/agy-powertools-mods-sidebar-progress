import { getAntigravityDataDir } from './paths.mjs';
import { DEFAULT_SETTINGS } from './store.mjs';
import { commitCheckpoint, resolveAbnormalOutcome } from './domain-actions.mjs';
import { extractTurnFallback } from './transcript-fallback.mjs';
import { retireInvocation } from './hook-handler.mjs';

const CDP_INACTIVE_GRACE_MS = 30_000;

export function reconcileActiveTurns(state, {
  now = Date.now(),
  appDataDir = getAntigravityDataDir(),
  cdpLiveConversationIds = null
} = {}) {
  const settings = { ...DEFAULT_SETTINGS, ...(state.settings || {}) };
  const transitions = [];
  let changed = false;

  const entries = Object.entries(state.activeTurns || {});
  for (const [cid, turn] of entries) {
    if (!turn || typeof turn !== 'object') {
      delete state.activeTurns[cid];
      changed = true;
      continue;
    }

    const phase = turn.phase || 'running';
    const lastActivity = turn.lastActivityAtMs || turn.startedAtMs || 0;
    const hardDeadline = turn.hardDeadlineMs || ((turn.startedAtMs || now) + settings.maxTurnLifetimeMs);
    const hasCdpLiveness = cdpLiveConversationIds instanceof Set;
    const isCdpLive = hasCdpLiveness ? cdpLiveConversationIds.has(cid) : null;

    let shouldRetire = false;
    let mode = ''; // 'continuation_not_triggered' | 'confirmed_crash' | 'unknown_liveness' | 'hard_timeout'
    let reason = '';

    if (phase === 'awaiting_continuation') {
      const deadline = turn.awaitingDeadlineMs || ((turn.continuationRequestedAtMs || lastActivity) + settings.continuationGraceMs);
      if (now >= deadline) {
        shouldRetire = true;
        mode = 'continuation_not_triggered';
        reason = 'continuation_not_triggered';
      }
    } else if (phase === 'running_continuation') {
      const contDeadline = turn.continuationHardDeadlineMs || ((turn.continuationStartedAtMs || lastActivity) + settings.continuationRunMaxIdleMs);
      if (hasCdpLiveness && !isCdpLive && (now - lastActivity) >= CDP_INACTIVE_GRACE_MS) {
        shouldRetire = true;
        mode = 'confirmed_crash';
        reason = 'continuation_crashed';
      } else if (now >= contDeadline || now >= hardDeadline) {
        shouldRetire = true;
        mode = 'unknown_liveness';
        reason = 'continuation_stalled_unknown_liveness';
      }
    } else {
      // phase === 'running'
      if (hasCdpLiveness && !isCdpLive && (now - lastActivity) >= CDP_INACTIVE_GRACE_MS) {
        shouldRetire = true;
        mode = 'confirmed_crash';
        reason = 'process_crash_confirmed';
      } else if (!hasCdpLiveness && (now - lastActivity) >= settings.staleRunningMs) {
        shouldRetire = true;
        mode = 'unknown_liveness';
        reason = 'stale_no_liveness_signal';
      } else if (now >= hardDeadline) {
        shouldRetire = true;
        mode = 'hard_timeout';
        reason = 'turn_hard_timeout';
      }
    }

    if (!shouldRetire) continue;

    // Extract bounded current-turn fallback evidence (also recovers unobserved writes if PostToolUse was lost on crash)
    const fallback = turn.preContinueFallback || extractTurnFallback({
      conversationId: cid,
      transcriptPath: turn.transcriptPath || '',
      initialNumSteps: turn.initialNumSteps || 0,
      taskMdTouchedInTurn: Boolean(turn.taskMdTouchedInTurn),
      appDataDir
    });

    if (!turn.substantiveWork && fallback?.unobservedWrites?.length > 0) {
      turn.substantiveWork = true;
      turn.workRevision = (turn.workRevision || 0) + 1;
      turn.touchedFiles = [...new Set([...(turn.touchedFiles || []), ...fallback.unobservedWrites])].slice(-10);
    }

    // Read-only guard: never touch savedProgress if turn did no substantive work
    if (!turn.substantiveWork) {
      retireInvocation(state, cid, turn.currentInvocationNum, turn.logicalTurnId, `reconcile_readonly_${reason}`, now);
      delete state.activeTurns[cid];
      changed = true;
      transitions.push({ conversationId: cid, from: phase, to: 'retired_readonly', reason });
      continue;
    }

    let finalOutcome = 'retired';
    if (mode === 'confirmed_crash') {
      const res = resolveAbnormalOutcome(state, turn, {
        terminationReason: reason,
        isCrash: true,
        fallback,
        detail: `检测到会话异常退出（${reason}），请排查或继续任务`,
        now
      });
      finalOutcome = res.outcomeStatus;
    } else {
      // awaiting_continuation timeout, unknown liveness without CDP, or hard deadline
      // Respect already-covered terminal states via shared coverage check
      const project = state.projects?.[turn.workspaceKey];
      const existingTask = project?.tasks?.[turn.taskKey];
      const fullyCovered = (turn.checkpointedWorkRevision || 0) >= (turn.workRevision || 0) && (turn.checkpointedWorkRevision || 0) > 0;
      if (fullyCovered && existingTask && ['completed', 'needs_condition', 'paused'].includes(existingTask.status)) {
        const res = resolveAbnormalOutcome(state, turn, {
          terminationReason: reason,
          isCrash: false,
          fallback,
          now
        });
        finalOutcome = res.outcomeStatus;
      } else {
        const hasFbSteps = fallback && fallback.totalSteps > 0;
        const completedSteps = hasFbSteps ? fallback.completedSteps : (existingTask?.completedSteps || 0);
        const totalSteps = hasFbSteps ? fallback.totalSteps : (existingTask?.totalSteps || 0);
        const status = mode === 'continuation_not_triggered' && totalSteps > 0 && completedSteps < totalSteps
          ? 'interrupted'
          : 'unconfirmed';
        const detailMap = {
          continuation_not_triggered: 'Stop 请求补记进度后 90 秒内未成功唤起 AI，请核对或继续任务',
          continuation_stalled_unknown_liveness: '补记续写启动后超过上限无响应，请核对状态',
          stale_no_liveness_signal: '无 CDP 连接且长时间无日志活动，无法确认是否仍在后台运行，请核对',
          turn_hard_timeout: '轮次超过最长存活时间硬上限，已自动转为待核对'
        };
        const res = commitCheckpoint(state, {
          workspacePath: turn.workspacePath,
          taskKey: turn.taskKey,
          taskTitle: existingTask?.title || fallback?.currentStepTitle || turn.taskKey,
          conversationId: cid,
          status,
          completedSteps,
          totalSteps,
          currentStepTitle: fallback?.currentStepTitle || existingTask?.currentStepTitle || '等待核对进度',
          steps: hasFbSteps ? fallback.steps : undefined,
          source: hasFbSteps ? fallback.source : 'reconciler_fallback',
          inferred: true,
          failureReason: reason,
          failureDetail: detailMap[reason] || reason,
          touchedFiles: turn.touchedFiles,
          activeTurn: turn,
          now
        });
        finalOutcome = res.ok ? status : 'superseded';
      }
    }

    retireInvocation(state, cid, turn.currentInvocationNum, turn.logicalTurnId, `reconcile_${reason}`, now);
    delete state.activeTurns[cid];
    changed = true;
    transitions.push({ conversationId: cid, from: phase, to: finalOutcome, reason });
  }

  return { changed, transitions };
}
