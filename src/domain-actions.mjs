import crypto from 'node:crypto';
import { displayNameFromWorkspacePath, normalizeWorkspaceKey } from './paths.mjs';
import { DEFAULT_SETTINGS } from './store.mjs';

export const TASK_STATUSES = Object.freeze([
  'completed',
  'in_progress',
  'interrupted',
  'crashed',
  'needs_condition',
  'unconfirmed',
  'paused',
  'idle'
]);

const TASK_STATUS_SET = new Set(TASK_STATUSES);
const STEP_STATUS_SET = new Set(['done', 'in_progress', 'pending', 'skipped', 'failed', 'needs_condition']);
const MAX_RECENT_DIAGNOSTICS = 5;
const PRESERVED_COVERED_STATUSES = new Set(['completed', 'needs_condition', 'paused']);

const CRASH_REASON_RE = /error|timeout|timed_out|crash|max_steps|internal|failed|exception|oom/i;

export function isCrashTerminationReason(reason = '') {
  return CRASH_REASON_RE.test(String(reason || ''));
}

export function validateStepTuple({ status, completedSteps, totalSteps }) {
  if (!TASK_STATUS_SET.has(status)) {
    return { ok: false, code: 'INVALID_STATUS', message: `Unsupported status: ${status}` };
  }
  if (!Number.isInteger(completedSteps) || !Number.isInteger(totalSteps) || completedSteps < 0 || totalSteps < 0) {
    return { ok: false, code: 'INVALID_STEP_RANGE', message: 'completedSteps and totalSteps must be non-negative integers' };
  }
  if (totalSteps === 0 && completedSteps !== 0) {
    return { ok: false, code: 'INVALID_STEP_RANGE', message: 'completedSteps must be 0 when totalSteps is 0' };
  }
  if (totalSteps > 0 && completedSteps > totalSteps) {
    return { ok: false, code: 'INVALID_STEP_RANGE', message: `completedSteps (${completedSteps}) cannot exceed totalSteps (${totalSteps})` };
  }
  if (status === 'completed' && totalSteps > 0 && completedSteps !== totalSteps) {
    return {
      ok: false,
      code: 'INCONSISTENT_COMPLETED_STEPS',
      message: `Completed status requires completedSteps === totalSteps (${completedSteps}/${totalSteps})`
    };
  }
  return { ok: true };
}

function sanitizeSteps(steps) {
  if (!Array.isArray(steps)) return [];
  const out = [];
  for (const item of steps.slice(0, 64)) {
    if (!item || typeof item !== 'object') continue;
    const title = String(item.title || '').trim().slice(0, 200);
    if (!title) continue;
    const rawStatus = String(item.status || 'pending').trim().toLowerCase();
    const status = STEP_STATUS_SET.has(rawStatus) ? rawStatus : 'pending';
    out.push({ title, status });
  }
  return out;
}

export function pushProjectDiagnostic(project, entry) {
  if (!project) return;
  if (!Array.isArray(project.recentDiagnostics)) project.recentDiagnostics = [];
  project.recentDiagnostics.push({
    ts: entry.ts ?? Date.now(),
    logicalTurnId: entry.logicalTurnId || '',
    code: entry.code || 'diagnostic',
    detail: String(entry.detail || '').slice(0, 300)
  });
  if (project.recentDiagnostics.length > MAX_RECENT_DIAGNOSTICS) {
    project.recentDiagnostics = project.recentDiagnostics.slice(-MAX_RECENT_DIAGNOSTICS);
  }
}

export function ensureProject(state, workspacePath, opts = {}) {
  const workspaceKey = normalizeWorkspaceKey(workspacePath);
  if (!workspaceKey) return null;
  const now = opts.now ?? Date.now();
  let project = state.projects[workspaceKey];
  if (!project) {
    project = {
      revision: 0,
      workspaceKey,
      workspacePath: String(workspacePath).trim(),
      displayName: String(opts.displayName || displayNameFromWorkspacePath(workspacePath) || workspaceKey).trim(),
      ignored: false,
      manualOverride: null,
      tasks: {},
      recentDiagnostics: [],
      updatedAtMs: now
    };
    state.projects[workspaceKey] = project;
  } else {
    if (!project.tasks || typeof project.tasks !== 'object') project.tasks = {};
    if (!Array.isArray(project.recentDiagnostics)) project.recentDiagnostics = [];
    if (opts.displayName && !project.displayName) project.displayName = String(opts.displayName).trim();
  }
  return project;
}

function ensureTask(project, taskKey, { conversationId = '', title = '', now = Date.now() } = {}) {
  let task = project.tasks[taskKey];
  if (!task) {
    task = {
      taskKey,
      conversationId: conversationId || '',
      title: String(title || taskKey).trim().slice(0, 160),
      archived: false,
      status: 'idle',
      completedSteps: 0,
      totalSteps: 0,
      currentStepIndex: 0,
      currentStepTitle: '',
      conditionNote: '',
      nextAction: '',
      steps: [],
      source: 'system',
      inferred: false,
      failureReason: '',
      failureDetail: '',
      lastCheckpointId: '',
      lastLogicalTurnId: '',
      lastTouchedFiles: [],
      manualOverride: null,
      updatedAtMs: now
    };
    project.tasks[taskKey] = task;
  } else {
    if (conversationId && !task.conversationId) task.conversationId = conversationId;
    if (title) task.title = String(title).trim().slice(0, 160);
  }
  return task;
}

export function commitCheckpoint(state, params) {
  const now = params.now ?? Date.now();
  const workspaceKey = normalizeWorkspaceKey(params.workspacePath);
  if (!workspaceKey) {
    return { ok: false, code: 'INVALID_WORKSPACE', message: 'workspacePath is required' };
  }

  const check = validateStepTuple({
    status: params.status,
    completedSteps: params.completedSteps,
    totalSteps: params.totalSteps
  });
  if (!check.ok) return check;

  const project = ensureProject(state, params.workspacePath, { now });
  const activeTurn = params.activeTurn || null;

  // Enforce uniform project revision fence for turn-bound commits
  if (activeTurn && Number.isInteger(activeTurn.expectedProjectRevision) && project.revision !== activeTurn.expectedProjectRevision) {
    pushProjectDiagnostic(project, {
      ts: now,
      logicalTurnId: activeTurn.logicalTurnId,
      code: 'superseded_checkpoint_rejected',
      detail: `Rejected stale checkpoint (expected rev ${activeTurn.expectedProjectRevision}, current rev ${project.revision})`
    });
    return {
      ok: false,
      code: 'STALE_PROJECT_REVISION',
      message: `Project revision advanced (${activeTurn.expectedProjectRevision} -> ${project.revision})`,
      currentRevision: project.revision
    };
  }

  const taskKey = String(params.taskKey || activeTurn?.taskKey || params.conversationId || 'default').trim();
  const task = ensureTask(project, taskKey, {
    conversationId: params.conversationId || activeTurn?.conversationId || '',
    title: params.taskTitle || params.currentStepTitle || taskKey,
    now
  });

  const checkpointId = `chk_${crypto.randomBytes(6).toString('hex')}`;
  const currentStepIndex = params.totalSteps > 0
    ? (params.status === 'completed' ? params.totalSteps : Math.min(params.totalSteps, params.completedSteps + 1))
    : 0;

  task.status = params.status;
  task.completedSteps = params.completedSteps;
  task.totalSteps = params.totalSteps;
  task.currentStepIndex = currentStepIndex;
  task.currentStepTitle = String(params.currentStepTitle || '').trim().slice(0, 200);
  task.conditionNote = params.status === 'needs_condition'
    ? String(params.conditionNote || params.currentStepTitle || '等待前置条件满足').trim().slice(0, 300)
    : String(params.conditionNote || '').trim().slice(0, 300);
  task.nextAction = String(params.nextAction || '').trim().slice(0, 300);
  if (Array.isArray(params.steps)) {
    task.steps = sanitizeSteps(params.steps);
  }
  task.source = params.source || 'mcp';
  task.inferred = Boolean(params.inferred);
  task.failureReason = String(params.failureReason || '').trim().slice(0, 120);
  task.failureDetail = String(params.failureDetail || '').trim().slice(0, 300);
  task.lastCheckpointId = checkpointId;
  if (activeTurn?.logicalTurnId) task.lastLogicalTurnId = activeTurn.logicalTurnId;
  if (Array.isArray(params.touchedFiles)) {
    task.lastTouchedFiles = params.touchedFiles.slice(0, 10);
  } else if (Array.isArray(activeTurn?.touchedFiles) && activeTurn.touchedFiles.length > 0) {
    task.lastTouchedFiles = activeTurn.touchedFiles.slice(0, 10);
  }
  task.updatedAtMs = now;

  // Clear manual 'completed' override ONLY when a genuinely newer substantive turn commits in_progress
  if (activeTurn && activeTurn.substantiveWork && params.status === 'in_progress') {
    if (project.manualOverride?.status === 'completed' && activeTurn.startedAtMs > project.manualOverride.setAtMs) {
      project.manualOverride = null;
    }
    if (task.manualOverride?.status === 'completed' && activeTurn.startedAtMs > task.manualOverride.setAtMs) {
      task.manualOverride = null;
    }
  }

  project.revision += 1;
  project.updatedAtMs = now;

  const coveredWorkRevision = activeTurn ? (activeTurn.workRevision || 0) : 0;
  if (activeTurn) {
    activeTurn.checkpointedWorkRevision = Math.max(activeTurn.checkpointedWorkRevision || 0, coveredWorkRevision);
    activeTurn.expectedProjectRevision = project.revision;
    activeTurn.taskKey = taskKey;
  }

  return {
    ok: true,
    checkpointId,
    workspaceKey,
    taskKey,
    projectRevision: project.revision,
    coveredWorkRevision
  };
}

export function resolveAbnormalOutcome(state, activeTurn, { terminationReason = '', isCrash = false, fallback = null, detail = '', now = Date.now() } = {}) {
  const workspaceKey = activeTurn?.workspaceKey || '';
  if (!workspaceKey || !state.projects[workspaceKey] && !activeTurn?.workspacePath) {
    return { updatedProject: false, outcomeStatus: 'idle' };
  }
  const project = ensureProject(state, activeTurn.workspacePath || workspaceKey, { now });
  if (project.ignored) {
    return { updatedProject: false, outcomeStatus: 'ignored' };
  }

  // Revision fence: superseded turn never clobbers newer project state
  if (Number.isInteger(activeTurn.expectedProjectRevision) && project.revision !== activeTurn.expectedProjectRevision) {
    pushProjectDiagnostic(project, {
      ts: now,
      logicalTurnId: activeTurn.logicalTurnId,
      code: 'stale_fallback_superseded',
      detail: `Ignored obsolete abnormal fallback (${terminationReason}) at rev ${activeTurn.expectedProjectRevision} < ${project.revision}`
    });
    return { updatedProject: false, outcomeStatus: 'superseded' };
  }

  const taskKey = activeTurn.taskKey || activeTurn.conversationId || 'default';
  const existingTask = project.tasks[taskKey] || null;
  const fullyCovered = (activeTurn.checkpointedWorkRevision || 0) >= (activeTurn.workRevision || 0) && (activeTurn.checkpointedWorkRevision || 0) > 0;

  if (fullyCovered && existingTask && PRESERVED_COVERED_STATUSES.has(existingTask.status)) {
    pushProjectDiagnostic(project, {
      ts: now,
      logicalTurnId: activeTurn.logicalTurnId,
      code: 'abnormal_after_covered_checkpoint',
      detail: `Preserved ${existingTask.status} on ${taskKey} despite ${terminationReason || 'abnormal_exit'}`
    });
    return { updatedProject: false, outcomeStatus: existingTask.status };
  }

  const targetStatus = (isCrash || isCrashTerminationReason(terminationReason)) ? 'crashed' : 'interrupted';
  const task = ensureTask(project, taskKey, {
    conversationId: activeTurn.conversationId || '',
    title: existingTask?.title || fallback?.currentStepTitle || taskKey,
    now
  });

  const useFallbackSteps = fallback && Number.isInteger(fallback.totalSteps) && fallback.totalSteps > 0;
  const completedSteps = useFallbackSteps
    ? Math.min(fallback.completedSteps, fallback.totalSteps)
    : (existingTask?.completedSteps || 0);
  const totalSteps = useFallbackSteps
    ? fallback.totalSteps
    : (existingTask?.totalSteps || 0);

  task.status = targetStatus;
  task.completedSteps = completedSteps;
  task.totalSteps = totalSteps;
  task.currentStepIndex = totalSteps > 0 ? Math.min(totalSteps, completedSteps + 1) : 0;
  if (fallback?.currentStepTitle) task.currentStepTitle = String(fallback.currentStepTitle).slice(0, 200);
  if (Array.isArray(fallback?.steps) && fallback.steps.length > 0) task.steps = sanitizeSteps(fallback.steps);
  if (useFallbackSteps) {
    task.source = fallback.source || 'transcript_fallback';
    task.inferred = true;
  }
  task.failureReason = String(terminationReason || (targetStatus === 'crashed' ? 'abnormal_exit' : 'interrupted')).slice(0, 120);
  task.failureDetail = String(detail || (targetStatus === 'crashed' ? `异常退出 (${task.failureReason})` : `任务中断 (${task.failureReason})`)).slice(0, 300);
  task.lastLogicalTurnId = activeTurn.logicalTurnId || '';
  if (Array.isArray(activeTurn.touchedFiles) && activeTurn.touchedFiles.length > 0) {
    task.lastTouchedFiles = activeTurn.touchedFiles.slice(0, 10);
  }
  task.updatedAtMs = now;

  project.revision += 1;
  project.updatedAtMs = now;
  activeTurn.expectedProjectRevision = project.revision;

  return { updatedProject: true, outcomeStatus: targetStatus };
}

export function applyManualAction(state, action) {
  const now = action?.now ?? Date.now();
  const type = action?.type;

  if (type === 'update_settings') {
    const patch = action.settings && typeof action.settings === 'object' ? action.settings : {};
    const next = { ...DEFAULT_SETTINGS, ...(state.settings || {}) };
    if (typeof patch.enforceStopCheckpoint === 'boolean') next.enforceStopCheckpoint = patch.enforceStopCheckpoint;
    if (typeof patch.showConversationBadges === 'boolean') next.showConversationBadges = patch.showConversationBadges;
    for (const key of ['continuationGraceMs', 'continuationRunMaxIdleMs', 'staleRunningMs', 'maxTurnLifetimeMs']) {
      if (Number.isInteger(patch[key]) && patch[key] >= 5_000 && patch[key] <= 86_400_000) {
        next[key] = patch[key];
      }
    }
    state.settings = next;
    return { ok: true, settings: next };
  }

  const workspacePath = String(action?.workspacePath || '').trim();
  const workspaceKey = normalizeWorkspaceKey(workspacePath);
  if (!workspaceKey) {
    return { ok: false, code: 'INVALID_WORKSPACE', message: 'Valid workspacePath is required' };
  }

  if (type === 'register_workspace') {
    state.registeredWorkspaces[workspaceKey] = {
      workspaceKey,
      workspacePath,
      displayName: String(action.displayName || displayNameFromWorkspacePath(workspacePath) || workspaceKey).trim(),
      source: String(action.source || 'aux_manual'),
      addedAtMs: state.registeredWorkspaces[workspaceKey]?.addedAtMs ?? now
    };
    const project = ensureProject(state, workspacePath, { displayName: action.displayName, now });
    return { ok: true, workspaceKey, projectRevision: project.revision };
  }

  const project = ensureProject(state, workspacePath, { now });

  if (type === 'set_ignored') {
    project.ignored = Boolean(action.ignored);
    project.revision += 1;
    project.updatedAtMs = now;
    return { ok: true, workspaceKey, projectRevision: project.revision };
  }

  if (type === 'set_task_archived') {
    const taskKey = String(action.taskKey || '').trim();
    if (!taskKey || !project.tasks[taskKey]) {
      return { ok: false, code: 'TASK_NOT_FOUND', message: `Task ${taskKey} not found` };
    }
    project.tasks[taskKey].archived = Boolean(action.archived);
    project.tasks[taskKey].updatedAtMs = now;
    project.revision += 1;
    project.updatedAtMs = now;
    return { ok: true, workspaceKey, projectRevision: project.revision };
  }

  if (type === 'clear_manual_override') {
    if (action.taskKey) {
      const task = project.tasks[action.taskKey];
      if (!task) return { ok: false, code: 'TASK_NOT_FOUND', message: `Task ${action.taskKey} not found` };
      task.manualOverride = null;
      task.updatedAtMs = now;
    } else {
      project.manualOverride = null;
    }
    project.revision += 1;
    project.updatedAtMs = now;
    return { ok: true, workspaceKey, projectRevision: project.revision };
  }

  if (type === 'set_manual_status') {
    const status = String(action.status || '').trim();
    if (!TASK_STATUS_SET.has(status)) {
      return { ok: false, code: 'INVALID_STATUS', message: `Unsupported status: ${status}` };
    }
    const note = String(action.note || '').trim().slice(0, 300);
    const conditionNote = status === 'needs_condition'
      ? String(action.conditionNote || note || '等待前置条件满足').trim().slice(0, 300)
      : '';

    if (action.taskKey) {
      const task = ensureTask(project, String(action.taskKey).trim(), { title: action.title, now });
      const totalSteps = task.totalSteps || 0;
      const completedSteps = status === 'completed'
        ? (totalSteps > 0 ? totalSteps : 0)
        : (task.completedSteps || 0);
      task.manualOverride = {
        status,
        completedSteps,
        totalSteps,
        conditionNote,
        note,
        setAtMs: now
      };
      task.updatedAtMs = now;
    } else {
      project.manualOverride = {
        status,
        conditionNote,
        note,
        setAtMs: now
      };
    }
    project.revision += 1;
    project.updatedAtMs = now;
    return { ok: true, workspaceKey, projectRevision: project.revision };
  }

  if (type === 'set_manual_steps') {
    const completedSteps = action.completedSteps;
    const totalSteps = action.totalSteps;
    const status = String(action.status || (totalSteps > 0 && completedSteps === totalSteps ? 'completed' : 'in_progress')).trim();
    const check = validateStepTuple({ status, completedSteps, totalSteps });
    if (!check.ok) return check;

    const taskKey = String(action.taskKey || 'manual').trim();
    const task = ensureTask(project, taskKey, { title: action.title || '手工任务', now });
    const note = String(action.note || '').trim().slice(0, 300);
    const conditionNote = status === 'needs_condition'
      ? String(action.conditionNote || note || '等待前置条件满足').trim().slice(0, 300)
      : '';

    task.manualOverride = {
      status,
      completedSteps,
      totalSteps,
      conditionNote,
      note,
      setAtMs: now
    };
    if (action.title) task.title = String(action.title).trim().slice(0, 160);
    task.updatedAtMs = now;
    project.revision += 1;
    project.updatedAtMs = now;
    return { ok: true, workspaceKey, taskKey, projectRevision: project.revision };
  }

  return { ok: false, code: 'UNKNOWN_ACTION', message: `Unsupported action: ${type}` };
}
