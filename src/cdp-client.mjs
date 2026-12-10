import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeFileUri, displayNameFromWorkspacePath, normalizeWorkspaceKey } from './paths.mjs';

const BINDING_NAME = '__ptmodSpActionBinding';
const ISOLATED_WORLD_NAME = 'agy-sidebar-progress';

const ALLOWED_CDP_ACTIONS = new Set([
  'set_manual_status',
  'set_manual_steps',
  'clear_manual_override',
  'set_ignored',
  'set_task_archived',
  'refresh_git',
  'update_settings'
]);

/**
 * Strictly read-only Page-World probe:
 * - Reads React Fiber props on [data-testid="project-header"] (<= 10 hops) for folderUri
 * - Collects visible child .agy-sidebar-row conversation IDs & native running spinner indicators
 * - Assigns opaque non-sensitive lookup key data-ptmod-sp-hid
 * - ZERO mutation bridges, ZERO nonces, ZERO writes to window
 */
export const PAGE_WORLD_PROBE_EXPRESSION = `(() => {
  const sidebar = document.querySelector('[role="navigation"][aria-label="Sidebar"], [role="navigation"][data-agy-original-aria-label="Sidebar"]') || document;
  const headers = [...sidebar.querySelectorAll('[data-testid="project-header"]')];
  const results = [];
  let seq = 0;

  function fiberOf(el) {
    if (!el || typeof el !== 'object') return null;
    const keys = Object.keys(el);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i].startsWith('__reactFiber$') || keys[i].startsWith('__reactInternalInstance$')) {
        return el[keys[i]];
      }
    }
    return null;
  }

  function extractUriFromProject(proj) {
    if (!proj || typeof proj !== 'object') return '';
    const resources = proj.projectResources && proj.projectResources.resources;
    if (Array.isArray(resources)) {
      for (const r of resources) {
        const uri = (r && r.type && r.type.value && r.type.value.folderUri)
          || (r && r.type && r.type.case === 'folderUri' && r.type.value)
          || (r && (r.folderUri || r.uri))
          || '';
        if (typeof uri === 'string' && uri.trim()) return uri.trim();
      }
    }
    const direct = proj.workspaceFolderAbsoluteUri || proj.folderUri || proj.uri || '';
    return typeof direct === 'string' ? direct.trim() : '';
  }

  function extractFolderUri(el) {
    let node = fiberOf(el) || fiberOf(el.closest && el.closest('[data-testid="project-header-container"]'));
    for (let hop = 0; node && hop < 10; hop++, node = node.return) {
      const p = node.memoizedProps;
      if (!p || typeof p !== 'object') continue;
      const uri = extractUriFromProject(p.project) || extractUriFromProject(p.item && p.item.project) || extractUriFromProject(p.item) || (typeof p.folderUri === 'string' ? p.folderUri : '');
      if (uri) return uri;
    }
    return '';
  }

  for (const hEl of headers) {
    let hid = hEl.getAttribute('data-ptmod-sp-hid');
    if (!hid) {
      hid = 'ptsp_' + (++seq) + '_' + Math.random().toString(36).slice(2, 8);
      hEl.setAttribute('data-ptmod-sp-hid', hid);
    }
    const container = (hEl.closest && hEl.closest('[data-testid="project-header-container"]')) || hEl.parentElement;
    const groupParent = container && container.parentElement;
    const childConversationIds = [];
    if (groupParent) {
      const links = groupParent.querySelectorAll('.agy-sidebar-row a[href^="/c/"]');
      for (const a of links) {
        const m = String(a.getAttribute('href') || '').match(/^\\/c\\/([^/?#]+)/);
        if (m) childConversationIds.push(decodeURIComponent(m[1]));
      }
    }
    results.push({
      hid,
      folderUri: extractFolderUri(hEl),
      childConversationIds
    });
  }

  const liveConversationIds = [];
  const rows = sidebar.querySelectorAll('.agy-sidebar-row');
  for (const row of rows) {
    const hasSpinner = Boolean(
      row.getAttribute('data-agy-sb-running') === 'true'
      || row.querySelector('[class*="spinner"], [class*="loading"], [aria-busy="true"], [data-testid*="running"]')
    );
    if (!hasSpinner) continue;
    const a = row.querySelector('a[href^="/c/"]');
    const m = a && String(a.getAttribute('href') || '').match(/^\\/c\\/([^/?#]+)/);
    if (m) liveConversationIds.push(decodeURIComponent(m[1]));
  }

  return { headers: results, liveConversationIds };
})()`;

export const PAGE_WORLD_CLEANUP_EXPRESSION = `(() => {
  const nodes = document.querySelectorAll('[data-ptmod-sp-hid]');
  for (const n of nodes) n.removeAttribute('data-ptmod-sp-hid');
})()`;

export function resolveHeaderIdentities(probeHeaders, conversationToWorkspace = {}, platform = process.platform) {
  const resolved = new Map();
  for (const item of probeHeaders || []) {
    if (!item || !item.hid) continue;

    // Tier 1: Canonical folderUri from React Fiber
    if (typeof item.folderUri === 'string' && item.folderUri.trim()) {
      const decoded = decodeFileUri(item.folderUri, platform);
      const workspaceKey = normalizeWorkspaceKey(decoded, platform);
      if (workspaceKey) {
        resolved.set(item.hid, {
          hid: item.hid,
          workspaceKey,
          workspacePath: decoded,
          displayName: displayNameFromWorkspacePath(decoded, platform),
          tier: 1
        });
        continue;
      }
    }

    // Tier 2: Strictly consistent mapped child conversations (zero display-name fallback)
    const childKeys = new Set();
    for (const cid of item.childConversationIds || []) {
      const mapped = conversationToWorkspace[cid];
      if (mapped) childKeys.add(mapped);
    }
    if (childKeys.size === 1) {
      const [onlyKey] = [...childKeys];
      resolved.set(item.hid, {
        hid: item.hid,
        workspaceKey: onlyKey,
        workspacePath: onlyKey,
        displayName: displayNameFromWorkspacePath(onlyKey, platform),
        tier: 2
      });
    }
  }
  return resolved;
}

export function createBindingActionRouter({
  expectedTargetId,
  expectedContextId,
  expectedNonce,
  resolveHid,
  resolveConversation,
  onValidAction
}) {
  return {
    handleBindingCall({ targetId, executionContextId, payload }) {
      if (targetId !== expectedTargetId) return false;
      if (executionContextId !== expectedContextId) return false;

      let msg;
      try { msg = JSON.parse(String(payload || '')); } catch { return false; }
      if (!msg || typeof msg !== 'object') return false;
      if (typeof msg.nonce !== 'string' || !expectedNonce) return false;
      const a = Buffer.from(msg.nonce, 'utf8');
      const b = Buffer.from(expectedNonce, 'utf8');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;

      if (!ALLOWED_CDP_ACTIONS.has(msg.type)) return false;

      let workspacePath = '';
      if (msg.type !== 'update_settings') {
        if (msg.hid) {
          const hit = resolveHid?.(msg.hid);
          if (!hit?.workspacePath) return false;
          workspacePath = hit.workspacePath;
        } else if (msg.conversationId) {
          const hit = resolveConversation?.(msg.conversationId);
          if (!hit?.workspacePath) return false;
          workspacePath = hit.workspacePath;
        } else {
          return false;
        }
      }

      const sanitized = {
        type: msg.type,
        workspacePath,
        ...(msg.taskKey ? { taskKey: String(msg.taskKey) } : {}),
        ...(msg.status ? { status: String(msg.status) } : {}),
        ...(Number.isInteger(msg.completedSteps) ? { completedSteps: msg.completedSteps } : {}),
        ...(Number.isInteger(msg.totalSteps) ? { totalSteps: msg.totalSteps } : {}),
        ...(msg.conditionNote ? { conditionNote: String(msg.conditionNote) } : {}),
        ...(msg.note ? { note: String(msg.note) } : {}),
        ...(typeof msg.ignored === 'boolean' ? { ignored: msg.ignored } : {}),
        ...(typeof msg.archived === 'boolean' ? { archived: msg.archived } : {}),
        ...(msg.settings && typeof msg.settings === 'object' ? { settings: msg.settings } : {})
      };

      onValidAction?.(sanitized);
      return true;
    }
  };
}

export function findDevToolsActivePortFile(env = process.env, home = os.homedir()) {
  const candidates = [
    env.ANTIGRAVITY_CDP_PORT_FILE,
    env.AGY_BROWSER_ACTIVE_PORT_FILE,
    env.ANTIGRAVITY_USER_DATA_DIR ? path.join(env.ANTIGRAVITY_USER_DATA_DIR, 'DevToolsActivePort') : '',
    env.APPDATA ? path.join(env.APPDATA, 'Antigravity', 'DevToolsActivePort') : '',
    env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Antigravity', 'DevToolsActivePort') : '',
    path.join(home, 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort'),
    path.join(home, '.config', 'Antigravity', 'DevToolsActivePort')
  ].filter(Boolean);

  for (const file of candidates) {
    try {
      if (fs.statSync(file).isFile()) return file;
    } catch {}
  }
  return '';
}

function isHubPageTarget(target) {
  if (!target || target.type !== 'page' || !target.webSocketDebuggerUrl) return false;
  try {
    const u = new URL(target.url || '');
    return u.protocol === 'https:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  } catch {
    return false;
  }
}

function connectCdpSocket(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const pending = new Map();
    const listeners = new Set();
    let seq = 0;
    const openTimer = setTimeout(() => {
      try { ws.close(); } catch {}
      reject(new Error('CDP connect timeout'));
    }, 4000);

    ws.addEventListener('error', () => {
      clearTimeout(openTimer);
      reject(new Error('CDP socket error'));
    });
    ws.addEventListener('close', () => {
      for (const p of pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error('CDP socket closed'));
      }
      pending.clear();
    });
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(String(ev.data || '')); } catch { return; }
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        clearTimeout(p.timer);
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || 'CDP error'));
        else p.resolve(msg.result);
      } else {
        for (const fn of listeners) fn(msg);
      }
    });
    ws.addEventListener('open', () => {
      clearTimeout(openTimer);
      resolve({
        ws,
        onEvent(fn) {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        send(method, params = {}) {
          if (ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('CDP closed'));
          return new Promise((res, rej) => {
            const id = ++seq;
            const timer = setTimeout(() => {
              pending.delete(id);
              rej(new Error(`CDP timeout: ${method}`));
            }, 8000);
            pending.set(id, { resolve: res, reject: rej, timer });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        close() {
          try { ws.close(); } catch {}
        }
      });
    });
  });
}

function buildIsolatedBootstrapSource(bridgeNonce) {
  const rendererPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'sidebar-renderer.js');
  const raw = fs.readFileSync(rendererPath, 'utf8').replace(/^export\s+function\s+/gm, 'function ');
  return `(() => {
    ${raw}
    const NONCE = ${JSON.stringify(bridgeNonce)};
    const renderer = createSidebarRenderer(document, {
      sendAction: (action) => {
        try {
          const fn = globalThis[${JSON.stringify(BINDING_NAME)}];
          if (typeof fn === 'function') fn(JSON.stringify({ ...action, nonce: NONCE }));
        } catch {}
      },
      globalObj: globalThis
    });
    globalThis.__ptmodSpApplySnapshot = (snap) => renderer.applySnapshot(snap);
  })();`;
}

export function createCdpController({
  getConversationMap,
  resolveWorkspaceForConversation,
  onDiscoveredWorkspaces,
  onLiveConversations,
  onAction,
  onStatusChange,
  pollIntervalMs = 4000
} = {}) {
  const attached = new Map(); // targetId -> session state
  let timer = null;
  let stopped = false;
  let status = { connected: false, targets: 0, reason: 'initializing' };

  function setStatus(next) {
    const changed = status.connected !== next.connected || status.targets !== next.targets || status.reason !== next.reason;
    status = next;
    if (changed) onStatusChange?.(status);
  }

  async function detachTarget(targetId) {
    const entry = attached.get(targetId);
    if (!entry) return;
    attached.delete(targetId);
    try {
      await entry.client.send('Runtime.evaluate', {
        contextId: entry.isolatedContextId,
        expression: 'globalThis.__ptmodSidebarProgressDispose?.()'
      });
      await entry.client.send('Runtime.evaluate', {
        expression: PAGE_WORLD_CLEANUP_EXPRESSION
      });
    } catch {}
    entry.client.close();
  }

  async function attachTarget(target) {
    const client = await connectCdpSocket(target.webSocketDebuggerUrl);
    await client.send('Page.enable');
    await client.send('Runtime.enable');

    const tree = await client.send('Page.getFrameTree');
    const frameId = tree?.frameTree?.frame?.id;
    if (!frameId) {
      client.close();
      throw new Error('No main frameId');
    }

    const isolated = await client.send('Page.createIsolatedWorld', {
      frameId,
      worldName: ISOLATED_WORLD_NAME,
      grantUniveralAccess: false
    });
    const isolatedContextId = isolated?.executionContextId;
    if (!isolatedContextId) {
      client.close();
      throw new Error('Failed to create isolated world');
    }

    const bridgeNonce = crypto.randomBytes(16).toString('hex');
    await client.send('Runtime.addBinding', {
      name: BINDING_NAME,
      executionContextId: isolatedContextId
    });

    const entry = {
      targetId: target.id,
      wsUrl: target.webSocketDebuggerUrl,
      client,
      isolatedContextId,
      bridgeNonce,
      headerMap: new Map()
    };

    const router = createBindingActionRouter({
      expectedTargetId: target.id,
      expectedContextId: isolatedContextId,
      expectedNonce: bridgeNonce,
      resolveHid: (hid) => entry.headerMap.get(hid) || null,
      resolveConversation: (cid) => resolveWorkspaceForConversation?.(cid) || null,
      onValidAction: (act) => onAction?.(act)
    });

    client.onEvent((msg) => {
      if (msg.method === 'Runtime.bindingCalled' && msg.params?.name === BINDING_NAME) {
        router.handleBindingCall({
          targetId: target.id,
          executionContextId: msg.params.executionContextId,
          payload: msg.params.payload
        });
      } else if (msg.method === 'Page.frameNavigated' && msg.params?.frame?.id === frameId) {
        void detachTarget(target.id);
      }
    });

    client.ws.addEventListener('close', () => {
      attached.delete(target.id);
    });

    await client.send('Runtime.evaluate', {
      contextId: isolatedContextId,
      expression: buildIsolatedBootstrapSource(bridgeNonce)
    });

    attached.set(target.id, entry);
  }

  async function probeAndPush(snapshotProvider) {
    const discovered = [];
    const liveIds = new Set();
    const convMap = getConversationMap?.() || {};

    for (const [targetId, entry] of [...attached.entries()]) {
      try {
        const probeRes = await entry.client.send('Runtime.evaluate', {
          expression: PAGE_WORLD_PROBE_EXPRESSION,
          returnByValue: true
        });
        const val = probeRes?.result?.value;
        if (val && Array.isArray(val.headers)) {
          entry.headerMap = resolveHeaderIdentities(val.headers, convMap);
          for (const h of entry.headerMap.values()) {
            if (h.tier === 1) {
              discovered.push({ workspaceKey: h.workspaceKey, workspacePath: h.workspacePath, displayName: h.displayName });
            }
          }
        }
        if (val && Array.isArray(val.liveConversationIds)) {
          for (const cid of val.liveConversationIds) liveIds.add(cid);
        }
      } catch {
        await detachTarget(targetId);
      }
    }

    if (discovered.length > 0) onDiscoveredWorkspaces?.(discovered);
    onLiveConversations?.(attached.size > 0 ? liveIds : null);

    if (typeof snapshotProvider === 'function' && attached.size > 0) {
      const fullSnap = snapshotProvider();
      const projByKey = new Map((fullSnap.projects || []).map((p) => [p.workspaceKey, p]));
      for (const entry of attached.values()) {
        const headersByHid = {};
        for (const [hid, meta] of entry.headerMap.entries()) {
          const proj = projByKey.get(meta.workspaceKey);
          if (proj) headersByHid[hid] = proj;
        }
        const payload = {
          settings: fullSnap.settings || {},
          headersByHid,
          tasksByConversationId: fullSnap.tasksByConversationId || {}
        };
        try {
          await entry.client.send('Runtime.evaluate', {
            contextId: entry.isolatedContextId,
            expression: `globalThis.__ptmodSpApplySnapshot?.(${JSON.stringify(payload)})`
          });
        } catch {
          await detachTarget(entry.targetId);
        }
      }
    }
  }

  async function pollOnce(snapshotProvider) {
    if (stopped) return;
    const portFile = findDevToolsActivePortFile();
    if (!portFile) {
      setStatus({ connected: false, targets: 0, reason: 'no_devtools_port_file' });
      onLiveConversations?.(null);
      return;
    }

    let port = 0;
    try {
      port = Number(fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0]);
    } catch {
      setStatus({ connected: false, targets: 0, reason: 'port_file_unreadable' });
      return;
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setStatus({ connected: false, targets: 0, reason: 'invalid_cdp_port' });
      return;
    }

    let targets;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      targets = await res.json();
    } catch {
      setStatus({ connected: false, targets: 0, reason: 'cdp_unreachable' });
      onLiveConversations?.(null);
      return;
    }

    const hubs = Array.isArray(targets) ? targets.filter(isHubPageTarget) : [];
    const hubIds = new Set(hubs.map((t) => t.id));
    for (const id of [...attached.keys()]) {
      if (!hubIds.has(id)) await detachTarget(id);
    }

    for (const target of hubs) {
      const cur = attached.get(target.id);
      if (cur && cur.wsUrl === target.webSocketDebuggerUrl) continue;
      if (cur) await detachTarget(target.id);
      try {
        await attachTarget(target);
      } catch {}
    }

    setStatus({
      connected: attached.size > 0,
      targets: attached.size,
      reason: attached.size > 0 ? 'connected' : 'no_hub_targets'
    });
    await probeAndPush(snapshotProvider);
  }

  return {
    getStatus: () => status,
    start(snapshotProvider) {
      stopped = false;
      void pollOnce(snapshotProvider);
      timer = setInterval(() => { void pollOnce(snapshotProvider); }, pollIntervalMs);
      timer.unref?.();
    },
    pushNow: (snapshotProvider) => probeAndPush(snapshotProvider),
    async stop() {
      stopped = true;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      for (const id of [...attached.keys()]) {
        await detachTarget(id);
      }
      setStatus({ connected: false, targets: 0, reason: 'stopped' });
    }
  };
}
