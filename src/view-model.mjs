import { displayNameFromWorkspacePath } from './paths.mjs';

const STATUS_PRIORITY = Object.freeze({
  crashed: 100,
  needs_condition: 90,
  interrupted: 80,
  unconfirmed: 70,
  running: 60,
  running_continuation: 60,
  awaiting_continuation: 55,
  in_progress: 50,
  paused: 40,
  completed: 20,
  idle: 0
});

const STATUS_META = Object.freeze({
  crashed: { icon: '✕', tone: 'error', label: '异常退出' },
  needs_condition: { icon: '⏳', tone: 'condition', label: '待条件' },
  interrupted: { icon: '⏸', tone: 'warning', label: '中断' },
  unconfirmed: { icon: '⚠', tone: 'warning', label: '待核对' },
  running: { icon: '●', tone: 'primary', label: '运行中' },
  running_continuation: { icon: '●', tone: 'primary', label: '补记运行中' },
  awaiting_continuation: { icon: '⟳', tone: 'warning', label: '补记中' },
  in_progress: { icon: '◐', tone: 'primary', label: '进行中' },
  paused: { icon: '⏸', tone: 'muted', label: '已暂停' },
  completed: { icon: '✓', tone: 'success', label: '已完成' },
  idle: { icon: '', tone: 'muted', label: '空闲' }
});

export function getStatusMeta(status) {
  return STATUS_META[status] || STATUS_META.idle;
}

export function buildTaskView(task, activeTurn = null) {
  const override = task.manualOverride || null;
  const savedStatus = override ? override.status : (task.status || 'idle');
  const completedSteps = override && Number.isInteger(override.completedSteps) ? override.completedSteps : (task.completedSteps || 0);
  const totalSteps = override && Number.isInteger(override.totalSteps) ? override.totalSteps : (task.totalSteps || 0);
  const conditionNote = override?.conditionNote || task.conditionNote || '';
  const livePhase = activeTurn?.phase || null;

  let effectiveStatus = savedStatus;
  if (livePhase === 'awaiting_continuation') {
    effectiveStatus = 'awaiting_continuation';
  } else if (livePhase === 'running' || livePhase === 'running_continuation') {
    effectiveStatus = 'running';
  }

  const remainingSteps = totalSteps > 0 ? Math.max(0, totalSteps - completedSteps) : 0;

  return {
    taskKey: task.taskKey,
    conversationId: task.conversationId || '',
    title: task.title || task.taskKey,
    archived: Boolean(task.archived),
    savedStatus,
    liveOverlay: livePhase,
    effectiveStatus,
    completedSteps,
    totalSteps,
    remainingSteps,
    currentStepIndex: task.currentStepIndex || 0,
    currentStepTitle: task.currentStepTitle || '',
    conditionNote,
    nextAction: task.nextAction || '',
    steps: Array.isArray(task.steps) ? task.steps : [],
    source: task.source || 'mcp',
    inferred: Boolean(task.inferred),
    failureReason: task.failureReason || '',
    failureDetail: task.failureDetail || '',
    lastTouchedFiles: Array.isArray(task.lastTouchedFiles) ? task.lastTouchedFiles : [],
    hasManualOverride: Boolean(override),
    updatedAtMs: task.updatedAtMs || 0
  };
}

export function formatTaskBadge(taskView) {
  const status = taskView?.effectiveStatus || 'idle';
  if (status === 'idle') {
    return { visible: false, tone: 'muted', icon: '', text: '' };
  }
  const meta = getStatusMeta(status);
  const c = taskView.completedSteps || 0;
  const t = taskView.totalSteps || 0;
  const rem = t > 0 ? Math.max(0, t - c) : 0;
  const stepFrac = t > 0 ? `${c}/${t}` : '';

  let text = meta.icon;
  if (status === 'completed') {
    text = '✓';
  } else if (status === 'crashed') {
    text = stepFrac ? `✕ 异常 ${stepFrac}` : '✕ 异常';
  } else if (status === 'needs_condition') {
    text = stepFrac ? `⏳ 待条件 ${stepFrac}` : '⏳ 待条件';
  } else if (status === 'interrupted') {
    text = stepFrac ? `⏸ ${stepFrac} 剩${rem}` : '⏸ 中断';
  } else if (status === 'unconfirmed') {
    text = stepFrac ? `⚠ ${stepFrac}` : '⚠ 待核对';
  } else if (status === 'running' || status === 'running_continuation') {
    text = stepFrac ? `● ${stepFrac}` : '● 运行中';
  } else if (status === 'awaiting_continuation') {
    text = '⟳ 补记中';
  } else if (status === 'in_progress') {
    text = stepFrac ? `◐ ${stepFrac}` : '◐ 进行中';
  } else if (status === 'paused') {
    text = stepFrac ? `⏸ ${stepFrac}` : '⏸ 暂停';
  }

  return { visible: true, tone: meta.tone, icon: meta.icon, text };
}

export function aggregateProjectTasks(project, activeTurnsForProject = []) {
  const turnsByTaskKey = new Map();
  for (const turn of activeTurnsForProject) {
    if (!turn) continue;
    const key = turn.taskKey || turn.conversationId;
    if (key) turnsByTaskKey.set(key, turn);
  }

  const taskViews = [];
  const rawTasks = project?.tasks && typeof project.tasks === 'object' ? Object.values(project.tasks) : [];
  for (const task of rawTasks) {
    const turn = turnsByTaskKey.get(task.taskKey) || (task.conversationId ? turnsByTaskKey.get(task.conversationId) : null);
    taskViews.push(buildTaskView(task, turn));
  }

  // Synthesize overlay-only live entry for an active turn whose task has not yet been persisted
  for (const turn of activeTurnsForProject) {
    if (!turn) continue;
    const key = turn.taskKey || turn.conversationId;
    if (!taskViews.some((tv) => tv.taskKey === key || (turn.conversationId && tv.conversationId === turn.conversationId))) {
      taskViews.push(buildTaskView({
        taskKey: key,
        conversationId: turn.conversationId || '',
        title: turn.conversationId || key,
        archived: false,
        status: 'idle',
        completedSteps: 0,
        totalSteps: 0,
        updatedAtMs: turn.lastActivityAtMs || turn.startedAtMs || 0
      }, turn));
    }
  }

  const activeTasks = taskViews.filter((tv) => !tv.archived);
  const trackedTasks = activeTasks.filter((tv) => tv.effectiveStatus !== 'idle');

  let completedTaskCount = 0;
  let remainingTaskCount = 0;
  const unfinishedTasks = [];
  let headlineStatus = 'idle';
  let bestPriority = -1;

  for (const tv of trackedTasks) {
    if (tv.effectiveStatus === 'completed') {
      completedTaskCount += 1;
    } else {
      remainingTaskCount += 1;
      unfinishedTasks.push(tv);
    }
    const prio = STATUS_PRIORITY[tv.effectiveStatus] ?? 0;
    if (prio > bestPriority) {
      bestPriority = prio;
      headlineStatus = tv.effectiveStatus;
    }
  }

  // Sort unfinished tasks by severity descending, then updatedAt descending
  unfinishedTasks.sort((a, b) => {
    const diff = (STATUS_PRIORITY[b.effectiveStatus] ?? 0) - (STATUS_PRIORITY[a.effectiveStatus] ?? 0);
    return diff !== 0 ? diff : (b.updatedAtMs - a.updatedAtMs);
  });

  const activeSingleTask = remainingTaskCount === 1 ? unfinishedTasks[0] : null;

  return {
    completedTaskCount,
    remainingTaskCount,
    totalTaskCount: trackedTasks.length,
    headlineStatus,
    activeSingleTask,
    unfinishedTasks,
    taskViews: taskViews.sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0))
  };
}

export function formatProjectBadge(agg, projectManualOverride = null) {
  if (projectManualOverride?.status === 'completed') {
    const total = Math.max(agg.totalTaskCount, agg.completedTaskCount);
    const label = total > 0 ? `✓ 完${total}` : '✓ 完成';
    return { visible: true, tone: 'success', icon: '✓', text: label };
  }

  if (projectManualOverride && projectManualOverride.status && projectManualOverride.status !== 'idle') {
    const meta = getStatusMeta(projectManualOverride.status);
    const countPart = agg.totalTaskCount > 0 ? ` 完${agg.completedTaskCount} 差${agg.remainingTaskCount}` : ` ${meta.label}`;
    return { visible: true, tone: meta.tone, icon: meta.icon, text: `${meta.icon}${countPart}` };
  }

  if (agg.totalTaskCount === 0 || agg.headlineStatus === 'idle') {
    return { visible: false, tone: 'muted', icon: '', text: '' };
  }

  const meta = getStatusMeta(agg.headlineStatus);
  if (agg.remainingTaskCount === 0 && agg.completedTaskCount > 0) {
    return { visible: true, tone: 'success', icon: '✓', text: `✓ 完${agg.completedTaskCount}` };
  }

  const single = agg.activeSingleTask;
  if (single && single.totalSteps > 0) {
    return {
      visible: true,
      tone: meta.tone,
      icon: meta.icon,
      text: `${meta.icon} 完${agg.completedTaskCount} 差1 · ${single.completedSteps}/${single.totalSteps}`
    };
  }

  return {
    visible: true,
    tone: meta.tone,
    icon: meta.icon,
    text: `${meta.icon} 完${agg.completedTaskCount} 差${agg.remainingTaskCount}`
  };
}

export function defaultLoadingGitStatus() {
  return {
    state: 'loading',
    badgeText: 'GH …',
    badgeTone: 'muted',
    isGitRepo: false,
    branch: '',
    detached: false,
    dirtyCount: 0,
    ahead: 0,
    behind: 0,
    upstreamRef: '',
    upstreamRemote: '',
    fetchHost: '',
    pushHost: '',
    pushDiffersFromFetch: false,
    hasAnyGitHubRemote: false,
    githubRepoSlug: '',
    stale: false,
    probeValid: false,
    probeError: '',
    checkedAtMs: 0
  };
}

export function buildSharedSnapshot({ state, discoveredWorkspaces = new Map(), gitByWorkspaceKey = new Map(), cdpStatus = { connected: false } }) {
  const allKeys = new Set();
  for (const key of Object.keys(state?.projects || {})) allKeys.add(key);
  for (const key of Object.keys(state?.registeredWorkspaces || {})) allKeys.add(key);
  for (const key of discoveredWorkspaces.keys()) allKeys.add(key);

  const turnsByWorkspace = new Map();
  for (const turn of Object.values(state?.activeTurns || {})) {
    if (!turn?.workspaceKey) continue;
    if (!turnsByWorkspace.has(turn.workspaceKey)) turnsByWorkspace.set(turn.workspaceKey, []);
    turnsByWorkspace.get(turn.workspaceKey).push(turn);
  }

  const projects = [];
  const tasksByConversationId = {};

  for (const workspaceKey of allKeys) {
    const stored = state?.projects?.[workspaceKey] || null;
    const reg = state?.registeredWorkspaces?.[workspaceKey] || null;
    const disc = discoveredWorkspaces.get(workspaceKey) || null;
    const workspacePath = stored?.workspacePath || reg?.workspacePath || disc?.workspacePath || workspaceKey;
    const displayName = stored?.displayName || reg?.displayName || disc?.displayName || displayNameFromWorkspacePath(workspacePath);
    const activeTurns = turnsByWorkspace.get(workspaceKey) || [];

    const agg = aggregateProjectTasks(stored, activeTurns);
    const hasLiveTurn = activeTurns.some((t) => t.phase === 'running' || t.phase === 'running_continuation' || t.phase === 'awaiting_continuation');
    const effectiveHeadline = hasLiveTurn
      ? agg.headlineStatus
      : (stored?.manualOverride?.status || agg.headlineStatus);
    const progressBadge = formatProjectBadge(agg, hasLiveTurn ? null : stored?.manualOverride);
    const git = gitByWorkspaceKey.get(workspaceKey) || defaultLoadingGitStatus();

    const taskViewsWithBadges = agg.taskViews.map((tv) => {
      const badge = formatTaskBadge(tv);
      const entry = { ...tv, badge, workspaceKey, workspacePath, projectDisplayName: displayName };
      if (tv.conversationId && !tv.archived && !stored?.ignored) {
        tasksByConversationId[tv.conversationId] = entry;
      }
      return entry;
    });

    projects.push({
      workspaceKey,
      workspacePath,
      displayName,
      revision: stored?.revision || 0,
      ignored: Boolean(stored?.ignored),
      hasManualOverride: Boolean(stored?.manualOverride),
      manualOverride: stored?.manualOverride || null,
      completedTaskCount: agg.completedTaskCount,
      remainingTaskCount: agg.remainingTaskCount,
      totalTaskCount: agg.totalTaskCount,
      headlineStatus: effectiveHeadline,
      progressBadge,
      git,
      tasks: taskViewsWithBadges,
      recentDiagnostics: stored?.recentDiagnostics || [],
      updatedAtMs: stored?.updatedAtMs || reg?.addedAtMs || 0
    });
  }

  projects.sort((a, b) => {
    if (a.ignored !== b.ignored) return a.ignored ? 1 : -1;
    const prioDiff = (STATUS_PRIORITY[b.headlineStatus] ?? 0) - (STATUS_PRIORITY[a.headlineStatus] ?? 0);
    if (prioDiff !== 0) return prioDiff;
    return (b.updatedAtMs || 0) - (a.updatedAtMs || 0);
  });

  return {
    generatedAtMs: Date.now(),
    cdpStatus,
    settings: state?.settings || {},
    projects,
    tasksByConversationId
  };
}
