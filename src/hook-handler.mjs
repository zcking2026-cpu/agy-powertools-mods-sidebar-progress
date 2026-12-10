import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { displayNameFromWorkspacePath, getAntigravityDataDir, getPluginDataDir, normalizeWorkspaceKey } from './paths.mjs';
import { appendDiagnostic, DEFAULT_SETTINGS, updateState } from './store.mjs';
import {
  commitCheckpoint,
  ensureProject,
  isCrashTerminationReason,
  pushProjectDiagnostic,
  resolveAbnormalOutcome
} from './domain-actions.mjs';
import { classifyToolEvent } from './command-classifier.mjs';
import { extractTurnFallback } from './transcript-fallback.mjs';

const MAX_RETIRED_INVOCATIONS = 16;
const PENDING_CHECKPOINT_TTL_MS = 60_000;

export function retireInvocation(state, conversationId, invocationNum, logicalTurnId, outcome, now) {
  if (!conversationId) return;
  if (!Array.isArray(state.retiredInvocations[conversationId])) {
    state.retiredInvocations[conversationId] = [];
  }
  const list = state.retiredInvocations[conversationId];
  if (Number.isInteger(invocationNum) && !list.some((r) => r.invocationNum === invocationNum)) {
    list.push({ invocationNum, logicalTurnId: logicalTurnId || '', outcome, retiredAtMs: now });
    if (list.length > MAX_RETIRED_INVOCATIONS) {
      state.retiredInvocations[conversationId] = list.slice(-MAX_RETIRED_INVOCATIONS);
    }
  }
}

export function isInvocationRetired(state, conversationId, invocationNum) {
  if (!conversationId || !Number.isInteger(invocationNum)) return false;
  const list = state.retiredInvocations?.[conversationId];
  return Array.isArray(list) && list.some((r) => r.invocationNum === invocationNum);
}

function prunePendingCheckpoints(state, now) {
  if (!state.pendingCheckpoints || typeof state.pendingCheckpoints !== 'object') {
    state.pendingCheckpoints = {};
    return;
  }
  for (const [id, entry] of Object.entries(state.pendingCheckpoints)) {
    if (!entry || (now - (entry.createdAtMs || 0)) > PENDING_CHECKPOINT_TTL_MS) {
      delete state.pendingCheckpoints[id];
    }
  }
}

function resolvePrimaryWorkspace(payload, state) {
  const list = Array.isArray(payload?.workspacePaths) ? payload.workspacePaths : [];
  for (const raw of list) {
    const key = normalizeWorkspaceKey(raw);
    if (key) return { workspacePath: String(raw).trim(), workspaceKey: key };
  }
  const cid = String(payload?.conversationId || '').trim();
  if (cid && state.conversationToWorkspace?.[cid]) {
    const key = state.conversationToWorkspace[cid];
    const wsPath = state.projects?.[key]?.workspacePath || state.registeredWorkspaces?.[key]?.workspacePath || key;
    return { workspacePath: wsPath, workspaceKey: key };
  }
  return { workspacePath: '', workspaceKey: '' };
}

function parseToolResultObject(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') {
    if (typeof raw.ok === 'boolean') return raw;
    if (Array.isArray(raw.content)) {
      for (const block of raw.content) {
        if (typeof block?.text === 'string') {
          try {
            const parsed = JSON.parse(block.text);
            if (parsed && typeof parsed === 'object') return parsed;
          } catch {}
        }
      }
    }
    return raw;
  }
  if (typeof raw === 'string') {
    try { return JSON.parse(raw); } catch { return null; }
  }
  return null;
}

function formatPreInvocationHint(project, taskKey, turnToken, workspacePath) {
  const task = project?.tasks?.[taskKey];
  if (task && task.status !== 'idle') {
    const stepsPart = task.totalSteps > 0 ? `${task.completedSteps}/${task.totalSteps}` : '';
    const condPart = task.status === 'needs_condition' && task.conditionNote ? ` (${task.conditionNote})` : '';
    return `[SidebarProgress] workspace=${workspacePath} turn_token=${turnToken} | last=${task.status}${stepsPart ? ' ' + stepsPart : ''}${condPart} | Call sidebar_progress_update after substantive work.`;
  }
  return `[SidebarProgress] workspace=${workspacePath} turn_token=${turnToken} | Call sidebar_progress_update after substantive work.`;
}

function handlePreInvocation(payload, opts) {
  const now = typeof opts.now === 'function' ? opts.now() : Date.now();
  const dataDir = opts.dataDir || getPluginDataDir();
  const cid = String(payload?.conversationId || '').trim();
  const invocationNum = Number.isInteger(payload?.invocationNum) ? payload.invocationNum : 0;
  const initialNumSteps = Number.isInteger(payload?.initialNumSteps) ? payload.initialNumSteps : 0;
  const transcriptPath = String(payload?.transcriptPath || '').trim();

  if (!cid) return { decision: 'allow' };

  const { result } = updateState((state) => {
    prunePendingCheckpoints(state, now);
    if (isInvocationRetired(state, cid, invocationNum)) {
      return { decision: 'allow' };
    }

    const { workspacePath, workspaceKey } = resolvePrimaryWorkspace(payload, state);
    if (!workspaceKey) return { decision: 'allow' };

    state.conversationToWorkspace[cid] = workspaceKey;
    if (!state.registeredWorkspaces[workspaceKey]) {
      state.registeredWorkspaces[workspaceKey] = {
        workspaceKey,
        workspacePath,
        displayName: displayNameFromWorkspacePath(workspacePath) || workspaceKey,
        source: 'hook',
        addedAtMs: now
      };
    }

    const project = ensureProject(state, workspacePath, { now });
    if (project.ignored) {
      return { decision: 'allow' };
    }

    const settings = { ...DEFAULT_SETTINGS, ...(state.settings || {}) };
    const existing = state.activeTurns[cid];

    // Idempotent no-op for duplicate active PreInvocation of exact same invocationNum
    if (existing && existing.currentInvocationNum === invocationNum && existing.phase !== 'awaiting_continuation') {
      return {
        decision: 'allow',
        systemMessage: formatPreInvocationHint(project, existing.taskKey, existing.turnToken, workspacePath)
      };
    }

    // Continuation handoff: attach host retry invocation to same logical turn preserving continuationCount=1
    if (existing && existing.phase === 'awaiting_continuation' && invocationNum >= existing.originInvocationNum && now <= (existing.awaitingDeadlineMs || Infinity)) {
      existing.currentInvocationNum = invocationNum;
      existing.phase = 'running_continuation';
      existing.continuationStartedAtMs = now;
      existing.awaitingDeadlineMs = null;
      existing.continuationHardDeadlineMs = now + settings.continuationRunMaxIdleMs;
      existing.lastActivityAtMs = now;
      if (transcriptPath) existing.transcriptPath = transcriptPath;
      return {
        decision: 'allow',
        systemMessage: formatPreInvocationHint(project, existing.taskKey, existing.turnToken, workspacePath)
      };
    }

    // Retire any obsolete activeTurn before starting a fresh logical turn
    if (existing) {
      retireInvocation(state, cid, existing.currentInvocationNum, existing.logicalTurnId, 'superseded_by_new_turn', now);
      delete state.activeTurns[cid];
    }

    const turnToken = crypto.randomBytes(4).toString('hex');
    const logicalTurnId = `lt_${now}_${crypto.randomBytes(3).toString('hex')}`;
    state.activeTurns[cid] = {
      logicalTurnId,
      conversationId: cid,
      taskKey: cid,
      originInvocationNum: invocationNum,
      currentInvocationNum: invocationNum,
      turnToken,
      workspaceKey,
      workspacePath,
      transcriptPath,
      initialNumSteps,
      startedAtMs: now,
      lastActivityAtMs: now,
      hardDeadlineMs: now + settings.maxTurnLifetimeMs,
      expectedProjectRevision: project.revision,
      phase: 'running',
      workRevision: 0,
      checkpointedWorkRevision: 0,
      substantiveWork: false,
      unknownCommands: [],
      touchedFiles: [],
      taskMdTouchedInTurn: false,
      continuationCount: 0,
      continuationRequestedAtMs: null,
      awaitingDeadlineMs: null,
      continuationStartedAtMs: null,
      continuationHardDeadlineMs: null
    };

    return {
      decision: 'allow',
      systemMessage: formatPreInvocationHint(project, cid, turnToken, workspacePath)
    };
  }, { dataDir, now: () => now });

  return result;
}

function handlePostToolUse(payload, opts) {
  const now = typeof opts.now === 'function' ? opts.now() : Date.now();
  const dataDir = opts.dataDir || getPluginDataDir();
  const cid = String(payload?.conversationId || '').trim();
  const invocationNum = Number.isInteger(payload?.invocationNum) ? payload.invocationNum : null;
  const toolName = String(payload?.toolName || payload?.tool_name || '').trim();
  const toolInput = payload?.toolInput ?? payload?.tool_input ?? payload?.arguments ?? {};
  const toolResult = payload?.toolResult ?? payload?.tool_result ?? payload?.output ?? null;

  if (!cid || !toolName) return {};

  updateState((state) => {
    prunePendingCheckpoints(state, now);
    const turn = state.activeTurns[cid];
    if (!turn) return;
    if (invocationNum !== null && (isInvocationRetired(state, cid, invocationNum) || invocationNum !== turn.currentInvocationNum)) {
      return;
    }

    turn.lastActivityAtMs = now;
    const classified = classifyToolEvent(toolName, toolInput);

    if (classified.kind === 'progress_checkpoint') {
      const parsed = parseToolResultObject(toolResult);
      if (!parsed || parsed.ok !== true) return;

      if (parsed.staged === true && parsed.checkpointId) {
        const pending = state.pendingCheckpoints?.[parsed.checkpointId];
        if (!pending) return;
        delete state.pendingCheckpoints[parsed.checkpointId];
        if (pending.workspaceKey !== turn.workspaceKey) {
          pushProjectDiagnostic(state.projects[turn.workspaceKey], {
            ts: now,
            logicalTurnId: turn.logicalTurnId,
            code: 'staged_workspace_mismatch',
            detail: `Rejected staged checkpoint for ${pending.workspaceKey} from turn on ${turn.workspaceKey}`
          });
          return;
        }
        commitCheckpoint(state, {
          ...pending.payload,
          workspacePath: pending.workspacePath || turn.workspacePath,
          taskKey: pending.payload.taskKey || turn.taskKey,
          conversationId: cid,
          activeTurn: turn,
          now
        });
        return;
      }

      // Tokened checkpoint already committed in MCP: idempotently credit ONLY its frozen coveredWorkRevision
      if (parsed.workspaceKey === turn.workspaceKey && Number.isInteger(parsed.coveredWorkRevision)) {
        const task = state.projects?.[turn.workspaceKey]?.tasks?.[parsed.taskKey || turn.taskKey];
        if (!parsed.checkpointId || task?.lastCheckpointId === parsed.checkpointId) {
          turn.checkpointedWorkRevision = Math.max(turn.checkpointedWorkRevision || 0, parsed.coveredWorkRevision);
        }
      }
      return;
    }

    if (classified.kind === 'substantive') {
      turn.substantiveWork = true;
      turn.workRevision = (turn.workRevision || 0) + 1;
      if (classified.taskMdTouched) turn.taskMdTouchedInTurn = true;
      if (classified.touchedFiles.length > 0) {
        const merged = [...new Set([...(turn.touchedFiles || []), ...classified.touchedFiles])];
        turn.touchedFiles = merged.slice(-10);
      }
    } else if (classified.kind === 'unknown' && classified.reason) {
      if (!Array.isArray(turn.unknownCommands)) turn.unknownCommands = [];
      if (turn.unknownCommands.length < 10) turn.unknownCommands.push(classified.reason);
    }
  }, { dataDir, now: () => now });

  return {};
}

function handleStop(payload, opts) {
  const now = typeof opts.now === 'function' ? opts.now() : Date.now();
  const dataDir = opts.dataDir || getPluginDataDir();
  const appDataDir = opts.appDataDir || getAntigravityDataDir();
  const cid = String(payload?.conversationId || '').trim();
  const invocationNum = Number.isInteger(payload?.invocationNum) ? payload.invocationNum : null;
  const terminationReason = String(payload?.terminationReason || payload?.stop_reason || 'model_stop').trim() || 'model_stop';
  const transcriptPath = String(payload?.transcriptPath || '').trim();

  if (!cid) return { decision: 'allow_stop' };

  const { result } = updateState((state) => {
    const turn = state.activeTurns[cid];
    if (!turn) return { decision: 'allow_stop' };

    if (invocationNum !== null) {
      if (isInvocationRetired(state, cid, invocationNum)) {
        return { decision: 'allow_stop' };
      }
      // Duplicate Stop arriving for original invocation while waiting on continuation -> idempotent allow_stop
      if (turn.phase === 'awaiting_continuation' && invocationNum === turn.originInvocationNum) {
        return { decision: 'allow_stop' };
      }
      if (invocationNum !== turn.currentInvocationNum) {
        return { decision: 'allow_stop' };
      }
    } else if (turn.phase === 'awaiting_continuation') {
      return { decision: 'allow_stop' };
    }

    const project = state.projects?.[turn.workspaceKey];
    if (project?.ignored) {
      retireInvocation(state, cid, turn.currentInvocationNum, turn.logicalTurnId, 'ignored_project', now);
      delete state.activeTurns[cid];
      return { decision: 'allow_stop' };
    }

    const settings = { ...DEFAULT_SETTINGS, ...(state.settings || {}) };
    const effectiveTranscript = transcriptPath || turn.transcriptPath || '';
    const isNormalModelStop = terminationReason === 'model_stop' || terminationReason === 'end_turn';

    // Priority 1: Abnormal termination checked BEFORE normal checkpoint acceptance
    if (!isNormalModelStop) {
      if (!turn.substantiveWork) {
        retireInvocation(state, cid, turn.currentInvocationNum, turn.logicalTurnId, `readonly_${terminationReason}`, now);
        delete state.activeTurns[cid];
        return { decision: 'allow_stop' };
      }
      const fallback = extractTurnFallback({
        conversationId: cid,
        transcriptPath: effectiveTranscript,
        initialNumSteps: turn.initialNumSteps,
        taskMdTouchedInTurn: turn.taskMdTouchedInTurn,
        appDataDir
      });
      resolveAbnormalOutcome(state, turn, {
        terminationReason,
        isCrash: isCrashTerminationReason(terminationReason),
        fallback,
        now
      });
      retireInvocation(state, cid, turn.currentInvocationNum, turn.logicalTurnId, `abnormal_${terminationReason}`, now);
      delete state.activeTurns[cid];
      return { decision: 'allow_stop' };
    }

    // Priority 2: Pure read-only or unknown-effect turn -> allow_stop without altering savedProgress
    if (!turn.substantiveWork) {
      retireInvocation(state, cid, turn.currentInvocationNum, turn.logicalTurnId, 'readonly_complete', now);
      delete state.activeTurns[cid];
      return { decision: 'allow_stop' };
    }

    // Priority 3: Substantive work fully covered by checkpoint
    if ((turn.checkpointedWorkRevision || 0) >= (turn.workRevision || 0)) {
      retireInvocation(state, cid, turn.currentInvocationNum, turn.logicalTurnId, 'checkpoint_covered', now);
      delete state.activeTurns[cid];
      return { decision: 'allow_stop' };
    }

    // Priority 4: Uncovered substantive edits on normal model_stop
    if (settings.enforceStopCheckpoint && (turn.continuationCount || 0) === 0) {
      // Layer 1 & 2 failsafe: persist awaiting_continuation snapshot BEFORE returning continue
      const fallback = extractTurnFallback({
        conversationId: cid,
        transcriptPath: effectiveTranscript,
        initialNumSteps: turn.initialNumSteps,
        taskMdTouchedInTurn: turn.taskMdTouchedInTurn,
        appDataDir
      });
      turn.phase = 'awaiting_continuation';
      turn.continuationCount = 1;
      turn.continuationRequestedAtMs = now;
      turn.awaitingDeadlineMs = now + settings.continuationGraceMs;
      turn.lastActivityAtMs = now;
      if (effectiveTranscript) turn.transcriptPath = effectiveTranscript;
      if (fallback) turn.preContinueFallback = fallback;

      return {
        decision: 'continue',
        reason: `[SidebarProgress] 本轮已完成实质代码/命令改动，请先调用 sidebar_progress_update（workspace_path="${turn.workspacePath}", turn_token="${turn.turnToken}"）更新当前任务状态（completed / in_progress / needs_condition / interrupted / crashed）、已完成步数/总步数与下一步计划，再结束回复。`
      };
    }

    // Continuation retry exhausted (count >= 1) OR enforcement disabled -> persist unconfirmed & allow_stop
    const fallback = extractTurnFallback({
      conversationId: cid,
      transcriptPath: effectiveTranscript,
      initialNumSteps: turn.initialNumSteps,
      taskMdTouchedInTurn: turn.taskMdTouchedInTurn,
      appDataDir
    });
    const reasonCode = (turn.continuationCount || 0) >= 1
      ? 'model_omitted_after_retry'
      : 'checkpoint_enforcement_disabled';
    const existingTask = project?.tasks?.[turn.taskKey];
    const hasFbSteps = fallback && fallback.totalSteps > 0;
    commitCheckpoint(state, {
      workspacePath: turn.workspacePath,
      taskKey: turn.taskKey,
      taskTitle: existingTask?.title || fallback?.currentStepTitle || turn.taskKey,
      conversationId: cid,
      status: 'unconfirmed',
      completedSteps: hasFbSteps ? fallback.completedSteps : (existingTask?.completedSteps || 0),
      totalSteps: hasFbSteps ? fallback.totalSteps : (existingTask?.totalSteps || 0),
      currentStepTitle: fallback?.currentStepTitle || existingTask?.currentStepTitle || '模型结束本轮未汇报进度',
      steps: hasFbSteps ? fallback.steps : undefined,
      source: hasFbSteps ? fallback.source : 'stop_fallback',
      inferred: true,
      failureReason: reasonCode,
      failureDetail: reasonCode === 'model_omitted_after_retry'
        ? 'Stop 强制补记一次后模型仍未更新进度，请核对最新改动'
        : '已关闭 Stop 强制补记，本轮实质改动未汇报进度',
      touchedFiles: turn.touchedFiles,
      activeTurn: turn,
      now
    });
    retireInvocation(state, cid, turn.currentInvocationNum, turn.logicalTurnId, reasonCode, now);
    delete state.activeTurns[cid];
    return { decision: 'allow_stop' };
  }, { dataDir, now: () => now });

  return result;
}

export function handleHookEvent(eventName, payload, opts = {}) {
  const dataDir = opts.dataDir || getPluginDataDir();
  try {
    if (eventName === 'PreInvocation') return handlePreInvocation(payload, opts);
    if (eventName === 'PostToolUse') return handlePostToolUse(payload, opts);
    if (eventName === 'Stop') return handleStop(payload, opts);
    return {};
  } catch (err) {
    appendDiagnostic({
      code: `hook_${String(eventName || 'unknown').toLowerCase()}_error`,
      detail: err?.message || String(err)
    }, dataDir);
    if (eventName === 'Stop') return { decision: 'allow_stop' };
    if (eventName === 'PreInvocation') return { decision: 'allow' };
    return {};
  }
}

const isDirectRun = (() => {
  try {
    return process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase();
  } catch {
    return false;
  }
})();

if (isDirectRun) {
  const eventName = process.argv[2] || '';
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => { raw += chunk; });
  process.stdin.on('end', () => {
    let payload = {};
    try { payload = JSON.parse(raw || '{}'); } catch {}
    const out = handleHookEvent(eventName, payload);
    process.stdout.write(JSON.stringify(out) + '\n');
  });
}
