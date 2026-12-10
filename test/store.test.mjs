import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  PLUGIN_ID,
  normalizeWorkspaceKey,
  decodeFileUri,
  getPluginDataDir,
  getAntigravityDataDir,
  assertSafeBrainPath
} from '../src/paths.mjs';
import {
  DEFAULT_SETTINGS,
  createEmptyState,
  readState,
  updateState,
  appendDiagnostic
} from '../src/store.mjs';

function makeTempDir(prefix = 'sp-store-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('PLUGIN_ID matches companion plugin convention', () => {
  assert.equal(PLUGIN_ID, 'agy-powertools-mods-sidebar-progress');
  assert.match(PLUGIN_ID, /^agy-powertools-mods-[a-z0-9][a-z0-9-]{0,47}$/);
});

test('normalizeWorkspaceKey and decodeFileUri unify Windows casing, slashes, and non-ASCII URIs', () => {
  const rawWin = 'D:\\Project\\agy-插件\\左侧边栏进度展示\\';
  const rawSlash = 'd:/Project/agy-插件/左侧边栏进度展示';
  const fileUri = 'file:///d%3A/Project/agy-%E6%8F%92%E4%BB%B6/%E5%B7%A6%E4%BE%A7%E8%BE%B9%E6%A0%8F%E8%BF%9B%E5%BA%A6%E5%B1%95%E7%A4%BA/';

  const decoded = decodeFileUri(fileUri, 'win32');
  const k1 = normalizeWorkspaceKey(rawWin, 'win32');
  const k2 = normalizeWorkspaceKey(rawSlash, 'win32');
  const k3 = normalizeWorkspaceKey(decoded, 'win32');

  assert.equal(k1, 'd:/project/agy-插件/左侧边栏进度展示');
  assert.equal(k2, k1);
  assert.equal(k3, k1);
  assert.equal(normalizeWorkspaceKey('D:\\', 'win32'), 'd:/');
  assert.equal(normalizeWorkspaceKey('', 'win32'), '');
});

test('getPluginDataDir and getAntigravityDataDir honor env overrides', () => {
  const customData = path.join('D:', 'custom-data');
  const customApp = path.join('D:', 'custom-app');
  assert.equal(getPluginDataDir({ SIDEBAR_PROGRESS_DATA_DIR: customData }), customData);
  assert.equal(getAntigravityDataDir({ ANTIGRAVITY_APP_DATA_DIR: customApp }), customApp);
});

test('assertSafeBrainPath allows files inside target conversation brain and blocks escape', () => {
  const tmp = makeTempDir('sp-brain-');
  try {
    const cid = 'conv-1234-abcd';
    const logsDir = path.join(tmp, 'brain', cid, '.system_generated', 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    const transcript = path.join(logsDir, 'transcript.jsonl');
    fs.writeFileSync(transcript, '{}\n', 'utf8');

    const otherDir = path.join(tmp, 'brain', 'other-conv');
    fs.mkdirSync(otherDir, { recursive: true });
    const otherFile = path.join(otherDir, 'task.md');
    fs.writeFileSync(otherFile, '- [x] done\n', 'utf8');

    assert.equal(assertSafeBrainPath(transcript, cid, tmp), fs.realpathSync(transcript));
    assert.equal(assertSafeBrainPath(otherFile, cid, tmp), null);
    assert.equal(assertSafeBrainPath(path.join(logsDir, '..', '..', '..', 'other-conv', 'task.md'), cid, tmp), null);
    assert.equal(assertSafeBrainPath(transcript, '../bad', tmp), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('updateState writes atomically, maintains .bak, and recovers from corrupt state.json', () => {
  const tmp = makeTempDir();
  try {
    updateState((state) => {
      state.registeredWorkspaces['d:/project/a'] = {
        workspaceKey: 'd:/project/a',
        workspacePath: 'D:\\Project\\a',
        displayName: 'a',
        source: 'test',
        addedAtMs: 100
      };
    }, { dataDir: tmp, now: () => 100 });

    updateState((state) => {
      state.registeredWorkspaces['d:/project/b'] = {
        workspaceKey: 'd:/project/b',
        workspacePath: 'D:\\Project\\b',
        displayName: 'b',
        source: 'test',
        addedAtMs: 200
      };
    }, { dataDir: tmp, now: () => 200 });

    const statePath = path.join(tmp, 'state.json');
    const bakPath = path.join(tmp, 'state.json.bak');
    assert.equal(fs.existsSync(statePath), true);
    assert.equal(fs.existsSync(bakPath), true);

    // Corrupt state.json — readState must quarantine corrupt file and restore .bak
    fs.writeFileSync(statePath, '{broken json', 'utf8');
    const recovered = readState(tmp);
    assert.ok(recovered.registeredWorkspaces['d:/project/a']);
    const files = fs.readdirSync(tmp);
    assert.ok(files.some((f) => f.startsWith('state.json.corrupt.')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('live slow-writer lock is never deleted even when older than staleLockMs', () => {
  const tmp = makeTempDir();
  try {
    const lockPath = path.join(tmp, 'state.lock');
    fs.writeFileSync(lockPath, JSON.stringify({
      ownerToken: 'live-owner',
      pid: process.pid,
      createdAtMs: 1000
    }), 'utf8');

    assert.throws(() => {
      updateState((s) => s, {
        dataDir: tmp,
        now: () => 50000,
        staleLockMs: 10000,
        lockTimeoutMs: 60,
        isPidAlive: () => true
      });
    }, (err) => err?.code === 'LOCK_BUSY');

    const lockAfter = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    assert.equal(lockAfter.ownerToken, 'live-owner');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('deterministic 2-contender dead-lock reclaim never removes the winner replacement lock', () => {
  const tmp = makeTempDir();
  try {
    const lockPath = path.join(tmp, 'state.lock');
    const reclaimPath = path.join(tmp, 'state.reclaim.lock');
    // Dead lock left by crashed process
    fs.writeFileSync(lockPath, JSON.stringify({
      ownerToken: 'dead-owner-1',
      pid: 999999,
      createdAtMs: 1000
    }), 'utf8');

    // Simulate contender 2 racing inside onBeforeReclaim: contender 2 executes a full real
    // updateState recovery (acquiring state.reclaim.lock, replacing state.lock, committing c2,
    // and releasing locks) BEFORE contender 1 attempts reclaim. Neither write may be lost.
    let simulatedInterleave = false;
    const { state } = updateState((s) => {
      s.conversationToWorkspace['c1'] = 'd:/project/demo';
    }, {
      dataDir: tmp,
      now: () => 50000,
      staleLockMs: 10000,
      lockTimeoutMs: 500,
      isPidAlive: (pid) => pid === process.pid,
      onBeforeReclaim: () => {
        if (!simulatedInterleave) {
          simulatedInterleave = true;
          // Contender 2 runs real dead-lock reclaim and commits c2 first
          updateState((s2) => {
            s2.conversationToWorkspace['c2'] = 'd:/project/other';
          }, {
            dataDir: tmp,
            now: () => 50000,
            staleLockMs: 10000,
            lockTimeoutMs: 500,
            isPidAlive: (pid) => pid === process.pid
          });
        }
      }
    });

    assert.equal(state.conversationToWorkspace['c1'], 'd:/project/demo');
    assert.equal(state.conversationToWorkspace['c2'], 'd:/project/other');
    assert.equal(fs.existsSync(lockPath), false);
    assert.equal(fs.existsSync(reclaimPath), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('transient I/O read failure throws TRANSIENT_IO_ERROR without wiping state.json', () => {
  const tmp = makeTempDir();
  try {
    updateState((s) => {
      s.conversationToWorkspace['keep-me'] = 'd:/project/keep';
    }, { dataDir: tmp });

    const statePath = path.join(tmp, 'state.json');
    let attempts = 0;
    const fakeReadFile = () => {
      attempts++;
      const err = new Error('busy');
      err.code = 'EBUSY';
      throw err;
    };

    assert.throws(
      () => readState(tmp, { readFileSyncImpl: fakeReadFile, retryDelaysMs: [1, 1, 1] }),
      (err) => err?.code === 'TRANSIENT_IO_ERROR'
    );
    assert.equal(attempts, 4);
    // Original file remains completely untouched
    const intact = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.equal(intact.conversationToWorkspace['keep-me'], 'd:/project/keep');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('appendDiagnostic caps diagnostics.jsonl at 200 lines', () => {
  const tmp = makeTempDir();
  try {
    for (let i = 0; i < 230; i++) {
      appendDiagnostic({ seq: i, code: 'test_diag' }, tmp);
    }
    const diagPath = path.join(tmp, 'diagnostics.jsonl');
    const lines = fs.readFileSync(diagPath, 'utf8').trim().split('\n');
    assert.equal(lines.length, 200);
    assert.equal(JSON.parse(lines[0]).seq, 30);
    assert.equal(JSON.parse(lines[199]).seq, 229);
    assert.equal(DEFAULT_SETTINGS.enforceStopCheckpoint, true);
    assert.equal(DEFAULT_SETTINGS.showConversationBadges, true);
    assert.equal(createEmptyState(1).schemaVersion, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
