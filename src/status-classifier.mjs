export const TASK_STATUS_PRIORITY = Object.freeze([
  'crashed',
  'needs_condition',
  'interrupted',
  'running',
  'in_progress',
  'paused',
  'unknown',
  'completed',
  'idle'
]);

const PRIORITY_RANK = Object.freeze(
  Object.fromEntries(TASK_STATUS_PRIORITY.map((st, idx) => [st, TASK_STATUS_PRIORITY.length - idx]))
);

export const TERMINATION_CRASH_REASONS = new Set([1, 3, 6, 11]);
export const TERMINATION_CANCEL_REASON = 2;
export const TERMINATION_COMPLETE_REASONS = new Set([4, 8, 10]);

export function statusRank(status) {
  return PRIORITY_RANK[status] || 0;
}

export function classifyTask({
  conversationId,
  title = '',
  nativeSummary = null,
  stepInfo = null,
  taskOverride = null,
  archived = false
}) {
  const ns = nativeSummary && typeof nativeSummary === 'object' ? nativeSummary : {};
  const si = stepInfo && typeof stepInfo === 'object' ? stepInfo : {};

  const nativeSteps = Array.isArray(si.steps) ? si.steps : [];
  const nativeCompleted = Number.isInteger(si.completedSteps) ? si.completedSteps : 0;
  const nativeSkipped = Number.isInteger(si.skippedSteps) ? si.skippedSteps : 0;
  const nativeTotal = Number.isInteger(si.totalSteps) ? si.totalSteps : 0;
  const nativeRemaining = Number.isInteger(si.remainingSteps)
    ? si.remainingSteps
    : Math.max(0, nativeTotal - nativeCompleted - nativeSkipped);

  const rawStatus = Number(ns.status || 0);
  const termReason = Number.isInteger(ns.terminationReason) ? ns.terminationReason : null;
  const isWaiting = Boolean(ns.waiting || (Array.isArray(ns.waitingSteps) && ns.waitingSteps.length > 0));
  const isRunning = Boolean(
    rawStatus === 2
    || rawStatus === 3
    || rawStatus === 4
    || ns.notFullyIdle
    || ns.hasRunningSubagents
    || ns.hasActiveChildren
  );

  const latestActivityMs = Math.max(
    Number(ns.lastModifiedMs || 0),
    Number(si.updatedAtMs || 0),
    Number(si.lastTranscriptMs || 0)
  );

  const hasTrailingError = Boolean(si.trailingError?.hasError);
  const hasGenError = Boolean(ns.lastGenError);
  const hasFailedStep = Boolean(si.hasFailedStep);
  const isCrash = TERMINATION_CRASH_REASONS.has(termReason) || hasFailedStep || hasTrailingError || hasGenError;
  const isCancel = termReason === TERMINATION_CANCEL_REASON;

  let effectiveStatus = 'unknown';
  let isLive = false;
  let completedSteps = nativeCompleted;
  let skippedSteps = nativeSkipped;
  let totalSteps = nativeTotal;
  let remainingSteps = nativeRemaining;
  let conditionNote = '';
  let errorDetail = '';
  let hasManualOverride = false;
  let overrideSuspended = false;
  let source = si.source && si.source !== 'none' ? si.source : 'native_state';

  if (isWaiting) {
    effectiveStatus = 'needs_condition';
    isLive = true;
    const toolName = String(ns.waitingToolName || '').trim();
    conditionNote = toolName ? `等待确认: ${toolName}` : '等待用户确认或审批';
    if (taskOverride) overrideSuspended = true;
  } else if (isRunning) {
    effectiveStatus = 'running';
    isLive = true;
    if (taskOverride) overrideSuspended = true;
  } else if (taskOverride && typeof taskOverride === 'object' && taskOverride.status) {
    const ovSetAt = Number(taskOverride.setAtMs || 0);
    const newerActivity = latestActivityMs > ovSetAt;
    const shouldSuspend = (taskOverride.status === 'completed' && (isCrash || newerActivity))
      || (newerActivity && (isCrash || isCancel));
    if (shouldSuspend) {
      overrideSuspended = true;
    } else {
      hasManualOverride = true;
      source = 'manual_override';
      effectiveStatus = taskOverride.status;
      if (Number.isInteger(taskOverride.totalSteps) && taskOverride.totalSteps > 0) {
        totalSteps = taskOverride.totalSteps;
        completedSteps = Number.isInteger(taskOverride.completedSteps) ? taskOverride.completedSteps : 0;
        skippedSteps = 0;
        remainingSteps = Math.max(0, totalSteps - completedSteps);
      }
      conditionNote = String(taskOverride.conditionNote || taskOverride.note || '').trim();
    }
  }

  if (!isLive && !hasManualOverride) {
    if (isCrash) {
      effectiveStatus = 'crashed';
      errorDetail = String(
        si.trailingError?.message
        || ns.lastGenError
        || (hasFailedStep ? `步骤失败: ${si.currentStepTitle || ''}` : '')
        || (termReason ? `异常退出 (code ${termReason})` : '异常退出')
      ).trim();
    } else if (isCancel || (nativeTotal > 0 && nativeRemaining > 0)) {
      effectiveStatus = 'interrupted';
    } else if (nativeTotal > 0 && nativeRemaining === 0) {
      effectiveStatus = 'completed';
    } else if (
      TERMINATION_COMPLETE_REASONS.has(termReason)
      || (si.scanStatus === 'confirmed_none' && Boolean(si.hasCompletionEvidence))
    ) {
      effectiveStatus = 'completed';
    } else {
      effectiveStatus = 'unknown';
    }
  }

  return {
    conversationId: String(conversationId || ''),
    taskKey: String(conversationId || ''),
    title: String(title || ns.title || conversationId || '').trim(),
    archived: Boolean(archived || ns.archived),
    effectiveStatus,
    isLive,
    completedSteps,
    skippedSteps,
    totalSteps,
    remainingSteps,
    currentStepIndex: Number.isInteger(si.currentStepIndex) ? si.currentStepIndex : 0,
    currentStepTitle: String(si.currentStepTitle || '').trim(),
    steps: nativeSteps,
    scanStatus: si.scanStatus || 'missing',
    staleSteps: Boolean(si.staleSteps),
    conditionNote,
    errorDetail,
    hasManualOverride,
    overrideSuspended,
    source,
    updatedAtMs: latestActivityMs
  };
}

export function aggregateProject({
  workspaceKey,
  workspacePath,
  displayName = '',
  tasks = [],
  projectOverride = null,
  ignored = false
}) {
  const allTasks = Array.isArray(tasks) ? tasks : [];
  const visibleTasks = allTasks.filter((t) => t && !t.archived);

  let completedTaskCount = 0;
  let remainingTaskCount = 0;
  let unknownTaskCount = 0;
  const unfinishedTasks = [];
  let headlineStatus = 'idle';
  let bestRank = 0;
  let latestTaskActivityMs = 0;
  let hasUrgentLiveOrCrash = false;

  for (const t of visibleTasks) {
    if (t.updatedAtMs > latestTaskActivityMs) latestTaskActivityMs = t.updatedAtMs;
    if (t.effectiveStatus === 'running' || t.effectiveStatus === 'needs_condition' || t.effectiveStatus === 'crashed') {
      hasUrgentLiveOrCrash = true;
    }

    if (t.effectiveStatus === 'completed') {
      completedTaskCount += 1;
    } else if (t.effectiveStatus === 'unknown') {
      unknownTaskCount += 1;
    } else if (t.effectiveStatus !== 'idle') {
      remainingTaskCount += 1;
      unfinishedTasks.push(t);
    }

    const r = statusRank(t.effectiveStatus);
    if (r > bestRank) {
      bestRank = r;
      headlineStatus = t.effectiveStatus;
    }
  }

  unfinishedTasks.sort((a, b) => {
    const diff = statusRank(b.effectiveStatus) - statusRank(a.effectiveStatus);
    return diff !== 0 ? diff : ((b.updatedAtMs || 0) - (a.updatedAtMs || 0));
  });

  let projectOverrideActive = false;
  let projectOverrideSuspendedReason = '';

  if (projectOverride && typeof projectOverride === 'object' && projectOverride.status) {
    const ovSetAt = Number(projectOverride.setAtMs || 0);
    if (projectOverride.status === 'completed') {
      if (hasUrgentLiveOrCrash) {
        projectOverrideSuspendedReason = '项目内存在进行中/待条件/异常退出任务，已自动挂起手动完结标记';
      } else if (latestTaskActivityMs > ovSetAt) {
        projectOverrideSuspendedReason = '项目在手动完结后产生新会话活动，已自动挂起旧完结标记';
      } else {
        projectOverrideActive = true;
        completedTaskCount = visibleTasks.length;
        remainingTaskCount = 0;
        unknownTaskCount = 0;
        headlineStatus = 'completed';
      }
    } else if (!hasUrgentLiveOrCrash) {
      projectOverrideActive = true;
      headlineStatus = projectOverride.status;
    }
  }

  const totalVisibleTasks = visibleTasks.length;
  const singleRemainingTask = remainingTaskCount === 1 ? unfinishedTasks[0] : null;

  return {
    workspaceKey,
    workspacePath,
    displayName,
    ignored: Boolean(ignored),
    totalVisibleTasks,
    completedTaskCount,
    remainingTaskCount,
    unknownTaskCount,
    headlineStatus,
    singleRemainingTask,
    unfinishedTasks,
    tasks: [...allTasks].sort((a, b) => {
      if (a.archived !== b.archived) return a.archived ? 1 : -1;
      const diff = statusRank(b.effectiveStatus) - statusRank(a.effectiveStatus);
      return diff !== 0 ? diff : ((b.updatedAtMs || 0) - (a.updatedAtMs || 0));
    }),
    projectOverride: projectOverride || null,
    projectOverrideActive,
    projectOverrideSuspendedReason,
    updatedAtMs: latestTaskActivityMs
  };
}
