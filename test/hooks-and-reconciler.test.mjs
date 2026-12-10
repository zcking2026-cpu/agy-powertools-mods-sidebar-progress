import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { readState, updateState } from '../src/store.mjs';
import { commitCheckpoint, applyManualAction } from '../src/domain-actions.mjs';
import { classifyCommand, classifyToolEvent } from '../src/command-classifier.mjs';
import { extractTurnFallback } from '../src/transcript-fallback.mjs';
import { handleHookEvent } from '../src/hook-handler.mjs';
import { reconcileActiveTurns } from '../src/reconciler.mjs';

function makeTempDir(prefix = 'sp-hooks-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('classifyCommand distinguishes read_only chains, mutating flags/file-output, and unknown commands', () => {
  assert.equal(classifyCommand('git status').kind, 'read_only');
  assert.equal(classifyCommand('git status && git diff').kind, 'read_only');
  assert.equal(classifyCommand('git branch --show-current').kind, 'read_only');
  assert.equal(classifyCommand('git branch -a -v').kind, 'read_only');
  assert.equal(classifyCommand('ls -la && pwd').kind, 'read_only');
  assert.equal(classifyCommand('rg foo src').kind, 'read_only');

  // Mutating / file-writing git invocations
  assert.equal(classifyCommand('git diff --output=patch.diff').kind, 'substantive');
  assert.equal(classifyCommand('git diff --output patch.diff').kind, 'substantive');
  assert.equal(classifyCommand('git branch new-feature').kind, 'substantive');
  assert.equal(classifyCommand('git branch -D old-branch').kind, 'substantive');
  assert.equal(classifyCommand('npm test').kind, 'substantive');
  assert.equal(classifyCommand('git status > status.txt').kind, 'substantive');

  // Unknown commands stay unknown (never trigger continuation)
  assert.equal(classifyCommand('my-custom-tool --inspect').kind, 'unknown');
  assert.equal(classifyCommand('git log --some-unsupported-flag').kind, 'unknown');

  const editEv = classifyToolEvent('edit_file', { path: 'src/app.js' });
  assert.equal(editEv.kind, 'substantive');
  assert.deepEqual(editEv.touchedFiles, ['src/app.js']);

  const readEv = classifyToolEvent('read_file', { Path: 'src/app.js' });
  assert.equal(readEv.kind, 'read_only');
});

test('read-only and unknown turns bypass Stop continuation and survive abnormal Stop & reconciler without overwriting savedProgress', () => {
  const tmp = makeTempDir();
  try {
    const ws = 'D:\\Project\\ro-demo';
    updateState((s) => {
      commitCheckpoint(s, {
        workspacePath: ws,
        taskKey: 'c-ro',
        status: 'completed',
        completedSteps: 4,
        totalSteps: 4,
        currentStepTitle: 'All done',
        now: 1000
      });
    }, { dataDir: tmp, now: () => 1000 });

    handleHookEvent('PreInvocation', {
      conversationId: 'c-ro',
      invocationNum: 1,
      workspacePaths: [ws],
      initialNumSteps: 1
    }, { dataDir: tmp, now: () => 2000 });

    handleHookEvent('PostToolUse', {
      conversationId: 'c-ro',
      invocationNum: 1,
      toolName: 'run_command',
      toolInput: { command: 'git status && git diff' }
    }, { dataDir: tmp, now: () => 2100 });

    handleHookEvent('PostToolUse', {
      conversationId: 'c-ro',
      invocationNum: 1,
      toolName: 'run_command',
      toolInput: { command: 'my-unknown-inspector --check' }
    }, { dataDir: tmp, now: () => 2200 });

    const stopRes = handleHookEvent('Stop', {
      conversationId: 'c-ro',
      invocationNum: 1,
      terminationReason: 'user_cancelled'
    }, { dataDir: tmp, now: () => 2300 });
    assert.equal(stopRes.decision, 'allow_stop');

    let st = readState(tmp);
    assert.equal(st.projects['d:/project/ro-demo'].tasks['c-ro'].status, 'completed');
    assert.equal(st.activeTurns['c-ro'], undefined);

    // Also test read-only turn losing Stop -> reconciler retires without mutating savedProgress
    handleHookEvent('PreInvocation', {
      conversationId: 'c-ro',
      invocationNum: 2,
      workspacePaths: [ws],
      initialNumSteps: 5
    }, { dataDir: tmp, now: () => 3000 });

    updateState((s) => {
      reconcileActiveTurns(s, { now: 3000 + 400_000, cdpLiveConversationIds: new Set() });
    }, { dataDir: tmp, now: () => 3000 + 400_000 });

    st = readState(tmp);
    assert.equal(st.projects['d:/project/ro-demo'].tasks['c-ro'].status, 'completed');
    assert.equal(st.activeTurns['c-ro'], undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('4-layer Stop failsafe: pre-continue persist, duplicate PreInvocation/Stop idempotency, continuation handoff, and max-1-retry cap', () => {
  const tmp = makeTempDir();
  try {
    const ws = 'D:\\Project\\failsafe';
    const pre1 = handleHookEvent('PreInvocation', {
      conversationId: 'c-fs',
      invocationNum: 1,
      workspacePaths: [ws],
      initialNumSteps: 0
    }, { dataDir: tmp, now: () => 10_000 });
    assert.equal(pre1.decision, 'allow');
    assert.match(pre1.systemMessage, /turn_token=/);

    handleHookEvent('PostToolUse', {
      conversationId: 'c-fs',
      invocationNum: 1,
      toolName: 'edit_file',
      toolInput: { path: 'src/index.js' }
    }, { dataDir: tmp, now: () => 11_000 });

    // Duplicate active PreInvocation for same invocationNum must be idempotent no-op
    handleHookEvent('PreInvocation', {
      conversationId: 'c-fs',
      invocationNum: 1,
      workspacePaths: [ws],
      initialNumSteps: 0
    }, { dataDir: tmp, now: () => 11_500 });
    assert.equal(readState(tmp).activeTurns['c-fs'].workRevision, 1);

    // First Stop omission: persists awaiting_continuation BEFORE returning continue
    const stop1 = handleHookEvent('Stop', {
      conversationId: 'c-fs',
      invocationNum: 1,
      terminationReason: 'model_stop'
    }, { dataDir: tmp, now: () => 12_000 });
    assert.equal(stop1.decision, 'continue');
    assert.match(stop1.reason, /sidebar_progress_update/);

    const stWait = readState(tmp);
    assert.equal(stWait.activeTurns['c-fs'].phase, 'awaiting_continuation');
    assert.equal(stWait.activeTurns['c-fs'].continuationCount, 1);
    assert.equal(stWait.activeTurns['c-fs'].awaitingDeadlineMs, 12_000 + 90_000);

    // Duplicate Stop for originInvocationNum while awaiting_continuation is idempotent allow_stop
    const dupStop = handleHookEvent('Stop', {
      conversationId: 'c-fs',
      invocationNum: 1,
      terminationReason: 'model_stop'
    }, { dataDir: tmp, now: () => 12_500 });
    assert.equal(dupStop.decision, 'allow_stop');
    assert.equal(readState(tmp).activeTurns['c-fs'].phase, 'awaiting_continuation');

    // Host starts continuation (invocationNum 2) -> attaches to same logical turn preserving continuationCount=1
    handleHookEvent('PreInvocation', {
      conversationId: 'c-fs',
      invocationNum: 2,
      workspacePaths: [ws],
      initialNumSteps: 5
    }, { dataDir: tmp, now: () => 13_000 });
    const stCont = readState(tmp);
    assert.equal(stCont.activeTurns['c-fs'].phase, 'running_continuation');
    assert.equal(stCont.activeTurns['c-fs'].continuationCount, 1);
    assert.equal(stCont.activeTurns['c-fs'].currentInvocationNum, 2);

    // Model STILL omits update on 2nd Stop -> unconfirmed + allow_stop (never loops!)
    const stop2 = handleHookEvent('Stop', {
      conversationId: 'c-fs',
      invocationNum: 2,
      terminationReason: 'model_stop'
    }, { dataDir: tmp, now: () => 14_000 });
    assert.equal(stop2.decision, 'allow_stop');

    const stFinal = readState(tmp);
    assert.equal(stFinal.activeTurns['c-fs'], undefined);
    const task = stFinal.projects['d:/project/failsafe'].tasks['c-fs'];
    assert.equal(task.status, 'unconfirmed');
    assert.equal(task.failureReason, 'model_omitted_after_retry');
    assert.deepEqual(task.lastTouchedFiles, ['src/index.js']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('staged tokenless checkpoint commits atomically in PostToolUse, advances expectedProjectRevision, and rejects cross-turn replay', () => {
  const tmp = makeTempDir();
  try {
    const ws = 'D:\\Project\\staged';
    handleHookEvent('PreInvocation', {
      conversationId: 'c-st',
      invocationNum: 1,
      workspacePaths: [ws],
      initialNumSteps: 0
    }, { dataDir: tmp, now: () => 10_000 });

    handleHookEvent('PostToolUse', {
      conversationId: 'c-st',
      invocationNum: 1,
      toolName: 'write_file',
      toolInput: { path: 'src/a.js' }
    }, { dataDir: tmp, now: () => 10_500 });

    // Simulate MCP staging a tokenless update without touching projects
    updateState((s) => {
      s.pendingCheckpoints['chk_tokless_1'] = {
        checkpointId: 'chk_tokless_1',
        workspaceKey: 'd:/project/staged',
        workspacePath: ws,
        payload: {
          status: 'in_progress',
          completedSteps: 2,
          totalSteps: 5,
          currentStepTitle: 'Building API'
        },
        createdAtMs: 10_600
      };
    }, { dataDir: tmp, now: () => 10_600 });

    assert.equal(readState(tmp).projects['d:/project/staged']?.tasks?.['c-st'], undefined);

    // PostToolUse commits staged checkpoint and advances expectedProjectRevision
    handleHookEvent('PostToolUse', {
      conversationId: 'c-st',
      invocationNum: 1,
      toolName: 'sidebar_progress_update',
      toolResult: JSON.stringify({
        ok: true,
        staged: true,
        checkpointId: 'chk_tokless_1',
        workspaceKey: 'd:/project/staged'
      })
    }, { dataDir: tmp, now: () => 10_700 });

    const mid = readState(tmp);
    assert.equal(mid.pendingCheckpoints['chk_tokless_1'], undefined);
    assert.equal(mid.projects['d:/project/staged'].tasks['c-st'].completedSteps, 2);
    assert.equal(mid.activeTurns['c-st'].expectedProjectRevision, mid.projects['d:/project/staged'].revision);
    assert.equal(mid.activeTurns['c-st'].checkpointedWorkRevision, 1);

    // Edit AFTER checkpoint advances workRevision to 2; late replay of coveredWorkRevision=1 must NOT credit rev 2
    handleHookEvent('PostToolUse', {
      conversationId: 'c-st',
      invocationNum: 1,
      toolName: 'edit_file',
      toolInput: { path: 'src/b.js' }
    }, { dataDir: tmp, now: () => 10_800 });

    handleHookEvent('PostToolUse', {
      conversationId: 'c-st',
      invocationNum: 1,
      toolName: 'sidebar_progress_update',
      toolResult: JSON.stringify({
        ok: true,
        staged: false,
        checkpointId: mid.projects['d:/project/staged'].tasks['c-st'].lastCheckpointId,
        workspaceKey: 'd:/project/staged',
        coveredWorkRevision: 1
      })
    }, { dataDir: tmp, now: () => 10_850 });

    assert.equal(readState(tmp).activeTurns['c-st'].checkpointedWorkRevision, 1);
    assert.equal(readState(tmp).activeTurns['c-st'].workRevision, 2);

    // Error termination on uncovered edit -> crashed
    const stopErr = handleHookEvent('Stop', {
      conversationId: 'c-st',
      invocationNum: 1,
      terminationReason: 'api_error'
    }, { dataDir: tmp, now: () => 11_000 });
    assert.equal(stopErr.decision, 'allow_stop');
    assert.equal(readState(tmp).projects['d:/project/staged'].tasks['c-st'].status, 'crashed');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('reconciler enforces bounded deadlines for awaiting_continuation, running_continuation, crash vs unknown liveness, and preserves covered completed/needs_condition', () => {
  const tmp = makeTempDir();
  try {
    const ws1 = 'D:\\Project\\p1';
    const ws2 = 'D:\\Project\\p2';
    const ws3 = 'D:\\Project\\p3';

    // Case 1: awaiting_continuation expires after 90s -> continuation_not_triggered
    handleHookEvent('PreInvocation', { conversationId: 'c1', invocationNum: 1, workspacePaths: [ws1] }, { dataDir: tmp, now: () => 1000 });
    handleHookEvent('PostToolUse', { conversationId: 'c1', invocationNum: 1, toolName: 'edit_file', toolInput: { path: 'a.js' } }, { dataDir: tmp, now: () => 1100 });
    handleHookEvent('Stop', { conversationId: 'c1', invocationNum: 1, terminationReason: 'model_stop' }, { dataDir: tmp, now: () => 1200 });

    // Case 2: running turn without CDP quiet > staleRunningMs -> unconfirmed (not crashed)
    handleHookEvent('PreInvocation', { conversationId: 'c2', invocationNum: 1, workspacePaths: [ws2] }, { dataDir: tmp, now: () => 1000 });
    handleHookEvent('PostToolUse', { conversationId: 'c2', invocationNum: 1, toolName: 'edit_file', toolInput: { path: 'b.js' } }, { dataDir: tmp, now: () => 1100 });

    // Case 3: covered needs_condition loses Stop and CDP confirms inactive -> preserves needs_condition!
    handleHookEvent('PreInvocation', { conversationId: 'c3', invocationNum: 1, workspacePaths: [ws3] }, { dataDir: tmp, now: () => 1000 });
    handleHookEvent('PostToolUse', { conversationId: 'c3', invocationNum: 1, toolName: 'edit_file', toolInput: { path: 'c.js' } }, { dataDir: tmp, now: () => 1100 });
    updateState((s) => {
      commitCheckpoint(s, {
        workspacePath: ws3,
        taskKey: 'c3',
        status: 'needs_condition',
        completedSteps: 2,
        totalSteps: 5,
        currentStepTitle: 'Wait env',
        conditionNote: '需要 API Key',
        activeTurn: s.activeTurns['c3'],
        now: 1200
      });
    }, { dataDir: tmp, now: () => 1200 });

    // Run reconciler at t = 100_000 (past 90s awaitingDeadlineMs, CDP inactive for c3 > 30s)
    updateState((s) => {
      reconcileActiveTurns(s, { now: 100_000, cdpLiveConversationIds: new Set(['c2']) });
    }, { dataDir: tmp, now: () => 100_000 });

    let st = readState(tmp);
    assert.equal(st.activeTurns['c1'], undefined);
    assert.equal(st.projects['d:/project/p1'].tasks['c1'].failureReason, 'continuation_not_triggered');
    assert.equal(st.projects['d:/project/p1'].tasks['c1'].status, 'unconfirmed');

    // c3 lost Stop, CDP confirmed inactive, but needs_condition was covered -> preserved!
    assert.equal(st.activeTurns['c3'], undefined);
    assert.equal(st.projects['d:/project/p3'].tasks['c3'].status, 'needs_condition');

    // c2 still live at t=100_000; now test no-CDP staleRunningMs (300s) -> unconfirmed
    updateState((s) => {
      reconcileActiveTurns(s, { now: 350_000, cdpLiveConversationIds: null });
    }, { dataDir: tmp, now: () => 350_000 });
    st = readState(tmp);
    assert.equal(st.activeTurns['c2'], undefined);
    assert.equal(st.projects['d:/project/p2'].tasks['c2'].status, 'unconfirmed');
    assert.equal(st.projects['d:/project/p2'].tasks['c2'].failureReason, 'stale_no_liveness_signal');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('enforceStopCheckpoint=false disables continuation and records unconfirmed directly', () => {
  const tmp = makeTempDir();
  try {
    const ws = 'D:\\Project\\no-enforce';
    updateState((s) => {
      applyManualAction(s, { type: 'update_settings', settings: { enforceStopCheckpoint: false } });
    }, { dataDir: tmp });

    handleHookEvent('PreInvocation', { conversationId: 'c-ne', invocationNum: 1, workspacePaths: [ws] }, { dataDir: tmp, now: () => 1000 });
    handleHookEvent('PostToolUse', { conversationId: 'c-ne', invocationNum: 1, toolName: 'edit_file', toolInput: { path: 'x.js' } }, { dataDir: tmp, now: () => 1100 });
    const stop = handleHookEvent('Stop', { conversationId: 'c-ne', invocationNum: 1, terminationReason: 'model_stop' }, { dataDir: tmp, now: () => 1200 });
    assert.equal(stop.decision, 'allow_stop');
    const task = readState(tmp).projects['d:/project/no-enforce'].tasks['c-ne'];
    assert.equal(task.status, 'unconfirmed');
    assert.equal(task.failureReason, 'checkpoint_enforcement_disabled');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('extractTurnFallback enforces step_index watermark, task.md attribution, and tolerates truncated JSONL', () => {
  const tmp = makeTempDir('sp-fb-');
  try {
    const cid = 'conv-fb-1';
    const logsDir = path.join(tmp, 'brain', cid, '.system_generated', 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    const transcriptPath = path.join(logsDir, 'transcript.jsonl');
    const taskMdPath = path.join(tmp, 'brain', cid, 'task.md');

    // Old task.md (5/5) NOT touched in this turn must be ignored
    fs.writeFileSync(taskMdPath, '- [x] Old 1\n- [x] Old 2\n', 'utf8');

    const lines = [
      // Prior turn step_index=2 (below watermark 10) -> must be ignored
      JSON.stringify({
        step_index: 2,
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'update_steps', args: { steps: JSON.stringify([{ title: 'Old done', status: 'done' }]) } }]
      }),
      // Current turn step_index=12 -> accepted
      JSON.stringify({
        step_index: 12,
        type: 'PLANNER_RESPONSE',
        tool_calls: [
          { name: 'edit_file', args: { path: 'src/core.mjs' } },
          {
            name: 'update_steps',
            args: {
              steps: JSON.stringify([
                { title: 'Init', status: 'done' },
                { title: 'Build core', status: 'in_progress' },
                { title: 'Add tests', status: 'pending' }
              ])
            }
          }
        ]
      }),
      '{"step_index": 13, "truncated_line' // malformed tail line tolerated
    ];
    fs.writeFileSync(transcriptPath, lines.join('\n'), 'utf8');

    const fb = extractTurnFallback({
      conversationId: cid,
      transcriptPath,
      initialNumSteps: 10,
      taskMdTouchedInTurn: false,
      appDataDir: tmp
    });
    assert.ok(fb);
    assert.equal(fb.completedSteps, 1);
    assert.equal(fb.totalSteps, 3);
    assert.equal(fb.currentStepTitle, 'Build core');
    assert.equal(fb.inferred, true);
    assert.deepEqual(fb.unobservedWrites, ['src/core.mjs']);

    // When no current-turn update_steps and taskMdTouchedInTurn=false, task.md is NOT used
    fs.writeFileSync(transcriptPath, JSON.stringify({ step_index: 12, type: 'PLANNER_RESPONSE', tool_calls: [] }) + '\n', 'utf8');
    const fbNoTask = extractTurnFallback({
      conversationId: cid,
      transcriptPath,
      initialNumSteps: 10,
      taskMdTouchedInTurn: false,
      appDataDir: tmp
    });
    assert.equal(fbNoTask.totalSteps, 0);

    // When taskMdTouchedInTurn=true, task.md IS extracted
    const fbWithTask = extractTurnFallback({
      conversationId: cid,
      transcriptPath,
      initialNumSteps: 10,
      taskMdTouchedInTurn: true,
      appDataDir: tmp
    });
    assert.equal(fbWithTask.completedSteps, 2);
    assert.equal(fbWithTask.totalSteps, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
