import { displayNameFromWorkspacePath } from './paths.mjs';
import { aggregateProject, classifyTask, statusRank } from './status-classifier.mjs';

const STATUS_META = Object.freeze({
  crashed: { icon: '✕', tone: 'error', label: '异常退出' },
  needs_condition: { icon: '⏳', tone: 'condition', label: '待条件' },
  interrupted: { icon: '⏸', tone: 'warning', label: '中断' },
  running: { icon: '●', tone: 'primary', label: '运行中' },
  in_progress: { icon: '◐', tone: 'primary', label: '进行中' },
  paused: { icon: '◐', tone: 'muted', label: '已暂停' },
  unknown: { icon: '？', tone: 'muted', label: '待确认' },
  completed: { icon: '✓', tone: 'success', label: '已完成' },
  idle: { icon: '', tone: 'muted', label: '空闲' }
});

export function getStatusMeta(status) {
  return STATUS_META[status] || STATUS_META.idle;
}

export function formatTaskBadge(task) {
  const status = task?.effectiveStatus || 'idle';
  if (status === 'idle') {
    return { visible: false, tone: 'muted', icon: '', text: '' };
  }
  const meta = getStatusMeta(status);
  const c = task.completedSteps || 0;
  const t = task.totalSteps || 0;
  const rem = Number.isInteger(task.remainingSteps) ? task.remainingSteps : (t > 0 ? Math.max(0, t - c) : 0);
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
  } else if (status === 'running') {
    text = stepFrac ? `● ${stepFrac}` : '● 运行中';
  } else if (status === 'in_progress') {
    text = stepFrac ? `◐ ${stepFrac}` : '◐ 进行中';
  } else if (status === 'paused') {
    text = stepFrac ? `◐ ${stepFrac}` : '◐ 暂停';
  } else if (status === 'unknown') {
    text = stepFrac ? `？ ${stepFrac}` : '？';
  }

  return { visible: true, tone: meta.tone, icon: meta.icon, text };
}

export function formatProjectBadge(agg) {
  if (!agg) return { visible: false, tone: 'muted', icon: '', text: '' };

  if (agg.projectOverrideActive && agg.projectOverride?.status === 'completed') {
    const label = agg.totalVisibleTasks > 0 ? `✓ 完${agg.totalVisibleTasks}` : '✓ 完成';
    return { visible: true, tone: 'success', icon: '✓', text: label };
  }

  if (agg.projectOverrideActive && agg.projectOverride?.status && agg.projectOverride.status !== 'idle') {
    const meta = getStatusMeta(agg.projectOverride.status);
    const countPart = agg.totalVisibleTasks > 0
      ? ` 完${agg.completedTaskCount} 差${agg.remainingTaskCount}`
      : ` ${meta.label}`;
    return { visible: true, tone: meta.tone, icon: meta.icon, text: `${meta.icon}${countPart}` };
  }

  if (agg.totalVisibleTasks === 0 || agg.headlineStatus === 'idle') {
    return { visible: false, tone: 'muted', icon: '', text: '' };
  }

  const meta = getStatusMeta(agg.headlineStatus);
  if (agg.remainingTaskCount === 0 && agg.unknownTaskCount === 0 && agg.completedTaskCount > 0) {
    return { visible: true, tone: 'success', icon: '✓', text: `✓ 完${agg.completedTaskCount}` };
  }

  if (agg.remainingTaskCount === 0 && agg.unknownTaskCount > 0) {
    return {
      visible: true,
      tone: 'muted',
      icon: '？',
      text: `？ 完${agg.completedTaskCount} 未确${agg.unknownTaskCount}`
    };
  }

  const single = agg.singleRemainingTask;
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

export function buildSharedSnapshot({
  overrides = {},
  discoveredWorkspaces = new Map(),
  nativeConversationsByWorkspace = new Map(),
  stepInfoByConversationId = new Map(),
  gitByWorkspaceKey = new Map(),
  cdpStatus = { connected: false },
  scanCoverage = null
}) {
  const allKeys = new Set();
  for (const key of discoveredWorkspaces.keys()) allKeys.add(key);
  for (const key of nativeConversationsByWorkspace.keys()) allKeys.add(key);
  for (const key of Object.keys(overrides?.registeredWorkspaces || {})) allKeys.add(key);
  for (const key of Object.keys(overrides?.projectOverrides || {})) allKeys.add(key);
  for (const key of Object.keys(overrides?.ignoredWorkspaces || {})) allKeys.add(key);

  const projects = [];
  const tasksByConversationId = {};

  for (const workspaceKey of allKeys) {
    const reg = overrides?.registeredWorkspaces?.[workspaceKey] || null;
    const disc = discoveredWorkspaces.get(workspaceKey) || null;
    const workspacePath = disc?.workspacePath || reg?.workspacePath || workspaceKey;
    const displayName = disc?.displayName || reg?.displayName || displayNameFromWorkspacePath(workspacePath) || workspaceKey;
    const ignored = Boolean(overrides?.ignoredWorkspaces?.[workspaceKey]);

    const rawConvs = nativeConversationsByWorkspace.get(workspaceKey) || [];
    const classifiedTasks = rawConvs.map((conv) => {
      const cid = String(conv.id || conv.conversationId || '');
      const stepInfo = conv.liveStepInfo || stepInfoByConversationId.get(cid) || null;
      const taskOverride = overrides?.taskOverrides?.[cid] || null;
      const archived = Boolean(overrides?.archivedTasks?.[cid] || conv.archived);
      return classifyTask({
        conversationId: cid,
        title: conv.title || cid,
        nativeSummary: conv,
        stepInfo,
        taskOverride,
        archived
      });
    });

    const projectOverride = overrides?.projectOverrides?.[workspaceKey] || null;
    const agg = aggregateProject({
      workspaceKey,
      workspacePath,
      displayName,
      tasks: classifiedTasks,
      projectOverride,
      ignored
    });

    const progressBadge = formatProjectBadge(agg);
    const git = gitByWorkspaceKey.get(workspaceKey) || defaultLoadingGitStatus();

    const tasksWithBadges = agg.tasks.map((tv) => {
      const badge = formatTaskBadge(tv);
      const entry = { ...tv, badge, workspaceKey, workspacePath, projectDisplayName: displayName };
      if (tv.conversationId && !tv.archived && !ignored) {
        tasksByConversationId[tv.conversationId] = entry;
      }
      return entry;
    });

    projects.push({
      workspaceKey,
      workspacePath,
      displayName,
      ignored,
      hasManualOverride: agg.projectOverrideActive,
      manualOverride: agg.projectOverride,
      projectOverrideSuspendedReason: agg.projectOverrideSuspendedReason,
      totalVisibleTasks: agg.totalVisibleTasks,
      completedTaskCount: agg.completedTaskCount,
      remainingTaskCount: agg.remainingTaskCount,
      unknownTaskCount: agg.unknownTaskCount,
      headlineStatus: agg.headlineStatus,
      progressBadge,
      git,
      tasks: tasksWithBadges,
      updatedAtMs: agg.updatedAtMs || reg?.addedAtMs || 0
    });
  }

  projects.sort((a, b) => {
    if (a.ignored !== b.ignored) return a.ignored ? 1 : -1;
    const diff = statusRank(b.headlineStatus) - statusRank(a.headlineStatus);
    if (diff !== 0) return diff;
    return (b.updatedAtMs || 0) - (a.updatedAtMs || 0);
  });

  let noCdpNotice = '';
  if (!cdpStatus?.connected) {
    const coverageHint = scanCoverage && !scanCoverage.complete
      ? `（正在增量索引本地会话库 ${scanCoverage.indexedDbCount}/${scanCoverage.totalDbCount}…）`
      : '';
    noCdpNotice = `当前未连接 Antigravity 调试端口（CDP）：自动发现已覆盖含本地会话记录的项目${coverageHint}；从未发起对话的空项目可点击上方“+ 添加本地项目目录”纳入监控。`;
  }

  return {
    generatedAtMs: Date.now(),
    cdpStatus,
    capabilities: cdpStatus?.capabilities || null,
    scanCoverage: scanCoverage || null,
    noCdpNotice,
    settings: overrides?.settings || {},
    projects,
    tasksByConversationId
  };
}
