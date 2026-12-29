import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

import {
  ACTION_BINDING_NAME,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_TTL_MS,
  PAGE_WORLD_OBSERVER_EXPRESSION,
  TELEMETRY_BINDING_NAME,
  buildHubVerificationExpression,
  buildNavigateConversationExpression,
  buildPageWorldObserverExpression,
  buildRendererPayload,
  computeStableHeaderHid,
  createBindingActionRouter,
  createCdpController,
  createTelemetryRouter,
  discoverHubTargets,
  isHubPageTarget,
  isValidLoopbackDebuggerUrl,
  mergeHeaderIdentityMaps,
  readRendererStamp,
  reconcileKnownHeaderMap,
  reconcileKnownProjects,
  reconcileTelemetryHeaderState,
  resolveHeaderIdentities
} from '../src/cdp-client.mjs';
import { createSidebarRenderer } from '../src/sidebar-renderer.js';
import { startAuxPaneServer } from '../src/aux-pane-server.mjs';
import { applyOverrideAction, readOverrides, updateOverrides } from '../src/overrides-store.mjs';
import { classifyTask } from '../src/status-classifier.mjs';
import { buildSharedSnapshot } from '../src/view-model.mjs';
import { UNBOUND_WORKSPACE_KEY } from '../src/paths.mjs';
import { createHostWorkspaceScanner } from '../src/workspace-inventory.mjs';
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
  setAttribute(k, v) {
    const key = String(k);
    const val = String(v);
    const prev = this.attrs.has(key) ? this.attrs.get(key) : null;
    this.attrs.set(key, val);
    if (prev !== val) {
      this.doc?._notifyMutation?.({ type: 'attributes', target: this, attributeName: key, addedNodes: [], removedNodes: [] });
    }
  }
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
  get firstElementChild() {
    return this.children.find((c) => c.tagName !== '#TEXT') || null;
  }
  get nextSibling() {
    if (!this.parentNode) return null;
    const idx = this.parentNode.children.indexOf(this);
    return idx >= 0 && idx + 1 < this.parentNode.children.length ? this.parentNode.children[idx + 1] : null;
  }
  get nextElementSibling() {
    if (!this.parentNode) return null;
    const idx = this.parentNode.children.indexOf(this);
    if (idx < 0) return null;
    for (let i = idx + 1; i < this.parentNode.children.length; i++) {
      if (this.parentNode.children[i].tagName !== '#TEXT') return this.parentNode.children[i];
    }
    return null;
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
    const event = { type, target: this, stopPropagation() {}, preventDefault() {}, ...ev };
    for (const fn of [...(this.listeners.get(type) || [])]) fn(event);
  }
  click(ev = {}) {
    const event = { type: 'click', target: this, isTrusted: false, stopPropagation() {}, preventDefault() {}, ...ev };
    this.doc?._dispatchCapture?.('click', event);
    for (const fn of [...(this.listeners.get('click') || [])]) fn(event);
    this.doc?._dispatchBubble?.('click', event);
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
    if (sel.startsWith('.') && sel.includes('[')) {
      const idx = sel.indexOf('[');
      return this._matchesSingle(sel.slice(0, idx)) && this._matchesSingle(sel.slice(idx));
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
  _matchesBranch(branch) {
    const trimmed = branch.trim();
    if (!trimmed) return false;
    if (trimmed.includes(' ')) {
      const parts = trimmed.split(/\s+/);
      if (!this._matchesSingle(parts[parts.length - 1])) return false;
      let cur = this.parentNode;
      for (let i = parts.length - 2; i >= 0; i--) {
        let matched = false;
        while (cur) {
          if (cur._matchesSingle?.(parts[i])) {
            matched = true;
            cur = cur.parentNode;
            break;
          }
          cur = cur.parentNode;
        }
        if (!matched) return false;
      }
      return true;
    }
    return this._matchesSingle(trimmed);
  }
  matches(sel) {
    if (sel.includes(',')) {
      return sel.split(',').some((p) => this._matchesBranch(p));
    }
    return this._matchesBranch(sel);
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
    this.captureListeners = new Map();
    this.location = { pathname: '/' };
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
  addEventListener(type, fn, opts) {
    const capture = opts === true || Boolean(opts && typeof opts === 'object' && opts.capture);
    const map = capture ? this.captureListeners : this.listeners;
    const list = map.get(type) || [];
    list.push(fn);
    map.set(type, list);
  }
  removeEventListener(type, fn, opts) {
    const capture = opts === true || Boolean(opts && typeof opts === 'object' && opts.capture);
    const map = capture ? this.captureListeners : this.listeners;
    const list = map.get(type) || [];
    map.set(type, list.filter((f) => f !== fn));
  }
  _dispatchCapture(type, ev) {
    for (const fn of [...(this.captureListeners.get(type) || [])]) fn(ev);
  }
  _dispatchBubble(type, ev) {
    for (const fn of [...(this.listeners.get(type) || [])]) fn(ev);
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
      obs._enqueue(record);
    }
  };
  class QueuedMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.active = false;
      this.target = null;
      this.opts = {};
      this.queue = [];
      this.scheduled = false;
    }
    observe(target, opts = {}) {
      this.target = target;
      this.opts = opts;
      this.active = true;
      observers.add(this);
    }
    disconnect() {
      this.active = false;
      this.queue = [];
      observers.delete(this);
    }
    _matches(rec) {
      if (!this.active || !this.target || !rec?.target) return false;
      const inTarget = rec.target === this.target || (this.opts.subtree && this.target.contains?.(rec.target));
      if (!inTarget) return false;
      if (rec.type === 'childList') return Boolean(this.opts.childList);
      if (rec.type === 'characterData') return Boolean(this.opts.characterData);
      if (rec.type === 'attributes') {
        if (!this.opts.attributes) return false;
        if (Array.isArray(this.opts.attributeFilter) && !this.opts.attributeFilter.includes(rec.attributeName)) return false;
        return true;
      }
      return false;
    }
    _enqueue(rec) {
      if (!this._matches(rec)) return;
      this.queue.push(rec);
      if (!this.scheduled) {
        this.scheduled = true;
        queueMicrotask(() => {
          this.scheduled = false;
          if (!this.active || this.queue.length === 0) return;
          const batch = this.queue.splice(0, this.queue.length);
          this.cb(batch);
        });
      }
    }
  }
  const flushMicrotasks = async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  };

  const renderer = createSidebarRenderer(doc, {
    sendAction: () => {},
    globalObj: { MutationObserver: QueuedMutationObserver },
    heartbeatTtlMs: 60_000
  });

  // Wire REAL Page-World observer on the SAME document to verify cross-world Frame-0 handoff (F-001..F-005)
  const emittedTelemetry = [];
  const pmsProjects = [
    { project: { id: 'proj-a-id', name: 'proj-a', folderUri: 'file:///d:/p/a' } },
    { project: { id: 'proj-b-id', name: 'proj-b', folderUri: 'file://localhost/D:/p/b/' } }
  ];
  const pmsProvider = { getState: () => pmsProjects, subscribe: () => () => {} };
  const rootFiberHost = doc.createElement('div');
  rootFiberHost.__reactFiber$root = {
    tag: 10,
    memoizedProps: { value: { core: { projectManagementService: { projectsStateProvider: pmsProvider } } } },
    return: null
  };
  doc.body.insertBefore(rootFiberHost, doc.body.firstChild);

  const pageRouter = createTelemetryRouter({
    expectedTargetId: 'hub-frame0',
    onTelemetry: (snap) => emittedTelemetry.push(snap)
  });
  const pageSandbox = {
    document: doc,
    MutationObserver: QueuedMutationObserver,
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
    Set,
    URL,
    decodeURIComponent,
    [TELEMETRY_BINDING_NAME]: (raw) => assert.equal(pageRouter.handleBindingCall({ targetId: 'hub-frame0', payload: raw }), true)
  };
  pageSandbox.globalThis = pageSandbox;

  try {
    vm.runInNewContext(PAGE_WORLD_OBSERVER_EXPRESSION, pageSandbox);
    assert.equal(emittedTelemetry.length, 1);
    assert.equal(emittedTelemetry[0].capabilities.projectsReadOk, true);

    // Build pre-seeded header map strictly through reconcileKnownHeaderMap (F-003 & F-005)
    const knownMap = reconcileKnownHeaderMap(new Map(), emittedTelemetry[0], new Map(), 'win32');
    const hidA = computeStableHeaderHid({ folderUri: 'file:///d:/p/a' });
    const hidB = computeStableHeaderHid({ folderUri: 'file:///d:/p/b' });
    assert.equal(hidB, computeStableHeaderHid({ folderUri: 'file://localhost/D:/p/b/' }));
    assert.equal(knownMap.get(hidA)?.workspaceKey, 'd:/p/a');
    assert.equal(knownMap.get(hidB)?.workspaceKey, 'd:/p/b');

    // F-005: Authoritative empty project read clears stale aliases, while transient provider failure retains them
    const clearedOnAuthEmpty = reconcileKnownHeaderMap(knownMap, { projects: [], capabilities: { projectsReadOk: true } }, new Map(), 'win32');
    assert.equal(clearedOnAuthEmpty.size, 0);
    const retainedOnTransientFailure = reconcileKnownHeaderMap(knownMap, { projects: [], capabilities: { projectsReadOk: false } }, new Map(), 'win32');
    assert.equal(retainedOnTransientFailure.get(hidB)?.workspaceKey, 'd:/p/b');

    const headersByHidFromPreseed = {};
    const projModels = {
      'd:/p/a': {
        workspaceKey: 'd:/p/a',
        workspacePath: 'D:\\p\\a',
        displayName: 'proj-a',
        headlineStatus: 'interrupted',
        compactProgress: { visible: true, tone: 'warning', text: '1/2', dotTone: 'warning' },
        compactGit: { visible: true, tone: 'success', iconKind: 'check', text: '' },
        tasks: []
      },
      'd:/p/b': {
        workspaceKey: 'd:/p/b',
        workspacePath: 'D:\\p\\b',
        displayName: 'proj-b',
        headlineStatus: 'completed',
        compactProgress: { visible: true, tone: 'success', text: '✓', dotTone: 'success' },
        compactGit: { visible: true, tone: 'primary', iconKind: 'branch', text: '↑1' },
        tasks: []
      }
    };
    for (const [hid, meta] of knownMap.entries()) {
      if (projModels[meta.workspaceKey]) headersByHidFromPreseed[hid] = projModels[meta.workspaceKey];
    }

    renderer.applySnapshot({
      mappingRevision: 1,
      settings: { showConversationBadges: true, tintSidebarRows: true, replaceNativeIcons: true },
      headersByHid: headersByHidFromPreseed,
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
        },
        'c-expanded': {
          conversationId: 'c-expanded',
          workspaceKey: 'd:/p/a',
          title: 'Expanded Child',
          effectiveStatus: 'crashed',
          completedSteps: 3,
          totalSteps: 7,
          remainingSteps: 4,
          compactStep: { visible: true, tone: 'error', text: '3/7' }
        }
      }
    });

    const initialIcon = row.querySelector('.ptmod-sp-task-icon');
    const initialSvg = initialIcon.querySelector('svg');
    assert.ok(initialSvg.getAttribute('class').includes('ptmod-sp-spin'));
    assert.equal(row.querySelector('.ptmod-sp-step').textContent, '1/4');

    // Chat-only appends, removals, and aria-expanded outside Sidebar nav trigger ZERO sidebar scans or chat traversals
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
    const thinkingBtn = doc.createElement('button');
    thinkingBtn.setAttribute('aria-expanded', 'false');
    chatMain.appendChild(thinkingBtn);
    thinkingBtn.setAttribute('aria-expanded', 'true');
    await flushMicrotasks();
    assert.equal(sidebarScanCount, 0, 'chat-pane mutations outside Sidebar nav must schedule zero sidebar repaints');
    assert.equal(removedChatTraversed, false, 'removed chat nodes outside Sidebar nav must not be traversed for sidebar cleanup');

    // Live step update 1/4 -> 2/4 updates trailing counter while preserving the exact mounted spinning SVG identity
    renderer.applySnapshot({
      mappingRevision: 2,
      settings: { showConversationBadges: true, tintSidebarRows: true, replaceNativeIcons: true },
      headersByHid: headersByHidFromPreseed,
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
        },
        'c-expanded': {
          conversationId: 'c-expanded',
          workspaceKey: 'd:/p/a',
          title: 'Expanded Child',
          effectiveStatus: 'crashed',
          completedSteps: 3,
          totalSteps: 7,
          remainingSteps: 4,
          compactStep: { visible: true, tone: 'error', text: '3/7' }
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
    await flushMicrotasks();
    assert.strictEqual(row.querySelector('.ptmod-sp-task-icon'), initialIcon);
    assert.strictEqual(row.querySelector('.ptmod-sp-task-icon').querySelector('svg'), initialSvg);

    // F-002 (cross-world): Replace the ENTIRE Sidebar nav with a freshly assembled nav containing an offscreen project header (no manual hid!)
    // Page World must tag it and Isolated World must paint it in microtasks BEFORE any timer tick!
    nav.remove();
    const freshNav = doc.createElement('nav');
    freshNav.setAttribute('role', 'navigation');
    freshNav.setAttribute('aria-label', 'Sidebar');
    const assembledHeader = doc.createElement('button');
    assembledHeader.setAttribute('data-testid', 'project-header');
    assembledHeader.setAttribute('data-state', 'closed');
    // Fiber reports file:///d:/p/b while provider pre-seeded file://localhost/D:/p/b/ (F-003)
    assembledHeader.__reactFiber$hdr = {
      memoizedProps: { folderUri: 'file:///d:/p/b', projectId: 'proj-b-id' },
      return: null
    };
    freshNav.appendChild(assembledHeader);
    doc.body.appendChild(freshNav);
    await flushMicrotasks();

    assert.equal(assembledHeader.getAttribute('data-ptmod-sp-hid'), hidB);
    assert.equal(assembledHeader.getAttribute('data-ptmod-sp-project-row'), 'true');
    assert.equal(assembledHeader.querySelector('.ptmod-sp-folder-slot').querySelector('svg').getAttribute('data-ptmod-sp-folder-state'), 'closed');
    assert.match(assembledHeader.textContent, /↑1/);

    // Expand via data-state="open" ONLY, then collapse back via data-state="closed" ONLY (F-004)
    assembledHeader.setAttribute('data-state', 'open');
    await flushMicrotasks();
    assert.equal(assembledHeader.querySelector('.ptmod-sp-folder-slot').querySelector('svg').getAttribute('data-ptmod-sp-folder-state'), 'open');
    assembledHeader.setAttribute('data-state', 'closed');
    await flushMicrotasks();
    assert.equal(assembledHeader.querySelector('.ptmod-sp-folder-slot').querySelector('svg').getAttribute('data-ptmod-sp-folder-state'), 'closed');

    // F-001 (cross-world): Attribute-only header recycling (update Fiber props to project A + host aria-expanded, WITHOUT touching childList/text or data-ptmod-sp-hid!)
    assembledHeader.__reactFiber$hdr = {
      memoizedProps: { folderUri: 'file:///d:/p/a', projectId: 'proj-a-id' },
      return: null
    };
    assembledHeader.setAttribute('aria-expanded', 'true');
    await flushMicrotasks();
    assert.equal(assembledHeader.getAttribute('data-ptmod-sp-hid'), hidA);
    assert.match(assembledHeader.textContent, /1\/2/);
    assert.equal(assembledHeader.querySelector('.ptmod-sp-folder-slot').querySelector('svg').getAttribute('data-ptmod-sp-folder-state'), 'open');

    // Newly expanded child row & href-only row recycling render in microtasks BEFORE any timer tick
    const expandedRow = doc.createElement('div');
    expandedRow.setAttribute('class', 'agy-sidebar-row');
    const expandedLink = doc.createElement('a');
    expandedLink.setAttribute('href', '/c/c-expanded');
    expandedRow.appendChild(expandedLink);
    freshNav.appendChild(expandedRow);
    await flushMicrotasks();
    assert.equal(expandedRow.getAttribute('data-ptmod-sp-task-status'), 'crashed');
    assert.equal(expandedRow.querySelector('.ptmod-sp-step').textContent, '3/7');

    expandedLink.setAttribute('href', '/c/c-anim');
    await flushMicrotasks();
    assert.equal(expandedRow.getAttribute('data-ptmod-sp-task-status'), 'running');
    assert.equal(expandedRow.querySelector('.ptmod-sp-step').textContent, '2/4');
  } finally {
    pageSandbox.__ptmodSpPageDispose?.();
    renderer.dispose();
  }
});

test('transient project-provider failure preserves canonical tier-1 header identity over conflicting tier-2 child-conversation fallback across telemetry, renderer, and actions (F-006)', () => {
  const hidB = computeStableHeaderHid({ folderUri: 'file:///d:/p/b' });
  const pidHidB = computeStableHeaderHid({ projectId: 'proj-b-id' });
  assert.ok(pidHidB.startsWith('ptsp_p_'));

  // 1. Healthy provider snapshot seeds canonical Tier-1 aliases for projects A and B
  const healthySnap = {
    capabilities: { projectsReadOk: true },
    projects: [
      { projectId: 'proj-a-id', name: 'proj-a', folderUri: 'file:///d:/p/a' },
      { projectId: 'proj-b-id', name: 'proj-b', folderUri: 'file://localhost/D:/p/b/' }
    ],
    headers: [],
    conversations: []
  };
  const state1 = reconcileTelemetryHeaderState(new Map(), healthySnap, {}, 'win32');
  assert.equal(state1.knownHeaderMap.get(pidHidB)?.workspaceKey, 'd:/p/b');
  assert.equal(state1.knownHeaderMap.get(pidHidB)?.tier, 1);
  assert.equal(state1.knownHeaderMap.get(hidB)?.workspaceKey, 'd:/p/b');

  // 2. Transient provider failure: B's visible header supplies only projectId (pidHidB) and
  // shares a virtualized container with a conversation belonging to A (conflicting Tier-2 fallback)
  const transientFailureSnap = {
    capabilities: { projectsReadOk: false },
    projects: [],
    headers: [
      { hid: pidHidB, projectId: 'proj-b-id', folderUri: '', childConversationIds: ['conv-a'] },
      { hid: 'ptsp_ephemeral_only', projectId: '', folderUri: '', childConversationIds: ['conv-a'] }
    ],
    conversations: []
  };
  const state2 = reconcileTelemetryHeaderState(
    state1.knownHeaderMap,
    transientFailureSnap,
    { 'conv-a': 'd:/p/a' },
    'win32'
  );

  // Confirm the conflicting Tier-2 fallback actually resolved pidHidB -> d:/p/a before precedence merge
  assert.equal(state2.visibleMap.get(pidHidB)?.tier, 2);
  assert.equal(state2.visibleMap.get(pidHidB)?.workspaceKey, 'd:/p/a');

  // Canonical Tier-1 must win in combinedMap AND visible resolvedHeaders, while unmapped ephemeral keeps Tier-2
  assert.equal(state2.combinedMap.get(pidHidB)?.tier, 1);
  assert.equal(state2.combinedMap.get(pidHidB)?.workspaceKey, 'd:/p/b');
  assert.equal(state2.combinedMap.get('ptsp_ephemeral_only')?.tier, 2);
  assert.equal(state2.combinedMap.get('ptsp_ephemeral_only')?.workspaceKey, 'd:/p/a');

  const resolvedByHid = new Map(state2.resolvedHeaders.map((h) => [h.hid, h]));
  assert.equal(resolvedByHid.get(pidHidB)?.workspaceKey, 'd:/p/b');
  assert.equal(resolvedByHid.get(pidHidB)?.tier, 1);
  assert.equal(resolvedByHid.get('ptsp_ephemeral_only')?.workspaceKey, 'd:/p/a');
  assert.equal(resolvedByHid.get('ptsp_ephemeral_only')?.tier, 2);

  // Renderer payload fed by combinedMap must display Project B's model on pidHidB, NOT Project A's
  const doc = new MockDocument();
  const nav = doc.createElement('nav');
  nav.setAttribute('aria-label', 'Sidebar');
  const headerB = doc.createElement('button');
  headerB.setAttribute('data-testid', 'project-header');
  headerB.setAttribute('data-ptmod-sp-hid', pidHidB);
  nav.appendChild(headerB);
  doc.body.appendChild(nav);

  const projByKey = new Map([
    ['d:/p/a', {
      workspaceKey: 'd:/p/a',
      workspacePath: 'D:\\p\\a',
      displayName: 'proj-a',
      headlineStatus: 'interrupted',
      compactProgress: { visible: true, tone: 'warning', text: '1/2', dotTone: 'warning' },
      compactGit: { visible: true, tone: 'success', iconKind: 'check', text: '' },
      tasks: []
    }],
    ['d:/p/b', {
      workspaceKey: 'd:/p/b',
      workspacePath: 'D:\\p\\b',
      displayName: 'proj-b',
      headlineStatus: 'completed',
      compactProgress: { visible: true, tone: 'success', text: '✓', dotTone: 'success' },
      compactGit: { visible: true, tone: 'primary', iconKind: 'branch', text: '↑1' },
      tasks: []
    }]
  ]);
  const headersByHid = {};
  for (const [hid, meta] of state2.combinedMap.entries()) {
    const proj = projByKey.get(meta.workspaceKey);
    if (proj) headersByHid[hid] = proj;
  }

  const renderer = createSidebarRenderer(doc, {
    sendAction: () => {},
    globalObj: {},
    heartbeatTtlMs: 60_000
  });
  try {
    renderer.applySnapshot({
      mappingRevision: 3,
      settings: { showConversationBadges: true, tintSidebarRows: true, replaceNativeIcons: true },
      headersByHid,
      tasksByConversationId: {}
    });
    assert.match(headerB.textContent, /↑1/);
    assert.doesNotMatch(headerB.textContent, /1\/2/);
  } finally {
    renderer.dispose();
  }

  // Action resolution fed by combinedMap must reject override aimed at A and accept override aimed at B
  const accepted = [];
  const actionRouter = createBindingActionRouter({
    expectedTargetId: 'hub-1',
    expectedContextId: 7,
    expectedNonce: 'nonce-f006',
    getMappingRevision: () => 3,
    resolveHid: (hid) => state2.combinedMap.get(hid) || null,
    resolveConversation: () => null,
    onValidAction: (act) => accepted.push(act)
  });

  const rejectedForA = actionRouter.handleBindingCall({
    targetId: 'hub-1',
    executionContextId: 7,
    payload: JSON.stringify({
      type: 'set_project_override',
      hid: pidHidB,
      mappingRevision: 3,
      expectedWorkspaceKey: 'd:/p/a',
      status: 'completed',
      nonce: 'nonce-f006'
    })
  });
  assert.equal(rejectedForA, false);
  assert.equal(accepted.length, 0);

  const acceptedForB = actionRouter.handleBindingCall({
    targetId: 'hub-1',
    executionContextId: 7,
    payload: JSON.stringify({
      type: 'set_project_override',
      hid: pidHidB,
      mappingRevision: 3,
      expectedWorkspaceKey: 'd:/p/b',
      status: 'completed',
      nonce: 'nonce-f006'
    })
  });
  assert.equal(acceptedForB, true);
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0].workspacePath, 'D:/p/b/');

  // 3. Page-World cache preserves canonical project URIs across transient provider throws,
  // and clears them on an authoritative empty read (projectsReadOk: true, projects: [])
  const pwDoc = new MockDocument();
  const pwNav = pwDoc.createElement('nav');
  pwNav.setAttribute('aria-label', 'Sidebar');
  const pwHeader = pwDoc.createElement('button');
  pwHeader.setAttribute('data-testid', 'project-header');
  pwHeader.__reactFiber$h = { memoizedProps: { projectId: 'proj-b-id' }, return: null };
  pwNav.appendChild(pwHeader);
  pwDoc.body.appendChild(pwNav);

  let mode = 'healthy';
  let triggerProjectsChange = null;
  const pwPmsProvider = {
    getState() {
      if (mode === 'throw') throw new Error('transient provider outage');
      if (mode === 'empty') return [];
      return [{ project: { id: 'proj-b-id', name: 'proj-b', folderUri: 'file://localhost/D:/p/b/' } }];
    },
    subscribe(fn) {
      triggerProjectsChange = fn;
      return () => {};
    }
  };
  const pwRoot = pwDoc.createElement('div');
  pwRoot.__reactFiber$r = {
    tag: 10,
    memoizedProps: { value: { core: { projectManagementService: { projectsStateProvider: pwPmsProvider } } } },
    return: null
  };
  pwDoc.body.insertBefore(pwRoot, pwDoc.body.firstChild);

  const pwSnaps = [];
  const pwRouter = createTelemetryRouter({
    expectedTargetId: 'hub-pw',
    onTelemetry: (s) => pwSnaps.push(s)
  });
  const pendingTimers = [];
  const pwSandbox = {
    document: pwDoc,
    setTimeout: (fn) => { pendingTimers.push(fn); return pendingTimers.length; },
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    Date, Math, JSON, Object, Array, Number, String, Boolean, Set, decodeURIComponent,
    [TELEMETRY_BINDING_NAME]: (raw) => pwRouter.handleBindingCall({ targetId: 'hub-pw', payload: raw })
  };
  pwSandbox.globalThis = pwSandbox;
  try {
    vm.runInNewContext(PAGE_WORLD_OBSERVER_EXPRESSION, pwSandbox);
    assert.equal(pwSnaps.at(-1).capabilities.projectsReadOk, true);
    assert.equal(pwSnaps.at(-1).headers[0].hid, hidB);
    assert.equal(pwSnaps.at(-1).headers[0].folderUri, 'file://localhost/D:/p/b/');

    mode = 'throw';
    triggerProjectsChange();
    while (pendingTimers.length) pendingTimers.shift()();
    assert.equal(pwSnaps.at(-1).capabilities.projectsReadOk, false);
    assert.equal(pwSnaps.at(-1).headers[0].hid, hidB);
    assert.equal(pwSnaps.at(-1).headers[0].folderUri, 'file://localhost/D:/p/b/');

    mode = 'empty';
    triggerProjectsChange();
    while (pendingTimers.length) pendingTimers.shift()();
    assert.equal(pwSnaps.at(-1).capabilities.projectsReadOk, true);
    assert.equal(pwSnaps.at(-1).headers[0].hid, pidHidB);
    assert.equal(pwSnaps.at(-1).headers[0].folderUri, '');
  } finally {
    pwSandbox.__ptmodSpPageDispose?.();
  }

  // Direct merge helper keeps canonical Tier-1 even if called standalone without rawHeaders
  const standalone = mergeHeaderIdentityMaps(state1.knownHeaderMap, state2.visibleMap);
  assert.equal(standalone.combinedMap.get(pidHidB)?.workspaceKey, 'd:/p/b');
  assert.equal(standalone.resolvedHeaders.find((h) => h.hid === pidHidB)?.workspaceKey, 'd:/p/b');
});

test('failed provider read retains offscreen provider-only project model for Frame-0 scroll-in and clears on authoritative empty read (F-007)', async () => {
  const uriA = process.platform === 'win32' ? 'file:///d:/p/f007-a' : 'file:///tmp/f007-a';
  const uriB = process.platform === 'win32' ? 'file://localhost/D:/p/f007-b/' : 'file://localhost/tmp/f007-b/';
  const uriBAlt = process.platform === 'win32' ? 'file:///d:/p/f007-b' : 'file:///tmp/f007-b';
  const hidB = computeStableHeaderHid({ folderUri: uriBAlt });

  const doc = new MockDocument();
  const nav = doc.createElement('nav');
  nav.setAttribute('role', 'navigation');
  nav.setAttribute('aria-label', 'Sidebar');
  const headerAGroup = doc.createElement('div');
  const headerAContainer = doc.createElement('div');
  headerAContainer.setAttribute('data-testid', 'project-header-container');
  const headerA = doc.createElement('button');
  headerA.setAttribute('data-testid', 'project-header');
  headerA.__reactFiber$a = { memoizedProps: { folderUri: uriA, projectId: 'proj-f007-a' }, return: null };
  headerAContainer.appendChild(headerA);
  headerAGroup.appendChild(headerAContainer);
  nav.appendChild(headerAGroup);
  doc.body.appendChild(nav);

  const observers = new Set();
  doc._notifyMutation = (record) => {
    for (const obs of observers) obs._enqueue(record);
  };
  class LocalQueuedMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.active = false;
      this.target = null;
      this.opts = {};
      this.queue = [];
      this.scheduled = false;
    }
    observe(target, opts = {}) {
      this.target = target;
      this.opts = opts;
      this.active = true;
      observers.add(this);
    }
    disconnect() {
      this.active = false;
      this.queue = [];
      observers.delete(this);
    }
    _matches(rec) {
      if (!this.active || !this.target || !rec?.target) return false;
      const inTarget = rec.target === this.target || (this.opts.subtree && this.target.contains?.(rec.target));
      if (!inTarget) return false;
      if (rec.type === 'childList') return Boolean(this.opts.childList);
      if (rec.type === 'characterData') return Boolean(this.opts.characterData);
      if (rec.type === 'attributes') {
        if (!this.opts.attributes) return false;
        if (Array.isArray(this.opts.attributeFilter) && !this.opts.attributeFilter.includes(rec.attributeName)) return false;
        return true;
      }
      return false;
    }
    _enqueue(rec) {
      if (!this._matches(rec)) return;
      this.queue.push(rec);
      if (!this.scheduled) {
        this.scheduled = true;
        queueMicrotask(() => {
          this.scheduled = false;
          if (!this.active || this.queue.length === 0) return;
          const batch = this.queue.splice(0, this.queue.length);
          this.cb(batch);
        });
      }
    }
  }
  const flushMicrotasks = async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  };

  let providerMode = 'healthy';
  let triggerProjectsChange = null;
  const pmsProvider = {
    getState() {
      if (providerMode === 'throw') throw new Error('transient provider outage');
      if (providerMode === 'empty') return [];
      return [
        { project: { id: 'proj-f007-a', name: 'proj-a-visible', folderUri: uriA } },
        { project: { id: 'proj-f007-b', name: 'proj-b-offscreen', folderUri: uriB } }
      ];
    },
    subscribe(fn) {
      triggerProjectsChange = fn;
      return () => {};
    }
  };
  const rootFiber = doc.createElement('div');
  rootFiber.__reactFiber$root = {
    tag: 10,
    memoizedProps: { value: { core: { projectManagementService: { projectsStateProvider: pmsProvider } } } },
    return: null
  };
  doc.body.insertBefore(rootFiber, doc.body.firstChild);

  const renderer = createSidebarRenderer(doc, {
    sendAction: () => {},
    globalObj: { MutationObserver: LocalQueuedMutationObserver },
    heartbeatTtlMs: 60_000
  });

  // Production-equivalent controller + Sidecar snapshot rebuild helper (zero disk inventory, zero conversations, zero overrides)
  const emptyDisk = { workspaces: [], conversationToWorkspace: {}, scannedConversations: [] };
  const baseOverrides = {
    settings: { showConversationBadges: true, tintSidebarRows: true, replaceNativeIcons: true },
    registeredWorkspaces: {},
    projectOverrides: {},
    taskOverrides: {},
    ignoredWorkspaces: {},
    archivedTasks: {}
  };
  let knownHeaderMap = new Map();
  let knownProjects = [];
  let lastVisibleMap = new Map();
  let mappingRevision = 0;
  let lastFullSnap = null;
  let lastPayload = null;
  const rawEmits = [];

  const claimWsKey = process.platform === 'win32' ? 'd:/p/visible-claim' : '/tmp/visible-claim';
  const router = createTelemetryRouter({
    expectedTargetId: 'hub-f007',
    onTelemetry: (snap) => {
      rawEmits.push(snap);
      const next = reconcileTelemetryHeaderState(
        knownHeaderMap,
        snap,
        { 'conv-visible-claim': claimWsKey },
        process.platform,
        knownProjects
      );
      knownHeaderMap = next.knownHeaderMap;
      knownProjects = next.knownProjects;
      lastVisibleMap = next.visibleMap;
      mappingRevision += 1;

      const publishedTele = { ...snap, projects: knownProjects, resolvedHeaders: next.resolvedHeaders };
      const merged = mergeTelemetryAndDiskState({
        telemetryList: [publishedTele],
        hostScanned: emptyDisk
      });
      lastFullSnap = buildSharedSnapshot({
        overrides: baseOverrides,
        discoveredWorkspaces: merged.discoveredWorkspaces,
        nativeConversationsByWorkspace: merged.nativeConversationsByWorkspace,
        stepInfoByConversationId: new Map(),
        gitByWorkspaceKey: new Map(),
        cdpStatus: { connected: true, targets: 1, reason: 'connected' }
      });
      lastPayload = buildRendererPayload(next.combinedMap, mappingRevision, lastFullSnap);
      renderer.applySnapshot(lastPayload);
    }
  });

  let timerSeq = 0;
  const pendingTimers = new Map();
  const flushTimers = () => {
    while (pendingTimers.size > 0) {
      const [id, fn] = pendingTimers.entries().next().value;
      pendingTimers.delete(id);
      fn();
    }
  };
  const sandbox = {
    document: doc,
    MutationObserver: LocalQueuedMutationObserver,
    setTimeout: (fn) => {
      const id = ++timerSeq;
      pendingTimers.set(id, fn);
      return id;
    },
    clearTimeout: (id) => { pendingTimers.delete(id); },
    setInterval: () => 1,
    clearInterval: () => {},
    Date, Math, JSON, Object, Array, Number, String, Boolean, Set, URL, decodeURIComponent,
    [TELEMETRY_BINDING_NAME]: (raw) => assert.equal(router.handleBindingCall({ targetId: 'hub-f007', payload: raw }), true)
  };
  sandbox.globalThis = sandbox;

  try {
    // 1. Healthy initial snapshot discovers both proj-a (visible) and proj-b (idle offscreen provider-only)
    vm.runInNewContext(PAGE_WORLD_OBSERVER_EXPRESSION, sandbox);
    assert.equal(rawEmits.length, 1);
    assert.equal(rawEmits[0].capabilities.projectsReadOk, true);
    assert.equal(knownProjects.length, 2);
    assert.equal(lastPayload.headersByHid[hidB]?.displayName, 'proj-b-offscreen');

    // 2. Transient provider failure while proj-b is STILL offscreen (plus a visible Tier-2 header claim that must NOT enter knownProjects)
    const claimGroup = doc.createElement('div');
    const claimHeaderContainer = doc.createElement('div');
    claimHeaderContainer.setAttribute('data-testid', 'project-header-container');
    const claimHeader = doc.createElement('button');
    claimHeader.setAttribute('data-testid', 'project-header');
    claimHeaderContainer.appendChild(claimHeader);
    const claimRow = doc.createElement('div');
    claimRow.setAttribute('class', 'agy-sidebar-row');
    const claimLink = doc.createElement('a');
    claimLink.setAttribute('href', '/c/conv-visible-claim');
    claimRow.appendChild(claimLink);
    claimGroup.appendChild(claimHeaderContainer);
    claimGroup.appendChild(claimRow);
    nav.appendChild(claimGroup);
    await flushMicrotasks();

    providerMode = 'throw';
    triggerProjectsChange();
    flushTimers();
    assert.equal(rawEmits.at(-1).capabilities.projectsReadOk, false);
    assert.equal(rawEmits.at(-1).projects.length, 0);

    // F-005: Verify Page World genuinely emitted the Tier-2 child conversation claim and reconciliation resolved it at Tier 2
    const claimHid = claimHeader.getAttribute('data-ptmod-sp-hid');
    const emittedClaimHdr = rawEmits.at(-1).headers.find((h) => h.hid === claimHid);
    assert.ok(emittedClaimHdr, 'Page World must emit the Tier-2 claim header');
    assert.deepEqual(emittedClaimHdr.childConversationIds, ['conv-visible-claim']);
    assert.equal(lastVisibleMap.get(claimHid)?.tier, 2);
    assert.equal(lastVisibleMap.get(claimHid)?.workspaceKey, claimWsKey);

    // Retained provider inventory keeps proj-a and proj-b ONLY (independent of visible Tier-2 header claim),
    // and keeps proj-b's model in fullSnap and renderer payload!
    assert.deepEqual(knownProjects.map((p) => p.projectId).sort(), ['proj-f007-a', 'proj-f007-b']);
    assert.equal(lastFullSnap.projects.some((p) => p.displayName === 'proj-b-offscreen'), true);
    assert.equal(lastPayload.headersByHid[hidB]?.displayName, 'proj-b-offscreen');

    // 3. Scroll idle offscreen proj-b into view BEFORE any new telemetry emits (timers NOT flushed!)
    const emitsBeforeScroll = rawEmits.length;
    const scrolledHeaderB = doc.createElement('button');
    scrolledHeaderB.setAttribute('data-testid', 'project-header');
    scrolledHeaderB.setAttribute('aria-expanded', 'false');
    scrolledHeaderB.__reactFiber$b = { memoizedProps: { projectId: 'proj-f007-b' }, return: null };
    nav.appendChild(scrolledHeaderB);
    await flushMicrotasks();

    assert.equal(rawEmits.length, emitsBeforeScroll, 'scroll-in assertion must hold before any later telemetry round trip');
    assert.equal(scrolledHeaderB.getAttribute('data-ptmod-sp-hid'), hidB);
    assert.equal(scrolledHeaderB.getAttribute('data-ptmod-sp-project-row'), 'true');
    assert.equal(
      scrolledHeaderB.querySelector('.ptmod-sp-folder-slot')?.querySelector('svg')?.getAttribute('data-ptmod-sp-folder-state'),
      'closed'
    );

    // 4. Authoritative empty provider read replaces & clears knownProjects and evicts offscreen provider-only proj-b
    scrolledHeaderB.remove();
    claimGroup.remove();
    headerA.remove();
    await flushMicrotasks();

    providerMode = 'empty';
    triggerProjectsChange();
    flushTimers();
    assert.equal(rawEmits.at(-1).capabilities.projectsReadOk, true);
    assert.equal(knownProjects.length, 0);
    assert.equal(lastFullSnap.projects.some((p) => p.displayName === 'proj-b-offscreen'), false);
    assert.equal(lastPayload.headersByHid[hidB], undefined);

    // Direct helper check: reconcileKnownProjects retains on projectsReadOk=false and clears on projectsReadOk=true empty
    const retained = reconcileKnownProjects([{ projectId: 'p1', folderUri: uriA }], { capabilities: { projectsReadOk: false }, projects: [] });
    assert.equal(retained.length, 1);
    const cleared = reconcileKnownProjects(retained, { capabilities: { projectsReadOk: true }, projects: [] });
    assert.equal(cleared.length, 0);
  } finally {
    sandbox.__ptmodSpPageDispose?.();
    renderer.dispose();
  }
});

test('attribute-only data-testid promotion, cross-world POSIX/Windows canonical URIs, unusable Fiber URI fallback, anchor-recycled popovers, committed alternate Fiber, and absent-nav chat isolation (Audit 2 F-001..F-007)', async () => {
  const makeObserverHarness = (doc) => {
    const observers = new Set();
    doc._notifyMutation = (record) => {
      for (const obs of observers) obs._enqueue(record);
    };
    class HarnessMutationObserver {
      constructor(cb) {
        this.cb = cb;
        this.active = false;
        this.target = null;
        this.opts = {};
        this.queue = [];
        this.scheduled = false;
      }
      observe(target, opts = {}) {
        this.target = target;
        this.opts = opts;
        this.active = true;
        observers.add(this);
      }
      disconnect() {
        this.active = false;
        this.queue = [];
        observers.delete(this);
      }
      _matches(rec) {
        if (!this.active || !this.target || !rec?.target) return false;
        const inTarget = rec.target === this.target || (this.opts.subtree && this.target.contains?.(rec.target));
        if (!inTarget) return false;
        if (rec.type === 'childList') return Boolean(this.opts.childList);
        if (rec.type === 'characterData') return Boolean(this.opts.characterData);
        if (rec.type === 'attributes') {
          if (!this.opts.attributes) return false;
          if (Array.isArray(this.opts.attributeFilter) && !this.opts.attributeFilter.includes(rec.attributeName)) return false;
          return true;
        }
        return false;
      }
      _enqueue(rec) {
        if (!this._matches(rec)) return;
        this.queue.push(rec);
        if (!this.scheduled) {
          this.scheduled = true;
          queueMicrotask(() => {
            this.scheduled = false;
            if (!this.active || this.queue.length === 0) return;
            const batch = this.queue.splice(0, this.queue.length);
            this.cb(batch);
          });
        }
      }
    }
    const flushMicrotasks = async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    };
    return { HarnessMutationObserver, flushMicrotasks };
  };

  // --- A. Cross-world POSIX canonical URI equivalence & case preservation (F-002) ---
  {
    const doc = new MockDocument();
    const { HarnessMutationObserver, flushMicrotasks } = makeObserverHarness(doc);
    const nav = doc.createElement('nav');
    nav.setAttribute('role', 'navigation');
    nav.setAttribute('aria-label', 'Sidebar');
    doc.body.appendChild(nav);

    const posixPms = {
      getState: () => [
        { project: { id: 'p-posix-demo', name: 'demo', folderUri: 'file:///tmp/projects/demo' } },
        { project: { id: 'p-posix-upper', name: 'Demo', folderUri: 'file:///tmp/projects/Demo' } },
        { project: { id: 'p-posix-trail', name: 'demo-trail', folderUri: 'file:///tmp/demo%20' } }
      ],
      subscribe: () => () => {}
    };
    const rootHost = doc.createElement('div');
    rootHost.__reactFiber$r = {
      tag: 10,
      memoizedProps: { value: { core: { projectManagementService: { projectsStateProvider: posixPms } } } },
      return: null
    };
    doc.body.insertBefore(rootHost, doc.body.firstChild);

    const emitted = [];
    const router = createTelemetryRouter({ expectedTargetId: 'hub-posix', onTelemetry: (s) => emitted.push(s) });
    let timerCount = 0;
    const sandbox = {
      document: doc,
      MutationObserver: HarnessMutationObserver,
      setTimeout: () => ++timerCount,
      clearTimeout: () => {},
      setInterval: () => 1,
      clearInterval: () => {},
      Date, Math, JSON, Object, Array, Number, String, Boolean, Set, URL, decodeURIComponent,
      [TELEMETRY_BINDING_NAME]: (raw) => assert.equal(router.handleBindingCall({ targetId: 'hub-posix', payload: raw }), true)
    };
    sandbox.globalThis = sandbox;

    const renderer = createSidebarRenderer(doc, {
      sendAction: () => {},
      globalObj: { MutationObserver: HarnessMutationObserver },
      heartbeatTtlMs: 60_000
    });
    try {
      vm.runInNewContext(buildPageWorldObserverExpression('linux'), sandbox);
      const state = reconcileTelemetryHeaderState(new Map(), emitted[0], {}, 'linux', []);
      const hidDemo = computeStableHeaderHid({ folderUri: 'file:///tmp/projects/demo' }, 'linux');
      const hidUpper = computeStableHeaderHid({ folderUri: 'file:///tmp/projects/Demo' }, 'linux');
      const hidTrail = computeStableHeaderHid({ folderUri: 'file:///tmp/demo%20' }, 'linux');
      assert.notEqual(hidDemo, hidUpper, 'POSIX URI HIDs must preserve case sensitivity');
      assert.equal(hidDemo, computeStableHeaderHid({ folderUri: 'file:///tmp/projects/./demo/' }, 'linux'));
      assert.equal(hidTrail, computeStableHeaderHid({ folderUri: 'file:///tmp/demo' }, 'linux'));

      const fullSnap = {
        settings: { showConversationBadges: true, tintSidebarRows: true, replaceNativeIcons: true },
        projects: [
          {
            workspaceKey: '/tmp/projects/demo',
            workspacePath: '/tmp/projects/demo',
            displayName: 'demo',
            headlineStatus: 'completed',
            compactProgress: { visible: true, tone: 'success', text: '✓', dotTone: 'success' },
            compactGit: { visible: true, tone: 'primary', iconKind: 'branch', text: '↑2' },
            tasks: []
          },
          {
            workspaceKey: '/tmp/demo',
            workspacePath: '/tmp/demo ',
            displayName: 'demo-trail',
            headlineStatus: 'completed',
            compactProgress: { visible: true, tone: 'success', text: '✓', dotTone: 'success' },
            compactGit: { visible: true, tone: 'primary', iconKind: 'branch', text: '↑7' },
            tasks: []
          }
        ],
        tasksByConversationId: {}
      };
      renderer.applySnapshot(buildRendererPayload(state.combinedMap, 1, fullSnap));

      // Mount header with equivalent dot-segment URI file:///tmp/projects/./demo BEFORE any timer runs
      const hdr = doc.createElement('button');
      hdr.setAttribute('data-testid', 'project-header');
      hdr.__reactFiber$h = { memoizedProps: { folderUri: 'file:///tmp/projects/./demo', projectId: 'p-posix-demo' }, return: null };
      nav.appendChild(hdr);
      // Also mount header with encoded trailing whitespace file:///tmp/demo%20 BEFORE any timer runs (F-002)
      const trailHdr = doc.createElement('button');
      trailHdr.setAttribute('data-testid', 'project-header');
      trailHdr.__reactFiber$t = { memoizedProps: { folderUri: 'file:///tmp/demo%20', projectId: 'p-posix-trail' }, return: null };
      nav.appendChild(trailHdr);
      await flushMicrotasks();

      assert.equal(hdr.getAttribute('data-ptmod-sp-hid'), hidDemo);
      assert.equal(hdr.getAttribute('data-ptmod-sp-project-row'), 'true');
      assert.match(hdr.textContent, /↑2/);
      assert.equal(trailHdr.getAttribute('data-ptmod-sp-hid'), hidTrail);
      assert.equal(trailHdr.getAttribute('data-ptmod-sp-project-row'), 'true');
      assert.match(trailHdr.textContent, /↑7/);
    } finally {
      sandbox.__ptmodSpPageDispose?.();
      renderer.dispose();
    }
  }

  // --- B. Windows cross-world tests: F-001 (data-testid promotion), F-002 (dot-segment Windows URI),
  //        F-004 (anchor-recycled popover closes), F-006 (committed alternate Fiber), F-007 (absent-nav chat isolation) ---
  {
    const doc = new MockDocument();
    const { HarnessMutationObserver, flushMicrotasks } = makeObserverHarness(doc);
    const nav = doc.createElement('nav');
    nav.setAttribute('role', 'navigation');
    nav.setAttribute('aria-label', 'Sidebar');
    const placeholder = doc.createElement('button');
    placeholder.setAttribute('data-testid', 'placeholder-slot');
    nav.appendChild(placeholder);
    doc.body.appendChild(nav);

    const chatMain = doc.createElement('main');
    doc.body.appendChild(chatMain);

    const winPms = {
      getState: () => [
        { project: { id: 'p-win-a', name: 'win-a', folderUri: 'file:///d:/p/a' } },
        { project: { id: 'p-win-b', name: 'win-b', folderUri: 'file://localhost/D:/p/./sub/../b/' } }
      ],
      subscribe: () => () => {}
    };
    const rootHost = doc.createElement('div');
    rootHost.__reactFiber$r = {
      tag: 10,
      memoizedProps: { value: { core: { projectManagementService: { projectsStateProvider: winPms } } } },
      return: null
    };
    doc.body.insertBefore(rootHost, doc.body.firstChild);

    const emitted = [];
    const router = createTelemetryRouter({ expectedTargetId: 'hub-win', onTelemetry: (s) => emitted.push(s) });
    let scheduledPageTimers = 0;
    const sandbox = {
      document: doc,
      MutationObserver: HarnessMutationObserver,
      setTimeout: () => ++scheduledPageTimers,
      clearTimeout: () => {},
      setInterval: () => 1,
      clearInterval: () => {},
      Date, Math, JSON, Object, Array, Number, String, Boolean, Set, URL, decodeURIComponent,
      [TELEMETRY_BINDING_NAME]: (raw) => assert.equal(router.handleBindingCall({ targetId: 'hub-win', payload: raw }), true)
    };
    sandbox.globalThis = sandbox;

    const renderer = createSidebarRenderer(doc, {
      sendAction: () => {},
      globalObj: { MutationObserver: HarnessMutationObserver },
      heartbeatTtlMs: 60_000
    });
    try {
      vm.runInNewContext(buildPageWorldObserverExpression('win32'), sandbox);
      const state = reconcileTelemetryHeaderState(new Map(), emitted[0], {}, 'win32', []);
      const hidA = computeStableHeaderHid({ folderUri: 'file:///d:/p/a' }, 'win32');
      const hidB = computeStableHeaderHid({ folderUri: 'file:///d:/p/b' }, 'win32');
      assert.equal(hidB, computeStableHeaderHid({ folderUri: 'file://localhost/D:/p/./sub/../b/' }, 'win32'));

      const fullSnap = {
        settings: { showConversationBadges: true, tintSidebarRows: true, replaceNativeIcons: true },
        projects: [
          {
            workspaceKey: 'd:/p/a',
            workspacePath: 'D:/p/a',
            displayName: 'win-a',
            headlineStatus: 'interrupted',
            compactProgress: { visible: true, tone: 'warning', text: '1/3', dotTone: 'warning' },
            compactGit: { visible: true, tone: 'success', iconKind: 'check', text: '' },
            tasks: []
          },
          {
            workspaceKey: 'd:/p/b',
            workspacePath: 'D:/p/b',
            displayName: 'win-b',
            headlineStatus: 'completed',
            compactProgress: { visible: true, tone: 'success', text: '✓', dotTone: 'success' },
            compactGit: { visible: true, tone: 'primary', iconKind: 'branch', text: '↑5' },
            tasks: []
          }
        ],
        tasksByConversationId: {}
      };
      renderer.applySnapshot(buildRendererPayload(state.combinedMap, 1, fullSnap));

      // F-001 + F-002: Promote already-mounted placeholder via data-testid ONLY (no childList mutation, no timers run!)
      // Fiber supplies dot-segment Windows URI equivalent to pre-seeded provider URI
      const fiberRoot = { current: null };
      const hostRootA = { tag: 3, stateNode: fiberRoot, return: null };
      const compFiberA = { memoizedProps: { folderUri: 'file:///D:/p/./a', projectId: 'p-win-a' }, return: hostRootA };
      const domFiberA = { memoizedProps: {}, return: compFiberA };
      fiberRoot.current = hostRootA;
      placeholder.__reactFiber$slot = domFiberA;
      placeholder.setAttribute('data-testid', 'project-header');
      await flushMicrotasks();

      assert.equal(placeholder.getAttribute('data-ptmod-sp-hid'), hidA);
      assert.equal(placeholder.getAttribute('data-ptmod-sp-project-row'), 'true');
      assert.match(placeholder.textContent, /1\/3/);

      // F-004: Open project A's popover via trusted click
      const triggerA = placeholder.querySelector('.ptmod-sp-meta-item');
      assert.ok(triggerA);
      triggerA.dispatch('click', { isTrusted: true });
      assert.ok(doc.body.querySelector('.ptmod-sp-float'), 'project A popover should be open');

      // F-006 + F-004: Recycle placeholder using a React 18 committed .alternate branch WITHOUT replacing __reactFiber$slot!
      // Both hidA and hidB remain in the snapshot; popover MUST close immediately during synchronous DOM reconciliation.
      const hostRootB = { tag: 3, stateNode: fiberRoot, return: null };
      const compFiberB = { memoizedProps: { folderUri: 'file:///d:/p/b', projectId: 'p-win-b' }, return: hostRootB };
      const domFiberB = { memoizedProps: {}, return: compFiberB, alternate: domFiberA };
      domFiberA.alternate = domFiberB;
      fiberRoot.current = hostRootB; // Commit alternate tree while DOM node still holds domFiberA!
      placeholder.setAttribute('aria-expanded', 'true');
      await flushMicrotasks();

      assert.equal(placeholder.getAttribute('data-ptmod-sp-hid'), hidB, 'Page World must read committed alternate Fiber branch');
      assert.match(placeholder.textContent, /↑5/);
      assert.equal(doc.body.querySelector('.ptmod-sp-float'), null, 'F-004: popover must close when its anchor recycles to another project');

      // Flip committed branch back to hostRootA to verify bidirectional double-buffer resolution
      fiberRoot.current = hostRootA;
      placeholder.setAttribute('aria-expanded', 'false');
      await flushMicrotasks();
      assert.equal(placeholder.getAttribute('data-ptmod-sp-hid'), hidA);

      // F-008: Demote connected header back to placeholder via data-testid ONLY (without replacing children, before any timer runs!)
      // Stale badge, folder slot, hidden-native-icon marker, row tint, Page-World HID, and saved click action context MUST all clear.
      const nativeFolderIcon = doc.createElement('svg');
      nativeFolderIcon.setAttribute('data-ptmod-sp-native-icon', 'hidden');
      placeholder.insertBefore(nativeFolderIcon, placeholder.firstChild);
      const staleBadgeBeforeDemotion = placeholder.querySelector('.ptmod-sp-meta-item');
      assert.ok(staleBadgeBeforeDemotion);
      placeholder.setAttribute('data-testid', 'placeholder-slot');
      await flushMicrotasks();

      assert.equal(placeholder.getAttribute('data-ptmod-sp-hid'), null, 'F-008: Page World must clear stale HID on data-testid demotion');
      assert.equal(placeholder.getAttribute('data-ptmod-sp-project-row'), null, 'F-008: tint must clear on demotion');
      assert.equal(placeholder.querySelector('.ptmod-sp-wrap'), null, 'F-008: project badges must be removed on demotion');
      assert.equal(placeholder.querySelector('.ptmod-sp-folder-slot'), null, 'F-008: custom folder slot must be removed on demotion');
      assert.equal(nativeFolderIcon.getAttribute('data-ptmod-sp-native-icon'), null, 'F-008: native icon hide marker must clear');
      staleBadgeBeforeDemotion.dispatch('click', { isTrusted: true });
      assert.equal(doc.body.querySelector('.ptmod-sp-float'), null, 'F-008: stale detached badge click must not open previous project controls');

      // F-007: Remove Sidebar nav while chatMain remains mounted; after removal cleanup, chat mutations must trigger ZERO scans/timers
      nav.remove();
      await flushMicrotasks();

      let absentSidebarScans = 0;
      const origQsa = doc.querySelectorAll.bind(doc);
      doc.querySelectorAll = (sel) => {
        if (sel === '.agy-sidebar-row' || sel === '[data-testid="project-header"]') absentSidebarScans++;
        return origQsa(sel);
      };
      const timersBeforeChat = scheduledPageTimers;

      const chatChunk = doc.createElement('p');
      chatChunk.textContent = 'streaming chunk while sidebar absent';
      chatMain.appendChild(chatChunk);
      const chatBtn = doc.createElement('button');
      chatBtn.setAttribute('aria-expanded', 'false');
      chatMain.appendChild(chatBtn);
      chatBtn.setAttribute('aria-expanded', 'true');
      chatChunk.remove();
      await flushMicrotasks();

      assert.equal(absentSidebarScans, 0, 'F-007: chat mutations while Sidebar nav is absent must trigger zero renderer scans');
      assert.equal(scheduledPageTimers, timersBeforeChat, 'F-007: chat mutations while Sidebar nav is absent must schedule zero Page-World emits');
    } finally {
      sandbox.__ptmodSpPageDispose?.();
      renderer.dispose();
    }
  }

  // --- C. F-003: Unusable nonempty Fiber URI + known projectId + conflicting child conversation ---
  {
    const hidB = computeStableHeaderHid({ folderUri: 'file:///d:/p/b' }, 'win32');
    const pidHidB = computeStableHeaderHid({ projectId: 'proj-b-id' }, 'win32');

    // 1. Page World prefers valid cached provider URI over unusable nonempty Fiber URI (file://remote-host & untitled://)
    const pwDoc = new MockDocument();
    const { HarnessMutationObserver, flushMicrotasks } = makeObserverHarness(pwDoc);
    const pwNav = pwDoc.createElement('nav');
    pwNav.setAttribute('role', 'navigation');
    pwNav.setAttribute('aria-label', 'Sidebar');
    const badUriHeader = pwDoc.createElement('button');
    badUriHeader.setAttribute('data-testid', 'project-header');
    badUriHeader.__reactFiber$bad = {
      memoizedProps: { folderUri: 'file://remote-host/share/b', projectId: 'proj-b-id' },
      return: null
    };
    pwNav.appendChild(badUriHeader);
    pwDoc.body.appendChild(pwNav);

    const pwPms = {
      getState: () => [{ project: { id: 'proj-b-id', name: 'proj-b', folderUri: 'file://localhost/D:/p/b/' } }],
      subscribe: () => () => {}
    };
    const pwRoot = pwDoc.createElement('div');
    pwRoot.__reactFiber$r = {
      tag: 10,
      memoizedProps: { value: { core: { projectManagementService: { projectsStateProvider: pwPms } } } },
      return: null
    };
    pwDoc.body.insertBefore(pwRoot, pwDoc.body.firstChild);

    const pwSnaps = [];
    const pwRouter = createTelemetryRouter({ expectedTargetId: 'hub-f003', onTelemetry: (s) => pwSnaps.push(s) });
    const pwSandbox = {
      document: pwDoc,
      MutationObserver: HarnessMutationObserver,
      setTimeout: () => 1,
      clearTimeout: () => {},
      setInterval: () => 1,
      clearInterval: () => {},
      Date, Math, JSON, Object, Array, Number, String, Boolean, Set, URL, decodeURIComponent,
      [TELEMETRY_BINDING_NAME]: (raw) => assert.equal(pwRouter.handleBindingCall({ targetId: 'hub-f003', payload: raw }), true)
    };
    pwSandbox.globalThis = pwSandbox;
    try {
      vm.runInNewContext(buildPageWorldObserverExpression('win32'), pwSandbox);
      assert.equal(pwSnaps[0].headers[0].hid, hidB);
      assert.equal(pwSnaps[0].headers[0].folderUri, 'file://localhost/D:/p/b/');

      // Also verify synchronous tagging when a second header mounts with untitled:// scheme
      const untitledHeader = pwDoc.createElement('button');
      untitledHeader.setAttribute('data-testid', 'project-header');
      untitledHeader.__reactFiber$u = {
        memoizedProps: { folderUri: 'untitled://workspace/b', projectId: 'proj-b-id' },
        return: null
      };
      pwNav.appendChild(untitledHeader);
      await flushMicrotasks();
      assert.equal(untitledHeader.getAttribute('data-ptmod-sp-hid'), hidB);
    } finally {
      pwSandbox.__ptmodSpPageDispose?.();
    }

    // 2. Controller-level F-003: even when a raw telemetry header arrives with an arbitrary/unusable HID +
    //    unusable folderUri + known projectId + conflicting Tier-2 child conversation (mapped to A),
    //    controller binds the retained Tier-1 provider identity (B) to the ACTUAL emitted HID across
    //    resolvedHeaders, buildRendererPayload, createSidebarRenderer, and createBindingActionRouter!
    const state1 = reconcileTelemetryHeaderState(
      new Map(),
      {
        capabilities: { projectsReadOk: true },
        projects: [
          { projectId: 'proj-a-id', name: 'proj-a', folderUri: 'file:///d:/p/a' },
          { projectId: 'proj-b-id', name: 'proj-b', folderUri: 'file://localhost/D:/p/b/' }
        ],
        headers: [],
        conversations: []
      },
      {},
      'win32',
      []
    );

    const emittedBogusHid = 'ptsp_u_unusable00000001';
    const state2 = reconcileTelemetryHeaderState(
      state1.knownHeaderMap,
      {
        capabilities: { projectsReadOk: false },
        projects: [],
        headers: [{
          hid: emittedBogusHid,
          projectId: 'proj-b-id',
          folderUri: 'file://remote-host/share/b',
          childConversationIds: ['conv-a']
        }],
        conversations: []
      },
      { 'conv-a': 'd:/p/a' },
      'win32',
      state1.knownProjects
    );

    assert.equal(state2.combinedMap.get(emittedBogusHid)?.tier, 1);
    assert.equal(state2.combinedMap.get(emittedBogusHid)?.workspaceKey, 'd:/p/b');
    assert.equal(state2.resolvedHeaders.length, 1);
    assert.equal(state2.resolvedHeaders[0].hid, emittedBogusHid);
    assert.equal(state2.resolvedHeaders[0].workspaceKey, 'd:/p/b');

    const fullSnap = {
      settings: { showConversationBadges: true, tintSidebarRows: true, replaceNativeIcons: true },
      projects: [
        {
          workspaceKey: 'd:/p/a',
          workspacePath: 'D:/p/a',
          displayName: 'proj-a',
          headlineStatus: 'interrupted',
          compactProgress: { visible: true, tone: 'warning', text: '1/2', dotTone: 'warning' },
          compactGit: { visible: true, tone: 'success', iconKind: 'check', text: '' },
          tasks: []
        },
        {
          workspaceKey: 'd:/p/b',
          workspacePath: 'D:/p/b/',
          displayName: 'proj-b',
          headlineStatus: 'completed',
          compactProgress: { visible: true, tone: 'success', text: '✓', dotTone: 'success' },
          compactGit: { visible: true, tone: 'primary', iconKind: 'branch', text: '↑9' },
          tasks: []
        }
      ],
      tasksByConversationId: {}
    };
    const payload = buildRendererPayload(state2.combinedMap, 4, fullSnap);
    assert.equal(payload.headersByHid[emittedBogusHid]?.workspaceKey, 'd:/p/b');

    const rDoc = new MockDocument();
    const rNav = rDoc.createElement('nav');
    rNav.setAttribute('aria-label', 'Sidebar');
    const rHdr = rDoc.createElement('button');
    rHdr.setAttribute('data-testid', 'project-header');
    rHdr.setAttribute('data-ptmod-sp-hid', emittedBogusHid);
    rNav.appendChild(rHdr);
    rDoc.body.appendChild(rNav);
    const r = createSidebarRenderer(rDoc, { sendAction: () => {}, globalObj: {}, heartbeatTtlMs: 60_000 });
    try {
      r.applySnapshot(payload);
      assert.match(rHdr.textContent, /↑9/);
      assert.doesNotMatch(rHdr.textContent, /1\/2/);
    } finally {
      r.dispose();
    }

    const validActions = [];
    const actRouter = createBindingActionRouter({
      expectedTargetId: 'hub-f003',
      expectedContextId: 9,
      expectedNonce: 'nonce-f003',
      getMappingRevision: () => 4,
      resolveHid: (h) => state2.combinedMap.get(h) || null,
      resolveConversation: () => null,
      onValidAction: (a) => validActions.push(a)
    });
    assert.equal(actRouter.handleBindingCall({
      targetId: 'hub-f003',
      executionContextId: 9,
      payload: JSON.stringify({
        type: 'set_project_override',
        hid: emittedBogusHid,
        mappingRevision: 4,
        expectedWorkspaceKey: 'd:/p/a',
        status: 'completed',
        nonce: 'nonce-f003'
      })
    }), false);
    assert.equal(actRouter.handleBindingCall({
      targetId: 'hub-f003',
      executionContextId: 9,
      payload: JSON.stringify({
        type: 'set_project_override',
        hid: emittedBogusHid,
        mappingRevision: 4,
        expectedWorkspaceKey: 'd:/p/b',
        status: 'completed',
        nonce: 'nonce-f003'
      })
    }), true);
    assert.equal(validActions.length, 1);
    assert.equal(validActions[0].workspacePath, 'D:/p/b/');

    // Authoritative empty read clears provider inventory AND does not leak emittedBogusHid or pidHidB
    const state3 = reconcileTelemetryHeaderState(
      state2.knownHeaderMap,
      {
        capabilities: { projectsReadOk: true },
        projects: [],
        headers: [{
          hid: emittedBogusHid,
          projectId: 'proj-b-id',
          folderUri: 'file://remote-host/share/b',
          childConversationIds: []
        }],
        conversations: []
      },
      {},
      'win32',
      state2.knownProjects
    );
    assert.equal(state3.knownProjects.length, 0);
    assert.equal(state3.combinedMap.has(emittedBogusHid), false);
    assert.equal(state3.combinedMap.has(pidHidB), false);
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
    const auxSettings = {
      showConversationBadges: true,
      tintSidebarRows: true,
      replaceNativeIcons: true,
      showUnboundBox: true,
      autoCollapseCompletedProjects: true
    };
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
    assert.equal(checkboxes.length, 5);
    assert.equal(checkboxes[0].getAttribute('checked'), 'checked');
    assert.equal(checkboxes[1].getAttribute('checked'), 'checked');
    assert.equal(checkboxes[2].getAttribute('checked'), 'checked');
    assert.equal(checkboxes[3].getAttribute('checked'), 'checked');
    assert.equal(checkboxes[4].getAttribute('checked'), 'checked');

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

    refreshedCheckboxes2[3].dispatch('change', { target: { checked: false } });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(auxActionsSent[3], { type: 'update_settings', settings: { showUnboundBox: false } });
    const refreshedCheckboxes3 = appDiv.querySelectorAll('input').filter((i) => i.getAttribute('type') === 'checkbox');
    assert.equal(refreshedCheckboxes3[3].getAttribute('checked'), null);

    refreshedCheckboxes3[4].dispatch('change', { target: { checked: false } });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(auxActionsSent[4], { type: 'update_settings', settings: { autoCollapseCompletedProjects: false } });
    const refreshedCheckboxes4 = appDiv.querySelectorAll('input').filter((i) => i.getAttribute('type') === 'checkbox');
    assert.equal(refreshedCheckboxes4[4].getAttribute('checked'), null);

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

test('unbound conversations aggregate across disk fallback, multi-Hub upgrade, annotation binding, and stay isolated from convToWorkspace and Git', async () => {
  const appDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptmod-unbound-app-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptmod-unbound-data-'));
  const realDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptmod-unbound-real-'));
  try {
    const convDir = path.join(appDataDir, 'conversations');
    fs.mkdirSync(convDir, { recursive: true });
    // 3 readable conversation DB files: empty workspacePath, deleted/missing directory path, and valid real dir
    fs.writeFileSync(path.join(convDir, 'conv-disk-empty.db'), 'stub');
    fs.writeFileSync(path.join(convDir, 'conv-disk-deleted.db'), 'stub');
    fs.writeFileSync(path.join(convDir, 'conv-disk-real.db'), 'stub');
    fs.writeFileSync(path.join(convDir, 'conv-disk-ann-bound.db'), 'stub');

    // Add an annotation binding conv-disk-ann-bound to realDir (even with NO brain/ transcript file!)
    const annDir = path.join(appDataDir, 'annotations');
    fs.mkdirSync(annDir, { recursive: true });
    const fileUri = pathToFileURL(realDir).href;
    fs.writeFileSync(path.join(annDir, 'conv-disk-ann-bound.json'), JSON.stringify({ uri: fileUri }));

    const missingDir = path.join(realDir, 'deleted-subdir-does-not-exist');
    const scanner = createHostWorkspaceScanner(appDataDir, {
      resolveDriveTypes: () => new Map([['C', 'Fixed'], ['D', 'Fixed'], ['E', 'Fixed']]),
      readDbMetadata: (cid) => {
        if (cid === 'conv-disk-empty') return { ok: true, workspacePath: '', hasSteps: true, lastGenError: '', updatedAtMs: 2100 };
        if (cid === 'conv-disk-deleted') return { ok: true, workspacePath: missingDir, hasSteps: false, lastGenError: 'old err', updatedAtMs: 2200 };
        if (cid === 'conv-disk-ann-bound') return { ok: true, workspacePath: '', hasSteps: true, lastGenError: '', updatedAtMs: 2300 };
        if (cid === 'conv-disk-real') return { ok: true, workspacePath: realDir, hasSteps: true, lastGenError: '', updatedAtMs: 2400 };
        return { ok: false, skippedReason: 'unreadable' };
      }
    });
    const hostScanned = scanner.scanPass();

    // convToWorkspace from scanner MUST NEVER contain UNBOUND_WORKSPACE_KEY
    assert.equal(Object.values(hostScanned.conversationToWorkspace).includes(UNBOUND_WORKSPACE_KEY), false);
    assert.equal(hostScanned.conversationToWorkspace['conv-disk-empty'], undefined);
    assert.equal(hostScanned.conversationToWorkspace['conv-disk-deleted'], undefined);
    assert.ok(hostScanned.conversationToWorkspace['conv-disk-ann-bound']);
    assert.ok(hostScanned.conversationToWorkspace['conv-disk-real']);

    const realKey = hostScanned.conversationToWorkspace['conv-disk-real'];
    const emptyDiskRow = hostScanned.scannedConversations.find((c) => c.id === 'conv-disk-empty');
    const deletedDiskRow = hostScanned.scannedConversations.find((c) => c.id === 'conv-disk-deleted');
    assert.equal(emptyDiskRow?.workspaceKey, UNBOUND_WORKSPACE_KEY);
    assert.equal(deletedDiskRow?.workspaceKey, UNBOUND_WORKSPACE_KEY);

    // Multi-Hub telemetry: conv-upgrade starts unbound in Hub A, gets real folder in Hub B; conv-pure-unbound stays unbound with projectId
    const hubA = {
      capturedAtMs: 5000,
      projects: [],
      headers: [{ hid: 'hdr-dirless', projectId: '', folderUri: '', childConversationIds: ['conv-pure-unbound'] }],
      resolvedHeaders: [],
      excludedConversationIds: [],
      conversations: [
        { id: 'conv-upgrade', title: 'Upgraded Chat', projectId: '', workspaceUri: '', status: 2, waiting: true, lastModifiedMs: 5000, fromLiveAgent: true },
        { id: 'conv-pure-unbound', title: 'Playground Chat', projectId: 'pg-1', workspaceUri: '', status: 1, terminationReason: 4, lastModifiedMs: 4900, fromLiveAgent: false }
      ]
    };
    const hubB = {
      capturedAtMs: 4800,
      projects: [{ projectId: 'p-real', name: 'real', folderUri: fileUri }],
      headers: [],
      resolvedHeaders: [],
      excludedConversationIds: [],
      conversations: [
        { id: 'conv-upgrade', title: 'Upgraded Chat', projectId: 'p-real', workspaceUri: fileUri, status: 1, waiting: false, lastModifiedMs: 4800, fromLiveAgent: false }
      ]
    };

    const merged = mergeTelemetryAndDiskState({ telemetryList: [hubA, hubB], hostScanned });

    // 1. convToWorkspace MUST hold real workspace keys ONLY; directoryless header with 1 unbound child stays unresolved
    assert.equal(Object.values(merged.convToWorkspace).includes(UNBOUND_WORKSPACE_KEY), false);
    assert.equal(merged.convToWorkspace['conv-pure-unbound'], undefined);
    assert.equal(merged.convToWorkspace['conv-disk-empty'], undefined);
    assert.equal(merged.convToWorkspace['conv-disk-deleted'], undefined);
    assert.equal(merged.convToWorkspace['conv-upgrade'], realKey);
    const resolvedDirless = resolveHeaderIdentities(hubA.headers, merged.convToWorkspace);
    assert.equal(resolvedDirless.has('hdr-dirless'), false);

    // 2. discoveredWorkspaces NEVER contains UNBOUND_WORKSPACE_KEY
    assert.equal(merged.discoveredWorkspaces.has(UNBOUND_WORKSPACE_KEY), false);

    // 3. Zero double-counting: conv-upgrade & conv-disk-ann-bound live ONLY in realKey; pure/empty/deleted live in UNBOUND_WORKSPACE_KEY
    const realIds = (merged.nativeConversationsByWorkspace.get(realKey) || []).map((c) => c.id);
    const unboundIds = (merged.nativeConversationsByWorkspace.get(UNBOUND_WORKSPACE_KEY) || []).map((c) => c.id);
    assert.ok(realIds.includes('conv-upgrade'));
    assert.ok(realIds.includes('conv-disk-real'));
    assert.ok(realIds.includes('conv-disk-ann-bound'));
    assert.equal(unboundIds.includes('conv-upgrade'), false);
    assert.equal(unboundIds.includes('conv-disk-ann-bound'), false);
    assert.ok(unboundIds.includes('conv-pure-unbound'));
    assert.ok(unboundIds.includes('conv-disk-empty'));
    assert.ok(unboundIds.includes('conv-disk-deleted'));

    // 4. Unified conversationLookupById covers live, upgraded, AND disk-only unbound rows including projectId
    assert.deepEqual(merged.conversationLookupById.get('conv-pure-unbound'), {
      workspaceKey: UNBOUND_WORKSPACE_KEY,
      workspacePath: '',
      projectId: 'pg-1'
    });
    assert.deepEqual(merged.conversationLookupById.get('conv-disk-empty'), {
      workspaceKey: UNBOUND_WORKSPACE_KEY,
      workspacePath: '',
      projectId: ''
    });
    assert.deepEqual(merged.conversationLookupById.get('conv-disk-deleted'), {
      workspaceKey: UNBOUND_WORKSPACE_KEY,
      workspacePath: '',
      projectId: ''
    });
    assert.equal(merged.conversationLookupById.get('conv-upgrade')?.workspaceKey, realKey);
    assert.equal(merged.conversationLookupById.get('conv-upgrade')?.projectId, 'p-real');

    // 5. startSidecar rejects refresh_git targeting UNBOUND_WORKSPACE_KEY before probing Git
    const sidecar = await startSidecar({ dataDir, appDataDir, enableCdp: false });
    try {
      const badGit = await sidecar.handleAction({ type: 'refresh_git', workspacePath: UNBOUND_WORKSPACE_KEY });
      assert.equal(badGit.ok, false);
      assert.equal(badGit.code, 'INVALID_WORKSPACE');
    } finally {
      await sidecar.stop();
    }
  } finally {
    fs.rmSync(appDataDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(realDir, { recursive: true, force: true });
  }
});

test('buildRendererPayload, createBindingActionRouter, and buildNavigateConversationExpression enforce SPA-only navigation and unbound task routing', async () => {
  // 1. buildRendererPayload passes unboundProject & conversationWorkspaceById through
  const fakeUnbound = {
    workspaceKey: UNBOUND_WORKSPACE_KEY,
    workspacePath: '',
    displayName: '无目录会话',
    isUnbound: true,
    totalVisibleTasks: 1,
    completedTaskCount: 0,
    remainingTaskCount: 1,
    unknownTaskCount: 0,
    headlineStatus: 'interrupted',
    compactProgress: { visible: true, tone: 'warning', text: '0/1', dotTone: 'warning' },
    git: null,
    compactGit: { visible: false, tone: 'muted', iconKind: 'none', text: '' },
    tasks: [{ conversationId: 'conv-u1', title: 'Unbound 1', effectiveStatus: 'interrupted', workspaceKey: UNBOUND_WORKSPACE_KEY }],
    allTasks: [{ conversationId: 'conv-u1', title: 'Unbound 1', effectiveStatus: 'interrupted', workspaceKey: UNBOUND_WORKSPACE_KEY }]
  };
  const payload = buildRendererPayload(new Map(), 4, {
    settings: { showUnboundBox: true, autoCollapseCompletedProjects: true },
    projects: [],
    unboundProject: fakeUnbound,
    tasksByConversationId: { 'conv-u1': fakeUnbound.tasks[0] },
    conversationWorkspaceById: { 'conv-u1': UNBOUND_WORKSPACE_KEY, 'conv-arch-folder': 'd:/p/demo' }
  });
  assert.equal(payload.unboundProject.displayName, '无目录会话');
  assert.equal(payload.unboundProject.tasks.length, 1);
  assert.equal(payload.conversationWorkspaceById['conv-arch-folder'], 'd:/p/demo');
  assert.equal(payload.conversationWorkspaceById['conv-u1'], UNBOUND_WORKSPACE_KEY);

  // 2. createBindingActionRouter validates navigate_conversation & unbound task actions strictly
  const navigated = [];
  const validActions = [];
  const router = createBindingActionRouter({
    expectedTargetId: 'hub-1',
    expectedContextId: 77,
    expectedNonce: 'nonce-spa-123',
    getMappingRevision: () => 4,
    resolveHid: (hid) => (hid === 'hid-bad' ? { workspaceKey: UNBOUND_WORKSPACE_KEY, workspacePath: '' } : null),
    resolveConversation: (cid) => {
      if (cid === 'conv-u1') return { workspaceKey: UNBOUND_WORKSPACE_KEY, workspacePath: '', projectId: 'pg-42' };
      if (cid === 'conv-u-disk') return { workspaceKey: UNBOUND_WORKSPACE_KEY, workspacePath: '', projectId: '' };
      if (cid === 'conv-real') return { workspaceKey: 'd:/p/demo', workspacePath: 'D:\\p\\demo', projectId: 'proj-9' };
      return null;
    },
    onNavigate: (nav) => navigated.push(nav),
    onValidAction: (act) => validActions.push(act)
  });

  // Valid unbound navigate_conversation -> calls onNavigate only
  assert.equal(router.handleBindingCall({
    targetId: 'hub-1',
    executionContextId: 77,
    payload: JSON.stringify({
      type: 'navigate_conversation',
      conversationId: 'conv-u1',
      expectedWorkspaceKey: UNBOUND_WORKSPACE_KEY,
      nonce: 'nonce-spa-123'
    })
  }), true);
  assert.equal(navigated.length, 1);
  assert.deepEqual(navigated[0], {
    type: 'navigate_conversation',
    targetId: 'hub-1',
    conversationId: 'conv-u1',
    projectId: 'pg-42',
    workspaceKey: UNBOUND_WORKSPACE_KEY
  });
  assert.equal(validActions.length, 0);

  // Valid disk-only unbound navigate_conversation without projectId
  assert.equal(router.handleBindingCall({
    targetId: 'hub-1',
    executionContextId: 77,
    payload: JSON.stringify({
      type: 'navigate_conversation',
      conversationId: 'conv-u-disk',
      expectedWorkspaceKey: UNBOUND_WORKSPACE_KEY,
      nonce: 'nonce-spa-123'
    })
  }), true);
  assert.equal(navigated[1].projectId, '');

  // Reject forged nonce, wrong target/context, invalid conversationId, mismatched workspace, unknown ID
  for (const badCall of [
    { targetId: 'hub-other', executionContextId: 77, payload: JSON.stringify({ type: 'navigate_conversation', conversationId: 'conv-u1', expectedWorkspaceKey: UNBOUND_WORKSPACE_KEY, nonce: 'nonce-spa-123' }) },
    { targetId: 'hub-1', executionContextId: 99, payload: JSON.stringify({ type: 'navigate_conversation', conversationId: 'conv-u1', expectedWorkspaceKey: UNBOUND_WORKSPACE_KEY, nonce: 'nonce-spa-123' }) },
    { targetId: 'hub-1', executionContextId: 77, payload: JSON.stringify({ type: 'navigate_conversation', conversationId: 'conv-u1', expectedWorkspaceKey: UNBOUND_WORKSPACE_KEY, nonce: 'wrong-nonce-1' }) },
    { targetId: 'hub-1', executionContextId: 77, payload: JSON.stringify({ type: 'navigate_conversation', conversationId: '../evil', expectedWorkspaceKey: UNBOUND_WORKSPACE_KEY, nonce: 'nonce-spa-123' }) },
    { targetId: 'hub-1', executionContextId: 77, payload: JSON.stringify({ type: 'navigate_conversation', conversationId: 'conv-u1', expectedWorkspaceKey: 'd:/p/demo', nonce: 'nonce-spa-123' }) },
    { targetId: 'hub-1', executionContextId: 77, payload: JSON.stringify({ type: 'navigate_conversation', conversationId: 'conv-unknown', expectedWorkspaceKey: UNBOUND_WORKSPACE_KEY, nonce: 'nonce-spa-123' }) }
  ]) {
    assert.equal(router.handleBindingCall(badCall), false);
  }
  assert.equal(navigated.length, 2);

  // Unbound task override & archive actions succeed with workspaceKey='__unbound__', workspacePath=''
  assert.equal(router.handleBindingCall({
    targetId: 'hub-1',
    executionContextId: 77,
    payload: JSON.stringify({
      type: 'set_task_override',
      conversationId: 'conv-u1',
      expectedWorkspaceKey: UNBOUND_WORKSPACE_KEY,
      status: 'completed',
      currentTotalSteps: 2,
      nonce: 'nonce-spa-123'
    })
  }), true);
  assert.equal(router.handleBindingCall({
    targetId: 'hub-1',
    executionContextId: 77,
    payload: JSON.stringify({
      type: 'set_task_archived',
      conversationId: 'conv-u1',
      expectedWorkspaceKey: UNBOUND_WORKSPACE_KEY,
      archived: true,
      nonce: 'nonce-spa-123'
    })
  }), true);
  assert.equal(validActions.length, 2);
  assert.equal(validActions[0].workspaceKey, UNBOUND_WORKSPACE_KEY);
  assert.equal(validActions[0].workspacePath, '');
  assert.equal(validActions[1].workspaceKey, UNBOUND_WORKSPACE_KEY);

  // Header/workspace actions on empty workspacePath or UNBOUND_WORKSPACE_KEY stay rejected
  assert.equal(router.handleBindingCall({
    targetId: 'hub-1',
    executionContextId: 77,
    payload: JSON.stringify({
      type: 'set_project_override',
      hid: 'hid-bad',
      mappingRevision: 4,
      expectedWorkspaceKey: UNBOUND_WORKSPACE_KEY,
      status: 'completed',
      nonce: 'nonce-spa-123'
    })
  }), false);
  assert.equal(router.handleBindingCall({
    targetId: 'hub-1',
    executionContextId: 77,
    payload: JSON.stringify({
      type: 'refresh_git',
      conversationId: 'conv-u1',
      expectedWorkspaceKey: UNBOUND_WORKSPACE_KEY,
      nonce: 'nonce-spa-123'
    })
  }), false);

  // 3. buildNavigateConversationExpression invokes TanStack Router only, checks confirmed pathname, and never reloads
  async function runNavExpr(cid, pid, routerObj) {
    let assignCalls = 0;
    let pushStateCalls = 0;
    let anchorClicks = 0;
    const fakeAnchor = {
      getAttribute: () => `/c/${cid}`,
      click: () => { anchorClicks++; }
    };
    const rootEl = routerObj
      ? {
          __reactFiber$nav: {
            tag: 10,
            memoizedProps: { value: routerObj },
            return: null
          }
        }
      : { __reactFiber$nav: { tag: 10, memoizedProps: { value: {} }, return: null } };
    const loc = {
      pathname: '/c/other',
      assign: () => { assignCalls++; }
    };
    const sandbox = {
      document: {
        body: { firstElementChild: rootEl },
        querySelector: (sel) => (sel.includes('a[href') ? fakeAnchor : rootEl),
        querySelectorAll: () => [fakeAnchor]
      },
      location: loc,
      history: { pushState: () => { pushStateCalls++; } },
      encodeURIComponent,
      Object,
      String,
      Boolean,
      Promise
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    const expr = buildNavigateConversationExpression(cid, pid);
    const res = await vm.runInNewContext(expr, sandbox);
    return { res, assignCalls, pushStateCalls, anchorClicks, loc };
  }

  // 3a. Confirmed transition with projectId
  let capturedOpts = null;
  let assign1 = 0;
  let push1 = 0;
  const loc1 = { pathname: '/c/old', assign: () => { assign1++; } };
  const sb1 = {
    document: {
      body: { firstElementChild: { __reactFiber$nav: { tag: 10, memoizedProps: { value: {
        buildRouteTree: () => {},
        navigate: async (opts) => { capturedOpts = opts; loc1.pathname = `/c/${opts.params.cascadeId}`; }
      } }, return: null } } },
      querySelector: () => null
    },
    location: loc1,
    history: { pushState: () => { push1++; } },
    encodeURIComponent,
    Object,
    String,
    Boolean,
    Promise
  };
  sb1.window = sb1;
  sb1.globalThis = sb1;
  const resConfirmed = JSON.parse(JSON.stringify(await vm.runInNewContext(buildNavigateConversationExpression('conv-u1', 'pg-42'), sb1)));
  assert.deepEqual(resConfirmed, { ok: true, confirmed: true, method: 'tanstack_router' });
  assert.deepEqual(JSON.parse(JSON.stringify(capturedOpts)), { to: '/c/$cascadeId', params: { cascadeId: 'conv-u1' }, search: { project: 'pg-42' } });
  assert.equal(assign1, 0);
  assert.equal(push1, 0);

  // 3b. Disk-only row without projectId omits search; fulfilled promise without pathname change -> confirmed: false
  let capturedNoPid = null;
  const unconfirmed = await runNavExpr('conv-u-disk', '', {
    buildRouteTree: () => {},
    navigate: async (opts) => { capturedNoPid = opts; }
  });
  assert.deepEqual(JSON.parse(JSON.stringify(capturedNoPid)), { to: '/c/$cascadeId', params: { cascadeId: 'conv-u-disk' } });
  assert.deepEqual(JSON.parse(JSON.stringify(unconfirmed.res)), { ok: true, confirmed: false, method: 'tanstack_router' });
  assert.equal(unconfirmed.assignCalls, 0);
  assert.equal(unconfirmed.pushStateCalls, 0);
  assert.equal(unconfirmed.anchorClicks, 0);

  // 3c. Missing TanStack Router -> recoverable failure, zero reload / anchor click / pushState
  const missing = await runNavExpr('conv-u1', '', null);
  assert.deepEqual(JSON.parse(JSON.stringify(missing.res)), { ok: false, confirmed: false, method: 'none', reason: 'spa_router_unavailable' });
  assert.equal(missing.assignCalls, 0);
  assert.equal(missing.pushStateCalls, 0);
  assert.equal(missing.anchorClicks, 0);

  // 3d. Throwing navigate() -> recoverable navigate_error, zero reload
  const errored = await runNavExpr('conv-u1', '', {
    buildRouteTree: () => {},
    navigate: async () => { throw new Error('router rejected'); }
  });
  assert.equal(errored.res.ok, false);
  assert.equal(errored.res.confirmed, false);
  assert.equal(errored.res.method, 'none');
  assert.equal(errored.res.reason, 'navigate_error');
  assert.equal(errored.assignCalls, 0);
  assert.equal(errored.pushStateCalls, 0);
  assert.equal(errored.anchorClicks, 0);

  // 4. Persistent Page-World observer stays 100% read-only (zero nonces / command listeners / navigation hooks)
  assert.equal(PAGE_WORLD_OBSERVER_EXPRESSION.includes(ACTION_BINDING_NAME), false);
  assert.equal(PAGE_WORLD_OBSERVER_EXPRESSION.includes('CustomEvent'), false);
  assert.equal(PAGE_WORLD_OBSERVER_EXPRESSION.includes('navigate_conversation'), false);
});

test('sidebar renderer mounts collapsible scrollable unbound top box above folder list, preserves popovers in place, and coexists with agy-powertools', () => {
  const doc = new MockDocument();
  doc.location.pathname = '/c/conv-u-new';
  const nav = doc.createElement('nav');
  nav.setAttribute('role', 'navigation');
  nav.setAttribute('aria-label', 'Sidebar');
  const navItems = doc.createElement('div');
  navItems.setAttribute('data-testid', 'sidebar-navigation-items');
  const runningGroup = doc.createElement('div');
  runningGroup.setAttribute('data-agy-powertools-root', 'sidebar-running-group');
  const convList = doc.createElement('div');
  convList.setAttribute('data-testid', 'conversation-list-sidebar');
  nav.appendChild(navItems);
  nav.appendChild(runningGroup);
  nav.appendChild(convList);
  doc.body.appendChild(nav);

  const sent = [];
  const renderer = createSidebarRenderer(doc, {
    sendAction: (a) => sent.push(a),
    globalObj: {},
    heartbeatTtlMs: 0
  });

  const tNew = {
    conversationId: 'conv-u-new',
    taskKey: 'conv-u-new',
    title: 'Active Interrupted Chat',
    workspaceKey: UNBOUND_WORKSPACE_KEY,
    workspacePath: '',
    effectiveStatus: 'interrupted',
    completedSteps: 2,
    totalSteps: 5,
    remainingSteps: 3,
    skippedSteps: 0,
    updatedAtMs: 9000,
    badge: { visible: true, tone: 'warning', icon: '⏸', text: '⏸ 2/5 剩3' },
    compactStep: { visible: true, tone: 'warning', text: '2/5' }
  };
  const tOld = {
    conversationId: 'conv-u-old',
    taskKey: 'conv-u-old',
    title: 'Older Completed Chat',
    workspaceKey: UNBOUND_WORKSPACE_KEY,
    workspacePath: '',
    effectiveStatus: 'completed',
    completedSteps: 3,
    totalSteps: 3,
    remainingSteps: 0,
    skippedSteps: 0,
    updatedAtMs: 5000,
    badge: { visible: true, tone: 'success', icon: '✓', text: '✓' },
    compactStep: { visible: false, tone: 'muted', text: '' }
  };

  const makeSnap = (tasks, opts = {}) => ({
    mappingRevision: 1,
    settings: {
      showConversationBadges: true,
      tintSidebarRows: true,
      replaceNativeIcons: true,
      showUnboundBox: opts.showUnboundBox ?? true,
      autoCollapseCompletedProjects: true
    },
    headersByHid: {},
    unboundProject: {
      workspaceKey: UNBOUND_WORKSPACE_KEY,
      workspacePath: '',
      displayName: '无目录会话',
      isUnbound: true,
      totalVisibleTasks: tasks.length,
      completedTaskCount: tasks.filter((t) => t.effectiveStatus === 'completed').length,
      remainingTaskCount: tasks.filter((t) => t.effectiveStatus !== 'completed').length,
      unknownTaskCount: 0,
      headlineStatus: tasks.some((t) => t.effectiveStatus === 'interrupted') ? 'interrupted' : (tasks.length ? 'completed' : 'idle'),
      compactProgress: { visible: tasks.length > 0, tone: 'warning', text: '1/2', dotTone: 'warning' },
      git: null,
      compactGit: { visible: false, tone: 'muted', iconKind: 'none', text: '' },
      tasks,
      allTasks: tasks
    },
    tasksByConversationId: Object.fromEntries(tasks.map((t) => [t.conversationId, t])),
    conversationWorkspaceById: Object.fromEntries(tasks.map((t) => [t.conversationId, UNBOUND_WORKSPACE_KEY]))
  });

  renderer.applySnapshot(makeSnap([tNew, tOld]));

  // Mounted directly before [data-testid="conversation-list-sidebar"] while preserving agy-powertools running group
  const box = nav.querySelector('[data-ptmod-sp-role="unbound-box"]');
  assert.ok(box, 'Unbound box must mount');
  assert.equal(nav.children.indexOf(runningGroup), 1);
  assert.equal(nav.children.indexOf(box), 2);
  assert.equal(nav.children.indexOf(convList), 3);

  // Header & bounded scrollable body
  const headBtn = box.querySelector('[data-ptmod-sp-role="unbound-toggle"]');
  assert.ok(headBtn);
  assert.equal(headBtn.getAttribute('aria-expanded'), 'true');
  assert.ok(headBtn.textContent.includes('无目录会话'));
  assert.ok(headBtn.textContent.includes('1/2'));
  const listEl = box.querySelector('.ptmod-sp-unbound-list');
  assert.ok(listEl);

  const rows = box.querySelectorAll('[data-ptmod-sp-unbound-row="true"]');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].getAttribute('data-ptmod-sp-conv-id'), 'conv-u-new');
  assert.equal(rows[0].getAttribute('data-ptmod-sp-active'), 'true');
  assert.equal(rows[0].getAttribute('aria-current'), 'page');
  assert.equal(rows[0].getAttribute('data-ptmod-sp-task-status'), 'interrupted');
  assert.equal(rows[1].getAttribute('data-ptmod-sp-conv-id'), 'conv-u-old');
  assert.equal(rows[1].getAttribute('data-ptmod-sp-active'), null);

  // Untrusted row click ignored; trusted row click dispatches navigate_conversation
  rows[1].dispatch('click', { isTrusted: false });
  assert.equal(sent.length, 0);
  rows[1].dispatch('click', { isTrusted: true });
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], {
    type: 'navigate_conversation',
    conversationId: 'conv-u-old',
    expectedWorkspaceKey: UNBOUND_WORKSPACE_KEY
  });

  // Trailing step trigger opens popover that survives unrelated snapshots via in-place reconciliation + data-ptmod-sp-conv-id
  const stepTrigger = rows[0].querySelector('.ptmod-sp-step');
  assert.ok(stepTrigger);
  stepTrigger.dispatch('click', { isTrusted: true });
  const popBefore = doc.body.querySelector('.ptmod-sp-float[data-ptmod-sp-popover="true"]');
  assert.ok(popBefore, 'Task popover must open from unbound row');
  const originalRow0Ref = rows[0];

  // Re-apply snapshot with unrelated change (tOld updated) -> row0 reused in place and popover stays mounted!
  renderer.applySnapshot(makeSnap([tNew, { ...tOld, title: 'Updated Older Chat' }]));
  assert.equal(box.querySelectorAll('[data-ptmod-sp-unbound-row="true"]')[0], originalRow0Ref);
  assert.ok(doc.body.querySelector('.ptmod-sp-float[data-ptmod-sp-popover="true"]'), 'Popover must remain open across unrelated snapshot');

  // Archiving conv-u-new removes it from tasksByConversationId & unboundProject.tasks -> closes popover immediately
  renderer.applySnapshot(makeSnap([tOld]));
  assert.equal(doc.body.querySelector('.ptmod-sp-float[data-ptmod-sp-popover="true"]'), null);

  // Collapse toggle collapses/expands the box per session
  headBtn.dispatch('click', { isTrusted: true });
  assert.equal(headBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(box.getAttribute('data-ptmod-sp-collapsed'), 'true');
  headBtn.dispatch('click', { isTrusted: true });
  assert.equal(headBtn.getAttribute('aria-expanded'), 'true');

  // Turning showUnboundBox off while an unbound task popover is open MUST close the popover (F-001)
  const oldRowDot = box.querySelectorAll('[data-ptmod-sp-unbound-row="true"]')[0].querySelector('.ptmod-sp-row-action-dot');
  assert.ok(oldRowDot);
  oldRowDot.dispatch('click', { isTrusted: true });
  assert.ok(doc.body.querySelector('.ptmod-sp-float[data-ptmod-sp-popover="true"]'), 'Popover must be open before toggling showUnboundBox off');
  renderer.applySnapshot(makeSnap([tOld], { showUnboundBox: false }));
  assert.equal(nav.querySelector('[data-ptmod-sp-role="unbound-box"]'), null);
  assert.equal(doc.body.querySelector('.ptmod-sp-float[data-ptmod-sp-popover="true"]'), null, 'Disabling unbound box must close popover anchored inside it');
  renderer.applySnapshot(makeSnap([tOld], { showUnboundBox: true }));
  assert.ok(nav.querySelector('[data-ptmod-sp-role="unbound-box"]'));
  renderer.applySnapshot(makeSnap([]));
  assert.equal(nav.querySelector('[data-ptmod-sp-role="unbound-box"]'), null);

  // Restore & dispose cleans everything
  renderer.applySnapshot(makeSnap([tOld], { showUnboundBox: true }));
  assert.ok(nav.querySelector('[data-ptmod-sp-role="unbound-box"]'));
  renderer.dispose();
  assert.equal(nav.querySelector('[data-ptmod-sp-role="unbound-box"]'), null);
  assert.equal(doc.getElementById('ptmod-sp-style'), null);
});

test('guarded auto-collapse collapses completed projects, honors confirmed manual expand, ignores nested buttons, handles F-005 same-node recycling, and protects active archived chats', async () => {
  const doc = new MockDocument();
  const observers = [];
  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; this.active = false; }
    observe() { this.active = true; observers.push(this); }
    disconnect() { this.active = false; }
  }
  doc._notifyMutation = (rec) => {
    for (const o of observers) {
      if (o.active) o.cb([rec]);
    }
  };

  const nav = doc.createElement('nav');
  nav.setAttribute('role', 'navigation');
  nav.setAttribute('aria-label', 'Sidebar');
  const convList = doc.createElement('div');
  convList.setAttribute('data-testid', 'conversation-list-sidebar');
  nav.appendChild(convList);
  doc.body.appendChild(nav);

  function addHeader(hid, expanded = true, { stuck = false } = {}) {
    const container = doc.createElement('div');
    container.setAttribute('data-testid', 'project-header-container');
    const header = doc.createElement('div');
    header.setAttribute('data-testid', 'project-header');
    header.setAttribute('data-ptmod-sp-hid', hid);
    header.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    const menuBtn = doc.createElement('button');
    menuBtn.setAttribute('type', 'button');
    menuBtn.textContent = '⋮';
    header.appendChild(menuBtn);
    let clicks = 0;
    header.addEventListener('click', (ev) => {
      if (ev.target === menuBtn) return;
      clicks++;
      if (!stuck) {
        const cur = header.getAttribute('aria-expanded') === 'true';
        header.setAttribute('aria-expanded', cur ? 'false' : 'true');
      }
    });
    container.appendChild(header);
    convList.appendChild(container);
    return { container, header, menuBtn, getClicks: () => clicks };
  }

  const hDone = addHeader('h-done', true);
  const hOverrideDone = addHeader('h-ov-done', true);
  const hWip = addHeader('h-wip', true);
  const hActiveArch = addHeader('h-active-arch', true);
  const hStuck = addHeader('h-stuck', true, { stuck: true });

  // Active route is a PLUGIN-ARCHIVED conversation inside d:/p/active-arch (absent from tasksByConversationId!)
  doc.location.pathname = '/c/conv-arch-viewed';

  let mockNowMs = 10_000;
  const renderer = createSidebarRenderer(doc, {
    sendAction: () => {},
    globalObj: { MutationObserver: FakeMutationObserver, setTimeout, clearTimeout },
    now: () => mockNowMs,
    heartbeatTtlMs: 0
  });

  const mkProj = (wsKey, status, extra = {}) => ({
    workspaceKey: wsKey,
    workspacePath: wsKey,
    displayName: wsKey,
    ignored: false,
    headlineStatus: status,
    totalVisibleTasks: 1,
    completedTaskCount: status === 'completed' ? 1 : 0,
    remainingTaskCount: status === 'completed' ? 0 : 1,
    unknownTaskCount: 0,
    compactProgress: { visible: true, tone: status === 'completed' ? 'success' : 'primary', text: status === 'completed' ? '✓' : '0/1', dotTone: status === 'completed' ? 'success' : 'primary' },
    compactGit: { visible: false, tone: 'muted', iconKind: 'muted', text: '' },
    ...extra
  });

  const baseHeaders = () => ({
    'h-done': mkProj('d:/p/done', 'completed'),
    'h-ov-done': mkProj('d:/p/ov-done', 'completed', { hasManualOverride: true }),
    'h-wip': mkProj('d:/p/wip', 'in_progress'),
    'h-active-arch': mkProj('d:/p/active-arch', 'completed'),
    'h-stuck': mkProj('d:/p/stuck', 'completed')
  });

  const waitTick = () => new Promise((r) => setTimeout(r, 20));

  // 1. Auto-collapse disabled -> nothing collapses
  renderer.applySnapshot({
    mappingRevision: 1,
    settings: { autoCollapseCompletedProjects: false },
    headersByHid: baseHeaders(),
    tasksByConversationId: {},
    conversationWorkspaceById: { 'conv-arch-viewed': 'd:/p/active-arch' }
  });
  await waitTick();
  assert.equal(hDone.header.getAttribute('aria-expanded'), 'true');
  assert.equal(hOverrideDone.header.getAttribute('aria-expanded'), 'true');

  // 2. Auto-collapse enabled -> completed & override-completed collapse; in_progress and active-archived stay open!
  renderer.applySnapshot({
    mappingRevision: 2,
    settings: { autoCollapseCompletedProjects: true },
    headersByHid: baseHeaders(),
    tasksByConversationId: {},
    conversationWorkspaceById: { 'conv-arch-viewed': 'd:/p/active-arch' }
  });
  await waitTick();
  assert.equal(hDone.header.getAttribute('aria-expanded'), 'false');
  assert.equal(hOverrideDone.header.getAttribute('aria-expanded'), 'false');
  assert.equal(hWip.header.getAttribute('aria-expanded'), 'true');
  assert.equal(hActiveArch.header.getAttribute('aria-expanded'), 'true', 'Active plugin-archived chat MUST protect folder from auto-collapse');
  assert.equal(hStuck.getClicks(), 1);

  // 3. Manual user click expands hDone -> deferred settlement commits userExpandedCompleted so snapshots do NOT snap it shut
  hDone.header.click({ isTrusted: true });
  assert.equal(hDone.header.getAttribute('aria-expanded'), 'true');
  await waitTick();
  renderer.applySnapshot({
    mappingRevision: 3,
    settings: { autoCollapseCompletedProjects: true },
    headersByHid: baseHeaders(),
    tasksByConversationId: {},
    conversationWorkspaceById: { 'conv-arch-viewed': 'd:/p/active-arch' }
  });
  await waitTick();
  assert.equal(hDone.header.getAttribute('aria-expanded'), 'true', 'Manual expansion must be respected');

  // 4. Clicking nested menu button inside hDone MUST NOT record a toggle gesture or disturb exemption
  hDone.menuBtn.click({ isTrusted: true });
  await waitTick();
  renderer.applySnapshot({
    mappingRevision: 4,
    settings: { autoCollapseCompletedProjects: true },
    headersByHid: baseHeaders(),
    tasksByConversationId: {},
    conversationWorkspaceById: { 'conv-arch-viewed': 'd:/p/active-arch' }
  });
  await waitTick();
  assert.equal(hDone.header.getAttribute('aria-expanded'), 'true', 'Nested button click must not clear manual expansion');

  // 5. Keyboard Enter + browser-generated click within 150ms treated as ONE gesture clearing manual expansion
  doc._dispatchCapture('keydown', { type: 'keydown', key: 'Enter', target: hDone.header, isTrusted: true });
  hDone.header.click({ isTrusted: true });
  assert.equal(hDone.header.getAttribute('aria-expanded'), 'false');
  await waitTick();
  // If host later re-expands hDone without user gesture, exemption was cleared so it auto-collapses again
  hDone.header.setAttribute('aria-expanded', 'true');
  await waitTick();
  assert.equal(hDone.header.getAttribute('aria-expanded'), 'false');

  // 6. Status leaves completed -> clears exemption so returning to completed auto-collapses again
  hDone.header.click({ isTrusted: true }); // user re-expands while completed
  await waitTick();
  assert.equal(hDone.header.getAttribute('aria-expanded'), 'true');
  const hMapRunning = { ...baseHeaders(), 'h-done': mkProj('d:/p/done', 'running') };
  renderer.applySnapshot({ mappingRevision: 5, settings: { autoCollapseCompletedProjects: true }, headersByHid: hMapRunning, tasksByConversationId: {}, conversationWorkspaceById: { 'conv-arch-viewed': 'd:/p/active-arch' } });
  await waitTick();
  renderer.applySnapshot({ mappingRevision: 6, settings: { autoCollapseCompletedProjects: true }, headersByHid: baseHeaders(), tasksByConversationId: {}, conversationWorkspaceById: { 'conv-arch-viewed': 'd:/p/active-arch' } });
  await waitTick();
  assert.equal(hDone.header.getAttribute('aria-expanded'), 'false', 'Returning to completed must clear stale manual exemption');

  // 7. Overlay guard: visible [role="menu"] pauses auto-collapse, while a [role="menu"] beneath a hidden ancestor does NOT block (F-003)
  const hiddenAncestor = doc.createElement('div');
  hiddenAncestor.style.display = 'none';
  const hiddenMenu = doc.createElement('div');
  hiddenMenu.setAttribute('role', 'menu');
  hiddenAncestor.appendChild(hiddenMenu);
  doc.body.appendChild(hiddenAncestor);
  const hHiddenMenuTest = addHeader('h-hidden-menu', true);
  renderer.applySnapshot({
    mappingRevision: 6,
    settings: { autoCollapseCompletedProjects: true },
    headersByHid: { ...baseHeaders(), 'h-hidden-menu': mkProj('d:/p/hidden-menu', 'completed') },
    tasksByConversationId: {},
    conversationWorkspaceById: { 'conv-arch-viewed': 'd:/p/active-arch' }
  });
  await waitTick();
  assert.equal(hHiddenMenuTest.header.getAttribute('aria-expanded'), 'false', 'Menu beneath hidden ancestor must not suppress auto-collapse');
  hiddenAncestor.remove();

  const menuOverlay = doc.createElement('div');
  menuOverlay.setAttribute('role', 'menu');
  doc.body.appendChild(menuOverlay);
  const hOverlayTest = addHeader('h-overlay', true);
  renderer.applySnapshot({
    mappingRevision: 7,
    settings: { autoCollapseCompletedProjects: true },
    headersByHid: { ...baseHeaders(), 'h-overlay': mkProj('d:/p/overlay', 'completed') },
    tasksByConversationId: {},
    conversationWorkspaceById: { 'conv-arch-viewed': 'd:/p/active-arch' }
  });
  await waitTick();
  assert.equal(hOverlayTest.header.getAttribute('aria-expanded'), 'true', 'Open menu overlay must pause auto-collapse');
  menuOverlay.remove();
  renderer.applySnapshot({
    mappingRevision: 8,
    settings: { autoCollapseCompletedProjects: true },
    headersByHid: { ...baseHeaders(), 'h-overlay': mkProj('d:/p/overlay', 'completed') },
    tasksByConversationId: {},
    conversationWorkspaceById: { 'conv-arch-viewed': 'd:/p/active-arch' }
  });
  await waitTick();
  assert.equal(hOverlayTest.header.getAttribute('aria-expanded'), 'false');

  // 8. F-005 same-node virtualizer recycling race: pending gesture on A where aria-expanded changes BEFORE data-ptmod-sp-hid refreshes to B
  const hRecycle = addHeader('h-A', false);
  const headersAB = {
    ...baseHeaders(),
    'h-A': mkProj('d:/p/proj-A', 'completed'),
    'h-B': mkProj('d:/p/proj-B', 'completed')
  };
  renderer.applySnapshot({
    mappingRevision: 9,
    settings: { autoCollapseCompletedProjects: true },
    headersByHid: headersAB,
    tasksByConversationId: {},
    conversationWorkspaceById: { 'conv-arch-viewed': 'd:/p/active-arch' }
  });
  await waitTick();
  // Record pending manual gesture on A (capture click on h-A while collapsed, without toggling A yet)
  doc._dispatchCapture('click', { type: 'click', target: hRecycle.header, isTrusted: true });
  // Virtualizer recycles same DOM node to B: aria-expanded flips to 'true' FIRST (firing Isolated-World MutationObserver while hid is STILL 'h-A'!)
  hRecycle.header.setAttribute('aria-expanded', 'true');
  // Page World then updates data-ptmod-sp-hid to 'h-B' BEFORE deferred settlement runs
  hRecycle.header.setAttribute('data-ptmod-sp-hid', 'h-B');
  await waitTick();
  // B on recycled node MUST NOT inherit A's gesture as manual expand -> B auto-collapses!
  assert.equal(hRecycle.header.getAttribute('aria-expanded'), 'false', 'Recycled node now showing B must auto-collapse cleanly');
  // And A MUST NOT have been wrongly added to userExpandedCompleted! Mount A expanded on a fresh node -> A auto-collapses!
  const hAFresh = addHeader('h-A', true);
  renderer.applySnapshot({
    mappingRevision: 10,
    settings: { autoCollapseCompletedProjects: true },
    headersByHid: headersAB,
    tasksByConversationId: {},
    conversationWorkspaceById: { 'conv-arch-viewed': 'd:/p/active-arch' }
  });
  await waitTick();
  assert.equal(hAFresh.header.getAttribute('aria-expanded'), 'false', 'F-005: A exemption must remain unchanged when state flipped before HID refresh');

  // 9. Retry cap (F-004): advance controlled clock past two 2000ms cooldown windows and prove Attempt 2 runs while Attempt 3 is blocked by the 2-attempt ceiling
  assert.equal(hStuck.getClicks(), 1, 'First stuck attempt must have fired');
  mockNowMs += 2500;
  renderer.applySnapshot({
    mappingRevision: 11,
    settings: { autoCollapseCompletedProjects: true },
    headersByHid: headersAB,
    tasksByConversationId: {},
    conversationWorkspaceById: { 'conv-arch-viewed': 'd:/p/active-arch' }
  });
  await waitTick();
  assert.equal(hStuck.getClicks(), 2, 'Second stuck attempt must fire after cooldown expires');
  mockNowMs += 5000;
  renderer.applySnapshot({
    mappingRevision: 12,
    settings: { autoCollapseCompletedProjects: true },
    headersByHid: headersAB,
    tasksByConversationId: {},
    conversationWorkspaceById: { 'conv-arch-viewed': 'd:/p/active-arch' }
  });
  await waitTick();
  assert.equal(hStuck.getClicks(), 2, 'Retry ceiling must stop a third click even after cooldown expires');

  renderer.dispose();
  assert.equal((doc.captureListeners.get('click') || []).length, 0);
  assert.equal((doc.captureListeners.get('keydown') || []).length, 0);
});

test('Aux Pane rejects UNBOUND_WORKSPACE_KEY on refresh-git and keeps unbound card mounted for archive recovery when last task is archived', async () => {
  const token = 'aux-unbound-secret';
  let refreshGitCalls = 0;
  let actionCalls = 0;

  const srv = await startAuxPaneServer({
    port: 0,
    token,
    getSnapshot: () => ({ projects: [], unboundProject: null, cdpStatus: { connected: false } }),
    onAction: async () => { actionCalls++; return { ok: true }; },
    onRefreshGit: async () => { refreshGitCalls++; return { ok: true }; },
    onRescanInventory: async () => ({ ok: true })
  });

  try {
    // 1. /api/refresh-git rejects UNBOUND_WORKSPACE_KEY before calling onRefreshGit
    const badRefresh = await fetch(`${srv.url}/api/refresh-git`, {
      method: 'POST',
      headers: { 'x-sidecar-token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspacePath: UNBOUND_WORKSPACE_KEY })
    });
    assert.equal(badRefresh.status, 400);
    assert.equal((await badRefresh.json()).code, 'INVALID_WORKSPACE');
    assert.equal(refreshGitCalls, 0);

    // 2. /api/action with refresh_git rejects UNBOUND_WORKSPACE_KEY before calling onAction
    const badAct = await fetch(`${srv.url}/api/action`, {
      method: 'POST',
      headers: { 'x-sidecar-token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'refresh_git', workspacePath: UNBOUND_WORKSPACE_KEY })
    });
    assert.equal(badAct.status, 400);
    assert.equal((await badAct.json()).code, 'INVALID_WORKSPACE');
    assert.equal(actionCalls, 0);

    // 3. Rendered Aux client renders 无目录会话 card above folder projects and preserves archive recovery even when all unbound tasks are archived
    const clientJs = await (await fetch(`${srv.url}/aux-client.js`)).text();
    const auxDoc = new MockDocument();
    const appDiv = auxDoc.createElement('div');
    appDiv.setAttribute('id', 'app');
    auxDoc.body.appendChild(appDiv);

    let archivedFlag = false;
    const sent = [];
    const buildUnboundSnap = () => {
      const task = {
        conversationId: 'conv-u-last',
        taskKey: 'conv-u-last',
        title: 'Last Unbound Chat',
        workspaceKey: UNBOUND_WORKSPACE_KEY,
        workspacePath: '',
        archived: archivedFlag,
        hasManualOverride: false,
        overrideSuspended: false,
        totalSteps: 2,
        completedSteps: 1,
        remainingSteps: 1,
        badge: { visible: true, tone: 'warning', text: '⏸ 1/2 剩1' }
      };
      return {
        cdpStatus: { connected: true },
        noCdpNotice: '',
        settings: { showConversationBadges: true, tintSidebarRows: true, replaceNativeIcons: true, showUnboundBox: true, autoCollapseCompletedProjects: true },
        unboundProject: {
          workspaceKey: UNBOUND_WORKSPACE_KEY,
          workspacePath: '',
          displayName: '无目录会话',
          isUnbound: true,
          totalVisibleTasks: archivedFlag ? 0 : 1,
          completedTaskCount: 0,
          remainingTaskCount: archivedFlag ? 0 : 1,
          unknownTaskCount: 0,
          progressBadge: archivedFlag
            ? { visible: false, tone: 'muted', text: '' }
            : { visible: true, tone: 'warning', text: '⏸ 完0 差1 · 1/2' },
          git: null,
          tasks: archivedFlag ? [] : [task],
          allTasks: [task]
        },
        projects: [{
          workspaceKey: 'd:/p/demo',
          workspacePath: 'D:\\p\\demo',
          displayName: 'demo',
          ignored: false,
          totalVisibleTasks: 0,
          completedTaskCount: 0,
          remainingTaskCount: 0,
          unknownTaskCount: 0,
          progressBadge: { visible: false, tone: 'muted', text: '' },
          git: { badgeText: 'GH ✓', badgeTone: 'success' },
          tasks: []
        }]
      };
    };

    let pollCallback = null;
    const auxSandbox = {
      document: auxDoc,
      location: { search: `?token=${token}` },
      URLSearchParams,
      setInterval: (fn) => { pollCallback = fn; return 1; },
      prompt: () => '',
      fetch: async (urlPath, init = {}) => {
        if (urlPath === '/api/action') {
          const body = JSON.parse(init.body || '{}');
          sent.push(body);
          if (body.type === 'set_task_archived' && body.conversationId === 'conv-u-last') {
            archivedFlag = body.archived !== false;
          }
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
        return { ok: true, status: 200, json: async () => buildUnboundSnap() };
      }
    };

    vm.runInNewContext(clientJs, auxSandbox);
    await new Promise((r) => setTimeout(r, 25));

    const cards = appDiv.querySelectorAll('section');
    assert.equal(cards.length, 2);
    assert.ok(cards[0].textContent.includes('无目录会话'), 'Unbound card must appear BEFORE folder cards');
    assert.ok(cards[1].textContent.includes('demo'));
    // Unbound card MUST have zero Git / ignore / project-override controls
    const unboundBtnTexts = cards[0].querySelectorAll('button').map((b) => b.textContent);
    assert.equal(unboundBtnTexts.includes('刷新 Git'), false);
    assert.equal(unboundBtnTexts.includes('忽略项目'), false);
    assert.equal(unboundBtnTexts.includes('✓ 标已完成'), false);

    // Archive the final visible unbound task -> unbound card MUST stay visible with archived recovery section!
    const archBtn = cards[0].querySelectorAll('button').find((b) => b.textContent === '归档');
    assert.ok(archBtn);
    archBtn.dispatch('click', { isTrusted: true });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(archivedFlag, true);

    const cardsAfterArch = appDiv.querySelectorAll('section');
    assert.equal(cardsAfterArch.length, 2, 'Unbound card must remain mounted when allTasks still contains archived tasks');
    assert.ok(cardsAfterArch[0].textContent.includes('无目录会话'));
    assert.ok(cardsAfterArch[0].textContent.includes('已归档任务 (1)'));

    // Open the archived disclosure and verify a 5s polling refresh preserves its open state (F-002)
    const archDetails = cardsAfterArch[0].querySelector('details');
    assert.ok(archDetails);
    archDetails.open = true;
    archDetails.dispatch('toggle', {});
    assert.equal(typeof pollCallback, 'function');
    await pollCallback();
    await new Promise((r) => setTimeout(r, 20));
    const archDetailsAfterPoll = appDiv.querySelectorAll('section')[0].querySelector('details');
    assert.ok(archDetailsAfterPoll);
    assert.equal(archDetailsAfterPoll.getAttribute('open'), 'open', 'Polling refresh must preserve open archived disclosure');

    // Click 恢复显示 -> restores task back to visible unbound list
    const restoreBtn = appDiv.querySelectorAll('section')[0].querySelectorAll('button').find((b) => b.textContent === '恢复显示');
    assert.ok(restoreBtn, 'Archived unbound task must expose 恢复显示 button');
    restoreBtn.dispatch('click', { isTrusted: true });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(archivedFlag, false);
    assert.equal(sent.at(-1).type, 'set_task_archived');
    assert.equal(sent.at(-1).conversationId, 'conv-u-last');
    assert.equal(sent.at(-1).archived, false);
    assert.equal(appDiv.querySelectorAll('section')[0].textContent.includes('已归档任务'), false);
  } finally {
    await srv.close();
  }
});

test('Antigravity 2.40+/2.43.0 HTTP Hub discovery accepts loopback Hub targets, rejects local preview tabs, and verifies Hub runtime markers', async () => {
  const wsOk = (id) => `ws://127.0.0.1:52468/devtools/page/${id}`;

  // Accepts Antigravity 2.40+ HTTP loopback Hub pages + legacy HTTPS Hubs
  assert.equal(isHubPageTarget({ id: 'h-chat', type: 'page', title: 'Task - Antigravity', url: 'http://127.0.0.1:52471/c/d15dd5a4-edc5-4204-8d45-e87a00e80818?project=abc', webSocketDebuggerUrl: wsOk('H1') }, 52468), true);
  assert.equal(isHubPageTarget({ id: 'h-home', type: 'page', title: 'Antigravity', url: 'http://127.0.0.1:52471/', webSocketDebuggerUrl: wsOk('H2') }, 52468), true);
  assert.equal(isHubPageTarget({ id: 'h-wsl', type: 'page', title: 'Repo (WSL: Ubuntu)', url: 'http://localhost:52471/', webSocketDebuggerUrl: wsOk('H3') }, 52468), true);
  assert.equal(isHubPageTarget({ id: 'h-cust', type: 'page', title: 'Custom', url: 'http://127.0.0.1:52471/customizations', webSocketDebuggerUrl: wsOk('H4') }, 52468), true);
  assert.equal(isHubPageTarget({ id: 'h-https', type: 'page', title: '', url: 'https://127.0.0.1:4444/c/1', webSocketDebuggerUrl: wsOk('H5') }, 52468), true);

  // Rejects embedded local web-dev preview tabs, portless HTTP, credentials in URL, non-loopback, and iframes
  assert.equal(isHubPageTarget({ id: 'preview', type: 'page', title: '卡网导航 · 海外站', url: 'http://localhost:3002/', webSocketDebuggerUrl: wsOk('P1') }, 52468), false);
  assert.equal(isHubPageTarget({ id: 'noport', type: 'page', title: 'Antigravity', url: 'http://127.0.0.1/c/abc', webSocketDebuggerUrl: wsOk('P2') }, 52468), false);
  assert.equal(isHubPageTarget({ id: 'creds', type: 'page', title: 'Antigravity', url: 'http://user:pass@127.0.0.1:52471/c/abc', webSocketDebuggerUrl: wsOk('P3') }, 52468), false);
  assert.equal(isHubPageTarget({ id: 'remote', type: 'page', title: 'Antigravity', url: 'http://example.com:52471/c/abc', webSocketDebuggerUrl: wsOk('P4') }, 52468), false);
  assert.equal(isHubPageTarget({ id: 'iframe', type: 'iframe', title: 'Antigravity', url: 'http://127.0.0.1:52471/c/abc', webSocketDebuggerUrl: wsOk('P5') }, 52468), false);

  const discovered = await discoverHubTargets(52468, {
    fetchImpl: async () => ({
      ok: true,
      json: async () => ([
        { id: 'preview', type: 'page', title: 'Local Dev App', url: 'http://localhost:3002/', webSocketDebuggerUrl: wsOk('PREVIEW') },
        { id: 'hub243', type: 'page', title: 'Demo - Antigravity', url: 'http://127.0.0.1:52471/c/abc-123', webSocketDebuggerUrl: wsOk('HUB243') },
        { id: 'splash', type: 'page', title: 'data:text/html,...', url: 'data:text/html,<html></html>', webSocketDebuggerUrl: wsOk('SPLASH') }
      ])
    })
  });
  assert.deepEqual(discovered.map((t) => t.id), ['hub243']);

  // Post-connect Hub verification rejects an embedded preview tab EVEN IF its User-Agent contains Antigravity/2.43.0
  const expr = buildHubVerificationExpression('http://127.0.0.1:52471');
  const runProbe = (overrides) => {
    const sb = {
      location: { origin: 'http://127.0.0.1:52471' },
      navigator: { userAgent: 'Chrome/152.0 Antigravity/2.43.0' },
      document: { querySelector: () => null },
      Boolean,
      ...overrides
    };
    sb.globalThis = sb;
    return vm.runInNewContext(expr, sb);
  };
  assert.equal(runProbe({ electronNative: {} }), true);
  assert.equal(runProbe({ createFileRoute: () => {} }), true);
  assert.equal(runProbe({ document: { querySelector: (s) => (s.includes('conversation-list-sidebar') ? {} : null) } }), true);
  // Embedded browser tab has Antigravity UA but NO electronNative/sshRemote/createFileRoute/sidebar testids -> MUST return false
  assert.equal(runProbe({}), false);
  // Mismatched origin -> MUST return false even with electronNative
  assert.equal(runProbe({ location: { origin: 'http://localhost:3002' }, electronNative: {} }), false);
});

test('localized zh-CN Antigravity 2.43.0 DOM (aria-label="边栏", "消息输入框", nested flex-col wrappers) resolves sidebar, live agent, and unbound box layout', async () => {
  // 1. Page-World observer discovers sidebar nav & active agentStateProvider on localized zh-CN DOM
  const emitted = [];
  const doc = new MockDocument();
  const nav = doc.createElement('div');
  nav.setAttribute('role', 'navigation');
  nav.setAttribute('aria-label', '边栏');

  const navItemsWrap = doc.createElement('div');
  const navItems = doc.createElement('div');
  navItems.setAttribute('data-testid', 'sidebar-navigation-items');
  navItemsWrap.appendChild(navItems);

  const flexColScroll = doc.createElement('div');
  flexColScroll.setAttribute('class', 'relative flex-1 min-h-0 overflow-y-auto outline-none flex flex-col py-3');
  const flex1Wrap = doc.createElement('div');
  flex1Wrap.setAttribute('class', 'w-full relative flex-1 min-h-0 h-full');
  const blockWrap = doc.createElement('div');
  blockWrap.setAttribute('class', 'relative h-full w-full');
  const convList = doc.createElement('div');
  convList.setAttribute('data-testid', 'conversation-list-sidebar');
  convList.setAttribute('class', 'relative w-full h-full overflow-y-auto px-2');
  blockWrap.appendChild(convList);
  flex1Wrap.appendChild(blockWrap);
  flexColScroll.appendChild(flex1Wrap);

  nav.appendChild(navItemsWrap);
  nav.appendChild(flexColScroll);
  doc.body.appendChild(nav);

  // Unrelated header OUTSIDE the localized sidebar must NOT be tagged or emitted (proves localized findSidebarNav scoping — F-003)
  const outsideHeader = doc.createElement('button');
  outsideHeader.setAttribute('data-testid', 'project-header');
  outsideHeader.__reactFiber$outside = {
    tag: 10,
    memoizedProps: { projectId: 'proj-outside', folderUri: 'file:///d:/Project/outside' },
    return: null
  };
  doc.body.appendChild(outsideHeader);

  // In-sidebar header inside localized aria-label="边栏"
  const inSidebarContainer = doc.createElement('div');
  inSidebarContainer.setAttribute('data-testid', 'project-header-container');
  const inSidebarHeader = doc.createElement('button');
  inSidebarHeader.setAttribute('data-testid', 'project-header');
  inSidebarHeader.__reactFiber$inside = {
    tag: 0,
    memoizedProps: { projectId: 'proj-zh-1' },
    return: null
  };
  inSidebarContainer.appendChild(inSidebarHeader);
  convList.appendChild(inSidebarContainer);

  // Earlier generic contenteditable with empty agentStateProvider MUST NOT shadow the later localized combobox composer (F-002)
  const earlierDummyEditable = doc.createElement('div');
  earlierDummyEditable.setAttribute('contenteditable', 'true');
  earlierDummyEditable.__reactFiber$dummy = {
    tag: 10,
    memoizedProps: { value: { cascadeContext: { state: { agentStateProvider: { getState: () => ({ conversationId: '', status: 0 }) } } } } },
    return: null
  };
  doc.body.appendChild(earlierDummyEditable);

  // Localized Chinese composer combobox carrying agentStateProvider + Redux store + PMS + TanStack Router (F-002, F-003)
  const composer = doc.createElement('div');
  composer.setAttribute('contenteditable', 'true');
  composer.setAttribute('role', 'combobox');
  composer.setAttribute('aria-label', '消息输入框');
  const reduxStore = {
    getState: () => ({
      trajectorySummaries: {
        summaries: {
          'conv-zh-redux': {
            summary: 'Redux Only Task',
            status: 1,
            terminationReason: 4,
            lastModifiedTime: { seconds: 1700000100, nanos: 0 },
            trajectoryMetadata: { projectId: 'proj-zh-1' }
          }
        }
      }
    }),
    subscribe: () => () => {}
  };
  const projectManagementService = {
    projectsStateProvider: {
      getState: () => ([
        {
          project: {
            id: 'proj-zh-1',
            name: '中文目录',
            archived: false,
            projectResources: {
              resources: [{ type: { case: 'folderUri', value: 'file:///d%3A/Project/zh-demo' } }]
            }
          }
        }
      ]),
      subscribe: () => () => {}
    }
  };
  const agentStateProvider = {
    getState: () => ({
      conversationId: 'conv-zh-live',
      status: 2,
      waitingSteps: [],
      turns: [{ startStepIndex: 0 }],
      trajectorySlice: {
        stepsSlice: { startIndex: 0 },
        stepsInSlice: [{
          status: 3,
          step: { case: 'plannerResponse', value: { toolCalls: [{ name: 'update_steps', args: { steps: [{ title: 'Step 1', status: 'done' }, { title: 'Step 2', status: 'in_progress' }] } }] } }
        }]
      }
    })
  };
  const navLoc = { pathname: '/c/other' };
  const localizedRouter = {
    buildRouteTree: () => {},
    navigate: async (opts) => { navLoc.pathname = `/c/${opts.params.cascadeId}`; }
  };
  composer.__reactFiber$zh = {
    tag: 10,
    memoizedProps: {
      value: {
        store: reduxStore,
        core: { projectManagementService },
        cascadeContext: { state: { agentStateProvider } },
        router: localizedRouter
      }
    },
    return: null
  };
  doc.body.appendChild(composer);

  const teleRouter = createTelemetryRouter({
    expectedTargetId: 'hub-zh',
    onTelemetry: (snap) => emitted.push(snap)
  });
  const sandbox = {
    document: doc,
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
      assert.equal(teleRouter.handleBindingCall({ targetId: 'hub-zh', payload: raw }), true);
    }
  };
  sandbox.globalThis = sandbox;
  try {
    vm.runInNewContext(PAGE_WORLD_OBSERVER_EXPRESSION, sandbox);
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].capabilities.hasStore, true, 'Must discover Redux store on localized DOM');
    assert.equal(emitted[0].capabilities.hasProjectService, true, 'Must discover PMS on localized DOM');
    assert.equal(emitted[0].capabilities.projectsReadOk, true);
    assert.equal(emitted[0].capabilities.hasAgentState, true, 'Must discover localized combobox agentStateProvider over earlier empty generic editable');
    assert.ok(emitted[0].conversations.some((c) => c.id === 'conv-zh-redux'), 'Must emit Redux-only conversation');
    const liveRow = emitted[0].conversations.find((c) => c.id === 'conv-zh-live');
    assert.equal(liveRow?.liveUpdateSteps?.length, 2);
    // Localized sidebar scoping: ONLY in-sidebar header is tagged & emitted, outside header stays untouched
    assert.equal(emitted[0].headers.length, 1);
    assert.equal(emitted[0].headers[0].projectId, 'proj-zh-1');
    assert.equal(outsideHeader.getAttribute('data-ptmod-sp-hid'), null);
  } finally {
    sandbox.__ptmodSpPageDispose?.();
  }

  // Router reachable ONLY via localized combobox composer succeeds with confirmed: true
  const navSandbox = {
    document: doc,
    location: navLoc,
    encodeURIComponent,
    Object,
    String,
    Boolean,
    Promise
  };
  navSandbox.globalThis = navSandbox;
  const navRes = JSON.parse(JSON.stringify(await vm.runInNewContext(buildNavigateConversationExpression('conv-zh-live', ''), navSandbox)));
  assert.deepEqual(navRes, { ok: true, confirmed: true, method: 'tanstack_router' });

  // 2. Sidebar renderer finds localized aria-label="边栏" sidebar AND mounts unbound box inside flex-col BEFORE flex1Wrap (not inside non-flex blockWrap)
  const renderer = createSidebarRenderer(doc, {
    sendAction: () => {},
    globalObj: {},
    heartbeatTtlMs: 0
  });
  const snap = {
    mappingRevision: 1,
    settings: { showUnboundBox: true, showConversationBadges: true, tintSidebarRows: true, replaceNativeIcons: true },
    headersByHid: {},
    unboundProject: {
      workspaceKey: UNBOUND_WORKSPACE_KEY,
      workspacePath: '',
      displayName: '无目录会话',
      isUnbound: true,
      totalVisibleTasks: 1,
      completedTaskCount: 0,
      remainingTaskCount: 1,
      unknownTaskCount: 0,
      headlineStatus: 'running',
      compactProgress: { visible: true, tone: 'primary', text: '0/1', dotTone: 'primary' },
      git: null,
      compactGit: { visible: false, tone: 'muted', iconKind: 'none', text: '' },
      tasks: [{
        conversationId: 'conv-zh-live',
        taskKey: 'conv-zh-live',
        title: '中文测试会话',
        workspaceKey: UNBOUND_WORKSPACE_KEY,
        workspacePath: '',
        effectiveStatus: 'running',
        completedSteps: 1,
        totalSteps: 2,
        remainingSteps: 1,
        skippedSteps: 0,
        badge: { visible: true, tone: 'primary', icon: '●', text: '● 1/2' },
        compactStep: { visible: true, tone: 'primary', text: '1/2' }
      }],
      allTasks: []
    },
    tasksByConversationId: {},
    conversationWorkspaceById: { 'conv-zh-live': UNBOUND_WORKSPACE_KEY }
  };

  renderer.applySnapshot(snap);
  const box = nav.querySelector('[data-ptmod-sp-role="unbound-box"]');
  assert.ok(box, 'Unbound box must mount on localized aria-label="边栏" sidebar');
  assert.equal(box.parentNode, flexColScroll, 'Unbound box must climb single-child h-full wrappers into flex-col container');
  assert.equal(box.nextSibling, flex1Wrap, 'Unbound box must sit directly before the flex-1 folder-list wrapper');

  // Re-applying snapshot keeps box stably in place without moving/rebuilding
  renderer.applySnapshot(snap);
  assert.equal(flexColScroll.children[0], box);
  assert.equal(flexColScroll.children[1], flex1Wrap);

  renderer.dispose();
  assert.equal(nav.querySelector('[data-ptmod-sp-role="unbound-box"]'), null);
});

test('createCdpController closes sockets and invalidates provisional telemetry on bootstrap command rejection or exceptionDetails (F-001)', async () => {
  const hubTarget = {
    id: 'hub-fail-test',
    type: 'page',
    title: 'Demo - Antigravity',
    url: 'http://127.0.0.1:52471/c/conv-1',
    webSocketDebuggerUrl: 'ws://127.0.0.1:52468/devtools/page/HUBFAIL'
  };

  async function runScenario(mode) {
    let closed = 0;
    let createWorldCalls = 0;
    let addBindingCalls = 0;
    const disconnectedIds = [];
    const receivedTelemetry = [];
    const eventListeners = new Set();

    const fakeClient = {
      ws: { addEventListener() {} },
      onEvent(fn) {
        eventListeners.add(fn);
        return () => eventListeners.delete(fn);
      },
      async send(method, params = {}) {
        if (method === 'Page.enable' || method === 'Runtime.enable') return {};
        if (method === 'Runtime.evaluate' && !params.contextId && String(params.expression || '').includes('electronNative')) {
          return { result: { value: mode !== 'non_hub' } };
        }
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main-frame' } } };
        if (method === 'Page.createIsolatedWorld') {
          createWorldCalls++;
          return { executionContextId: 42 };
        }
        if (method === 'Runtime.addBinding') {
          addBindingCalls++;
          return {};
        }
        if (method === 'Runtime.evaluate' && params.contextId === 42) {
          if (mode === 'iso_reject') throw new Error('CDP timeout: Runtime.evaluate');
          if (mode === 'iso_exception') return { exceptionDetails: { text: 'SyntaxError in isolated renderer' } };
          return { result: { type: 'undefined' } };
        }
        if (method === 'Runtime.evaluate' && !params.contextId) {
          // Simulate provisional telemetry firing before page bootstrap fails with exceptionDetails
          for (const fn of [...eventListeners]) {
            fn({
              method: 'Runtime.bindingCalled',
              params: {
                name: TELEMETRY_BINDING_NAME,
                payload: JSON.stringify({ kind: 'telemetry_snapshot', projects: [], conversations: [], headers: [], capabilities: {} })
              }
            });
          }
          if (mode === 'page_exception') return { exceptionDetails: { text: 'ReferenceError in page observer' } };
          return { result: { type: 'undefined' } };
        }
        return {};
      },
      close() { closed++; }
    };

    const controller = createCdpController({
      getConversationMap: () => ({}),
      resolveWorkspaceForConversation: () => null,
      onTelemetry: (_tid, snap) => receivedTelemetry.push(snap),
      onTargetDisconnected: (tid) => disconnectedIds.push(tid),
      findPortFile: () => 'fake-port-file',
      readPort: () => 52468,
      discoverTargets: async () => [hubTarget],
      connectSocket: async () => fakeClient
    });

    await controller.pollOnce(() => ({ projects: [], tasksByConversationId: {}, settings: {} }));
    const st = controller.getStatus();
    await controller.stop();
    return { closed, createWorldCalls, addBindingCalls, disconnectedIds, receivedTelemetry, status: st };
  }

  // 1. Non-Hub target rejected before createIsolatedWorld / addBinding and socket closed
  const sNonHub = await runScenario('non_hub');
  assert.equal(sNonHub.closed, 1);
  assert.equal(sNonHub.createWorldCalls, 0);
  assert.equal(sNonHub.addBindingCalls, 0);
  assert.equal(sNonHub.status.connected, false);

  // 2. Rejected isolated bootstrap command closes socket and does not mark target connected
  const sIsoReject = await runScenario('iso_reject');
  assert.equal(sIsoReject.closed, 1);
  assert.equal(sIsoReject.status.connected, false);

  // 3. Isolated bootstrap exceptionDetails closes socket and does not mark target connected
  const sIsoEx = await runScenario('iso_exception');
  assert.equal(sIsoEx.closed, 1);
  assert.equal(sIsoEx.status.connected, false);

  // 4. Page-World bootstrap exceptionDetails closes socket, invalidates provisional telemetry via onTargetDisconnected, and leaves status disconnected
  const sPageEx = await runScenario('page_exception');
  assert.equal(sPageEx.closed, 1);
  assert.equal(sPageEx.status.connected, false);
  assert.deepEqual(sPageEx.disconnectedIds, ['hub-fail-test']);
});
