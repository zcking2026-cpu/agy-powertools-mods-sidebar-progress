import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  PAGE_WORLD_PROBE_EXPRESSION,
  PAGE_WORLD_CLEANUP_EXPRESSION,
  resolveHeaderIdentities,
  createBindingActionRouter
} from '../src/cdp-client.mjs';
import { createSidebarRenderer } from '../src/sidebar-renderer.js';

function createMockElement(tagName, attrs = {}) {
  const el = {
    tagName: String(tagName || 'div').toUpperCase(),
    attributes: new Map(Object.entries(attrs).map(([k, v]) => [k, String(v)])),
    className: String(attrs.className || ''),
    textContent: '',
    children: [],
    parentNode: null,
    style: {},
    listeners: new Map(),
    setAttribute(k, v) {
      if (k === 'class') this.className = String(v);
      this.attributes.set(k, String(v));
    },
    getAttribute(k) {
      if (k === 'class') return this.className;
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    },
    removeAttribute(k) {
      this.attributes.delete(k);
    },
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    },
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    },
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    getBoundingClientRect() {
      return { left: 10, top: 20, right: 200, bottom: 48, width: 190, height: 28 };
    },
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const ch of node.children) {
          if (matchesSimpleSelector(ch, selector)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  };
  return el;
}

function matchesSimpleSelector(el, selector) {
  const parts = selector.split(',').map((s) => s.trim());
  return parts.some((part) => {
    if (part.startsWith('#')) return el.getAttribute('id') === part.slice(1);
    if (part.startsWith('.')) return el.className.split(/\s+/).includes(part.slice(1));
    const attrEq = part.match(/^\[([^=\]]+)="([^"]*)"\]$/);
    if (attrEq) return el.getAttribute(attrEq[1]) === attrEq[2];
    const attrHas = part.match(/^\[([^=\]]+)\]$/);
    if (attrHas) return el.getAttribute(attrHas[1]) !== null;
    const tagAttr = part.match(/^([a-z]+)\[([^=^$*\]]+)\^="([^"]*)"\]$/i);
    if (tagAttr) {
      const val = el.getAttribute(tagAttr[2]) || '';
      return el.tagName === tagAttr[1].toUpperCase() && val.startsWith(tagAttr[3]);
    }
    return el.tagName === part.toUpperCase();
  });
}

function createMockDocument() {
  const head = createMockElement('head');
  const body = createMockElement('body');
  const root = createMockElement('html');
  root.appendChild(head);
  root.appendChild(body);
  return {
    head,
    body,
    documentElement: root,
    createElement: (tag) => createMockElement(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text), parentNode: null, remove() { if (this.parentNode) this.parentNode.removeChild(this); } }),
    getElementById: (id) => root.querySelector(`#${id}`),
    querySelector: (sel) => root.querySelector(sel),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {}
  };
}

test('resolveHeaderIdentities resolves Tier 1 folderUri and Tier 2 consistent children while keeping mixed/same-name headers neutral', () => {
  const probeResults = [
    { hid: 'h1', folderUri: 'file:///d%3A/Project/alpha', childConversationIds: [] },
    { hid: 'h2', folderUri: '', childConversationIds: ['c1', 'c2'] },
    { hid: 'h3', folderUri: '', childConversationIds: ['c1', 'c3'] }, // mixed workspaces -> reject!
    { hid: 'h4', folderUri: '', childConversationIds: [], label: 'alpha' } // same display name without canonical proof -> reject!
  ];
  const convMap = {
    c1: 'd:/project/beta',
    c2: 'd:/project/beta',
    c3: 'd:/project/gamma'
  };

  const resolved = resolveHeaderIdentities(probeResults, convMap, 'win32');
  assert.equal(resolved.get('h1')?.workspaceKey, 'd:/project/alpha');
  assert.equal(resolved.get('h2')?.workspaceKey, 'd:/project/beta');
  assert.equal(resolved.has('h3'), false);
  assert.equal(resolved.has('h4'), false);
});

test('sidebar-renderer safely renders project header counts and child task badges without innerHTML or duplicates', () => {
  const doc = createMockDocument();
  const sidebar = createMockElement('nav', { role: 'navigation', 'aria-label': 'Sidebar' });
  const header = createMockElement('div', { 'data-testid': 'project-header', 'data-ptmod-sp-hid': 'h1' });
  const row1 = createMockElement('div', { className: 'agy-sidebar-row' });
  row1.appendChild(createMockElement('a', { href: '/c/conv-crash' }));
  const row2 = createMockElement('div', { className: 'agy-sidebar-row' });
  row2.appendChild(createMockElement('a', { href: '/c/conv-cond' }));
  sidebar.appendChild(header);
  sidebar.appendChild(row1);
  sidebar.appendChild(row2);
  doc.body.appendChild(sidebar);

  const sentActions = [];
  const renderer = createSidebarRenderer(doc, {
    sendAction: (act) => sentActions.push(act),
    globalObj: {}
  });

  const snapshot = {
    settings: { showConversationBadges: true },
    headersByHid: {
      h1: {
        workspaceKey: 'd:/project/demo',
        workspacePath: 'D:\\Project\\demo',
        displayName: 'demo',
        ignored: false,
        completedTaskCount: 2,
        remainingTaskCount: 1,
        progressBadge: { visible: true, tone: 'error', icon: '✕', text: '✕ 完2 差1 · 3/7' },
        git: { state: 'ahead', badgeText: 'GH ↑2', badgeTone: 'primary', branch: 'main', upstreamRef: 'origin/main', dirtyCount: 0, ahead: 2, behind: 0 },
        tasks: []
      }
    },
    tasksByConversationId: {
      'conv-crash': {
        taskKey: 'conv-crash',
        conversationId: 'conv-crash',
        workspacePath: 'D:\\Project\\demo',
        effectiveStatus: 'crashed',
        badge: { visible: true, tone: 'error', icon: '✕', text: '✕ 异常 3/7' }
      },
      'conv-cond': {
        taskKey: 'conv-cond',
        conversationId: 'conv-cond',
        workspacePath: 'D:\\Project\\demo',
        effectiveStatus: 'needs_condition',
        conditionNote: '需先配置密钥',
        badge: { visible: true, tone: 'condition', icon: '⏳', text: '⏳ 待条件 2/5' }
      }
    }
  };

  // Repeated applySnapshot must NEVER duplicate badge containers or style tags
  renderer.applySnapshot(snapshot);
  renderer.applySnapshot(snapshot);

  const headerRoots = header.querySelectorAll('[data-agy-ext-root="agy-powertools-mods-sidebar-progress"]');
  assert.equal(headerRoots.length, 1);
  assert.equal(doc.head.querySelectorAll('#ptmod-sp-style').length, 1);
  const headerPills = headerRoots[0].querySelectorAll('.ptmod-sp-pill').map((n) => n.textContent);
  assert.deepEqual(headerPills, ['✕ 完2 差1 · 3/7', 'GH ↑2']);

  const row1Roots = row1.querySelectorAll('[data-agy-ext-root="agy-powertools-mods-sidebar-progress"]');
  assert.equal(row1Roots.length, 1);
  assert.equal(row1Roots[0].querySelector('.ptmod-sp-pill').textContent, '✕ 异常 3/7');

  const row2Roots = row2.querySelectorAll('[data-agy-ext-root="agy-powertools-mods-sidebar-progress"]');
  assert.equal(row2Roots.length, 1);
  assert.equal(row2Roots[0].querySelector('.ptmod-sp-pill').textContent, '⏳ 待条件 2/5');

  // Clean teardown removes all injected roots and style
  renderer.dispose();
  assert.equal(doc.querySelectorAll('[data-agy-ext-root="agy-powertools-mods-sidebar-progress"]').length, 0);
  assert.equal(doc.head.querySelectorAll('#ptmod-sp-style').length, 0);
});

test('dual-world security boundary: zero innerHTML/eval in renderer, zero bridgeNonce in page-world probe, strict action router validation', () => {
  const rendererSrc = fs.readFileSync(path.resolve('src/sidebar-renderer.js'), 'utf8');
  assert.doesNotMatch(rendererSrc, /\binnerHTML\b|\bouterHTML\b|\binsertAdjacentHTML\b|\beval\s*\(/);

  // Page-world probe must NEVER mention bridgeNonce or binding write functions
  assert.doesNotMatch(PAGE_WORLD_PROBE_EXPRESSION, /bridgeNonce|__ptmodSpBridge|Runtime\.addBinding/);
  assert.match(PAGE_WORLD_CLEANUP_EXPRESSION, /data-ptmod-sp-hid/);

  const accepted = [];
  const router = createBindingActionRouter({
    expectedTargetId: 'target-1',
    expectedContextId: 42,
    expectedNonce: 'nonce-abc',
    resolveHid: (hid) => (hid === 'h1' ? { workspaceKey: 'd:/project/demo', workspacePath: 'D:\\Project\\demo' } : null),
    onValidAction: (act) => accepted.push(act)
  });

  // Wrong context, wrong target, wrong nonce, and non-allowlisted action must all be rejected
  assert.equal(router.handleBindingCall({ targetId: 'target-2', executionContextId: 42, payload: JSON.stringify({ nonce: 'nonce-abc', type: 'set_manual_status', hid: 'h1', status: 'completed' }) }), false);
  assert.equal(router.handleBindingCall({ targetId: 'target-1', executionContextId: 99, payload: JSON.stringify({ nonce: 'nonce-abc', type: 'set_manual_status', hid: 'h1', status: 'completed' }) }), false);
  assert.equal(router.handleBindingCall({ targetId: 'target-1', executionContextId: 42, payload: JSON.stringify({ nonce: 'wrong', type: 'set_manual_status', hid: 'h1', status: 'completed' }) }), false);
  assert.equal(router.handleBindingCall({ targetId: 'target-1', executionContextId: 42, payload: JSON.stringify({ nonce: 'nonce-abc', type: 'exec_shell', hid: 'h1' }) }), false);
  assert.equal(accepted.length, 0);

  // Valid isolated-world message passes and resolves workspace server-side
  assert.equal(router.handleBindingCall({
    targetId: 'target-1',
    executionContextId: 42,
    payload: JSON.stringify({ nonce: 'nonce-abc', type: 'set_manual_status', hid: 'h1', status: 'completed' })
  }), true);
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0].workspacePath, 'D:\\Project\\demo');
});
