import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  UNBOUND_WORKSPACE_KEY,
  isSafeLocalWorkspacePath,
  normalizeWorkspaceKey
} from '../src/paths.mjs';
import {
  DEFAULT_SETTINGS,
  MANUAL_OVERRIDE_STATUSES,
  OVERRIDES_SCHEMA_VERSION,
  appendDiagnostic,
  applyOverrideAction,
  createEmptyOverrides,
  readOverrides,
  updateOverrides,
  validateStepTuple
} from '../src/overrides-store.mjs';

function mkTempDir(prefix = 'ptmod-ov-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('validateStepTuple enforces 0/0, 0<=completed<=total, and completed consistency', () => {
  assert.equal(validateStepTuple({ status: 'in_progress', completedSteps: 0, totalSteps: 0 }).ok, true);
  assert.equal(validateStepTuple({ status: 'completed', completedSteps: 0, totalSteps: 0 }).ok, true);
  assert.equal(validateStepTuple({ status: 'interrupted', completedSteps: 3, totalSteps: 7 }).ok, true);
  assert.equal(validateStepTuple({ status: 'needs_condition', completedSteps: 2, totalSteps: 5 }).ok, true);
  assert.equal(validateStepTuple({ status: 'crashed', completedSteps: 3, totalSteps: 7 }).ok, true);
  assert.equal(validateStepTuple({ status: 'completed', completedSteps: 7, totalSteps: 7 }).ok, true);

  assert.equal(validateStepTuple({ status: 'in_progress', completedSteps: 8, totalSteps: 5 }).code, 'INVALID_STEP_RANGE');
  assert.equal(validateStepTuple({ status: 'in_progress', completedSteps: 8, totalSteps: 0 }).code, 'INVALID_STEP_RANGE');
  assert.equal(validateStepTuple({ status: 'in_progress', completedSteps: -1, totalSteps: 3 }).code, 'INVALID_STEP_RANGE');
  assert.equal(validateStepTuple({ status: 'in_progress', completedSteps: 1.5, totalSteps: 3 }).code, 'INVALID_STEP_RANGE');
  assert.equal(validateStepTuple({ status: 'completed', completedSteps: 3, totalSteps: 7 }).code, 'INCONSISTENT_COMPLETED_STEPS');
});

test('applyOverrideAction handles project/task overrides, one-click completion, ignored, archived, register, and settings', () => {
  const dir = mkTempDir();
  const wsDir = mkTempDir('ptmod-ws-');
  try {
    assert.equal(OVERRIDES_SCHEMA_VERSION, 2);
    assert.ok(MANUAL_OVERRIDE_STATUSES.includes('needs_condition'));
    assert.ok(MANUAL_OVERRIDE_STATUSES.includes('crashed'));

    // One-click task completed fills totalSteps while preserving setAtMs
    const r1 = updateOverrides((st) => applyOverrideAction(st, {
      type: 'set_task_override',
      workspacePath: wsDir,
      conversationId: 'conv-1',
      status: 'completed',
      currentTotalSteps: 7,
      now: 1000
    }), { dataDir: dir, now: () => 1000 });
    assert.equal(r1.result.ok, true);
    const key = r1.result.workspaceKey;
    assert.equal(r1.state.taskOverrides['conv-1'].status, 'completed');
    assert.equal(r1.state.taskOverrides['conv-1'].completedSteps, 7);
    assert.equal(r1.state.taskOverrides['conv-1'].totalSteps, 7);
    assert.equal(r1.state.taskOverrides['conv-1'].setAtMs, 1000);

    // Task needs_condition with conditionNote and explicit steps
    const r2 = updateOverrides((st) => applyOverrideAction(st, {
      type: 'set_task_steps',
      workspacePath: wsDir,
      conversationId: 'conv-2',
      status: 'needs_condition',
      completedSteps: 2,
      totalSteps: 5,
      conditionNote: '等待配置沙箱证书',
      now: 2000
    }), { dataDir: dir, now: () => 2000 });
    assert.equal(r2.result.ok, true);
    assert.equal(r2.state.taskOverrides['conv-2'].conditionNote, '等待配置沙箱证书');
    assert.equal(r2.state.taskOverrides['conv-2'].completedSteps, 2);

    // Invalid step tuple rejected without mutation
    const bad = updateOverrides((st) => applyOverrideAction(st, {
      type: 'set_task_steps',
      workspacePath: wsDir,
      conversationId: 'conv-2',
      status: 'in_progress',
      completedSteps: 8,
      totalSteps: 0
    }), { dataDir: dir });
    assert.equal(bad.result.ok, false);
    assert.equal(bad.result.code, 'INVALID_STEP_RANGE');
    assert.equal(bad.state.taskOverrides['conv-2'].completedSteps, 2);

    // Clear task override
    const r3 = updateOverrides((st) => applyOverrideAction(st, {
      type: 'clear_task_override',
      conversationId: 'conv-1'
    }), { dataDir: dir });
    assert.equal(r3.result.ok, true);
    assert.equal(r3.state.taskOverrides['conv-1'], undefined);

    // Project override, ignored, archived, register_workspace, settings
    const r4 = updateOverrides((st) => {
      applyOverrideAction(st, { type: 'set_project_override', workspacePath: wsDir, status: 'completed', note: '已交付', now: 3000 });
      applyOverrideAction(st, { type: 'set_ignored', workspacePath: wsDir, ignored: true });
      applyOverrideAction(st, { type: 'set_task_archived', conversationId: 'conv-old', archived: true });
      applyOverrideAction(st, { type: 'register_workspace', workspacePath: wsDir, now: 3000 });
      applyOverrideAction(st, { type: 'update_settings', settings: { showConversationBadges: false } });
      return { ok: true };
    }, { dataDir: dir, now: () => 3000 });

    assert.equal(r4.state.projectOverrides[key].status, 'completed');
    assert.equal(r4.state.projectOverrides[key].setAtMs, 3000);
    assert.equal(r4.state.ignoredWorkspaces[key], true);
    assert.equal(r4.state.archivedTasks['conv-old'], true);
    assert.equal(Boolean(r4.state.registeredWorkspaces[key]), true);
    assert.equal(r4.state.settings.showConversationBadges, false);
    assert.equal(r4.state.settings.tintSidebarRows, true);
    assert.equal(r4.state.settings.replaceNativeIcons, true);
    assert.equal(r4.state.settings.gitRefreshIntervalMs, DEFAULT_SETTINGS.gitRefreshIntervalMs);

    const r5 = updateOverrides((st) => applyOverrideAction(st, {
      type: 'update_settings',
      settings: { tintSidebarRows: false, replaceNativeIcons: false }
    }), { dataDir: dir, now: () => 3100 });
    assert.equal(r5.result.ok, true);
    assert.equal(r5.state.settings.tintSidebarRows, false);
    assert.equal(r5.state.settings.replaceNativeIcons, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});

test('readOverrides migrates legacy V1 state.json once without deleting state.json', () => {
  const dir = mkTempDir();
  try {
    const legacyState = {
      schemaVersion: 1,
      updatedAtMs: 5000,
      registeredWorkspaces: {
        'd:/project/legacy': {
          workspaceKey: 'd:/project/legacy',
          workspacePath: 'd:\\Project\\legacy',
          displayName: 'legacy',
          source: 'aux_manual',
          addedAtMs: 4000
        }
      },
      projects: {
        'd:/project/legacy': {
          revision: 3,
          workspaceKey: 'd:/project/legacy',
          workspacePath: 'd:\\Project\\legacy',
          displayName: 'legacy',
          ignored: true,
          manualOverride: { status: 'completed', note: 'v1 done', setAtMs: 4500 },
          tasks: {
            'conv-a': {
              taskKey: 'conv-a',
              conversationId: 'conv-a',
              archived: true,
              manualOverride: { status: 'needs_condition', completedSteps: 1, totalSteps: 3, conditionNote: '等密钥', setAtMs: 4600 }
            }
          }
        }
      },
      settings: {
        enforceStopCheckpoint: true,
        showConversationBadges: false
      }
    };
    const v1Path = path.join(dir, 'state.json');
    fs.writeFileSync(v1Path, JSON.stringify(legacyState, null, 2), 'utf8');

    const migrated = readOverrides(dir, { now: () => 9000 });
    assert.equal(migrated.schemaVersion, 2);
    assert.equal(migrated.registeredWorkspaces['d:/project/legacy'].workspacePath, 'd:\\Project\\legacy');
    assert.equal(migrated.ignoredWorkspaces['d:/project/legacy'], true);
    assert.equal(migrated.projectOverrides['d:/project/legacy'].status, 'completed');
    assert.equal(migrated.projectOverrides['d:/project/legacy'].setAtMs, 4500);
    assert.equal(migrated.archivedTasks['conv-a'], true);
    assert.equal(migrated.taskOverrides['conv-a'].status, 'needs_condition');
    assert.equal(migrated.taskOverrides['conv-a'].conditionNote, '等密钥');
    assert.equal(migrated.settings.showConversationBadges, false);
    // Legacy state.json preserved untouched on disk, overrides.json written
    assert.equal(fs.existsSync(v1Path), true);
    assert.equal(fs.existsSync(path.join(dir, 'overrides.json')), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('transient read failure on legacy state.json defers first V2 write and migrates cleanly once readable (F-001)', () => {
  const dir = mkTempDir('ptmod-v1-ebusy-');
  try {
    const v1Path = path.join(dir, 'state.json');
    fs.writeFileSync(v1Path, JSON.stringify({
      schemaVersion: 1,
      projects: {
        'd:/project/keep': {
          workspacePath: 'd:\\Project\\keep',
          ignored: true,
          tasks: { 'c-legacy': { conversationId: 'c-legacy', archived: true } }
        }
      }
    }), 'utf8');

    let failLegacy = true;
    const readFileSyncImpl = (p, enc) => {
      if (failLegacy && String(p).endsWith('state.json')) {
        const err = new Error('locked');
        err.code = 'EBUSY';
        throw err;
      }
      return fs.readFileSync(p, enc);
    };

    assert.throws(() => {
      updateOverrides((st) => {
        st.archivedTasks['c-new'] = true;
        return { ok: true };
      }, { dataDir: dir, retryDelaysMs: [1, 1], readFileSyncImpl });
    }, (err) => err?.code === 'TRANSIENT_IO_ERROR');

    // First V2 write MUST have been deferred — overrides.json does not exist yet
    assert.equal(fs.existsSync(path.join(dir, 'overrides.json')), false);

    // Once legacy file is readable, next update migrates V1 data AND persists the new edit
    failLegacy = false;
    const ok = updateOverrides((st) => {
      st.archivedTasks['c-new'] = true;
      return { ok: true };
    }, { dataDir: dir, retryDelaysMs: [1, 1], readFileSyncImpl });
    assert.equal(ok.state.ignoredWorkspaces['d:/project/keep'], true);
    assert.equal(ok.state.archivedTasks['c-legacy'], true);
    assert.equal(ok.state.archivedTasks['c-new'], true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('dead-lock two-contender reclaim, transient I/O retry, and corrupt .bak recovery', () => {
  const dir = mkTempDir();
  try {
    // 1. Seed legacy V1 state.json, migrate, then edit in V2 so V2 differs from legacy V1
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
      schemaVersion: 1,
      projects: { 'd:/legacy/stale': { workspacePath: 'd:\\legacy\\stale', ignored: true } }
    }), 'utf8');
    updateOverrides((st) => {
      delete st.ignoredWorkspaces['d:/legacy/stale'];
      st.archivedTasks['conv-keep'] = true;
      return { ok: true };
    }, { dataDir: dir, now: () => 1000 });

    // 2. Corrupt overrides.json -> restores from overrides.json.bak across consecutive reads & subsequent edit
    fs.writeFileSync(path.join(dir, 'overrides.json'), '{broken json', 'utf8');
    const recovered1 = readOverrides(dir, { now: () => 2000 });
    assert.equal(recovered1.archivedTasks['conv-keep'], true);
    assert.equal(recovered1.ignoredWorkspaces['d:/legacy/stale'], undefined);
    const filesAfterCorrupt = fs.readdirSync(dir);
    assert.ok(filesAfterCorrupt.some((f) => f.startsWith('overrides.json.corrupt.')));

    // Second consecutive read (while overrides.json is still absent) MUST still prefer valid V2 .bak over V1 state.json
    const recovered2 = readOverrides(dir, { now: () => 2500 });
    assert.equal(recovered2.archivedTasks['conv-keep'], true);
    assert.equal(recovered2.ignoredWorkspaces['d:/legacy/stale'], undefined);

    // Subsequent edit after recovery persists BOTH recovered V2 overrides and the new edit cleanly
    const afterEdit = updateOverrides((st) => {
      st.archivedTasks['conv-added-after-recovery'] = true;
      return { ok: true };
    }, { dataDir: dir, now: () => 3000 });
    assert.equal(afterEdit.state.archivedTasks['conv-keep'], true);
    assert.equal(afterEdit.state.archivedTasks['conv-added-after-recovery'], true);
    assert.equal(fs.existsSync(path.join(dir, 'overrides.json')), true);

    // 3. Transient EBUSY retries without wiping overrides.json
    let attempts = 0;
    const readWithRetry = readOverrides(dir, {
      retryDelaysMs: [1, 1, 1],
      readFileSyncImpl: (p, enc) => {
        attempts++;
        if (attempts <= 2) {
          const e = new Error('busy');
          e.code = 'EBUSY';
          throw e;
        }
        return fs.readFileSync(p, enc);
      }
    });
    assert.equal(attempts, 3);
    assert.equal(readWithRetry.archivedTasks['conv-keep'], true);

    // 4. Dead lock reclaim interleaving: if contender 1 replaces dead lock before contender 2 enters reclaim,
    // contender 2 must NOT delete contender 1's live replacement lock
    const lockPath = path.join(dir, 'overrides.lock');
    fs.writeFileSync(lockPath, JSON.stringify({ ownerToken: 'dead-tok', pid: 999999, createdAtMs: 100 }), 'utf8');
    let contender1Injected = false;
    assert.throws(() => {
      updateOverrides((st) => st, {
        dataDir: dir,
        now: () => 50_000,
        lockTimeoutMs: 120,
        staleLockMs: 10_000,
        isPidAlive: (pid) => pid === 424242,
        onBeforeReclaim: () => {
          if (!contender1Injected) {
            contender1Injected = true;
            // Simulate contender 1 winning reclaim and holding live lock
            fs.writeFileSync(lockPath, JSON.stringify({ ownerToken: 'live-contender-1', pid: 424242, createdAtMs: 49_999 }), 'utf8');
          }
        }
      });
    }, (err) => err?.code === 'LOCK_BUSY');
    const survivingLock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    assert.equal(survivingLock.ownerToken, 'live-contender-1');

    // Clean up lock and check appendDiagnostic
    fs.unlinkSync(lockPath);
    appendDiagnostic({ code: 'test_diag', detail: 'ok' }, dir);
    assert.equal(fs.existsSync(path.join(dir, 'diagnostics.jsonl')), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createEmptyOverrides produces valid v2 shape', () => {
  const empty = createEmptyOverrides(12345);
  assert.equal(empty.schemaVersion, 2);
  assert.equal(empty.updatedAtMs, 12345);
  assert.deepEqual(empty.registeredWorkspaces, {});
  assert.deepEqual(empty.projectOverrides, {});
  assert.deepEqual(empty.taskOverrides, {});
  assert.deepEqual(empty.ignoredWorkspaces, {});
  assert.deepEqual(empty.archivedTasks, {});
  assert.equal(empty.settings.showConversationBadges, true);
  assert.equal(empty.settings.showUnboundBox, true);
  assert.equal(empty.settings.autoCollapseCompletedProjects, true);
});

test('UNBOUND_WORKSPACE_KEY sentinel is rejected by path normalization and workspace-scoped actions, while allowed on task overrides & new settings', () => {
  assert.equal(UNBOUND_WORKSPACE_KEY, '__unbound__');
  assert.equal(isSafeLocalWorkspacePath(UNBOUND_WORKSPACE_KEY, 'win32'), false);
  assert.equal(isSafeLocalWorkspacePath(UNBOUND_WORKSPACE_KEY, 'linux'), false);
  assert.equal(normalizeWorkspaceKey(UNBOUND_WORKSPACE_KEY, 'win32'), '');
  assert.equal(normalizeWorkspaceKey(UNBOUND_WORKSPACE_KEY, 'linux'), '');
  assert.equal(DEFAULT_SETTINGS.showUnboundBox, true);
  assert.equal(DEFAULT_SETTINGS.autoCollapseCompletedProjects, true);

  const dir = mkTempDir('ptmod-unbound-ov-');
  try {
    const st = createEmptyOverrides(5000);
    for (const badAction of [
      { type: 'set_project_override', workspaceKey: UNBOUND_WORKSPACE_KEY, status: 'completed' },
      { type: 'set_project_override', workspacePath: UNBOUND_WORKSPACE_KEY, status: 'completed' },
      { type: 'clear_project_override', workspaceKey: UNBOUND_WORKSPACE_KEY },
      { type: 'set_ignored', workspaceKey: UNBOUND_WORKSPACE_KEY, ignored: true },
      { type: 'register_workspace', workspacePath: UNBOUND_WORKSPACE_KEY },
      { type: 'unregister_workspace', workspaceKey: UNBOUND_WORKSPACE_KEY }
    ]) {
      const res = applyOverrideAction(st, badAction);
      assert.equal(res.ok, false, `Expected ${badAction.type} to reject UNBOUND_WORKSPACE_KEY`);
      assert.equal(res.code, 'INVALID_WORKSPACE');
    }

    // Task overrides and archive actions MUST preserve UNBOUND_WORKSPACE_KEY cleanly
    const tOv = applyOverrideAction(st, {
      type: 'set_task_override',
      conversationId: 'conv-unbound-1',
      workspaceKey: UNBOUND_WORKSPACE_KEY,
      workspacePath: '',
      status: 'completed',
      currentTotalSteps: 3,
      now: 6000
    });
    assert.equal(tOv.ok, true);
    assert.equal(tOv.workspaceKey, UNBOUND_WORKSPACE_KEY);
    assert.equal(st.taskOverrides['conv-unbound-1'].workspaceKey, UNBOUND_WORKSPACE_KEY);
    assert.equal(st.taskOverrides['conv-unbound-1'].completedSteps, 3);

    const tSteps = applyOverrideAction(st, {
      type: 'set_task_steps',
      conversationId: 'conv-unbound-2',
      workspaceKey: UNBOUND_WORKSPACE_KEY,
      status: 'needs_condition',
      completedSteps: 1,
      totalSteps: 4,
      conditionNote: '等待配置',
      now: 6100
    });
    assert.equal(tSteps.ok, true);
    assert.equal(st.taskOverrides['conv-unbound-2'].workspaceKey, UNBOUND_WORKSPACE_KEY);

    const tArch = applyOverrideAction(st, { type: 'set_task_archived', conversationId: 'conv-unbound-1', archived: true });
    assert.equal(tArch.ok, true);
    assert.equal(st.archivedTasks['conv-unbound-1'], true);

    const tClear = applyOverrideAction(st, { type: 'clear_task_override', conversationId: 'conv-unbound-1' });
    assert.equal(tClear.ok, true);
    assert.equal(st.taskOverrides['conv-unbound-1'], undefined);

    // Settings persistence & hydration for showUnboundBox and autoCollapseCompletedProjects
    const upd = updateOverrides((s) => applyOverrideAction(s, {
      type: 'update_settings',
      settings: { showUnboundBox: false, autoCollapseCompletedProjects: false }
    }), { dataDir: dir, now: () => 7000 });
    assert.equal(upd.result.ok, true);
    const reloaded = readOverrides(dir);
    assert.equal(reloaded.settings.showUnboundBox, false);
    assert.equal(reloaded.settings.autoCollapseCompletedProjects, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
