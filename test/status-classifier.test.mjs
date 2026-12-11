import assert from 'node:assert/strict';
import test from 'node:test';

import {
  TASK_STATUS_PRIORITY,
  TERMINATION_CANCEL_REASON,
  TERMINATION_COMPLETE_REASONS,
  TERMINATION_CRASH_REASONS,
  aggregateProject,
  classifyTask
} from '../src/status-classifier.mjs';
import { UNBOUND_WORKSPACE_KEY } from '../src/paths.mjs';
import {
  buildSharedSnapshot,
  formatCompactGitMeta,
  formatCompactProjectMeta,
  formatCompactTaskStep,
  formatProjectBadge,
  formatTaskBadge
} from '../src/view-model.mjs';

test('classifyTask maps live waiting -> needs_condition and live running -> running', () => {
  assert.ok(TASK_STATUS_PRIORITY.indexOf('crashed') < TASK_STATUS_PRIORITY.indexOf('needs_condition'));
  assert.ok(TERMINATION_CRASH_REASONS.has(1));
  assert.equal(TERMINATION_CANCEL_REASON, 2);
  assert.ok(TERMINATION_COMPLETE_REASONS.has(4));

  const waiting = classifyTask({
    conversationId: 'c1',
    title: '支付回调',
    nativeSummary: { status: 2, waiting: true, waitingToolName: 'run_command', lastModifiedMs: 2000 },
    stepInfo: { scanStatus: 'found', completedSteps: 2, skippedSteps: 0, totalSteps: 5, remainingSteps: 3, currentStepIndex: 3, currentStepTitle: '沙箱签名' }
  });
  assert.equal(waiting.effectiveStatus, 'needs_condition');
  assert.equal(waiting.isLive, true);
  assert.match(waiting.conditionNote, /run_command/);
  assert.equal(formatTaskBadge(waiting).text, '⏳ 待条件 2/5');

  const running = classifyTask({
    conversationId: 'c2',
    title: '构建模块',
    nativeSummary: { status: 4, waiting: false, lastModifiedMs: 3000 },
    stepInfo: { scanStatus: 'found', completedSteps: 1, skippedSteps: 0, totalSteps: 5, remainingSteps: 4, currentStepIndex: 2, currentStepTitle: '写单测' }
  });
  assert.equal(running.effectiveStatus, 'running');
  assert.equal(running.isLive, true);
  assert.equal(formatTaskBadge(running).text, '● 1/5');

  const runningNoSteps = classifyTask({
    conversationId: 'c3',
    title: '自由任务',
    nativeSummary: { status: 1, notFullyIdle: true, lastModifiedMs: 3000 },
    stepInfo: { scanStatus: 'confirmed_none', completedSteps: 0, skippedSteps: 0, totalSteps: 0, remainingSteps: 0 }
  });
  assert.equal(runningNoSteps.effectiveStatus, 'running');
  assert.equal(formatTaskBadge(runningNoSteps).text, '● 运行中');
});

test('classifyTask maps crashed, interrupted, completed, and unknown totally', () => {
  // Crash by terminationReason
  const crashReason = classifyTask({
    conversationId: 'c-err-1',
    nativeSummary: { status: 1, terminationReason: 3, lastModifiedMs: 4000 },
    stepInfo: { scanStatus: 'found', completedSteps: 3, skippedSteps: 0, totalSteps: 7, remainingSteps: 4, currentStepIndex: 4, currentStepTitle: '调试注入' }
  });
  assert.equal(crashReason.effectiveStatus, 'crashed');
  assert.equal(formatTaskBadge(crashReason).text, '✕ 异常 3/7');

  // Crash by failed step or trailing error
  const crashStep = classifyTask({
    conversationId: 'c-err-2',
    nativeSummary: { status: 1, lastModifiedMs: 4000 },
    stepInfo: { scanStatus: 'found', completedSteps: 1, skippedSteps: 0, totalSteps: 3, remainingSteps: 2, hasFailedStep: true, currentStepIndex: 2, currentStepTitle: '编译失败' }
  });
  assert.equal(crashStep.effectiveStatus, 'crashed');

  const crashTail = classifyTask({
    conversationId: 'c-err-3',
    nativeSummary: { status: 1, lastModifiedMs: 4000 },
    stepInfo: { scanStatus: 'confirmed_none', completedSteps: 0, skippedSteps: 0, totalSteps: 0, remainingSteps: 0, trailingError: { hasError: true, message: 'API 503' } }
  });
  assert.equal(crashTail.effectiveStatus, 'crashed');
  assert.equal(formatTaskBadge(crashTail).text, '✕ 异常');

  // Interrupted by cancel reason OR idle unfinished steps
  const cancelTask = classifyTask({
    conversationId: 'c-int-1',
    nativeSummary: { status: 1, terminationReason: 2, lastModifiedMs: 4000 },
    stepInfo: { scanStatus: 'confirmed_none', completedSteps: 0, skippedSteps: 0, totalSteps: 0, remainingSteps: 0 }
  });
  assert.equal(cancelTask.effectiveStatus, 'interrupted');
  assert.equal(formatTaskBadge(cancelTask).text, '⏸ 中断');

  const partialSteps = classifyTask({
    conversationId: 'c-int-2',
    nativeSummary: { status: 1, terminationReason: 4, lastModifiedMs: 4000 },
    stepInfo: { scanStatus: 'found', completedSteps: 1, skippedSteps: 0, totalSteps: 5, remainingSteps: 4, currentStepIndex: 2, currentStepTitle: '第二步' }
  });
  assert.equal(partialSteps.effectiveStatus, 'interrupted');
  assert.equal(formatTaskBadge(partialSteps).text, '⏸ 1/5 剩4');

  // Completed with all done (or done+skipped == total)
  const doneSteps = classifyTask({
    conversationId: 'c-done-1',
    nativeSummary: { status: 1, terminationReason: 4, lastModifiedMs: 4000 },
    stepInfo: { scanStatus: 'found', completedSteps: 4, skippedSteps: 1, totalSteps: 5, remainingSteps: 0 }
  });
  assert.equal(doneSteps.effectiveStatus, 'completed');
  assert.equal(formatTaskBadge(doneSteps).text, '✓');

  // Completed with no checklist + normal termination
  const doneNoSteps = classifyTask({
    conversationId: 'c-done-2',
    nativeSummary: { status: 1, terminationReason: 8, lastModifiedMs: 4000 },
    stepInfo: { scanStatus: 'confirmed_none', completedSteps: 0, skippedSteps: 0, totalSteps: 0, remainingSteps: 0 }
  });
  assert.equal(doneNoSteps.effectiveStatus, 'completed');

  // Unknown when budget_exhausted and no cached steps + no termination proof (NEVER counted as completed!)
  const unknownTask = classifyTask({
    conversationId: 'c-unk-1',
    nativeSummary: { status: 1, lastModifiedMs: 4000 },
    stepInfo: { scanStatus: 'budget_exhausted', completedSteps: 0, skippedSteps: 0, totalSteps: 0, remainingSteps: 0 }
  });
  assert.equal(unknownTask.effectiveStatus, 'unknown');
  assert.equal(formatTaskBadge(unknownTask).text, '？');

  // Absent checklist without normal termination AND without explicit completion evidence -> MUST be unknown (F-008)
  const unknownNoEvidence = classifyTask({
    conversationId: 'c-unk-2',
    nativeSummary: { status: 1, hasHistory: true, lastModifiedMs: 4000 },
    stepInfo: { scanStatus: 'confirmed_none', hasCompletionEvidence: false, completedSteps: 0, skippedSteps: 0, totalSteps: 0, remainingSteps: 0, lastTranscriptMs: 4000 }
  });
  assert.equal(unknownNoEvidence.effectiveStatus, 'unknown');

  // Absent checklist WITH explicit completion evidence -> completed
  const completedWithEvidence = classifyTask({
    conversationId: 'c-done-3',
    nativeSummary: { status: 1, lastModifiedMs: 4000 },
    stepInfo: { scanStatus: 'confirmed_none', hasCompletionEvidence: true, completedSteps: 0, skippedSteps: 0, totalSteps: 0, remainingSteps: 0, lastTranscriptMs: 4000 }
  });
  assert.equal(completedWithEvidence.effectiveStatus, 'completed');
});

test('stale task and project completed overrides suspend automatically on newer activity or active error/running', () => {
  // Task override completed set at t=1000, new activity at t=2000 -> override suspended, native interrupted shines through
  const suspendedTask = classifyTask({
    conversationId: 'c-ov-1',
    nativeSummary: { status: 1, terminationReason: 2, lastModifiedMs: 2000 },
    stepInfo: { scanStatus: 'found', completedSteps: 2, skippedSteps: 0, totalSteps: 5, remainingSteps: 3 },
    taskOverride: { status: 'completed', completedSteps: 5, totalSteps: 5, setAtMs: 1000 }
  });
  assert.equal(suspendedTask.effectiveStatus, 'interrupted');
  assert.equal(suspendedTask.overrideSuspended, true);

  // Manual needs_condition persists when no newer activity supersedes
  const activeCond = classifyTask({
    conversationId: 'c-ov-2',
    nativeSummary: { status: 1, terminationReason: 4, lastModifiedMs: 1000 },
    stepInfo: { scanStatus: 'found', completedSteps: 2, skippedSteps: 0, totalSteps: 5, remainingSteps: 3 },
    taskOverride: { status: 'needs_condition', completedSteps: 2, totalSteps: 5, conditionNote: '缺测试账号', setAtMs: 1500 }
  });
  assert.equal(activeCond.effectiveStatus, 'needs_condition');
  assert.equal(activeCond.conditionNote, '缺测试账号');

  // F-008: Migrated / manual in_progress override renders distinct ◐ badge (never blank) and preserves non-live distinction
  const manualInProgress = classifyTask({
    conversationId: 'c-ov-ip',
    nativeSummary: { status: 1, lastModifiedMs: 1000 },
    stepInfo: { scanStatus: 'confirmed_none', completedSteps: 0, skippedSteps: 0, totalSteps: 0, remainingSteps: 0 },
    taskOverride: { status: 'in_progress', completedSteps: 2, totalSteps: 5, setAtMs: 1500 }
  });
  assert.equal(manualInProgress.effectiveStatus, 'in_progress');
  assert.equal(manualInProgress.isLive, false);
  assert.equal(formatTaskBadge(manualInProgress).text, '◐ 2/5');
  assert.equal(formatTaskBadge(manualInProgress).tone, 'primary');
  const aggIp = aggregateProject({
    workspaceKey: 'd:/p/ip',
    workspacePath: 'd:\\p\\ip',
    displayName: 'ip',
    tasks: [manualInProgress]
  });
  assert.equal(aggIp.headlineStatus, 'in_progress');
  assert.equal(formatProjectBadge(aggIp).text, '◐ 完0 差1 · 2/5');

  // Project-level completed override set at t=1000 suspends when child has newer lastModifiedMs=3000 or is crashed/running
  const agg = aggregateProject({
    workspaceKey: 'd:/p/demo',
    workspacePath: 'd:\\p\\demo',
    displayName: 'demo',
    tasks: [suspendedTask],
    projectOverride: { status: 'completed', setAtMs: 1000 }
  });
  assert.equal(agg.projectOverrideActive, false);
  assert.ok(agg.projectOverrideSuspendedReason);
  assert.equal(agg.remainingTaskCount, 1);
  assert.equal(agg.completedTaskCount, 0);

  // Equal-timestamp native crash MUST suspend both task-level and project-level completed overrides (F-009)
  const equalTsCrash = classifyTask({
    conversationId: 'c-crash-eq',
    nativeSummary: { status: 1, terminationReason: 3, lastModifiedMs: 5000 },
    stepInfo: { scanStatus: 'found', completedSteps: 2, skippedSteps: 0, totalSteps: 5, remainingSteps: 3 },
    taskOverride: { status: 'completed', completedSteps: 5, totalSteps: 5, setAtMs: 5000 }
  });
  assert.equal(equalTsCrash.effectiveStatus, 'crashed');
  assert.equal(equalTsCrash.overrideSuspended, true);

  const aggCrash = aggregateProject({
    workspaceKey: 'd:/p/crash-eq',
    workspacePath: 'd:\\p\\crash-eq',
    displayName: 'crash-eq',
    tasks: [equalTsCrash],
    projectOverride: { status: 'completed', setAtMs: 5000 }
  });
  assert.equal(aggCrash.projectOverrideActive, false);
  assert.equal(aggCrash.headlineStatus, 'crashed');
  assert.equal(aggCrash.remainingTaskCount, 1);
});

test('aggregateProject preserves completed+remaining+unknown===total and formats badges accurately', () => {
  const tDone1 = classifyTask({ conversationId: 'd1', nativeSummary: { status: 1, terminationReason: 4, lastModifiedMs: 100 }, stepInfo: { scanStatus: 'confirmed_none', completedSteps: 0, skippedSteps: 0, totalSteps: 0, remainingSteps: 0 } });
  const tDone2 = classifyTask({ conversationId: 'd2', nativeSummary: { status: 1, terminationReason: 4, lastModifiedMs: 100 }, stepInfo: { scanStatus: 'confirmed_none', completedSteps: 0, skippedSteps: 0, totalSteps: 0, remainingSteps: 0 } });
  const tCrashed = classifyTask({
    conversationId: 'c1',
    nativeSummary: { status: 1, terminationReason: 1, lastModifiedMs: 200 },
    stepInfo: { scanStatus: 'found', completedSteps: 3, skippedSteps: 0, totalSteps: 7, remainingSteps: 4, currentStepIndex: 4, currentStepTitle: '注入调试' }
  });
  const tArchived = classifyTask({ conversationId: 'arch1', archived: true, nativeSummary: { status: 1, terminationReason: 1, lastModifiedMs: 50 }, stepInfo: { scanStatus: 'confirmed_none', completedSteps: 0, skippedSteps: 0, totalSteps: 0, remainingSteps: 0 } });

  // Case 1: 2 done + 1 crashed (3/7) + 1 archived -> ✕ 完2 差1 · 3/7
  const agg1 = aggregateProject({
    workspaceKey: 'd:/p/a',
    workspacePath: 'd:\\p\\a',
    displayName: 'a',
    tasks: [tDone1, tDone2, tCrashed, tArchived]
  });
  assert.equal(agg1.completedTaskCount, 2);
  assert.equal(agg1.remainingTaskCount, 1);
  assert.equal(agg1.unknownTaskCount, 0);
  assert.equal(agg1.completedTaskCount + agg1.remainingTaskCount + agg1.unknownTaskCount, agg1.totalVisibleTasks);
  assert.equal(agg1.headlineStatus, 'crashed');
  assert.equal(formatProjectBadge(agg1).text, '✕ 完2 差1 · 3/7');

  // Case 2: 1 done + 1 needs_condition + 1 interrupted -> ⏳ 完1 差2
  const tCond = classifyTask({ conversationId: 'cond1', nativeSummary: { status: 2, waiting: true, lastModifiedMs: 300 }, stepInfo: { scanStatus: 'found', completedSteps: 2, skippedSteps: 0, totalSteps: 5, remainingSteps: 3 } });
  const tInt = classifyTask({ conversationId: 'int1', nativeSummary: { status: 1, terminationReason: 2, lastModifiedMs: 250 }, stepInfo: { scanStatus: 'found', completedSteps: 1, skippedSteps: 0, totalSteps: 4, remainingSteps: 3 } });
  const agg2 = aggregateProject({ workspaceKey: 'd:/p/b', workspacePath: 'd:\\p\\b', displayName: 'b', tasks: [tDone1, tCond, tInt] });
  assert.equal(agg2.headlineStatus, 'needs_condition');
  assert.equal(formatProjectBadge(agg2).text, '⏳ 完1 差2');

  // Case 3: all 2 done -> ✓ 完2
  const agg3 = aggregateProject({ workspaceKey: 'd:/p/c', workspacePath: 'd:\\p\\c', displayName: 'c', tasks: [tDone1, tDone2] });
  assert.equal(formatProjectBadge(agg3).text, '✓ 完2');

  // Case 4: 1 done + 1 unknown -> unknown NOT counted as completed!
  const tUnk = classifyTask({ conversationId: 'u1', nativeSummary: { status: 1, lastModifiedMs: 100 }, stepInfo: { scanStatus: 'budget_exhausted', completedSteps: 0, skippedSteps: 0, totalSteps: 0, remainingSteps: 0 } });
  const agg4 = aggregateProject({ workspaceKey: 'd:/p/d', workspacePath: 'd:\\p\\d', displayName: 'd', tasks: [tDone1, tUnk] });
  assert.equal(agg4.completedTaskCount, 1);
  assert.equal(agg4.remainingTaskCount, 0);
  assert.equal(agg4.unknownTaskCount, 1);
  assert.equal(agg4.completedTaskCount + agg4.remainingTaskCount + agg4.unknownTaskCount, agg4.totalVisibleTasks);
  assert.equal(formatProjectBadge(agg4).text, '？ 完1 未确1');

  // Case 5: idle project (0 tasks) -> empty badge
  const agg5 = aggregateProject({ workspaceKey: 'd:/p/e', workspacePath: 'd:\\p\\e', displayName: 'e', tasks: [] });
  assert.equal(formatProjectBadge(agg5).text, '');

  // Shared snapshot integration check
  const snap = buildSharedSnapshot({
    overrides: { settings: { showConversationBadges: true }, projectOverrides: {}, taskOverrides: {}, ignoredWorkspaces: {}, archivedTasks: {} },
    discoveredWorkspaces: new Map([['d:/p/a', { workspaceKey: 'd:/p/a', workspacePath: 'd:\\p\\a', displayName: 'a' }]]),
    nativeConversationsByWorkspace: new Map([['d:/p/a', [{ id: 'c1', title: '调试', status: 1, terminationReason: 1, lastModifiedMs: 200 }]]]),
    stepInfoByConversationId: new Map([['c1', { scanStatus: 'found', completedSteps: 3, skippedSteps: 0, totalSteps: 7, remainingSteps: 4, currentStepIndex: 4, currentStepTitle: '注入调试' }]]),
    gitByWorkspaceKey: new Map(),
    cdpStatus: { connected: false }
  });
  assert.equal(snap.projects.length, 1);
  assert.equal(snap.projects[0].progressBadge.text, '✕ 完0 差1 · 3/7');
  assert.equal(snap.projects[0].compactProgress.text, '0/1');
  assert.equal(snap.projects[0].compactProgress.tone, 'error');
  assert.equal(snap.tasksByConversationId['c1'].compactStep.text, '3/7');
  assert.ok(snap.noCdpNotice);

  // Compact inline formatters (Approach A minimal sidebar meta)
  assert.equal(formatCompactProjectMeta(agg1).text, '2/3');
  assert.equal(formatCompactProjectMeta(agg1).tone, 'error');
  assert.equal(formatCompactProjectMeta(agg3).text, '✓');
  assert.equal(formatCompactProjectMeta(agg3).tone, 'success');
  assert.equal(formatCompactProjectMeta(agg5).visible, false);

  assert.equal(formatCompactGitMeta({ state: 'synced', badgeTone: 'success' }).text, '');
  assert.equal(formatCompactGitMeta({ state: 'synced', badgeTone: 'success' }).iconKind, 'check');
  assert.equal(formatCompactGitMeta({ state: 'ahead', ahead: 2, badgeTone: 'primary' }).text, '↑2');
  assert.equal(formatCompactGitMeta({ state: 'diverged', ahead: 2, behind: 1, badgeTone: 'warning' }).text, '↑2↓1');
  assert.equal(formatCompactGitMeta({ state: 'dirty', dirtyCount: 3, badgeTone: 'warning' }).text, '✎3');
  assert.equal(formatCompactGitMeta({ state: 'no_github_remote', badgeTone: 'muted' }).iconKind, 'muted');

  assert.equal(formatCompactTaskStep(tCrashed).text, '3/7');
  assert.equal(formatCompactTaskStep(tDone1).visible, false);
});

test('buildSharedSnapshot isolates UNBOUND_WORKSPACE_KEY into unboundProject, preserves allTasks for archive recovery, and emits conversationWorkspaceById including archived', () => {
  const snap = buildSharedSnapshot({
    overrides: {
      settings: { showUnboundBox: true, autoCollapseCompletedProjects: true },
      projectOverrides: {},
      taskOverrides: {},
      ignoredWorkspaces: {},
      archivedTasks: { 'c-u-arch': true, 'c-f-arch': true }
    },
    discoveredWorkspaces: new Map([
      ['d:/p/alpha', { workspaceKey: 'd:/p/alpha', workspacePath: 'D:\\p\\alpha', displayName: 'alpha' }]
    ]),
    nativeConversationsByWorkspace: new Map([
      ['d:/p/alpha', [
        { id: 'c-f-vis', title: 'Folder Done', status: 1, terminationReason: 4, lastModifiedMs: 500 },
        { id: 'c-f-arch', title: 'Folder Archived', status: 1, terminationReason: 4, lastModifiedMs: 400 }
      ]],
      [UNBOUND_WORKSPACE_KEY, [
        { id: 'c-u-old', title: 'Older Unbound', projectId: 'proj-u1', status: 1, terminationReason: 2, lastModifiedMs: 1000 },
        { id: 'c-u-tie-b', title: 'Tie B', projectId: '', status: 1, terminationReason: 4, lastModifiedMs: 3000 },
        { id: 'c-u-tie-a', title: 'Tie A', projectId: 'proj-u2', status: 2, waiting: true, lastModifiedMs: 3000 },
        { id: 'c-u-arch', title: 'Archived Unbound', projectId: '', status: 1, terminationReason: 4, lastModifiedMs: 9000 }
      ]]
    ]),
    stepInfoByConversationId: new Map(),
    gitByWorkspaceKey: new Map(),
    cdpStatus: { connected: true }
  });

  // Folder projects MUST never contain UNBOUND_WORKSPACE_KEY
  assert.equal(snap.projects.length, 1);
  assert.equal(snap.projects[0].workspaceKey, 'd:/p/alpha');

  // unboundProject carries visible tasks sorted by updatedAtMs desc, tie-broken by conversationId asc
  assert.ok(snap.unboundProject);
  assert.equal(snap.unboundProject.workspaceKey, UNBOUND_WORKSPACE_KEY);
  assert.equal(snap.unboundProject.workspacePath, '');
  assert.equal(snap.unboundProject.displayName, '无目录会话');
  assert.equal(snap.unboundProject.isUnbound, true);
  assert.equal(snap.unboundProject.git, null);
  assert.deepEqual(snap.unboundProject.compactGit, { visible: false, tone: 'muted', iconKind: 'none', text: '' });
  assert.deepEqual(snap.unboundProject.tasks.map((t) => t.conversationId), ['c-u-tie-a', 'c-u-tie-b', 'c-u-old']);
  assert.equal(snap.unboundProject.allTasks.length, 4);
  assert.equal(snap.unboundProject.allTasks.filter((t) => t.archived).map((t) => t.conversationId)[0], 'c-u-arch');

  // tasksByConversationId strictly obeys INV-5 (visible only) while carrying unbound metadata
  assert.equal(snap.tasksByConversationId['c-u-arch'], undefined);
  assert.equal(snap.tasksByConversationId['c-f-arch'], undefined);
  assert.equal(snap.tasksByConversationId['c-u-tie-a'].workspaceKey, UNBOUND_WORKSPACE_KEY);
  assert.equal(snap.tasksByConversationId['c-u-tie-a'].workspacePath, '');
  assert.equal(snap.tasksByConversationId['c-u-tie-a'].projectId, 'proj-u2');
  assert.equal(snap.tasksByConversationId['c-u-tie-a'].projectDisplayName, '无目录会话');

  // conversationWorkspaceById includes BOTH visible and archived conversations across folder & unbound
  assert.equal(snap.conversationWorkspaceById['c-f-vis'], 'd:/p/alpha');
  assert.equal(snap.conversationWorkspaceById['c-f-arch'], 'd:/p/alpha');
  assert.equal(snap.conversationWorkspaceById['c-u-old'], UNBOUND_WORKSPACE_KEY);
  assert.equal(snap.conversationWorkspaceById['c-u-arch'], UNBOUND_WORKSPACE_KEY);

  // Archiving ALL unbound conversations empties unboundProject.tasks while retaining allTasks for Aux Pane recovery
  const allArchivedSnap = buildSharedSnapshot({
    overrides: {
      settings: {},
      projectOverrides: {},
      taskOverrides: {},
      ignoredWorkspaces: {},
      archivedTasks: { 'c-u-only': true }
    },
    discoveredWorkspaces: new Map(),
    nativeConversationsByWorkspace: new Map([
      [UNBOUND_WORKSPACE_KEY, [{ id: 'c-u-only', title: 'Only Unbound', status: 1, terminationReason: 4, lastModifiedMs: 100 }]]
    ]),
    stepInfoByConversationId: new Map(),
    gitByWorkspaceKey: new Map(),
    cdpStatus: { connected: false }
  });
  assert.equal(allArchivedSnap.unboundProject.tasks.length, 0);
  assert.equal(allArchivedSnap.unboundProject.allTasks.length, 1);
  assert.equal(allArchivedSnap.unboundProject.allTasks[0].archived, true);
  assert.equal(allArchivedSnap.tasksByConversationId['c-u-only'], undefined);
  assert.equal(allArchivedSnap.conversationWorkspaceById['c-u-only'], UNBOUND_WORKSPACE_KEY);
});
