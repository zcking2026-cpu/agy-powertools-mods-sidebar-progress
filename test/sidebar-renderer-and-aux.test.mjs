import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

import {
  ACTION_BINDING_NAME,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_TTL_MS,
  PAGE_WORLD_OBSERVER_EXPRESSION,
  TELEMETRY_BINDING_NAME,
  createBindingActionRouter,
  createTelemetryRouter,
  discoverHubTargets,
  isValidLoopbackDebuggerUrl,
  readRendererStamp,
  resolveHeaderIdentities
} from '../src/cdp-client.mjs';
import { createSidebarRenderer } from '../src/sidebar-renderer.js';
import { startAuxPaneServer } from '../src/aux-pane-server.mjs';
import { applyOverrideAction, readOverrides, updateOverrides } from '../src/overrides-store.mjs';
import { classifyTask } from '../src/status-classifier.mjs';
import { buildSharedSnapshot } from '../src/view-model.mjs';
import { mergeTelemetryAndDiskState, startSidecar } from '../src/sidecar-main.mjs';

class MockElement {
  constructor(tag, doc, namespaceURI = 'http://www.w3.org/1999/xhtml') {
    this.tagName = String(tag).toUpperCase();
    this.namespaceURI = namespaceURI;
    this.doc = doc;
    this.attrs = new Map();
    this.children = [];
    this.parentNode = null;
    this.listeners = new Map();
    this.style = {};
    this._textContent = '';
  }
  get parentElement() {
    return this.parentNode;
  }
  get className() {
    const cls = this.getAttribute('class') || '';
    if (this.namespaceURI === 'http://www.w3.org/2000/svg') {
      return { baseVal: cls };
    }
    return cls;
  }
  set className(val) {
    this.setAttribute('class', String(val ?? ''));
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
  hasAttribute(k) { return this.attrs.has(String(k)); }
  removeAttribute(k) { this.attrs.delete(String(k)); }
  contains(node) {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    this.doc?._notifyMutation?.({ type: 'childList', target: this, addedNodes: [child], removedNodes: [] });
    return child;
  }
  insertBefore(newNode, refNode) {
    if (!refNode) return this.appendChild(newNode);
    const idx = this.children.indexOf(refNode);
    if (idx === -1) return this.appendChild(newNode);
    if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
    newNode.parentNode = this;
    const insertIdx = this.children.indexOf(refNode);
    this.children.splice(insertIdx === -1 ? this.children.length : insertIdx, 0, newNode);
    this.doc?._notifyMutation?.({ type: 'childList', target: this, addedNodes: [newNode], removedNodes: [] });
    return newNode;
  }
  get firstChild() {
    return this.children[0] || null;
  }
  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  remove() {
    if (!this.parentNode) return;
    const prevParent = this.parentNode;
    prevParent.children = prevParent.children.filter((c) => c !== this);
    this.parentNode = null;
    this.doc?._notifyMutation?.({ type: 'childList', target: prevParent, addedNodes: [], removedNodes: [this] });
  }
  closest(sel) {
    let cur = this;
    while (cur) {
      if (cur.matches?.(sel)) return cur;
      cur = cur.parentNode;
    }
    return null;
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
  _matchesSingle(part) {
    const sel = part.trim();
    if (!sel) return false;
    if (sel === '*') return this.tagName !== '#TEXT';
    if (sel.startsWith('[') && sel.endsWith(']') && sel.includes('][')) {
      const attrs = sel.match(/\[[^\]]+\]/g) || [];
      return attrs.length > 0 && attrs.every((a) => this._matchesSingle(a));
    }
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
    if (sel === 'a[href^="/c/"]') {
      return this.tagName === 'A' && String(this.getAttribute('href') || '').startsWith('/c/');
    }
    if (sel === 'a[href]') {
      return this.tagName === 'A' && this.attrs.has('href');
    }
    return this.tagName.toLowerCase() === sel.toLowerCase();
  }
  matches(sel) {
    if (sel.includes(',')) {
      return sel.split(',').some((p) => this._matchesSingle(p));
    }
    return this._matchesSingle(sel);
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
  createElementNS(ns, tag) { return new MockElement(tag, this, ns); }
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
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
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
    payload: JSON.stringify({
      kind: 'telemetry_snapshot',
      headers: [{ hid: 'h1', folderUri: 'file:///d:/p/a', childConversationIds: ['c1'] }],
      projects: [{ projectId: 'p1', name: 'a', folderUri: 'file:///d:/p/a' }],
      conversations: [],
      capabilities: { hasStore: true }
    })
  }), true);
  assert.equal(receivedTelemetry.length, 1);

  // F-003: Malformed nested telemetry (object childConversationIds / bad liveUpdateSteps / bad projects) rejected without throwing, preserving last valid state
  assert.equal(teleRouter.handleBindingCall({
    targetId: 'hub-1',
    payload: JSON.stringify({ kind: 'telemetry_snapshot', headers: [{ hid: 'h1', childConversationIds: { bad: true } }] })
  }), false);
  assert.equal(teleRouter.handleBindingCall({
    targetId: 'hub-1',
    payload: JSON.stringify({ kind: 'telemetry_snapshot', conversations: [{ id: 'c1', liveUpdateSteps: { bad: 1 } }] })
  }), false);
  assert.equal(teleRouter.handleBindingCall({
    targetId: 'hub-1',
    payload: JSON.stringify({ kind: 'telemetry_snapshot', projects: ['not-an-object'] })
  }), false);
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

  // F-001: Action router enforces targetId + executionContextId + nonce + expectedWorkspaceKey + mappingRevision
  const actions = [];
  let currentRev = 1;
  let currentHidTarget = { workspaceKey: 'd:/p/a', workspacePath: 'D:\\p\\a' };
  const actRouter = createBindingActionRouter({
    expectedTargetId: 'hub-1',
    expectedContextId: 42,
    expectedNonce: 'secret-nonce-123',
    getMappingRevision: () => currentRev,
    resolveHid: (hid) => (hid === 'h1' ? currentHidTarget : null),
    resolveConversation: (cid) => (cid === 'c1' ? { workspaceKey: 'd:/p/a', workspacePath: 'D:\\p\\a' } : null),
    onValidAction: (act) => actions.push(act)
  });

  assert.equal(actRouter.handleBindingCall({
    targetId: 'hub-1',
    executionContextId: 1, // wrong (main world!)
    payload: JSON.stringify({ nonce: 'secret-nonce-123', type: 'set_project_override', hid: 'h1', expectedWorkspaceKey: 'd:/p/a', mappingRevision: 1, status: 'completed' })
  }), false);
  assert.equal(actRouter.handleBindingCall({
    targetId: 'hub-1',
    executionContextId: 42,
    payload: JSON.stringify({ nonce: 'wrong', type: 'set_project_override', hid: 'h1', expectedWorkspaceKey: 'd:/p/a', mappingRevision: 1, status: 'completed' })
  }), false);
  // Missing expectedWorkspaceKey / stale revision rejected
  assert.equal(actRouter.handleBindingCall({
    targetId: 'hub-1',
    executionContextId: 42,
    payload: JSON.stringify({ nonce: 'secret-nonce-123', type: 'set_project_override', hid: 'h1', status: 'completed' })
  }), false);
  assert.equal(actRouter.handleBindingCall({
    targetId: 'hub-1',
    executionContextId: 42,
    payload: JSON.stringify({ nonce: 'secret-nonce-123', type: 'set_project_override', hid: 'h1', expectedWorkspaceKey: 'd:/p/a', mappingRevision: 1, status: 'completed' })
  }), true);
  assert.equal(actions.length, 1);
  assert.equal(actions[0].workspacePath, 'D:\\p\\a');

  // If Page World telemetry remaps h1 from project A -> project B (rev 2), a stale trusted click for A (rev 1) MUST produce zero writes!
  currentRev = 2;
  currentHidTarget = { workspaceKey: 'd:/p/b', workspacePath: 'D:\\p\\b' };
  assert.equal(actRouter.handleBindingCall({
    targetId: 'hub-1',
    executionContextId: 42,
    payload: JSON.stringify({ nonce: 'secret-nonce-123', type: 'set_project_override', hid: 'h1', expectedWorkspaceKey: 'd:/p/a', mappingRevision: 1, status: 'completed' })
  }), false);
  assert.equal(actRouter.handleBindingCall({
    targetId: 'hub-1',
    executionContextId: 42,
    payload: JSON.stringify({ nonce: 'secret-nonce-123', type: 'set_project_override', hid: 'h1', expectedWorkspaceKey: 'd:/p/a', mappingRevision: 2, status: 'completed' })
  }), false);
  assert.equal(actions.length, 1);

  // Conversation action requires matching expectedWorkspaceKey
  assert.equal(actRouter.handleBindingCall({
    targetId: 'hub-1',
    executionContextId: 42,
    payload: JSON.stringify({ nonce: 'secret-nonce-123', type: 'set_task_override', conversationId: 'c1', expectedWorkspaceKey: 'd:/p/other', status: 'completed' })
  }), false);
  assert.equal(actRouter.handleBindingCall({
    targetId: 'hub-1',
    executionContextId: 42,
    payload: JSON.stringify({ nonce: 'secret-nonce-123', type: 'set_task_override', conversationId: 'c1', expectedWorkspaceKey: 'd:/p/a', status: 'completed' })
  }), true);
  assert.equal(actions.length, 2);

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

test('sidebar-renderer applies color-layered rows, non-destructive SVG icon replacement, compact triggers, and trusted popovers without innerHTML', () => {
  const doc = new MockDocument();

  // Realistic project-header-container + button project-header with chevron SVG, folder SVG, title, and action button SVG
  const h1Container = doc.createElement('div');
  h1Container.setAttribute('data-testid', 'project-header-container');
  const h1 = doc.createElement('button');
  h1.setAttribute('data-testid', 'project-header');
  h1.setAttribute('data-ptmod-sp-hid', 'h1');
  const chevronSvg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  chevronSvg.setAttribute('class', 'native-chevron');
  const folderSvg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  folderSvg.setAttribute('class', 'native-folder');
  const h1Title = doc.createElement('span');
  h1Title.textContent = 'demo';
  const plusBtn = doc.createElement('button');
  const plusSvg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  plusSvg.setAttribute('class', 'native-plus');
  plusBtn.appendChild(plusSvg);
  h1.appendChild(chevronSvg);
  h1.appendChild(folderSvg);
  h1.appendChild(h1Title);
  h1Container.appendChild(h1);
  h1Container.appendChild(plusBtn);
  doc.body.appendChild(h1Container);

  // Second header with 1 leading folder SVG, title, trailing non-interactive SVG (must NOT be hidden), and internal action button SVG
  const h2 = doc.createElement('div');
  h2.setAttribute('data-testid', 'project-header');
  h2.setAttribute('data-ptmod-sp-hid', 'h2');
  const h2SingleSvg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const h2Title = doc.createElement('span');
  h2Title.textContent = 'clean-repo';
  const h2TrailingSvg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  h2TrailingSvg.setAttribute('class', 'native-trailing-indicator');
  const h2ActionBtn = doc.createElement('button');
  const h2ActionSvg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  h2ActionBtn.appendChild(h2ActionSvg);
  h2.appendChild(h2SingleSvg);
  h2.appendChild(h2Title);
  h2.appendChild(h2TrailingSvg);
  h2.appendChild(h2ActionBtn);
  doc.body.appendChild(h2);

  // Child row 1 (crashed 3/7): native leading SVG, trailing non-interactive SVG inside link (must stay visible),
  // native 4-dot SVG spinner, empty-marker Powertools root, management-page node, and spinner wrapper enclosing protected UI
  const row1 = doc.createElement('div');
  row1.setAttribute('class', 'agy-sidebar-row');
  const link1 = doc.createElement('a');
  link1.setAttribute('href', '/c/conv-crash');
  const row1NativeSvg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  row1NativeSvg.setAttribute('class', 'native-chat-icon');
  const link1Title = doc.createElement('span');
  link1Title.textContent = '调试注入';
  const link1TrailingSvg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  link1TrailingSvg.setAttribute('class', 'native-trailing-pin');
  link1.appendChild(row1NativeSvg);
  link1.appendChild(link1Title);
  link1.appendChild(link1TrailingSvg);
  const nativeSvgSpinner = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (let i = 0; i < 4; i++) nativeSvgSpinner.appendChild(doc.createElementNS('http://www.w3.org/2000/svg', 'circle'));
  const ptRoot = doc.createElement('span');
  ptRoot.setAttribute('data-agy-powertools-root', '');
  const ptInnerSvg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (let i = 0; i < 4; i++) ptInnerSvg.appendChild(doc.createElementNS('http://www.w3.org/2000/svg', 'circle'));
  ptRoot.appendChild(ptInnerSvg);
  const mgmtNode = doc.createElement('div');
  mgmtNode.setAttribute('data-agy-management-page', '');
  mgmtNode.setAttribute('class', 'status-spinner');
  const enclosingSpinner = doc.createElement('div');
  enclosingSpinner.setAttribute('class', 'status-spinner');
  const enclosedPt = doc.createElement('span');
  enclosedPt.setAttribute('data-agy-powertools-root', '');
  enclosingSpinner.appendChild(enclosedPt);
  row1.appendChild(link1);
  row1.appendChild(nativeSvgSpinner);
  row1.appendChild(ptRoot);
  row1.appendChild(mgmtNode);
  row1.appendChild(enclosingSpinner);
  doc.body.appendChild(row1);

  // Child row 2 (completed): native 2x2 HTML dot-grid spinner, no step count shown
  const row2 = doc.createElement('div');
  row2.setAttribute('class', 'agy-sidebar-row');
  const link2 = doc.createElement('a');
  link2.setAttribute('href', '/c/conv-done');
  const link2Title = doc.createElement('span');
  link2Title.textContent = '已完成任务';
  link2.appendChild(link2Title);
  const dotGridSpinner = doc.createElement('div');
  for (let i = 0; i < 4; i++) dotGridSpinner.appendChild(doc.createElement('span'));
  row2.appendChild(link2);
  row2.appendChild(dotGridSpinner);
  doc.body.appendChild(row2);

  // Child row 3 (running): leading SVG wrapped inside a recognized status-spinner wrapper (F-003)
  const row3 = doc.createElement('div');
  row3.setAttribute('class', 'agy-sidebar-row');
  const link3 = doc.createElement('a');
  link3.setAttribute('href', '/c/conv-wrapped');
  const wrappedSpinner = doc.createElement('span');
  wrappedSpinner.setAttribute('class', 'status-spinner');
  const wrappedSvg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (let i = 0; i < 4; i++) wrappedSvg.appendChild(doc.createElementNS('http://www.w3.org/2000/svg', 'circle'));
  wrappedSpinner.appendChild(wrappedSvg);
  const link3Title = doc.createElement('span');
  link3Title.textContent = '运行中任务';
  link3.appendChild(wrappedSpinner);
  link3.appendChild(link3Title);
  row3.appendChild(link3);
  doc.body.appendChild(row3);

  const sent = [];
  const fakeGlobal = {};
  const renderer = createSidebarRenderer(doc, {
    sendAction: (a) => sent.push(a),
    globalObj: fakeGlobal,
    heartbeatTtlMs: 60_000
  });

  const baseSnap = {
    mappingRevision: 3,
    settings: { showConversationBadges: true, tintSidebarRows: true, replaceNativeIcons: true },
    headersByHid: {
      h1: {
        workspaceKey: 'd:/p/a',
        workspacePath: 'D:\\p\\a',
        displayName: 'demo',
        totalVisibleTasks: 3,
        completedTaskCount: 2,
        remainingTaskCount: 1,
        unknownTaskCount: 0,
        headlineStatus: 'crashed',
        progressBadge: { visible: true, tone: 'error', icon: '✕', text: '✕ 完2 差1 · 3/7' },
        compactProgress: { visible: true, tone: 'error', text: '2/3', dotTone: 'error' },
        git: { state: 'ahead', ahead: 2, badgeText: 'GH ↑2', badgeTone: 'primary', branch: 'main' },
        compactGit: { visible: true, tone: 'primary', iconKind: 'branch', text: '↑2' },
        tasks: []
      },
      h2: {
        workspaceKey: 'd:/p/b',
        workspacePath: 'D:\\p\\b',
        displayName: 'clean-repo',
        totalVisibleTasks: 2,
        completedTaskCount: 2,
        remainingTaskCount: 0,
        unknownTaskCount: 0,
        headlineStatus: 'completed',
        progressBadge: { visible: true, tone: 'success', icon: '✓', text: '✓ 完2' },
        compactProgress: { visible: true, tone: 'success', text: '✓', dotTone: 'success' },
        git: { state: 'no_github_remote', badgeText: '未绑GH', badgeTone: 'muted', branch: '' },
        compactGit: { visible: true, tone: 'muted', iconKind: 'muted', text: '' },
        tasks: []
      }
    },
    tasksByConversationId: {
      'conv-crash': {
        conversationId: 'conv-crash',
        taskKey: 'conv-crash',
        workspaceKey: 'd:/p/a',
        title: '调试注入',
        effectiveStatus: 'crashed',
        completedSteps: 3,
        totalSteps: 7,
        remainingSteps: 4,
        badge: { visible: true, tone: 'error', icon: '✕', text: '✕ 异常 3/7' },
        compactStep: { visible: true, tone: 'error', text: '3/7' }
      },
      'conv-done': {
        conversationId: 'conv-done',
        taskKey: 'conv-done',
        workspaceKey: 'd:/p/a',
        title: '已完成任务',
        effectiveStatus: 'completed',
        completedSteps: 5,
        totalSteps: 5,
        remainingSteps: 0,
        badge: { visible: true, tone: 'success', icon: '✓', text: '✓' },
        compactStep: { visible: false, tone: 'muted', text: '' }
      },
      'conv-wrapped': {
        conversationId: 'conv-wrapped',
        taskKey: 'conv-wrapped',
        workspaceKey: 'd:/p/a',
        title: '运行中任务',
        effectiveStatus: 'running',
        isLive: true,
        completedSteps: 0,
        totalSteps: 0,
        remainingSteps: 0,
        badge: { visible: true, tone: 'primary', icon: '●', text: '● 运行中' },
        compactStep: { visible: false, tone: 'muted', text: '' }
      }
    }
  };

  renderer.applySnapshot(baseSnap);

  // Project directory unified tint & non-destructive folder SVG replacement
  assert.equal(h1Container.getAttribute('data-ptmod-sp-project-row'), 'true');
  assert.equal(h1Container.getAttribute('data-ptmod-sp-project-tone'), 'error');
  assert.equal(chevronSvg.getAttribute('data-ptmod-sp-native-icon'), null);
  assert.equal(folderSvg.getAttribute('data-ptmod-sp-native-icon'), 'hidden');
  assert.equal(folderSvg.parentNode, h1);
  assert.equal(plusSvg.getAttribute('data-ptmod-sp-native-icon'), null);

  const customFolderSlot = h1.querySelector('.ptmod-sp-folder-slot');
  assert.ok(customFolderSlot);
  assert.equal(customFolderSlot.getAttribute('data-agy-ext-root'), 'agy-powertools-mods-sidebar-progress');
  const customFolderSvg = customFolderSlot.querySelector('svg');
  assert.ok(customFolderSvg);
  assert.equal(customFolderSvg.namespaceURI, 'http://www.w3.org/2000/svg');

  // Single leading SVG header replaces ONLY the leading SVG, leaving trailing non-interactive SVG and button SVG visible (F-001)
  assert.equal(h2.getAttribute('data-ptmod-sp-project-row'), 'true');
  assert.equal(h2SingleSvg.getAttribute('data-ptmod-sp-native-icon'), 'hidden');
  assert.equal(h2TrailingSvg.getAttribute('data-ptmod-sp-native-icon'), null);
  assert.equal(h2ActionSvg.getAttribute('data-ptmod-sp-native-icon'), null);

  // Muted Git state renders a crisp subtle Lucide git-branch-off outline SVG (opacity 0.38, never a lone dot next to ⋮)
  const h2GitSvg = h2.querySelector('.ptmod-sp-git-item').querySelector('svg');
  assert.equal(h2GitSvg.getAttribute('opacity'), '0.38');
  assert.ok(h2GitSvg.querySelectorAll('path').length >= 1);
  // Completed project header renders crisp Lucide check SVG instead of raw Unicode ✓
  assert.ok(h2.querySelector('.ptmod-sp-meta-item').querySelector('svg'));

  // Dirty & alert Git states: dirty strips raw Unicode '✎' next to dirty-branch SVG; alert uses clean branch SVG + single '!' (no '!!')
  renderer.applySnapshot({
    ...baseSnap,
    headersByHid: {
      ...baseSnap.headersByHid,
      h1: {
        ...baseSnap.headersByHid.h1,
        git: { state: 'dirty', dirtyCount: 5, badgeText: 'GH ✎5', badgeTone: 'warning', branch: 'main' },
        compactGit: { visible: true, tone: 'warning', iconKind: 'dirty', text: '✎5' }
      },
      h2: {
        ...baseSnap.headersByHid.h2,
        git: { state: 'no_upstream', badgeText: '无上游', badgeTone: 'warning', branch: 'main' },
        compactGit: { visible: true, tone: 'warning', iconKind: 'alert', text: '!' }
      }
    }
  });
  const dirtyGitItem = h1.querySelector('.ptmod-sp-git-item');
  assert.equal(dirtyGitItem.textContent.includes('✎'), false);
  assert.equal(dirtyGitItem.textContent, '5');
  const alertGitItem = h2.querySelector('.ptmod-sp-git-item');
  assert.equal(alertGitItem.textContent, '!');
  assert.equal(alertGitItem.querySelector('svg').querySelectorAll('circle').length, 3);
  assert.ok(readRendererStamp().includes(':'));
  // Restore baseSnap for remaining assertions
  renderer.applySnapshot(baseSnap);

  // Borderless compact counters on project headers (no bulky Chinese text capsules inline)
  assert.match(h1.textContent, /2\/3/);
  assert.match(h1.textContent, /↑2/);
  assert.equal(h1.textContent.includes('完2 差1'), false);
  assert.equal(h1.textContent.includes('GH '), false);

  // Child row 1: status tint, ONLY leading native icon & spinner hidden, trailing link SVG + protected nodes stay visible (F-001, F-002)
  // Custom 14px status SVG mounts directly at leading edge of rowEl (outside linkEl) so it never overlaps text inside Antigravity's a[href^="/c/"]
  assert.equal(row1.getAttribute('data-ptmod-sp-task-status'), 'crashed');
  assert.equal(row1NativeSvg.getAttribute('data-ptmod-sp-native-icon'), 'hidden');
  assert.equal(link1TrailingSvg.getAttribute('data-ptmod-sp-native-icon'), null);
  assert.equal(nativeSvgSpinner.getAttribute('data-ptmod-sp-native-icon'), 'hidden');
  assert.equal(ptRoot.getAttribute('data-ptmod-sp-native-icon'), null);
  assert.equal(ptInnerSvg.getAttribute('data-ptmod-sp-native-icon'), null);
  assert.equal(mgmtNode.getAttribute('data-ptmod-sp-native-icon'), null);
  assert.equal(enclosingSpinner.getAttribute('data-ptmod-sp-native-icon'), null);
  const taskIcon1 = row1.querySelector('.ptmod-sp-task-icon');
  assert.ok(taskIcon1);
  assert.equal(taskIcon1.parentNode, row1);
  assert.equal(row1.firstChild, taskIcon1);
  assert.equal(link1.contains(taskIcon1), false);
  assert.equal(taskIcon1.querySelector('svg').namespaceURI, 'http://www.w3.org/2000/svg');
  assert.equal(row1.textContent, '调试注入3/7');

  // Child row 2: completed tint, 2x2 HTML spinner hidden, NO extra text on completed row
  assert.equal(row2.getAttribute('data-ptmod-sp-task-status'), 'completed');
  assert.equal(dotGridSpinner.getAttribute('data-ptmod-sp-native-icon'), 'hidden');
  assert.equal(row2.textContent, '已完成任务');

  // Child row 3: leading SVG inside hidden spinner wrapper mounts custom 14px spinning status icon OUTSIDE link3/hidden wrapper directly at row3 leading edge (F-003)
  assert.equal(row3.getAttribute('data-ptmod-sp-task-status'), 'running');
  assert.equal(wrappedSpinner.getAttribute('data-ptmod-sp-native-icon'), 'hidden');
  const taskIcon3 = row3.querySelector('.ptmod-sp-task-icon');
  assert.ok(taskIcon3);
  assert.equal(taskIcon3.parentNode, row3);
  assert.equal(row3.firstChild, taskIcon3);
  assert.equal(taskIcon3.closest('[data-ptmod-sp-native-icon="hidden"]'), null);
  assert.equal(wrappedSpinner.contains(taskIcon3), false);
  assert.ok(taskIcon3.querySelector('.ptmod-sp-spin'), 'running icon should use smooth Lucide spinner arc');

  // Idempotent re-render with unchanged snapshot preserves exact DOM node identities so CSS animations never reset/flicker
  const folderSlotBefore = h1.querySelector('.ptmod-sp-folder-slot');
  renderer.applySnapshot(baseSnap);
  assert.strictEqual(h1.querySelector('.ptmod-sp-folder-slot'), folderSlotBefore);
  assert.strictEqual(row1.querySelector('.ptmod-sp-task-icon'), taskIcon1);
  assert.strictEqual(row3.querySelector('.ptmod-sp-task-icon'), taskIcon3);

  // F-002: If a previously hidden spinner wrapper acquires a protected descendant, re-render clears its stale hide marker without recreating custom SVG
  const addedProtected = doc.createElement('span');
  addedProtected.setAttribute('data-agy-powertools-root', '');
  wrappedSpinner.appendChild(addedProtected);
  renderer.applySnapshot(baseSnap);
  assert.equal(wrappedSpinner.getAttribute('data-ptmod-sp-native-icon'), null);
  assert.strictEqual(row3.querySelector('.ptmod-sp-task-icon'), taskIcon3);
  addedProtected.remove();
  renderer.applySnapshot(baseSnap);
  assert.equal(wrappedSpinner.getAttribute('data-ptmod-sp-native-icon'), 'hidden');

  // Untrusted synthetic click on compact trigger must NOT open popover or send action
  const trigger = h1.querySelector('.ptmod-sp-trigger');
  assert.ok(trigger);
  trigger.dispatch('click', { isTrusted: false });
  assert.equal(doc.body.querySelectorAll('.ptmod-sp-float').length, 0);

  // Trusted click opens popover with full Chinese summary, then untrusted click on action button is ignored
  trigger.dispatch('click', { isTrusted: true });
  const floatEl = doc.body.querySelector('.ptmod-sp-float');
  assert.ok(floatEl);
  assert.match(floatEl.textContent, /已完成 2 个 · 还差 1 个/);
  const doneBtn = floatEl.querySelectorAll('button')[0];
  doneBtn.dispatch('click', { isTrusted: false });
  assert.equal(sent.length, 0);

  // Trusted click on action button dispatches bound action with workspaceKey & mappingRevision
  doneBtn.dispatch('click', { isTrusted: true });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'set_project_override');
  assert.equal(sent[0].status, 'completed');
  assert.equal(sent[0].expectedWorkspaceKey, 'd:/p/a');
  assert.equal(sent[0].mappingRevision, 3);

  // Trusted click on child row trigger opens task popover and dispatches bound task action
  const rowTrigger = row1.querySelector('.ptmod-sp-trigger');
  assert.ok(rowTrigger);
  rowTrigger.dispatch('click', { isTrusted: true });
  const taskFloat = doc.body.querySelector('.ptmod-sp-float');
  assert.ok(taskFloat);
  taskFloat.querySelectorAll('button')[0].dispatch('click', { isTrusted: true });
  assert.equal(sent.length, 2);
  assert.equal(sent[1].type, 'set_task_override');
  assert.equal(sent[1].conversationId, 'conv-crash');
  assert.equal(sent[1].expectedWorkspaceKey, 'd:/p/a');

  // Reopen popover for project A, then remap h1 -> project B: popover MUST auto-close (F-001)
  h1.querySelector('.ptmod-sp-trigger').dispatch('click', { isTrusted: true });
  assert.equal(doc.body.querySelectorAll('.ptmod-sp-float').length, 1);
  renderer.applySnapshot({
    ...baseSnap,
    mappingRevision: 4,
    headersByHid: {
      h1: {
        workspaceKey: 'd:/p/other',
        workspacePath: 'D:\\p\\other',
        displayName: 'other',
        headlineStatus: 'completed',
        progressBadge: { visible: true, tone: 'success', icon: '✓', text: '✓ 完1' },
        compactProgress: { visible: true, tone: 'success', text: '✓', dotTone: 'success' },
        git: { state: 'synced', badgeText: 'GH ✓', badgeTone: 'success' },
        compactGit: { visible: true, tone: 'success', iconKind: 'check', text: '' },
        tasks: []
      }
    },
    tasksByConversationId: {}
  });
  assert.equal(doc.body.querySelectorAll('.ptmod-sp-float').length, 0);

  // Toggling tintSidebarRows: false removes tint attrs while keeping icon replacement active
  renderer.applySnapshot({
    ...baseSnap,
    settings: { showConversationBadges: true, tintSidebarRows: false, replaceNativeIcons: true }
  });
  assert.equal(h1Container.getAttribute('data-ptmod-sp-project-row'), null);
  assert.equal(row1.getAttribute('data-ptmod-sp-task-status'), null);
  assert.equal(folderSvg.getAttribute('data-ptmod-sp-native-icon'), 'hidden');
  assert.equal(row1NativeSvg.getAttribute('data-ptmod-sp-native-icon'), 'hidden');

  // Toggling replaceNativeIcons: false restores all native icons while keeping row tints
  renderer.applySnapshot({
    ...baseSnap,
    settings: { showConversationBadges: true, tintSidebarRows: true, replaceNativeIcons: false }
  });
  assert.equal(h1Container.getAttribute('data-ptmod-sp-project-row'), 'true');
  assert.equal(row1.getAttribute('data-ptmod-sp-task-status'), 'crashed');
  assert.equal(folderSvg.getAttribute('data-ptmod-sp-native-icon'), null);
  assert.equal(row1NativeSvg.getAttribute('data-ptmod-sp-native-icon'), null);
  assert.equal(nativeSvgSpinner.getAttribute('data-ptmod-sp-native-icon'), null);
  assert.equal(h1.querySelector('.ptmod-sp-folder-slot'), null);
  assert.equal(row1.querySelector('.ptmod-sp-task-icon'), null);

  // Toggling showConversationBadges: false restores child rows completely while keeping project headers intact
  renderer.applySnapshot({
    ...baseSnap,
    settings: { showConversationBadges: false, tintSidebarRows: true, replaceNativeIcons: true }
  });
  assert.equal(h1Container.getAttribute('data-ptmod-sp-project-row'), 'true');
  assert.equal(row1.getAttribute('data-ptmod-sp-task-status'), null);
  assert.equal(row1NativeSvg.getAttribute('data-ptmod-sp-native-icon'), null);
  assert.equal(nativeSvgSpinner.getAttribute('data-ptmod-sp-native-icon'), null);
  assert.equal(row1.querySelector('.ptmod-sp-task-icon'), null);

  // Re-enable all, detach row1 before dispose(), then reattach to prove detached decorated rows are ALSO restored cleanly (F-004)
  renderer.applySnapshot(baseSnap);
  assert.equal(row1.getAttribute('data-ptmod-sp-task-status'), 'crashed');
  row1.remove();
  renderer.dispose();
  doc.body.appendChild(row1);
  assert.equal(row1.getAttribute('data-ptmod-sp-task-status'), null);
  assert.equal(row1NativeSvg.getAttribute('data-ptmod-sp-native-icon'), null);
  assert.equal(nativeSvgSpinner.getAttribute('data-ptmod-sp-native-icon'), null);
  assert.equal(row1.querySelectorAll('[data-agy-ext-root="agy-powertools-mods-sidebar-progress"]').length, 0);
  assert.equal(doc.getElementById('ptmod-sp-style'), null);
  assert.equal(doc.querySelectorAll('[data-agy-ext-root="agy-powertools-mods-sidebar-progress"]').length, 0);
  assert.equal(doc.querySelectorAll('[data-ptmod-sp-native-icon]').length, 0);
  assert.equal(doc.querySelectorAll('[data-ptmod-sp-project-row]').length, 0);
  assert.equal(doc.querySelectorAll('[data-ptmod-sp-project-tone]').length, 0);
  assert.equal(doc.querySelectorAll('[data-ptmod-sp-task-status]').length, 0);
  assert.equal(doc.querySelectorAll('[data-ptmod-sp-icon-sig]').length, 0);
  assert.equal(doc.querySelectorAll('[data-ptmod-sp-wrap-sig]').length, 0);
  assert.equal(doc.querySelectorAll('[data-ptmod-sp-hid]').length, 0);

  // Verify CDP Isolated-World inline transform of src/sidebar-renderer.js parses and executes cleanly in VM
  const rendererSrc = fs.readFileSync(new URL('../src/sidebar-renderer.js', import.meta.url), 'utf8')
    .replace(/^export\s+function\s+/gm, 'function ');
  const isoDoc = new MockDocument();
  const isoSandbox = {
    document: isoDoc,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Object,
    Array,
    Set,
    WeakMap,
    decodeURIComponent
  };
  isoSandbox.globalThis = isoSandbox;
  vm.runInNewContext(`(() => { ${rendererSrc}\n globalThis.__isoRenderer = createSidebarRenderer(document, { globalObj: globalThis, heartbeatTtlMs: 60000 }); })();`, isoSandbox);
  assert.equal(typeof isoSandbox.__isoRenderer.applySnapshot, 'function');
  isoSandbox.__isoRenderer.dispose();
});

test('sidebar-renderer auto-disposes after heartbeat TTL even with an active MutationObserver and host repaints (F-004)', async () => {
  const doc = new MockDocument();
  const h1 = doc.createElement('div');
  h1.setAttribute('data-testid', 'project-header');
  h1.setAttribute('data-ptmod-sp-hid', 'h1');
  doc.body.appendChild(h1);

  const row1 = doc.createElement('div');
  row1.setAttribute('class', 'agy-sidebar-row');
  const link1 = doc.createElement('a');
  link1.setAttribute('href', '/c/c-ttl');
  row1.appendChild(link1);
  doc.body.appendChild(row1);

  // Active mock MutationObserver hooked into MockDocument mutations
  const observers = new Set();
  doc._notifyMutation = (record) => {
    for (const obs of observers) {
      if (obs.active) obs.cb([record]);
    }
  };
  class MockMutationObserver {
    constructor(cb) { this.cb = cb; this.active = false; }
    observe() { this.active = true; observers.add(this); }
    disconnect() { this.active = false; observers.delete(this); }
  }

  // TTL (220ms) > repaint debounce (80ms) so self-renewing repaints would keep it alive if buggy
  const renderer = createSidebarRenderer(doc, {
    sendAction: () => {},
    globalObj: { MutationObserver: MockMutationObserver },
    heartbeatTtlMs: 220
  });

  renderer.applySnapshot({
    mappingRevision: 1,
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
    tasksByConversationId: {
      'c-ttl': {
        conversationId: 'c-ttl',
        workspaceKey: 'd:/p/a',
        effectiveStatus: 'running',
        badge: { visible: true, tone: 'primary', icon: '●', text: '● 1/3' }
      }
    }
  });
  const beatAfterSnapshot = renderer.getState().lastHeartbeatMs;
  assert.ok(doc.getElementById('ptmod-sp-style'));
  assert.ok(h1.querySelectorAll('[data-agy-ext-root="agy-powertools-mods-sidebar-progress"]').length >= 1);
  assert.equal(h1.getAttribute('data-ptmod-sp-project-row'), 'true');
  assert.equal(row1.getAttribute('data-ptmod-sp-task-status'), 'running');

  // Simulate an external host sidebar DOM mutation at 40ms -> triggers 80ms debounced renderDOM(), MUST NOT renew heartbeat
  await new Promise((r) => setTimeout(r, 40));
  const extraHostNode = doc.createElement('div');
  doc.body.appendChild(extraHostNode);
  await new Promise((r) => setTimeout(r, 110));
  assert.equal(renderer.getState().lastHeartbeatMs, beatAfterSnapshot);

  // Wait past TTL -> auto-disposes cleanly even though observer was active and repainted
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(renderer.getState().disposed, true);
  assert.equal(doc.getElementById('ptmod-sp-style'), null);
  assert.equal(h1.querySelectorAll('[data-agy-ext-root="agy-powertools-mods-sidebar-progress"]').length, 0);
  assert.equal(row1.querySelectorAll('[data-agy-ext-root="agy-powertools-mods-sidebar-progress"]').length, 0);
  assert.equal(h1.getAttribute('data-ptmod-sp-hid'), null);
  assert.equal(h1.getAttribute('data-ptmod-sp-project-row'), null);
  assert.equal(row1.getAttribute('data-ptmod-sp-task-status'), null);
});

test('sidebar-renderer ignores chat-pane mutations outside Sidebar nav and preserves animated DOM nodes across hover mutations', async () => {
  const doc = new MockDocument();
  const nav = doc.createElement('nav');
  nav.setAttribute('role', 'navigation');
  nav.setAttribute('aria-label', 'Sidebar');
  const row = doc.createElement('div');
  row.setAttribute('class', 'agy-sidebar-row');
  const link = doc.createElement('a');
  link.setAttribute('href', '/c/c-anim');
  const title = doc.createElement('span');
  title.textContent = 'Running Chat';
  link.appendChild(title);
  row.appendChild(link);
  nav.appendChild(row);
  doc.body.appendChild(nav);

  const chatMain = doc.createElement('main');
  doc.body.appendChild(chatMain);

  const observers = new Set();
  doc._notifyMutation = (record) => {
    for (const obs of observers) {
      if (obs.active) obs.cb([record]);
    }
  };
  class MockMutationObserver {
    constructor(cb) { this.cb = cb; this.active = false; }
    observe() { this.active = true; observers.add(this); }
    disconnect() { this.active = false; observers.delete(this); }
  }

  const renderer = createSidebarRenderer(doc, {
    sendAction: () => {},
    globalObj: { MutationObserver: MockMutationObserver },
    heartbeatTtlMs: 60_000
  });

  try {
    renderer.applySnapshot({
      mappingRevision: 1,
      settings: { showConversationBadges: true, tintSidebarRows: true, replaceNativeIcons: true },
      headersByHid: {},
      tasksByConversationId: {
        'c-anim': {
          conversationId: 'c-anim',
          workspaceKey: 'd:/p/a',
          title: 'Running Chat',
          effectiveStatus: 'running',
          isLive: true,
          completedSteps: 1,
          totalSteps: 4,
          remainingSteps: 3,
          compactStep: { visible: true, tone: 'primary', text: '1/4' }
        }
      }
    });

    const initialIcon = row.querySelector('.ptmod-sp-task-icon');
    const initialSvg = initialIcon.querySelector('svg');
    assert.ok(initialSvg.getAttribute('class').includes('ptmod-sp-spin'));
    assert.equal(row.querySelector('.ptmod-sp-step').textContent, '1/4');

    // F-003: Track sidebar reconciliation scans and chat-node traversal during chat-only appends & removals
    let sidebarScanCount = 0;
    const origQsa = doc.querySelectorAll.bind(doc);
    doc.querySelectorAll = (sel) => {
      if (sel === '.agy-sidebar-row') sidebarScanCount++;
      return origQsa(sel);
    };
    let removedChatTraversed = false;
    for (let i = 0; i < 4; i++) {
      const chunk = doc.createElement('p');
      chunk.textContent = `token-${i}`;
      const origChunkQsa = chunk.querySelectorAll.bind(chunk);
      chunk.querySelectorAll = (sel) => {
        removedChatTraversed = true;
        return origChunkQsa(sel);
      };
      chatMain.appendChild(chunk);
      if (i % 2 === 1) chunk.remove();
    }
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(sidebarScanCount, 0, 'chat-pane mutations outside Sidebar nav must schedule zero sidebar repaints');
    assert.equal(removedChatTraversed, false, 'removed chat nodes outside Sidebar nav must not be traversed for sidebar cleanup');

    // F-001: Live step update 1/4 -> 2/4 updates trailing counter while preserving the exact mounted spinning SVG identity
    renderer.applySnapshot({
      mappingRevision: 2,
      settings: { showConversationBadges: true, tintSidebarRows: true, replaceNativeIcons: true },
      headersByHid: {},
      tasksByConversationId: {
        'c-anim': {
          conversationId: 'c-anim',
          workspaceKey: 'd:/p/a',
          title: 'Running Chat',
          effectiveStatus: 'running',
          isLive: true,
          completedSteps: 2,
          totalSteps: 4,
          remainingSteps: 2,
          compactStep: { visible: true, tone: 'primary', text: '2/4' }
        }
      }
    });
    assert.equal(row.querySelector('.ptmod-sp-step').textContent, '2/4');
    assert.strictEqual(row.querySelector('.ptmod-sp-task-icon'), initialIcon);
    assert.strictEqual(row.querySelector('.ptmod-sp-task-icon').querySelector('svg'), initialSvg);

    // Simulate hovering the sidebar row (Antigravity mounting .agy-row-actions) + Powertools beam layer prepended
    const beamLayer = doc.createElement('div');
    beamLayer.setAttribute('data-agy-powertools-root', 'sidebar-monitor');
    row.insertBefore(beamLayer, row.firstChild);
    const hoverActions = doc.createElement('div');
    hoverActions.setAttribute('class', 'agy-row-actions');
    row.appendChild(hoverActions);

    await new Promise((r) => setTimeout(r, 120));

    // Exact same animated SVG node instance must remain untouched (no stutter/restart)
    assert.strictEqual(row.querySelector('.ptmod-sp-task-icon'), initialIcon);
    assert.strictEqual(row.querySelector('.ptmod-sp-task-icon').querySelector('svg'), initialSvg);
  } finally {
    renderer.dispose();
  }
});

test('CDP discovery rejects redirects and non-loopback/unexpected debugger WebSocket URLs (F-002)', async () => {
  assert.equal(isValidLoopbackDebuggerUrl('ws://127.0.0.1:9222/devtools/page/ABC123', 9222), true);
  assert.equal(isValidLoopbackDebuggerUrl('ws://127.0.0.1:9333/devtools/page/ABC123', 9222), false);
  assert.equal(isValidLoopbackDebuggerUrl('ws://evil.example:9222/devtools/page/ABC123', 9222), false);
  assert.equal(isValidLoopbackDebuggerUrl('ws://localhost:9222/devtools/page/ABC123', 9222), false);
  assert.equal(isValidLoopbackDebuggerUrl('wss://127.0.0.1:9222/devtools/page/ABC123', 9222), false);
  assert.equal(isValidLoopbackDebuggerUrl('ws://127.0.0.1:9222/other/ABC123', 9222), false);

  let seenInit = null;
  const hubs = await discoverHubTargets(9222, {
    fetchImpl: async (_url, init) => {
      seenInit = init;
      return {
        ok: true,
        json: async () => ([
          { id: 'ok', type: 'page', url: 'https://127.0.0.1:4444/c/1', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/OK' },
          { id: 'exfil', type: 'page', url: 'https://127.0.0.1:4444/c/2', webSocketDebuggerUrl: 'ws://attacker.example:9222/devtools/page/BAD' },
          { id: 'wrongport', type: 'page', url: 'https://127.0.0.1:4444/c/3', webSocketDebuggerUrl: 'ws://127.0.0.1:9999/devtools/page/BAD2' }
        ])
      };
    }
  });
  assert.equal(seenInit?.redirect, 'error');
  assert.deepEqual(hubs.map((h) => h.id), ['ok']);
});

test('Page-World observer emits same-length checklist & error updates and preserves ms timestamp precision (F-007, F-009)', async () => {
  const emitted = [];
  let agentSubscriber = null;
  let currentSteps = [
    { title: 'S1', status: 'done' },
    { title: 'S2', status: 'pending' },
    { title: 'S3', status: 'pending' }
  ];
  let currentError = '';

  const reduxStore = {
    getState: () => ({
      trajectorySummaries: {
        summaries: {
          'c-live': {
            summary: 'Live Task',
            status: 2,
            stepCount: 5,
            lastModifiedTime: { seconds: 1700000000, nanos: 456000000 },
            trajectoryMetadata: { workspaces: [{ workspaceFolderAbsoluteUri: 'file:///d:/Project/live' }] }
          }
        }
      }
    }),
    subscribe: () => () => {}
  };

  const agentStateProvider = {
    getState: () => ({
      conversationId: 'c-live',
      status: 2,
      waitingSteps: [],
      turns: [{ startStepIndex: 0 }],
      trajectorySlice: {
        stepsSlice: { startIndex: 0 },
        stepsInSlice: [
          {
            status: 3,
            step: {
              case: 'plannerResponse',
              value: { toolCalls: [{ name: 'update_steps', args: { steps: currentSteps } }] }
            }
          },
          ...(currentError ? [{ status: 3, step: { case: 'errorMessage', value: { error: { userErrorMessage: currentError } } } }] : [])
        ]
      }
    }),
    subscribe: (fn) => { agentSubscriber = fn; return () => { agentSubscriber = null; }; }
  };

  const fakeEl = {
    __reactFiber$test: {
      tag: 10,
      memoizedProps: { value: { store: reduxStore, cascadeContext: { state: { agentStateProvider } } } },
      return: null
    }
  };
  const mockDoc = {
    body: { firstElementChild: fakeEl },
    querySelector: (sel) => (sel.includes('Message input') ? fakeEl : null),
    querySelectorAll: (sel) => (sel.includes('Message input') ? [fakeEl] : [])
  };

  const sandbox = {
    document: mockDoc,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    decodeURIComponent,
    [TELEMETRY_BINDING_NAME]: (raw) => {
      const ok = router.handleBindingCall({ targetId: 'hub-vm', payload: raw });
      assert.equal(ok, true);
    }
  };
  const router = createTelemetryRouter({
    expectedTargetId: 'hub-vm',
    onTelemetry: (snap) => emitted.push(snap)
  });
  sandbox.globalThis = sandbox;

  try {
    vm.runInNewContext(PAGE_WORLD_OBSERVER_EXPRESSION, sandbox);
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].conversations[0].lastModifiedMs, 1700000000456);
    assert.equal(emitted[0].conversations[0].liveUpdateSteps[1].status, 'pending');
    assert.equal(emitted[0].conversations[0].lastGenError, '');

    // Mutate checklist content WITHOUT changing length (3 -> 3) AND set error text while Redux store stays identical
    currentSteps = [
      { title: 'S1', status: 'done' },
      { title: 'S2', status: 'done' },
      { title: 'S3', status: 'pending' }
    ];
    currentError = 'upstream quota exceeded';
    assert.equal(typeof agentSubscriber, 'function');
    agentSubscriber();
    await new Promise((r) => setTimeout(r, 320));

    assert.equal(emitted.length, 2);
    assert.equal(emitted[1].conversations[0].liveUpdateSteps[1].status, 'done');
    assert.equal(emitted[1].conversations[0].lastGenError, 'upstream quota exceeded');
  } finally {
    sandbox.__ptmodSpPageDispose?.();
  }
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

    // Aux HTML & client script omit Stop-hook checkbox and include clean theme toggles
    const clientJs = await (await fetch(`${srv.url}/aux-client.js`)).text();
    assert.equal(clientJs.includes('enforceStopCheckpoint'), false);
    assert.equal(clientJs.includes('tintSidebarRows'), true);
    assert.equal(clientJs.includes('replaceNativeIcons'), true);

    // F-009: Execute Aux client UI against the live HTTP server to verify setting AND clearing a task override via rendered controls
    const setTaskRes = await fetch(`${srv.url}/api/action`, {
      method: 'POST',
      headers: { 'x-sidecar-token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'set_task_override',
        workspacePath: wsDir,
        conversationId: 'conv-aux-ui',
        status: 'completed',
        currentTotalSteps: 4
      })
    });
    assert.equal(setTaskRes.status, 200);

    // Render aux-client.js in a minimal VM DOM against a snapshot with hasManualOverride=true and click "恢复自动"
    const auxDoc = new MockDocument();
    const appDiv = auxDoc.createElement('div');
    appDiv.setAttribute('id', 'app');
    auxDoc.body.appendChild(appDiv);
    const auxActionsSent = [];
    let taskHasOverride = true;
    const auxSettings = { showConversationBadges: true, tintSidebarRows: true, replaceNativeIcons: true };
    const auxSandbox = {
      document: auxDoc,
      location: { search: `?token=${token}` },
      URLSearchParams,
      setInterval: () => 0,
      prompt: () => '',
      fetch: async (urlPath, init = {}) => {
        if (urlPath === '/api/action') {
          const body = JSON.parse(init.body || '{}');
          auxActionsSent.push(body);
          if (body.type === 'clear_task_override') taskHasOverride = false;
          if (body.type === 'update_settings' && body.settings) Object.assign(auxSettings, body.settings);
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            cdpStatus: { connected: false },
            noCdpNotice: '',
            settings: { ...auxSettings },
            projects: [{
              workspaceKey: 'd:/aux/demo',
              workspacePath: wsDir,
              displayName: 'demo',
              ignored: false,
              totalVisibleTasks: 1,
              completedTaskCount: taskHasOverride ? 1 : 0,
              remainingTaskCount: taskHasOverride ? 0 : 1,
              unknownTaskCount: 0,
              progressBadge: { visible: true, tone: 'success', text: '✓ 完1' },
              git: { badgeText: 'GH ✓', badgeTone: 'success' },
              tasks: [{
                conversationId: 'conv-aux-ui',
                taskKey: 'conv-aux-ui',
                title: 'UI Test Task',
                archived: false,
                hasManualOverride: taskHasOverride,
                overrideSuspended: false,
                totalSteps: 4,
                completedSteps: 4,
                remainingSteps: 0,
                badge: { visible: true, tone: 'success', text: '✓' }
              }]
            }]
          })
        };
      }
    };
    vm.runInNewContext(clientJs, auxSandbox);
    await new Promise((r) => setTimeout(r, 20));
    const restoreBtn = appDiv.querySelectorAll('button').find((b) => b.textContent === '恢复自动');
    assert.ok(restoreBtn, 'Aux UI must render 恢复自动 button when hasManualOverride is true');
    restoreBtn.dispatch('click', { isTrusted: true });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(auxActionsSent.length, 1);
    assert.equal(auxActionsSent[0].type, 'clear_task_override');
    assert.equal(auxActionsSent[0].conversationId, 'conv-aux-ui');
    assert.equal(appDiv.querySelectorAll('button').some((b) => b.textContent === '恢复自动'), false);

    // F-005: Verify rendered Aux Pane checkboxes reflect settings and dispatch single-setting update_settings payloads
    const checkboxes = appDiv.querySelectorAll('input').filter((i) => i.getAttribute('type') === 'checkbox');
    assert.equal(checkboxes.length, 3);
    assert.equal(checkboxes[0].getAttribute('checked'), 'checked');
    assert.equal(checkboxes[1].getAttribute('checked'), 'checked');
    assert.equal(checkboxes[2].getAttribute('checked'), 'checked');

    checkboxes[1].dispatch('change', { target: { checked: false } });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(auxActionsSent[1], { type: 'update_settings', settings: { tintSidebarRows: false } });
    const refreshedCheckboxes1 = appDiv.querySelectorAll('input').filter((i) => i.getAttribute('type') === 'checkbox');
    assert.equal(refreshedCheckboxes1[1].getAttribute('checked'), null);
    assert.equal(refreshedCheckboxes1[2].getAttribute('checked'), 'checked');

    refreshedCheckboxes1[2].dispatch('change', { target: { checked: false } });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(auxActionsSent[2], { type: 'update_settings', settings: { replaceNativeIcons: false } });
    const refreshedCheckboxes2 = appDiv.querySelectorAll('input').filter((i) => i.getAttribute('type') === 'checkbox');
    assert.equal(refreshedCheckboxes2[2].getAttribute('checked'), null);

    // F-015: Malformed request target returns HTTP 400 without crashing the server, and subsequent authenticated snapshot succeeds
    const rawResp = await new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: '127.0.0.1', port: srv.port }, () => {
        sock.write('GET http://[invalid HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n');
      });
      let data = '';
      sock.setEncoding('utf8');
      sock.on('data', (chunk) => { data += chunk; });
      sock.on('end', () => resolve(data));
      sock.on('error', reject);
    });
    assert.match(rawResp, /^HTTP\/1\.1 400 /);

    const snapAfterMalformed = await fetch(`${srv.url}/api/snapshot`, { headers: { 'x-sidecar-token': token } });
    assert.equal(snapAfterMalformed.status, 200);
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
    gitRefreshIntervalMs: 60_000,
    updateOverridesOpts: { lockTimeoutMs: 60 }
  });

  try {
    const snap = runtime.getSnapshot();
    assert.equal(snap.projects.length, 1);
    assert.equal(snap.projects[0].displayName, 'demo-proj');
    assert.equal(snap.projects[0].remainingTaskCount, 1);
    assert.equal(snap.projects[0].progressBadge.text, '⏸ 完0 差1 · 2/3');
    assert.equal(snap.tasksByConversationId[cid].badge.text, '⏸ 2/3 剩1');

    // F-016: Failed override write (LOCK_BUSY) must NOT crash Sidecar, logs diagnostic, preserves existing state, and allows later action
    const okFirst = await runtime.handleAction({ type: 'set_task_archived', conversationId: 'conv-keep-safe', archived: true });
    assert.equal(okFirst.ok, true);

    const lockPath = path.join(dataDir, 'overrides.lock');
    fs.writeFileSync(lockPath, JSON.stringify({ ownerToken: 'held', pid: process.pid, createdAtMs: Date.now() }), 'utf8');
    const failedRes = await runtime.handleAction({ type: 'set_task_archived', conversationId: 'conv-blocked', archived: true });
    assert.equal(failedRes.ok, false);
    assert.equal(failedRes.code, 'LOCK_BUSY');
    assert.equal(fs.existsSync(path.join(dataDir, 'diagnostics.jsonl')), true);
    const diagRaw = fs.readFileSync(path.join(dataDir, 'diagnostics.jsonl'), 'utf8');
    assert.match(diagRaw, /override_action_error/);
    assert.equal(readOverrides(dataDir).archivedTasks['conv-keep-safe'], true);
    assert.equal(readOverrides(dataDir).archivedTasks['conv-blocked'], undefined);

    // Release lock -> subsequent action succeeds cleanly
    fs.unlinkSync(lockPath);
    const okSecond = await runtime.handleAction({ type: 'set_task_archived', conversationId: 'conv-after-lock', archived: true });
    assert.equal(okSecond.ok, true);
    const finalOverrides = readOverrides(dataDir);
    assert.equal(finalOverrides.archivedTasks['conv-keep-safe'], true);
    assert.equal(finalOverrides.archivedTasks['conv-after-lock'], true);
  } finally {
    await runtime.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Sidecar background refresh survives exhausted transient override read error and succeeds on retry (F-018)', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ptmod-sidecar-bg-'));
  const appDataDir = path.join(root, 'antigravity');
  const dataDir = path.join(root, 'plugin-data');
  const wsDir = path.join(root, 'retry-proj');
  fs.mkdirSync(wsDir, { recursive: true });
  fs.mkdirSync(path.join(appDataDir, 'annotations'), { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });

  // Seed overrides.json so readFileSyncImpl hits it
  updateOverrides((st) => applyOverrideAction(st, { type: 'register_workspace', workspacePath: wsDir }), { dataDir });

  let failOverridesRead = true;
  const readOverridesOpts = {
    retryDelaysMs: [1, 1],
    readFileSyncImpl: (filePath, enc) => {
      if (failOverridesRead && String(filePath).endsWith('overrides.json')) {
        const err = new Error('transient lock');
        err.code = 'EBUSY';
        throw err;
      }
      return fs.readFileSync(filePath, enc);
    }
  };

  let unhandled = null;
  const onUnhandled = (reason) => { unhandled = reason; };
  process.on('unhandledRejection', onUnhandled);

  const runtime = await startSidecar({
    dataDir,
    appDataDir,
    auxPort: 0,
    auxToken: 'bg-test-token',
    enableCdp: false,
    diskScanIntervalMs: 60_000,
    gitRefreshIntervalMs: 60_000,
    readOverridesOpts
  });

  try {
    // 1. Background git refresh and disk scan while overrides.json read exhausts EBUSY retries -> MUST NOT reject or crash
    const failTick = await runtime.runGitRefreshTick();
    assert.equal(failTick.ok, false);
    assert.equal(failTick.code, 'TRANSIENT_IO_ERROR');
    await runtime.runDiskScanTick();

    const diag = fs.readFileSync(path.join(dataDir, 'diagnostics.jsonl'), 'utf8');
    assert.match(diag, /background_git_refresh_error/);
    assert.equal(unhandled, null);

    // 2. Transient condition clears -> next scheduled background refresh succeeds cleanly
    failOverridesRead = false;
    const okTick = await runtime.runGitRefreshTick();
    assert.equal(okTick.ok, true);
    assert.equal(okTick.count, 1);
    assert.equal(unhandled, null);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    await runtime.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('active agent reports independently without Redux, multi-Hub preserves live provenance, excluded IDs stay excluded, and DB errors merge into historical Redux rows (F-003..F-006)', async () => {
  // 1. F-003: Page-World observer with NO Redux store still emits active agent conversation with fromLiveAgent=true
  const emitted = [];
  const agentOnlyProvider = {
    getState: () => ({
      conversationId: 'conv-agent-only',
      status: 2,
      waitingSteps: [{ idx: 1 }],
      turns: [{ startStepIndex: 0 }],
      trajectorySlice: {
        stepsSlice: { startIndex: 0 },
        stepsInSlice: [{
          status: 9,
          metadata: { toolCall: { name: 'run_command' } },
          step: { case: 'plannerResponse', value: { toolCalls: [{ name: 'update_steps', args: { steps: [{ title: 'A', status: 'done' }, { title: 'B', status: 'in_progress' }] } }] } }
        }]
      }
    }),
    subscribe: () => () => {}
  };
  const fakeEl = {
    __reactFiber$agentOnly: {
      tag: 10,
      memoizedProps: { value: { cascadeContext: { state: { agentStateProvider: agentOnlyProvider } } } },
      return: null
    }
  };
  const mockDoc = {
    body: { firstElementChild: fakeEl },
    querySelector: (sel) => (sel.includes('Message input') ? fakeEl : null),
    querySelectorAll: (sel) => (sel.includes('Message input') ? [fakeEl] : [])
  };
  const router = createTelemetryRouter({
    expectedTargetId: 'hub-agent-only',
    onTelemetry: (snap) => emitted.push(snap)
  });
  const sandbox = {
    document: mockDoc,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    decodeURIComponent,
    [TELEMETRY_BINDING_NAME]: (raw) => assert.equal(router.handleBindingCall({ targetId: 'hub-agent-only', payload: raw }), true)
  };
  sandbox.globalThis = sandbox;
  try {
    vm.runInNewContext(PAGE_WORLD_OBSERVER_EXPRESSION, sandbox);
  } finally {
    sandbox.__ptmodSpPageDispose?.();
  }
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].conversations.length, 1);
  assert.equal(emitted[0].conversations[0].id, 'conv-agent-only');
  assert.equal(emitted[0].conversations[0].fromLiveAgent, true);
  assert.equal(emitted[0].conversations[0].waiting, true);

  // Resolve active-agent-only record through host inventory mapping
  const mergedAgentOnly = mergeTelemetryAndDiskState({
    telemetryList: emitted,
    hostScanned: {
      workspaces: [{ workspaceKey: 'd:/p/a', workspacePath: 'D:\\p\\a', displayName: 'a' }],
      conversationToWorkspace: { 'conv-agent-only': 'd:/p/a' },
      scannedConversations: []
    }
  });
  assert.equal(mergedAgentOnly.nativeConversationsByWorkspace.get('d:/p/a').length, 1);
  assert.equal(mergedAgentOnly.nativeConversationsByWorkspace.get('d:/p/a')[0].waiting, true);

  // 2. F-004 + F-005 + F-006: Multi-Hub target reversal, excluded side-question suppression, and historical DB lastGenError fallback
  const hubWithLive = {
    capturedAtMs: 5000,
    projects: [{ projectId: 'p1', name: 'demo', folderUri: 'file:///d:/p/demo' }],
    headers: [],
    resolvedHeaders: [],
    excludedConversationIds: ['conv-side-q'],
    conversations: [
      {
        id: 'conv-shared',
        title: 'Shared Live',
        workspaceUri: 'file:///d:/p/demo',
        status: 2,
        waiting: true,
        waitingToolName: 'run_command',
        lastModifiedMs: 4000,
        liveUpdateSteps: [{ title: 'Step 1', status: 'done' }, { title: 'Step 2', status: 'pending' }],
        lastGenError: '',
        fromLiveAgent: true
      },
      {
        id: 'conv-hist-err',
        title: 'Historical DB Error',
        workspaceUri: 'file:///d:/p/demo',
        status: 1,
        terminationReason: null,
        waiting: false,
        lastModifiedMs: 3000,
        liveUpdateSteps: null,
        lastGenError: '',
        fromLiveAgent: false
      }
    ]
  };
  const hubReduxOnly = {
    capturedAtMs: 5100,
    projects: [{ projectId: 'p1', name: 'demo', folderUri: 'file:///d:/p/demo' }],
    headers: [],
    resolvedHeaders: [],
    excludedConversationIds: [],
    conversations: [
      {
        id: 'conv-shared',
        title: 'Shared Live',
        workspaceUri: 'file:///d:/p/demo',
        status: 1,
        waiting: false,
        waitingToolName: '',
        lastModifiedMs: 4000,
        liveUpdateSteps: null,
        lastGenError: '',
        fromLiveAgent: false
      }
    ]
  };
  const hostScanned = {
    workspaces: [{ workspaceKey: 'd:/p/demo', workspacePath: 'D:\\p\\demo', displayName: 'demo' }],
    conversationToWorkspace: { 'conv-side-q': 'd:/p/demo', 'conv-hist-err': 'd:/p/demo' },
    scannedConversations: [
      { id: 'conv-side-q', title: 'Side Q', workspaceKey: 'd:/p/demo', status: 1, lastModifiedMs: 3500 },
      { id: 'conv-hist-err', title: 'Historical DB Error', workspaceKey: 'd:/p/demo', status: 1, lastGenError: '429 rate limit', lastModifiedMs: 3000 }
    ]
  };

  for (const order of [[hubWithLive, hubReduxOnly], [hubReduxOnly, hubWithLive]]) {
    const merged = mergeTelemetryAndDiskState({ telemetryList: order, hostScanned });
    const convs = merged.nativeConversationsByWorkspace.get('d:/p/demo') || [];
    // F-005: Excluded side-question MUST NOT be restored from disk fallback
    assert.equal(convs.some((c) => c.id === 'conv-side-q'), false);
    // F-004: Both Hub orders preserve active-agent waiting + liveStepInfo
    const shared = convs.find((c) => c.id === 'conv-shared');
    assert.equal(shared.waiting, true);
    assert.equal(shared.fromLiveAgent, true);
    assert.equal(shared.liveStepInfo.completedSteps, 1);
    assert.equal(shared.liveStepInfo.totalSteps, 2);
    // F-006: Historical idle Redux row inherits SQLite lastGenError fallback
    const hist = convs.find((c) => c.id === 'conv-hist-err');
    assert.equal(hist.lastGenError, '429 rate limit');
  }

  // 3. F-004 (Hub order with standalone active-agent row lacking workspaceUri + Redux duplicate providing the only workspaceUri)
  const hubAgentNoUri = {
    capturedAtMs: 6000,
    projects: [],
    headers: [],
    resolvedHeaders: [],
    excludedConversationIds: [],
    conversations: [{
      id: 'conv-unbound-live',
      title: 'conv-unbound-live',
      workspaceUri: '',
      status: 2,
      waiting: true,
      waitingToolName: 'run_command',
      lastModifiedMs: 0,
      liveUpdateSteps: [{ title: 'Approve', status: 'in_progress' }],
      lastGenError: '',
      fromLiveAgent: true
    }]
  };
  const hubReduxOnlyUri = {
    capturedAtMs: 6050,
    projects: [{ projectId: 'p1', name: 'demo', folderUri: 'file:///d:/p/demo' }],
    headers: [],
    resolvedHeaders: [],
    excludedConversationIds: [],
    conversations: [{
      id: 'conv-unbound-live',
      title: 'Deploy Flow',
      workspaceUri: 'file:///d:/p/demo',
      status: 1,
      waiting: false,
      waitingToolName: '',
      lastModifiedMs: 5500,
      liveUpdateSteps: null,
      lastGenError: '',
      fromLiveAgent: false
    }]
  };
  for (const order of [[hubAgentNoUri, hubReduxOnlyUri], [hubReduxOnlyUri, hubAgentNoUri]]) {
    const res = mergeTelemetryAndDiskState({ telemetryList: order });
    const list = res.nativeConversationsByWorkspace.get('d:/p/demo') || [];
    assert.equal(list.length, 1);
    assert.equal(list[0].waiting, true);
    assert.equal(list[0].fromLiveAgent, true);
    assert.equal(list[0].title, 'Deploy Flow');
    assert.equal(list[0].liveStepInfo.totalSteps, 1);
  }

  // 4. F-006: Viewing an idle conversation via agentStateProvider (fromLiveAgent=true, status=1, waiting=false) MUST NOT suppress SQLite lastGenError
  const hubViewingIdle = {
    capturedAtMs: 7000,
    projects: [{ projectId: 'p1', name: 'demo', folderUri: 'file:///d:/p/demo' }],
    headers: [],
    resolvedHeaders: [],
    excludedConversationIds: [],
    conversations: [{
      id: 'conv-idle-viewed',
      title: 'Viewed Idle Crashed',
      workspaceUri: 'file:///d:/p/demo',
      status: 1,
      terminationReason: null,
      waiting: false,
      lastModifiedMs: 3000,
      liveUpdateSteps: null,
      lastGenError: '',
      fromLiveAgent: true
    }]
  };
  const mergedIdleViewed = mergeTelemetryAndDiskState({
    telemetryList: [hubViewingIdle],
    hostScanned: {
      workspaces: [{ workspaceKey: 'd:/p/demo', workspacePath: 'D:\\p\\demo', displayName: 'demo' }],
      conversationToWorkspace: { 'conv-idle-viewed': 'd:/p/demo' },
      scannedConversations: [
        { id: 'conv-idle-viewed', title: 'Viewed Idle Crashed', workspaceKey: 'd:/p/demo', status: 1, lastGenError: 'model crashed 500', lastModifiedMs: 3000 }
      ]
    }
  });
  const viewedConv = mergedIdleViewed.nativeConversationsByWorkspace.get('d:/p/demo')[0];
  assert.equal(viewedConv.lastGenError, 'model crashed 500');
  const classifiedViewed = classifyTask({
    conversationId: viewedConv.id,
    title: viewedConv.title,
    nativeSummary: viewedConv,
    stepInfo: { scanStatus: 'confirmed_none', hasCompletionEvidence: false, completedSteps: 0, skippedSteps: 0, totalSteps: 0, remainingSteps: 0 }
  });
  assert.equal(classifiedViewed.effectiveStatus, 'crashed');

  // 5. F-006 recovery: idle viewed conversation WITH liveUpdateSteps checklist AND newer successful transcript reply MUST NOT revive old SQLite error
  const hubRecoveredWithChecklist = {
    capturedAtMs: 8000,
    projects: [{ projectId: 'p1', name: 'demo', folderUri: 'file:///d:/p/demo' }],
    headers: [],
    resolvedHeaders: [],
    excludedConversationIds: [],
    conversations: [{
      id: 'conv-recovered-viewed',
      title: 'Recovered With Checklist',
      workspaceUri: 'file:///d:/p/demo',
      status: 1,
      terminationReason: null,
      waiting: false,
      lastModifiedMs: 5000,
      liveUpdateSteps: [{ title: 'Done 1', status: 'done' }, { title: 'Done 2', status: 'done' }],
      lastGenError: '',
      fromLiveAgent: true
    }]
  };
  const fakeStepReader = {
    readConversationSteps: (cid) => (cid === 'conv-recovered-viewed'
      ? { scanStatus: 'found', hasCompletionEvidence: true, lastTranscriptMs: 5000, trailingError: { hasError: false, message: '' } }
      : { scanStatus: 'missing' })
  };
  const mergedRecovered = mergeTelemetryAndDiskState({
    telemetryList: [hubRecoveredWithChecklist],
    stepReader: fakeStepReader,
    hostScanned: {
      workspaces: [{ workspaceKey: 'd:/p/demo', workspacePath: 'D:\\p\\demo', displayName: 'demo' }],
      conversationToWorkspace: { 'conv-recovered-viewed': 'd:/p/demo' },
      scannedConversations: [
        { id: 'conv-recovered-viewed', title: 'Recovered With Checklist', workspaceKey: 'd:/p/demo', status: 1, lastGenError: 'old 500 error', lastModifiedMs: 3000 }
      ]
    }
  });
  const recoveredConv = mergedRecovered.nativeConversationsByWorkspace.get('d:/p/demo')[0];
  assert.equal(recoveredConv.lastGenError, '');
  const classifiedRecovered = classifyTask({
    conversationId: recoveredConv.id,
    title: recoveredConv.title,
    nativeSummary: recoveredConv,
    stepInfo: recoveredConv.liveStepInfo
  });
  assert.equal(classifiedRecovered.effectiveStatus, 'completed');
});
