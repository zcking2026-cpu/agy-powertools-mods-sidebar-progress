import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  ACTION_BINDING_NAME,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_TTL_MS,
  PAGE_WORLD_OBSERVER_EXPRESSION,
  TELEMETRY_BINDING_NAME,
  createBindingActionRouter,
  createTelemetryRouter,
  resolveHeaderIdentities
} from '../src/cdp-client.mjs';
import { createSidebarRenderer } from '../src/sidebar-renderer.js';
import { startAuxPaneServer } from '../src/aux-pane-server.mjs';
import { applyOverrideAction, readOverrides, updateOverrides } from '../src/overrides-store.mjs';
import { buildSharedSnapshot } from '../src/view-model.mjs';
import { startSidecar } from '../src/sidecar-main.mjs';

class MockElement {
  constructor(tag, doc) {
    this.tagName = String(tag).toUpperCase();
    this.doc = doc;
    this.attrs = new Map();
    this.children = [];
    this.parentNode = null;
    this.listeners = new Map();
    this.style = {};
    this._textContent = '';
  }
  get textContent() {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }
  set textContent(val) {
    this._textContent = String(val ?? '');
    this.children = [];
  }
  set innerHTML(_v) {
    throw new Error('innerHTML is forbidden by security policy');
  }
  setAttribute(k, v) { this.attrs.set(String(k), String(v)); }
  getAttribute(k) { return this.attrs.has(String(k)) ? this.attrs.get(String(k)) : null; }
  removeAttribute(k) { this.attrs.delete(String(k)); }
  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
    this.parentNode = null;
  }
  addEventListener(type, fn) {
    const list = this.listeners.get(type) || [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type, fn) {
    const list = this.listeners.get(type) || [];
    this.listeners.set(type, list.filter((f) => f !== fn));
  }
  dispatch(type, ev = {}) {
    const event = { target: this, stopPropagation() {}, preventDefault() {}, ...ev };
    for (const fn of [...(this.listeners.get(type) || [])]) fn(event);
  }
  getBoundingClientRect() { return { left: 0, right: 240, top: 40, bottom: 64 }; }
  matches(sel) {
    if (sel.startsWith('[') && sel.endsWith(']')) {
      const inner = sel.slice(1, -1);
      const eq = inner.indexOf('=');
      if (eq === -1) return this.attrs.has(inner);
      const k = inner.slice(0, eq);
      const v = inner.slice(eq + 1).replace(/^"|"$/g, '');
      return this.getAttribute(k) === v;
    }
    if (sel.startsWith('.')) {
      const cls = String(this.getAttribute('class') || '').split(/\s+/);
      return cls.includes(sel.slice(1));
    }
    if (sel.startsWith('a[href^="/c/"]')) {
      return this.tagName === 'A' && String(this.getAttribute('href') || '').startsWith('/c/');
    }
    return this.tagName.toLowerCase() === sel.toLowerCase();
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (node) => {
      for (const ch of node.children) {
        if (ch.matches(sel)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
}

class MockDocument {
  constructor() {
    this.head = new MockElement('head', this);
    this.body = new MockElement('body', this);
    this.listeners = new Map();
  }
  createElement(tag) { return new MockElement(tag, this); }
  createTextNode(text) {
    const n = new MockElement('#text', this);
    n.textContent = text;
    return n;
  }
  getElementById(id) {
    for (const root of [this.head, this.body]) {
      const hit = root.querySelectorAll(`[id="${id}"]`)[0];
      if (hit) return hit;
    }
    return null;
  }
  querySelectorAll(sel) {
    return [...this.head.querySelectorAll(sel), ...this.body.querySelectorAll(sel)];
  }
  addEventListener(type, fn) {
    const list = this.listeners.get(type) || [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type, fn) {
    const list = this.listeners.get(type) || [];
    this.listeners.set(type, list.filter((f) => f !== fn));
  }
}

test('CDP dual-world boundaries: telemetry rejects mutations, action requires target+context+nonce', () => {
  assert.equal(TELEMETRY_BINDING_NAME, '__ptmodSpTelemetry');
  assert.equal(ACTION_BINDING_NAME, '__ptmodSpAction');
  assert.equal(HEARTBEAT_INTERVAL_MS, 10_000);
  assert.equal(HEARTBEAT_TTL_MS, 35_000);
  assert.equal(PAGE_WORLD_OBSERVER_EXPRESSION.includes('__ptmodSpAction'), false);
  assert.equal(PAGE_WORLD_OBSERVER_EXPRESSION.includes('bridgeNonce'), false);

  const receivedTelemetry = [];
  const teleRouter = createTelemetryRouter({
    expectedTargetId: 'hub-1',
    onTelemetry: (snap) => receivedTelemetry.push(snap)
  });

  // Valid telemetry snapshot accepted
  assert.equal(teleRouter.handleBindingCall({
    targetId: 'hub-1',
    payload: JSON.stringify({ kind: 'telemetry_snapshot', headers: [], projects: [], conversations: [], capabilities: { hasStore: true } })
  }), true);
  assert.equal(receivedTelemetry.length, 1);

  // Mutation attempt over telemetry binding strictly rejected
  assert.equal(teleRouter.handleBindingCall({
    targetId: 'hub-1',
    payload: JSON.stringify({ type: 'set_project_override', status: 'completed' })
  }), false);
  // Wrong target rejected
  assert.equal(teleRouter.handleBindingCall({
    targetId: 'other-tab',
    payload: JSON.stringify({ kind: 'telemetry_snapshot', headers: [] })
  }), false);

  // Action router enforces targetId + executionContextId + nonce + allowlist
  const actions = [];
  const actRouter = createBindingActionRouter({
    expectedTargetId: 'hub-1',
    expectedContextId: 42,
    expectedNonce: 'secret-nonce-123',
    resolveHid: (hid) => (hid === 'h1' ? { workspaceKey: 'd:/p/a', workspacePath: 'D:\\p\\a' } : null),
    resolveConversation: () => null,
    onValidAction: (act) => actions.push(act)
  });

  assert.equal(actRouter.handleBindingCall({
    targetId: 'hub-1',
    executionContextId: 1, // wrong (main world!)
    payload: JSON.stringify({ nonce: 'secret-nonce-123', type: 'set_project_override', hid: 'h1', status: 'completed' })
  }), false);
  assert.equal(actRouter.handleBindingCall({
    targetId: 'hub-1',
    executionContextId: 42,
    payload: JSON.stringify({ nonce: 'wrong', type: 'set_project_override', hid: 'h1', status: 'completed' })
  }), false);
  assert.equal(actRouter.handleBindingCall({
    targetId: 'hub-1',
    executionContextId: 42,
    payload: JSON.stringify({ nonce: 'secret-nonce-123', type: 'set_project_override', hid: 'h1', status: 'completed' })
  }), true);
  assert.equal(actions.length, 1);
  assert.equal(actions[0].workspacePath, 'D:\\p\\a');

  // Header resolution rejects ambiguous children and leaves unknown neutral
  const resolved = resolveHeaderIdentities([
    { hid: 'h-tier1', folderUri: 'file:///d:/Project/demo', childConversationIds: [] },
    { hid: 'h-conflict', folderUri: '', childConversationIds: ['c1', 'c2'] },
    { hid: 'h-unknown', folderUri: '', childConversationIds: [] }
  ], { c1: 'd:/p/one', c2: 'd:/p/two' }, 'win32');
  assert.equal(resolved.has('h-tier1'), true);
  assert.equal(resolved.has('h-conflict'), false);
  assert.equal(resolved.has('h-unknown'), false);
});

test('sidebar-renderer enforces event.isTrusted === true and renders V2 project/task badges safely without innerHTML', () => {
  const doc = new MockDocument();
  const h1 = doc.createElement('div');
  h1.setAttribute('data-testid', 'project-header');
  h1.setAttribute('data-ptmod-sp-hid', 'h1');
  doc.body.appendChild(h1);

  const row1 = doc.createElement('div');
  row1.setAttribute('class', 'agy-sidebar-row');
  const link1 = doc.createElement('a');
  link1.setAttribute('href', '/c/conv-crash');
  row1.appendChild(link1);
  doc.body.appendChild(row1);

  const sent = [];
  const fakeGlobal = {};
  const renderer = createSidebarRenderer(doc, {
    sendAction: (a) => sent.push(a),
    globalObj: fakeGlobal,
    heartbeatTtlMs: 60_000
  });

  renderer.applySnapshot({
    settings: { showConversationBadges: true },
    headersByHid: {
      h1: {
        workspaceKey: 'd:/p/a',
        workspacePath: 'D:\\p\\a',
        displayName: 'demo',
        completedTaskCount: 2,
        remainingTaskCount: 1,
        unknownTaskCount: 0,
        headlineStatus: 'crashed',
        progressBadge: { visible: true, tone: 'error', icon: '✕', text: '✕ 完2 差1 · 3/7' },
        git: { badgeText: 'GH ↑2', badgeTone: 'primary', branch: 'main' },
        tasks: []
      }
    },
    tasksByConversationId: {
      'conv-crash': {
        conversationId: 'conv-crash',
        taskKey: 'conv-crash',
        title: '调试注入',
        effectiveStatus: 'crashed',
        completedSteps: 3,
        totalSteps: 7,
        remainingSteps: 4,
        badge: { visible: true, tone: 'error', icon: '✕', text: '✕ 异常 3/7' }
      }
    }
  });

  assert.match(h1.textContent, /✕ 完2 差1 · 3\/7/);
  assert.match(h1.textContent, /GH ↑2/);
  assert.match(row1.textContent, /✕ 异常 3\/7/);

  // Untrusted synthetic click on pill must NOT open popover or send action
  const pill = h1.querySelector('.ptmod-sp-pill');
  pill.dispatch('click', { isTrusted: false });
  assert.equal(doc.body.querySelectorAll('.ptmod-sp-float').length, 0);

  // Trusted click opens popover, then untrusted click on action button is ignored
  pill.dispatch('click', { isTrusted: true });
  const floatEl = doc.body.querySelector('.ptmod-sp-float');
  assert.ok(floatEl);
  const doneBtn = floatEl.querySelectorAll('button')[0];
  doneBtn.dispatch('click', { isTrusted: false });
  assert.equal(sent.length, 0);

  // Trusted click on action button dispatches action
  doneBtn.dispatch('click', { isTrusted: true });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'set_project_override');
  assert.equal(sent[0].status, 'completed');

  renderer.dispose();
});

test('sidebar-renderer auto-disposes cleanly after heartbeat TTL expires on abrupt CDP disconnect', async () => {
  const doc = new MockDocument();
  const h1 = doc.createElement('div');
  h1.setAttribute('data-testid', 'project-header');
  h1.setAttribute('data-ptmod-sp-hid', 'h1');
  doc.body.appendChild(h1);

  const renderer = createSidebarRenderer(doc, {
    sendAction: () => {},
    globalObj: {},
    heartbeatTtlMs: 70
  });

  renderer.applySnapshot({
    settings: { showConversationBadges: true },
    headersByHid: {
      h1: {
        workspaceKey: 'd:/p/a',
        workspacePath: 'D:\\p\\a',
        displayName: 'demo',
        headlineStatus: 'completed',
        progressBadge: { visible: true, tone: 'success', icon: '✓', text: '✓ 完1' },
        git: { badgeText: 'GH ✓', badgeTone: 'success' },
        tasks: []
      }
    },
    tasksByConversationId: {}
  });
  assert.ok(doc.getElementById('ptmod-sp-style'));
  assert.equal(h1.querySelectorAll('[data-agy-ext-root="agy-powertools-mods-sidebar-progress"]').length, 1);

  // Stop sending heartbeats -> auto-dispose after 70ms
  await new Promise((r) => setTimeout(r, 140));
  assert.equal(doc.getElementById('ptmod-sp-style'), null);
  assert.equal(h1.querySelectorAll('[data-agy-ext-root="agy-powertools-mods-sidebar-progress"]').length, 0);
  assert.equal(h1.getAttribute('data-ptmod-sp-hid'), null);
});

test('Aux Pane server enforces constant-time token auth and supports no-CDP workspace enrollment & overrides', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptmod-aux-data-'));
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptmod-aux-ws-'));
  const token = 'test-sidecar-secret-token';

  const srv = await startAuxPaneServer({
    port: 0,
    token,
    getSnapshot: () => buildSharedSnapshot({
      overrides: readOverrides(dataDir),
      discoveredWorkspaces: new Map(),
      nativeConversationsByWorkspace: new Map(),
      stepInfoByConversationId: new Map(),
      gitByWorkspaceKey: new Map(),
      cdpStatus: { connected: false, reason: 'no_devtools_port_file' }
    }),
    onAction: (action) => updateOverrides((st) => applyOverrideAction(st, action), { dataDir }).result,
    onRefreshGit: async () => ({ ok: true }),
    onRescanInventory: async () => ({ ok: true, discovered: 0 })
  });

  try {
    // Unauthorized requests rejected
    const unauth = await fetch(`${srv.url}/api/snapshot`);
    assert.equal(unauth.status, 401);
    const wrongTok = await fetch(`${srv.url}/api/snapshot`, { headers: { 'x-sidecar-token': 'wrong' } });
    assert.equal(wrongTok.status, 401);

    // Authorized GET returns honest noCdpNotice
    const snap1Res = await fetch(`${srv.url}/api/snapshot`, { headers: { 'x-sidecar-token': token } });
    assert.equal(snap1Res.status, 200);
    const snap1 = await snap1Res.json();
    assert.ok(snap1.noCdpNotice.includes('添加本地项目目录'));

    // Register local project directory via POST /api/action
    const regRes = await fetch(`${srv.url}/api/action`, {
      method: 'POST',
      headers: { 'x-sidecar-token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'register_workspace', workspacePath: wsDir })
    });
    assert.equal(regRes.status, 200);
    const regJson = await regRes.json();
    assert.equal(regJson.ok, true);

    // Snapshot now lists the enrolled project
    const snap2 = await (await fetch(`${srv.url}/api/snapshot`, { headers: { 'x-sidecar-token': token } })).json();
    assert.equal(snap2.projects.length, 1);
    assert.equal(snap2.projects[0].workspacePath, path.resolve(wsDir));

    // Aux HTML & client script omit Stop-hook checkbox
    const clientJs = await (await fetch(`${srv.url}/aux-client.js`)).text();
    assert.equal(clientJs.includes('enforceStopCheckpoint'), false);
  } finally {
    await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(wsDir, { recursive: true, force: true });
  }
});

test('startSidecar V2 integrates host inventory, update_steps reader, overrides, and Aux API cleanly', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ptmod-sidecar-v2-'));
  const appDataDir = path.join(root, 'antigravity');
  const dataDir = path.join(root, 'plugin-data');
  const wsDir = path.join(root, 'demo-proj');
  fs.mkdirSync(wsDir, { recursive: true });
  fs.mkdirSync(path.join(appDataDir, 'annotations'), { recursive: true });
  const cid = 'conv-v2-e2e';
  const txDir = path.join(appDataDir, 'brain', cid, '.system_generated', 'logs', 'chunks', 'transcript');
  fs.mkdirSync(txDir, { recursive: true });

  const fileUri = `file:///${wsDir.replace(/\\/g, '/')}`;
  fs.writeFileSync(path.join(appDataDir, 'annotations', `${cid}.pbtxt`), `workspace_uri: "${fileUri}"\n`, 'utf8');
  fs.writeFileSync(
    path.join(txDir, '00000001.jsonl'),
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      tool_calls: [{
        name: 'update_steps',
        args: {
          steps: [
            { title: 'step 1', status: 'done' },
            { title: 'step 2', status: 'done' },
            { title: 'step 3', status: 'pending' }
          ]
        }
      }]
    }) + '\n',
    'utf8'
  );

  // Pick a free ephemeral port via auxPort option
  const token = 'sidecar-e2e-token';
  const runtime = await startSidecar({
    dataDir,
    appDataDir,
    auxPort: 0,
    auxToken: token,
    enableCdp: false,
    diskScanIntervalMs: 60_000,
    gitRefreshIntervalMs: 60_000
  });

  try {
    const snap = runtime.getSnapshot();
    assert.equal(snap.projects.length, 1);
    assert.equal(snap.projects[0].displayName, 'demo-proj');
    assert.equal(snap.projects[0].remainingTaskCount, 1);
    assert.equal(snap.projects[0].progressBadge.text, '⏸ 完0 差1 · 2/3');
    assert.equal(snap.tasksByConversationId[cid].badge.text, '⏸ 2/3 剩1');
  } finally {
    await runtime.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
