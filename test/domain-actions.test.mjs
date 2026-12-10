import test from 'node:test';
import assert from 'node:assert/strict';

import { createEmptyState } from '../src/store.mjs';
import {
  TASK_STATUSES,
  validateStepTuple,
  ensureProject,
  commitCheckpoint,
  resolveAbnormalOutcome,
  applyManualAction
} from '../src/domain-actions.mjs';
import {
  aggregateProjectTasks,
  formatProjectBadge,
  formatTaskBadge,
  buildSharedSnapshot
} from '../src/view-model.mjs';

test('validateStepTuple enforces 0/0, bounded range, completed consistency, and 8 statuses', () => {
  assert.deepEqual(TASK_STATUSES, [
    'completed', 'in_progress', 'interrupted', 'crashed', 'needs_condition', 'unconfirmed', 'paused', 'idle'
  ]);

  assert.equal(validateStepTuple({ status: 'completed', completedSteps: 0, totalSteps: 0 }).ok, true);
  assert.equal(validateStepTuple({ status: 'in_progress', completedSteps: 0, totalSteps: 0 }).ok, true);
  assert.equal(validateStepTuple({ status: 'needs_condition', completedSteps: 2, totalSteps: 5 }).ok, true);
  assert.equal(validateStepTuple({ status: 'crashed', completedSteps: 3, totalSteps: 7 }).ok, true);

  const errZeroTotal = validateStepTuple({ status: 'in_progress', completedSteps: 8, totalSteps: 0 });
  assert.equal(errZeroTotal.ok, false);
  assert.equal(errZeroTotal.code, 'INVALID_STEP_RANGE');

  const errOverflow = validateStepTuple({ status: 'in_progress', completedSteps: 8, totalSteps: 5 });
  assert.equal(errOverflow.ok, false);
  assert.equal(errOverflow.code, 'INVALID_STEP_RANGE');

  const errCompletedPartial = validateStepTuple({ status: 'completed', completedSteps: 3, totalSteps: 7 });
  assert.equal(errCompletedPartial.ok, false);
  assert.equal(errCompletedPartial.code, 'INCONSISTENT_COMPLETED_STEPS');

  const errBadStatus = validateStepTuple({ status: 'unknown_status', completedSteps: 0, totalSteps: 0 });
  assert.equal(errBadStatus.ok, false);
  assert.equal(errBadStatus.code, 'INVALID_STATUS');
});

test('multi-task project aggregation counts completed vs remaining and prioritizes crashed > needs_condition > interrupted', () => {
  const state = createEmptyState(1000);
  const ws = 'D:\\Project\\demo';

  commitCheckpoint(state, {
    workspacePath: ws,
    taskKey: 't1',
    taskTitle: 'Design',
    status: 'completed',
    completedSteps: 4,
    totalSteps: 4,
    currentStepTitle: 'Done',
    now: 1100
  });
  commitCheckpoint(state, {
    workspacePath: ws,
    taskKey: 't2',
    taskTitle: 'Git module',
    status: 'completed',
    completedSteps: 3,
    totalSteps: 3,
    currentStepTitle: 'Done',
    now: 1200
  });
  commitCheckpoint(state, {
    workspacePath: ws,
    taskKey: 't3',
    taskTitle: 'CDP debug',
    status: 'crashed',
    completedSteps: 3,
    totalSteps: 7,
    currentStepTitle: 'Hook fiber',
    failureReason: 'api_error',
    now: 1300
  });

  const project = state.projects['d:/project/demo'];
  const agg1 = aggregateProjectTasks(project, []);
  assert.equal(agg1.completedTaskCount, 2);
  assert.equal(agg1.remainingTaskCount, 1);
  assert.equal(agg1.headlineStatus, 'crashed');
  const badge1 = formatProjectBadge(agg1, project.manualOverride);
  assert.equal(badge1.text, '✕ 完2 差1 · 3/7');
  assert.equal(badge1.tone, 'error');

  // Add a 2nd unfinished task with needs_condition
  commitCheckpoint(state, {
    workspacePath: ws,
    taskKey: 't4',
    taskTitle: 'Pay callback',
    status: 'needs_condition',
    completedSteps: 2,
    totalSteps: 5,
    currentStepTitle: 'Verify cert',
    conditionNote: '需要微信沙箱证书',
    now: 1400
  });
  const agg2 = aggregateProjectTasks(project, []);
  assert.equal(agg2.completedTaskCount, 2);
  assert.equal(agg2.remainingTaskCount, 2);
  assert.equal(agg2.headlineStatus, 'crashed');
  assert.equal(formatProjectBadge(agg2, project.manualOverride).text, '✕ 完2 差2');

  // Archive crashed task t3 -> headline drops to needs_condition, single remaining shows 2/5
  applyManualAction(state, { type: 'set_task_archived', workspacePath: ws, taskKey: 't3', archived: true, now: 1500 });
  const agg3 = aggregateProjectTasks(project, []);
  assert.equal(agg3.completedTaskCount, 2);
  assert.equal(agg3.remainingTaskCount, 1);
  assert.equal(agg3.headlineStatus, 'needs_condition');
  assert.equal(formatProjectBadge(agg3, project.manualOverride).text, '⏳ 完2 差1 · 2/5');

  // Complete t4 -> all completed badge
  commitCheckpoint(state, {
    workspacePath: ws,
    taskKey: 't4',
    status: 'completed',
    completedSteps: 5,
    totalSteps: 5,
    currentStepTitle: 'All green',
    now: 1600
  });
  const agg4 = aggregateProjectTasks(project, []);
  assert.equal(agg4.completedTaskCount, 3);
  assert.equal(agg4.remainingTaskCount, 0);
  assert.equal(agg4.headlineStatus, 'completed');
  assert.equal(formatProjectBadge(agg4, project.manualOverride).text, '✓ 完3');
});

test('formatTaskBadge formats all task states clearly including crashed, needs_condition, interrupted, running vs in_progress', () => {
  assert.equal(formatTaskBadge({ effectiveStatus: 'completed', completedSteps: 4, totalSteps: 4 }).text, '✓');
  assert.equal(formatTaskBadge({ effectiveStatus: 'crashed', completedSteps: 3, totalSteps: 7 }).text, '✕ 异常 3/7');
  assert.equal(formatTaskBadge({ effectiveStatus: 'needs_condition', completedSteps: 2, totalSteps: 5 }).text, '⏳ 待条件 2/5');
  assert.equal(formatTaskBadge({ effectiveStatus: 'interrupted', completedSteps: 3, totalSteps: 7 }).text, '⏸ 3/7 剩4');
  assert.equal(formatTaskBadge({ effectiveStatus: 'unconfirmed', completedSteps: 0, totalSteps: 0 }).text, '⚠ 待核对');
  assert.equal(formatTaskBadge({ effectiveStatus: 'running', completedSteps: 2, totalSteps: 5 }).text, '● 2/5');
  assert.equal(formatTaskBadge({ effectiveStatus: 'in_progress', completedSteps: 2, totalSteps: 5 }).text, '◐ 2/5');
});

test('one-click manual completion preserves original saved steps and restores cleanly', () => {
  const state = createEmptyState(1000);
  const ws = 'D:\\Project\\demo';
  commitCheckpoint(state, {
    workspacePath: ws,
    taskKey: 'conv-1',
    status: 'interrupted',
    completedSteps: 3,
    totalSteps: 7,
    currentStepTitle: 'Step 4',
    now: 1100
  });

  const res = applyManualAction(state, {
    type: 'set_manual_status',
    workspacePath: ws,
    taskKey: 'conv-1',
    status: 'completed',
    now: 1200
  });
  assert.equal(res.ok, true);

  const task = state.projects['d:/project/demo'].tasks['conv-1'];
  assert.equal(task.completedSteps, 3);
  assert.equal(task.totalSteps, 7);
  assert.deepEqual(task.manualOverride.completedSteps, 7);
  assert.deepEqual(task.manualOverride.totalSteps, 7);
  assert.equal(task.manualOverride.status, 'completed');

  applyManualAction(state, {
    type: 'clear_manual_override',
    workspacePath: ws,
    taskKey: 'conv-1',
    now: 1300
  });
  assert.equal(task.manualOverride, null);
  assert.equal(task.completedSteps, 3);
  assert.equal(task.status, 'interrupted');
});

test('ignored flag persists across ensureProject and revision fence rejects stale turns', () => {
  const state = createEmptyState(1000);
  const ws = 'D:\\Project\\demo';
  const proj = ensureProject(state, ws, { now: 1000 });
  const initialRev = proj.revision;

  applyManualAction(state, { type: 'set_ignored', workspacePath: ws, ignored: true, now: 1100 });
  assert.equal(ensureProject(state, ws, { now: 1200 }).ignored, true);
  applyManualAction(state, { type: 'set_ignored', workspacePath: ws, ignored: false, now: 1250 });

  // Stale activeTurn with older expectedProjectRevision is rejected by commitCheckpoint
  const staleTurn = {
    logicalTurnId: 'lt-stale',
    conversationId: 'c1',
    taskKey: 'c1',
    workspaceKey: 'd:/project/demo',
    startedAtMs: 1050,
    expectedProjectRevision: initialRev,
    workRevision: 1,
    checkpointedWorkRevision: 0,
    substantiveWork: true
  };
  const rejected = commitCheckpoint(state, {
    workspacePath: ws,
    taskKey: 'c1',
    status: 'in_progress',
    completedSteps: 1,
    totalSteps: 3,
    currentStepTitle: 'Late write',
    activeTurn: staleTurn,
    now: 1300
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, 'STALE_PROJECT_REVISION');
  assert.ok(state.projects['d:/project/demo'].recentDiagnostics.length >= 1);

  // Fresh activeTurn matching current revision succeeds and advances expectedProjectRevision
  const freshTurn = {
    ...staleTurn,
    logicalTurnId: 'lt-fresh',
    startedAtMs: 1400,
    expectedProjectRevision: state.projects['d:/project/demo'].revision
  };
  const okRes = commitCheckpoint(state, {
    workspacePath: ws,
    taskKey: 'c1',
    status: 'in_progress',
    completedSteps: 1,
    totalSteps: 3,
    currentStepTitle: 'Fresh step',
    activeTurn: freshTurn,
    now: 1450
  });
  assert.equal(okRes.ok, true);
  assert.equal(freshTurn.expectedProjectRevision, okRes.projectRevision);
});

test('manual completed override is cleared only by a genuinely newer substantive turn committing in_progress', () => {
  const state = createEmptyState(1000);
  const ws = 'D:\\Project\\demo';
  commitCheckpoint(state, {
    workspacePath: ws,
    taskKey: 'c1',
    status: 'in_progress',
    completedSteps: 2,
    totalSteps: 4,
    currentStepTitle: 'S2',
    now: 1100
  });
  applyManualAction(state, { type: 'set_manual_status', workspacePath: ws, status: 'completed', now: 1200 });
  const proj = state.projects['d:/project/demo'];
  assert.equal(proj.manualOverride.status, 'completed');

  const newTurn = {
    logicalTurnId: 'lt-new',
    conversationId: 'c1',
    taskKey: 'c1',
    workspaceKey: 'd:/project/demo',
    startedAtMs: 1300,
    expectedProjectRevision: proj.revision,
    workRevision: 1,
    checkpointedWorkRevision: 0,
    substantiveWork: true
  };
  const res = commitCheckpoint(state, {
    workspacePath: ws,
    taskKey: 'c1',
    status: 'in_progress',
    completedSteps: 3,
    totalSteps: 4,
    currentStepTitle: 'S3',
    activeTurn: newTurn,
    now: 1350
  });
  assert.equal(res.ok, true);
  assert.equal(proj.manualOverride, null);
});

test('resolveAbnormalOutcome distinguishes crashed vs interrupted and preserves covered completed/needs_condition/paused', () => {
  const state = createEmptyState(1000);
  const ws = 'D:\\Project\\demo';
  const proj = ensureProject(state, ws, { now: 1000 });

  // Covered needs_condition preserved on crash/cancel
  const turnA = {
    logicalTurnId: 'lt-a',
    conversationId: 'ca',
    taskKey: 'ca',
    workspaceKey: 'd:/project/demo',
    startedAtMs: 1100,
    expectedProjectRevision: proj.revision,
    workRevision: 2,
    checkpointedWorkRevision: 2,
    substantiveWork: true,
    touchedFiles: ['a.js']
  };
  commitCheckpoint(state, {
    workspacePath: ws,
    taskKey: 'ca',
    status: 'needs_condition',
    completedSteps: 1,
    totalSteps: 3,
    currentStepTitle: 'Wait key',
    conditionNote: 'Need API key',
    activeTurn: turnA,
    now: 1150
  });
  const keepRes = resolveAbnormalOutcome(state, turnA, { terminationReason: 'api_error', isCrash: true, now: 1200 });
  assert.equal(keepRes.outcomeStatus, 'needs_condition');
  assert.equal(state.projects['d:/project/demo'].tasks['ca'].status, 'needs_condition');

  // Uncovered edit + api_error -> crashed; uncovered edit + user_cancelled -> interrupted
  const turnB = {
    logicalTurnId: 'lt-b',
    conversationId: 'cb',
    taskKey: 'cb',
    workspaceKey: 'd:/project/demo',
    startedAtMs: 1300,
    expectedProjectRevision: state.projects['d:/project/demo'].revision,
    workRevision: 3,
    checkpointedWorkRevision: 1,
    substantiveWork: true,
    touchedFiles: ['b.js']
  };
  const crashRes = resolveAbnormalOutcome(state, turnB, { terminationReason: 'api_error', isCrash: true, now: 1350 });
  assert.equal(crashRes.outcomeStatus, 'crashed');
  assert.equal(state.projects['d:/project/demo'].tasks['cb'].status, 'crashed');

  const turnC = {
    logicalTurnId: 'lt-c',
    conversationId: 'cc',
    taskKey: 'cc',
    workspaceKey: 'd:/project/demo',
    startedAtMs: 1400,
    expectedProjectRevision: state.projects['d:/project/demo'].revision,
    workRevision: 1,
    checkpointedWorkRevision: 0,
    substantiveWork: true,
    touchedFiles: ['c.js']
  };
  const cancelRes = resolveAbnormalOutcome(state, turnC, { terminationReason: 'user_cancelled', isCrash: false, now: 1450 });
  assert.equal(cancelRes.outcomeStatus, 'interrupted');
  assert.equal(state.projects['d:/project/demo'].tasks['cc'].status, 'interrupted');
});

test('buildSharedSnapshot exposes idle discovered workspaces with loading git and separates liveOverlay from savedProgress', () => {
  const state = createEmptyState(1000);
  commitCheckpoint(state, {
    workspacePath: 'D:\\Project\\active',
    taskKey: 'c1',
    status: 'in_progress',
    completedSteps: 2,
    totalSteps: 5,
    currentStepTitle: 'Work',
    now: 1100
  });

  const discovered = new Map([
    ['d:/project/idle-repo', { workspaceKey: 'd:/project/idle-repo', workspacePath: 'D:\\Project\\idle-repo', displayName: 'idle-repo', sources: ['cdp'] }],
    ['d:/project/active', { workspaceKey: 'd:/project/active', workspacePath: 'D:\\Project\\active', displayName: 'active', sources: ['state'] }]
  ]);

  // No active turn -> saved in_progress renders static ◐ (not animated running ●)
  const snap1 = buildSharedSnapshot({ state, discoveredWorkspaces: discovered, gitByWorkspaceKey: new Map(), cdpStatus: { connected: false } });
  const idleProj = snap1.projects.find((p) => p.workspaceKey === 'd:/project/idle-repo');
  const activeProj = snap1.projects.find((p) => p.workspaceKey === 'd:/project/active');
  assert.ok(idleProj);
  assert.equal(idleProj.progressBadge.visible, false);
  assert.equal(idleProj.git.state, 'loading');
  assert.equal(activeProj.headlineStatus, 'in_progress');
  assert.equal(activeProj.progressBadge.text, '◐ 完0 差1 · 2/5');

  // Overlay live running turn without modifying savedProgress
  state.activeTurns['c1'] = {
    logicalTurnId: 'lt-1',
    conversationId: 'c1',
    taskKey: 'c1',
    workspaceKey: 'd:/project/active',
    phase: 'running'
  };
  const snap2 = buildSharedSnapshot({ state, discoveredWorkspaces: discovered, gitByWorkspaceKey: new Map(), cdpStatus: { connected: true } });
  const liveProj = snap2.projects.find((p) => p.workspaceKey === 'd:/project/active');
  assert.equal(liveProj.headlineStatus, 'running');
  assert.equal(liveProj.progressBadge.text, '● 完0 差1 · 2/5');
});
