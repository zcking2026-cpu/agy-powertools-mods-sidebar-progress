import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { readState, updateState } from '../src/store.mjs';
import { applyManualAction } from '../src/domain-actions.mjs';
import { buildSharedSnapshot } from '../src/view-model.mjs';
import { handleHookEvent } from '../src/hook-handler.mjs';
import { handleMcpMessage } from '../src/mcp-server.mjs';
import { startAuxPaneServer } from '../src/aux-pane-server.mjs';

function makeTempDir(prefix = 'sp-mcp-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('MCP initialize and tools/list expose sidebar_progress_update and sidebar_progress_get', () => {
  const initRes = handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.equal(initRes.id, 1);
  assert.ok(initRes.result.capabilities.tools);

  const listRes = handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  const names = listRes.result.tools.map((t) => t.name);
  assert.deepEqual(names, ['sidebar_progress_update', 'sidebar_progress_get']);
  const statusEnum = listRes.result.tools[0].inputSchema.properties.status.enum;
  assert.ok(statusEnum.includes('crashed'));
  assert.ok(statusEnum.includes('needs_condition'));
  assert.ok(listRes.result.tools[0].inputSchema.properties.condition_note);
});

test('MCP sidebar_progress_update enforces turn_token workspace binding, stages tokenless calls, and rejects invalid tuples', () => {
  const tmp = makeTempDir();
  try {
    const ws = 'D:\\Project\\mcp-app';
    handleHookEvent('PreInvocation', {
      conversationId: 'c-mcp',
      invocationNum: 1,
      workspacePaths: [ws]
    }, { dataDir: tmp, now: () => 1000 });
    handleHookEvent('PostToolUse', {
      conversationId: 'c-mcp',
      invocationNum: 1,
      toolName: 'edit_file',
      toolInput: { path: 'src/a.mjs' }
    }, { dataDir: tmp, now: () => 1100 });

    const token = readState(tmp).activeTurns['c-mcp'].turnToken;

    // 1. Mismatched workspace + token rejected with ZERO mutation
    const mismatch = handleMcpMessage({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'sidebar_progress_update',
        arguments: {
          workspace_path: 'D:\\Project\\wrong-repo',
          status: 'in_progress',
          completed_steps: 1,
          total_steps: 4,
          current_step_title: 'Wrong ws',
          turn_token: token
        }
      }
    }, { dataDir: tmp, now: () => 1200 });
    const mismatchPayload = JSON.parse(mismatch.result.content[0].text);
    assert.equal(mismatchPayload.ok, false);
    assert.equal(mismatchPayload.code, 'WORKSPACE_TURN_MISMATCH');
    assert.equal(readState(tmp).projects['d:/project/wrong-repo'], undefined);

    // 2. Invalid step tuple 8/0 rejected
    const badTuple = handleMcpMessage({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: {
        name: 'sidebar_progress_update',
        arguments: {
          workspace_path: ws,
          status: 'in_progress',
          completed_steps: 8,
          total_steps: 0,
          current_step_title: 'Bad',
          turn_token: token
        }
      }
    }, { dataDir: tmp, now: () => 1250 });
    assert.equal(JSON.parse(badTuple.result.content[0].text).code, 'INVALID_STEP_RANGE');

    // 3. Valid tokened call with needs_condition + condition_note commits atomically
    const okCall = handleMcpMessage({
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: {
        name: 'sidebar_progress_update',
        arguments: {
          workspace_path: ws,
          status: 'needs_condition',
          completed_steps: 2,
          total_steps: 5,
          current_step_title: 'Deploy webhook',
          condition_note: '等待配置生产回调域名',
          turn_token: token
        }
      }
    }, { dataDir: tmp, now: () => 1300 });
    const okPayload = JSON.parse(okCall.result.content[0].text);
    assert.equal(okPayload.ok, true);
    assert.equal(okPayload.staged, false);
    assert.equal(okPayload.coveredWorkRevision, 1);

    // 4. Tokenless call stages into pendingCheckpoints without mutating projects
    const stagedCall = handleMcpMessage({
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: {
        name: 'sidebar_progress_update',
        arguments: {
          workspace_path: ws,
          task_id: 'sub-task-2',
          status: 'completed',
          completed_steps: 3,
          total_steps: 3,
          current_step_title: 'Staged done'
        }
      }
    }, { dataDir: tmp, now: () => 1400 });
    const stagedPayload = JSON.parse(stagedCall.result.content[0].text);
    assert.equal(stagedPayload.ok, true);
    assert.equal(stagedPayload.staged, true);
    assert.ok(readState(tmp).pendingCheckpoints[stagedPayload.checkpointId]);
    assert.equal(readState(tmp).projects['d:/project/mcp-app'].tasks['sub-task-2'], undefined);

    // 5. sidebar_progress_get returns aggregated project counts and task details
    const getCall = handleMcpMessage({
      jsonrpc: '2.0',
      id: 14,
      method: 'tools/call',
      params: { name: 'sidebar_progress_get', arguments: { workspace_path: ws } }
    }, { dataDir: tmp, now: () => 1500 });
    const getPayload = JSON.parse(getCall.result.content[0].text);
    assert.equal(getPayload.ok, true);
    assert.equal(getPayload.projects.length, 1);
    assert.equal(getPayload.projects[0].remainingTaskCount, 1);
    assert.equal(getPayload.projects[0].tasks[0].conditionNote, '等待配置生产回调域名');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Aux Pane HTTP server enforces timingSafeEqual token auth, supports fresh no-CDP workspace registration and edits, and uses zero innerHTML', async () => {
  const tmp = makeTempDir('sp-aux-');
  const projectDir = path.join(tmp, 'my-proj');
  fs.mkdirSync(projectDir, { recursive: true });
  const token = 'secret-aux-token-12345';

  const srv = await startAuxPaneServer({
    port: 0,
    token,
    getSnapshot: () => buildSharedSnapshot({
      state: readState(tmp),
      discoveredWorkspaces: new Map(),
      gitByWorkspaceKey: new Map(),
      cdpStatus: { connected: false, reason: 'no_cdp_port' }
    }),
    onAction: (action) => {
      const { result } = updateState((state) => applyManualAction(state, action), { dataDir: tmp });
      return result;
    },
    onRefreshGit: async () => ({ ok: true }),
    onRescanInventory: async () => ({ ok: true })
  });

  try {
    // 1. Missing / wrong token -> 401
    const unauth = await fetch(`${srv.url}/api/snapshot`);
    assert.equal(unauth.status, 401);
    const wrong = await fetch(`${srv.url}/api/snapshot`, { headers: { 'x-sidecar-token': 'wrong-token' } });
    assert.equal(wrong.status, 401);

    // 2. HTML shell served safely without innerHTML / eval
    const htmlRes = await fetch(`${srv.url}/?token=${encodeURIComponent(token)}`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.doesNotMatch(html, /\binnerHTML\b|\bouterHTML\b|\binsertAdjacentHTML\b|\beval\s*\(/);

    // 3. Fresh no-CDP workflow: register local workspace + add manual steps + toggle needs_condition
    const regRes = await fetch(`${srv.url}/api/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sidecar-token': token },
      body: JSON.stringify({ type: 'register_workspace', workspacePath: projectDir })
    });
    assert.equal(regRes.status, 200);
    assert.equal((await regRes.json()).ok, true);

    const stepRes = await fetch(`${srv.url}/api/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sidecar-token': token },
      body: JSON.stringify({
        type: 'set_manual_steps',
        workspacePath: projectDir,
        taskKey: 'task-1',
        title: '上线检查',
        status: 'needs_condition',
        completedSteps: 1,
        totalSteps: 4,
        conditionNote: '等待域名备案通过'
      })
    });
    assert.equal(stepRes.status, 200);
    assert.equal((await stepRes.json()).ok, true);

    const snapRes = await fetch(`${srv.url}/api/snapshot`, { headers: { 'x-sidecar-token': token } });
    assert.equal(snapRes.status, 200);
    const snap = await snapRes.json();
    assert.equal(snap.cdpStatus.connected, false);
    assert.equal(snap.projects.length, 1);
    assert.equal(snap.projects[0].progressBadge.text, '⏳ 完0 差1 · 1/4');
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
