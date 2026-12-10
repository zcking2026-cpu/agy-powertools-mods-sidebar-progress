import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeFileUri, displayNameFromWorkspacePath, normalizeWorkspaceKey } from './paths.mjs';

export const TELEMETRY_BINDING_NAME = '__ptmodSpTelemetry';
export const ACTION_BINDING_NAME = '__ptmodSpAction';
export const HEARTBEAT_INTERVAL_MS = 10_000;
export const HEARTBEAT_TTL_MS = 35_000;
const ISOLATED_WORLD_NAME = 'agy-sidebar-progress';

const ALLOWED_CDP_ACTIONS = new Set([
  'set_project_override',
  'clear_project_override',
  'set_task_override',
  'clear_task_override',
  'set_task_steps',
  'set_manual_status',
  'set_manual_steps',
  'clear_manual_override',
  'set_ignored',
  'set_task_archived',
  'refresh_git',
  'update_settings'
]);

const MUTATION_ONLY_KEYS = ['type', 'nonce', 'action', 'set_project_override', 'set_task_override'];

/**
 * Versioned Read-Only Page-World Multi-Source Observer:
 * - Discovers Redux store, projectManagementService, and active agentStateProvider via React Context
 * - Emits initial snapshot immediately and subscribes independently to all 3 sources + sidebar MutationObserver
 * - Falls back to 2000ms diff polling if a provider omits .subscribe and reports capabilities transparently
 * - Auto-disposes after 35s without Sidecar heartbeat (leaving DOM and subscriptions clean on abrupt CDP loss)
 * - ZERO mutation bindings, ZERO nonces, ZERO writes to plugin persistence
 */
export const PAGE_WORLD_OBSERVER_EXPRESSION = `(() => {
  try { globalThis.__ptmodSpPageDispose?.(); } catch {}
  const TELEMETRY_FN = ${JSON.stringify(TELEMETRY_BINDING_NAME)};
  const TTL_MS = ${HEARTBEAT_TTL_MS};
  let disposed = false;
  let lastBeat = Date.now();
  let lastEmitSig = '';
  let emitTimer = null;
  let unsubStore = null;
  let unsubProjects = null;
  let unsubAgent = null;
  let boundAgentProvider = null;
  let sidebarObserver = null;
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

  function providersOf(el) {
    const out = [];
    for (let node = fiberOf(el); node; node = node.return) {
      if (node.tag === 10 && node.memoizedProps && node.memoizedProps.value !== undefined) {
        out.push(node.memoizedProps.value);
      }
    }
    return out;
  }

  function pageSource() {
    return document.querySelector('[aria-label="Message input"],[data-agy-original-aria-label="Message input"]')
      || document.querySelector('a[href="/customizations"]')
      || document.querySelector('#root')?.firstElementChild
      || document.body?.firstElementChild;
  }

  function findStore() {
    const vals = providersOf(pageSource());
    for (const v of vals) {
      if (v && v.store && typeof v.store.getState === 'function') return v.store;
    }
    return null;
  }

  function findProjectService() {
    const vals = providersOf(pageSource());
    for (const v of vals) {
      if (v && v.core && v.core.projectManagementService) return v.core.projectManagementService;
    }
    return null;
  }

  function findActiveAgentProvider() {
    const inputs = [...document.querySelectorAll('[aria-label="Message input"],[data-agy-original-aria-label="Message input"]')];
    for (const el of inputs) {
      for (const v of providersOf(el)) {
        const prov = v && v.cascadeContext && v.cascadeContext.state && v.cascadeContext.state.agentStateProvider;
        if (prov && typeof prov.getState === 'function') return prov;
      }
    }
    for (const v of providersOf(pageSource())) {
      const prov = v && v.cascadeContext && v.cascadeContext.state && v.cascadeContext.state.agentStateProvider;
      if (prov && typeof prov.getState === 'function') return prov;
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

  function extractHeaderFolderUri(el) {
    let node = fiberOf(el) || fiberOf(el.closest && el.closest('[data-testid="project-header-container"]'));
    for (let hop = 0; node && hop < 10; hop++, node = node.return) {
      const p = node.memoizedProps;
      if (!p || typeof p !== 'object') continue;
      const uri = extractUriFromProject(p.project)
        || extractUriFromProject(p.item && p.item.project)
        || extractUriFromProject(p.item)
        || (typeof p.folderUri === 'string' ? p.folderUri : '');
      const projectId = String(p.projectId || p.brandedProjectId || p.project?.id || p.item?.project?.id || p.item?.id || '').trim();
      if (uri || projectId) return { folderUri: uri || '', projectId };
    }
    return { folderUri: '', projectId: '' };
  }

  function extractWorkspaceUriFromSummary(summary) {
    const meta = (summary && summary.trajectoryMetadata) || summary || {};
    const ws = Array.isArray(meta.workspaces) ? meta.workspaces[0] : null;
    const candidates = [
      ws && ws.workspaceFolderAbsoluteUri,
      ws && ws.gitRootAbsoluteUri,
      ws && ws.absoluteUri,
      meta.workspaceFolderAbsoluteUri,
      meta.cwdUri,
      meta.workingDirectoryUri,
      summary && summary.workspaceFolderAbsoluteUri
    ];
    for (const item of candidates) {
      if (typeof item === 'string' && item.trim().startsWith('file://')) return item.trim();
    }
    return '';
  }

  function isChildOrInternalSummary(id, entry) {
    if (!entry || typeof entry !== 'object') return true;
    const meta = entry.trajectoryMetadata || {};
    if (entry.trajectoryType === 22 || meta.trajectoryType === 22) return true;
    if (entry.isSideQuestion || meta.isSideQuestion) return true;
    if (meta.parentConversationId || entry.parentConversationId || meta.parentCascadeId || entry.parentCascadeId) return true;
    if (Number(entry.nestingDepth || meta.nestingDepth || 0) > 0) return true;
    if (entry.baseTrajectoryIdentifier?.identifier?.value || meta.baseTrajectoryIdentifier?.identifier?.value) return true;
    if (typeof id === 'string' && /autocommit/i.test(id)) return true;
    return false;
  }

  function readLiveAgentOverlay() {
    const prov = findActiveAgentProvider();
    if (prov !== boundAgentProvider) {
      try { unsubAgent?.(); } catch {}
      unsubAgent = null;
      boundAgentProvider = prov;
      if (prov && typeof prov.subscribe === 'function') {
        try { unsubAgent = prov.subscribe(scheduleEmit); } catch {}
      }
    }
    if (!prov) return null;
    try {
      const st = prov.getState();
      if (!st || !st.conversationId) return null;
      const slice = st.trajectorySlice;
      const steps = Array.isArray(slice?.stepsInSlice) ? slice.stepsInSlice : [];
      const turnStart = Array.isArray(st.turns) ? st.turns.at(-1)?.startStepIndex : null;
      const baseIdx = Number(slice?.stepsSlice?.startIndex || 0);
      let waiting = Array.isArray(st.waitingSteps) && st.waitingSteps.length > 0;
      let waitingToolName = '';
      let liveUpdateSteps = null;
      let errorText = '';

      for (let i = 0; i < steps.length; i++) {
        const s = steps[i];
        const absIdx = baseIdx + i;
        if (Number.isInteger(turnStart) && absIdx >= turnStart && Number(s?.status) === 9) {
          waiting = true;
          const tName = s?.metadata?.toolCall?.name || s?.step?.value?.toolCalls?.at?.(-1)?.name || '';
          if (tName) waitingToolName = String(tName);
        }
        const toolCalls = Array.isArray(s?.step?.value?.toolCalls) ? s.step.value.toolCalls : [];
        for (const tc of toolCalls) {
          const name = String(tc?.name || '');
          if (name === 'update_steps' || /(?:^|[:.])update_steps$/.test(name)) {
            let raw = tc?.args?.steps ?? tc?.argumentsJson;
            if (typeof raw === 'string') {
              try {
                const parsed = JSON.parse(raw);
                raw = Array.isArray(parsed) ? parsed : parsed?.steps;
              } catch { raw = null; }
            }
            if (Array.isArray(raw) && raw.length > 0) liveUpdateSteps = raw;
          }
        }
      }
      const last = steps.at(-1);
      if (last && String(last?.step?.case || '') === 'errorMessage') {
        const err = last?.step?.value?.error || last?.step?.value || {};
        errorText = String(err.userErrorMessage || err.shortError || err.message || '').trim().slice(0, 180);
      }
      return {
        conversationId: String(st.conversationId),
        status: Number(st.status || 0),
        terminationReason: Number.isInteger(st.executorMetadata?.terminationReason) ? st.executorMetadata.terminationReason : null,
        waiting,
        waitingToolName,
        liveUpdateSteps,
        errorText
      };
    } catch {
      return null;
    }
  }

  function collectSnapshot() {
    const s = findStore();
    const pms = findProjectService();
    const liveAgent = readLiveAgentOverlay();
    const storeState = s ? (() => { try { return s.getState(); } catch { return null; } })() : null;
    const rawProjects = pms?.projectsStateProvider?.getState ? (() => { try { return pms.projectsStateProvider.getState(); } catch { return []; } })() : [];

    const projects = [];
    const projectUriById = {};
    if (Array.isArray(rawProjects)) {
      for (const entry of rawProjects) {
        const proj = entry && entry.project;
        if (!proj || proj.archived) continue;
        const pid = String(proj.id || '').trim();
        const uri = extractUriFromProject(proj);
        if (pid && uri) projectUriById[pid] = uri;
        if (uri) {
          projects.push({ projectId: pid, name: String(proj.name || '').trim(), folderUri: uri });
        }
      }
    }

    const conversations = [];
    const summaries = storeState?.trajectorySummaries?.summaries;
    if (summaries && typeof summaries === 'object') {
      for (const [cid, summary] of Object.entries(summaries)) {
        if (isChildOrInternalSummary(cid, summary)) continue;
        const meta = summary.trajectoryMetadata || {};
        const pid = String(meta.projectId || summary.projectId || '').trim();
        const wsUri = extractWorkspaceUriFromSummary(summary) || (pid ? (projectUriById[pid] || '') : '');
        const modSec = Number(summary.lastModifiedTime?.seconds || meta.createdAt?.seconds || summary.createdTime?.seconds || 0);
        const termRaw = summary.executorMetadata?.terminationReason ?? summary.latestExecutorTerminationReason ?? summary.terminationReason;
        const liveHit = liveAgent && liveAgent.conversationId === cid ? liveAgent : null;

        conversations.push({
          id: cid,
          title: String(summary.summary || meta.title || summary.title || cid).trim().slice(0, 140),
          projectId: pid,
          workspaceUri: wsUri,
          status: liveHit ? liveHit.status : Number(summary.status || 0),
          terminationReason: liveHit && Number.isInteger(liveHit.terminationReason) ? liveHit.terminationReason : (Number.isInteger(termRaw) ? termRaw : null),
          waiting: Boolean(liveHit?.waiting || (Array.isArray(summary.waitingSteps) && summary.waitingSteps.length > 0)),
          waitingToolName: liveHit?.waitingToolName || '',
          notFullyIdle: Boolean(summary.notFullyIdle),
          hasRunningSubagents: Boolean(summary.hasRunningSubagents || summary.hasActiveChildren),
          archived: Boolean(summary.annotations?.archived),
          stepCount: Number(summary.stepCount || 0),
          lastModifiedMs: modSec > 0 ? modSec * 1000 : 0,
          liveUpdateSteps: liveHit?.liveUpdateSteps || null,
          lastGenError: liveHit?.errorText || ''
        });
      }
    }

    const sidebar = document.querySelector('[role="navigation"][aria-label="Sidebar"], [role="navigation"][data-agy-original-aria-label="Sidebar"]') || document;
    const headerEls = [...sidebar.querySelectorAll('[data-testid="project-header"]')];
    const headers = [];
    for (const hEl of headerEls) {
      let hid = hEl.getAttribute('data-ptmod-sp-hid');
      if (!hid) {
        hid = 'ptsp_' + (++seq) + '_' + Math.random().toString(36).slice(2, 8);
        hEl.setAttribute('data-ptmod-sp-hid', hid);
      }
      const { folderUri, projectId } = extractHeaderFolderUri(hEl);
      const effectiveUri = folderUri || (projectId ? (projectUriById[projectId] || '') : '');
      const container = (hEl.closest && hEl.closest('[data-testid="project-header-container"]')) || hEl.parentElement;
      const groupParent = container && container.parentElement;
      const childConversationIds = [];
      if (groupParent) {
        for (const a of groupParent.querySelectorAll('.agy-sidebar-row a[href^="/c/"]')) {
          const m = String(a.getAttribute('href') || '').match(/^\\/c\\/([^/?#]+)/);
          if (m) childConversationIds.push(decodeURIComponent(m[1]));
        }
      }
      headers.push({ hid, projectId, folderUri: effectiveUri, childConversationIds });
    }

    return {
      kind: 'telemetry_snapshot',
      schemaVersion: 2,
      capturedAtMs: Date.now(),
      projects,
      conversations,
      headers,
      capabilities: {
        hasStore: Boolean(s),
        hasProjectService: Boolean(pms),
        hasAgentState: Boolean(liveAgent),
        storeSubscribed: Boolean(unsubStore),
        projectsSubscribed: Boolean(unsubProjects),
        agentSubscribed: Boolean(unsubAgent),
        fallbackPolling: true
      }
    };
  }

  function emit(force = false) {
    if (disposed) return;
    const snap = collectSnapshot();
    const sig = JSON.stringify([
      snap.projects.length,
      snap.headers.map((h) => h.hid + ':' + h.folderUri + ':' + h.childConversationIds.length),
      snap.conversations.map((c) => [c.id, c.status, c.terminationReason, c.waiting, c.notFullyIdle, c.archived, c.stepCount, c.lastModifiedMs, c.liveUpdateSteps?.length || 0])
    ]);
    if (!force && sig === lastEmitSig) return;
    lastEmitSig = sig;
    try {
      const fn = globalThis[TELEMETRY_FN];
      if (typeof fn === 'function') fn(JSON.stringify(snap));
    } catch {}
  }

  function scheduleEmit() {
    if (disposed || emitTimer) return;
    emitTimer = setTimeout(() => {
      emitTimer = null;
      emit(false);
    }, 250);
  }

  function ensureBindings() {
    if (!unsubStore) {
      const s = findStore();
      if (s && typeof s.subscribe === 'function') {
        try { unsubStore = s.subscribe(scheduleEmit); } catch {}
      }
    }
    if (!unsubProjects) {
      const pms = findProjectService();
      if (pms?.projectsStateProvider && typeof pms.projectsStateProvider.subscribe === 'function') {
        try { unsubProjects = pms.projectsStateProvider.subscribe(scheduleEmit); } catch {}
      }
    }
    if (!sidebarObserver && typeof MutationObserver === 'function' && document.body) {
      sidebarObserver = new MutationObserver((records) => {
        if (disposed) return;
        const relevant = records.some((r) => !r.target?.closest?.('[data-agy-ext-root="agy-powertools-mods-sidebar-progress"]'));
        if (relevant) scheduleEmit();
      });
      try { sidebarObserver.observe(document.body, { childList: true, subtree: true }); } catch {}
    }
  }

  const pollTimer = setInterval(() => {
    if (disposed) return;
    if (Date.now() - lastBeat > TTL_MS) {
      dispose();
      return;
    }
    ensureBindings();
    emit(false);
  }, 2000);

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearInterval(pollTimer);
    if (emitTimer) { clearTimeout(emitTimer); emitTimer = null; }
    try { unsubStore?.(); } catch {}
    try { unsubProjects?.(); } catch {}
    try { unsubAgent?.(); } catch {}
    try { sidebarObserver?.disconnect(); } catch {}
    unsubStore = unsubProjects = unsubAgent = sidebarObserver = null;
    for (const n of document.querySelectorAll('[data-ptmod-sp-hid]')) {
      n.removeAttribute('data-ptmod-sp-hid');
    }
    if (globalThis.__ptmodSpPageDispose === dispose) delete globalThis.__ptmodSpPageDispose;
    delete globalThis.__ptmodSpPageHeartbeat;
  }

  globalThis.__ptmodSpPageDispose = dispose;
  globalThis.__ptmodSpPageHeartbeat = () => { lastBeat = Date.now(); };

  ensureBindings();
  emit(true);
})()`;

export const PAGE_WORLD_CLEANUP_EXPRESSION = `(() => {
  try { globalThis.__ptmodSpPageDispose?.(); } catch {}
  const nodes = document.querySelectorAll('[data-ptmod-sp-hid]');
  for (const n of nodes) n.removeAttribute('data-ptmod-sp-hid');
})()`;

export function resolveHeaderIdentities(probeHeaders, conversationToWorkspace = {}, platform = process.platform) {
  const resolved = new Map();
  for (const item of probeHeaders || []) {
    if (!item || !item.hid) continue;

    // Tier 1: Canonical folderUri from React Fiber / projectManagementService
    if (typeof item.folderUri === 'string' && item.folderUri.trim()) {
      const decoded = decodeFileUri(item.folderUri, platform);
      const workspaceKey = normalizeWorkspaceKey(decoded, platform);
      if (workspaceKey) {
        resolved.set(item.hid, {
          hid: item.hid,
          projectId: String(item.projectId || ''),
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
        projectId: String(item.projectId || ''),
        workspaceKey: onlyKey,
        workspacePath: onlyKey,
        displayName: displayNameFromWorkspacePath(onlyKey, platform),
        tier: 2
      });
    }
  }
  return resolved;
}

export function createTelemetryRouter({ expectedTargetId, onTelemetry }) {
  return {
    handleBindingCall({ targetId, payload }) {
      if (targetId !== expectedTargetId) return false;
      let msg;
      try { msg = JSON.parse(String(payload || '')); } catch { return false; }
      if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return false;
      if (msg.kind !== 'telemetry_snapshot') return false;
      for (const forbidden of MUTATION_ONLY_KEYS) {
        if (Object.hasOwn(msg, forbidden)) return false;
      }
      onTelemetry?.({
        targetId,
        projects: Array.isArray(msg.projects) ? msg.projects : [],
        conversations: Array.isArray(msg.conversations) ? msg.conversations : [],
        headers: Array.isArray(msg.headers) ? msg.headers : [],
        capabilities: msg.capabilities && typeof msg.capabilities === 'object' ? msg.capabilities : {},
        capturedAtMs: Number.isFinite(msg.capturedAtMs) ? msg.capturedAtMs : Date.now()
      });
      return true;
    }
  };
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
        ...(msg.conversationId ? { conversationId: String(msg.conversationId) } : {}),
        ...(msg.taskKey ? { taskKey: String(msg.taskKey) } : {}),
        ...(msg.status ? { status: String(msg.status) } : {}),
        ...(Number.isInteger(msg.completedSteps) ? { completedSteps: msg.completedSteps } : {}),
        ...(Number.isInteger(msg.totalSteps) ? { totalSteps: msg.totalSteps } : {}),
        ...(Number.isInteger(msg.currentTotalSteps) ? { currentTotalSteps: msg.currentTotalSteps } : {}),
        ...(Number.isInteger(msg.currentCompletedSteps) ? { currentCompletedSteps: msg.currentCompletedSteps } : {}),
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
          const fn = globalThis[${JSON.stringify(ACTION_BINDING_NAME)}];
          if (typeof fn === 'function') fn(JSON.stringify({ ...action, nonce: NONCE }));
        } catch {}
      },
      globalObj: globalThis,
      heartbeatTtlMs: ${HEARTBEAT_TTL_MS}
    });
    globalThis.__ptmodSpApplySnapshot = (snap) => renderer.applySnapshot(snap);
    globalThis.__ptmodSpIsoHeartbeat = () => renderer.heartbeat();
  })();`;
}

export function createCdpController({
  getConversationMap,
  resolveWorkspaceForConversation,
  onTelemetry,
  onTargetDisconnected,
  onAction,
  onStatusChange,
  pollIntervalMs = 5000,
  heartbeatIntervalMs = HEARTBEAT_INTERVAL_MS
} = {}) {
  const attached = new Map();
  let pollTimer = null;
  let heartbeatTimer = null;
  let stopped = false;
  let status = { connected: false, targets: 0, reason: 'initializing', capabilities: null };

  function setStatus(next) {
    const changed = status.connected !== next.connected || status.targets !== next.targets || status.reason !== next.reason;
    status = next;
    if (changed) onStatusChange?.(status);
  }

  async function detachTarget(targetId, sendCleanup = true) {
    const entry = attached.get(targetId);
    if (!entry) return;
    attached.delete(targetId);
    onTargetDisconnected?.(targetId);
    if (attached.size === 0 && status.connected) {
      setStatus({ connected: false, targets: 0, reason: 'disconnected', capabilities: null });
    }
    if (sendCleanup) {
      try {
        await entry.client.send('Runtime.evaluate', {
          contextId: entry.isolatedContextId,
          expression: 'globalThis.__ptmodSidebarProgressDispose?.()'
        });
        await entry.client.send('Runtime.evaluate', {
          expression: PAGE_WORLD_CLEANUP_EXPRESSION
        });
      } catch {}
    }
    entry.client.close();
  }

  async function pushToTarget(entry, fullSnap) {
    if (!entry || !fullSnap) return;
    const projByKey = new Map((fullSnap.projects || []).map((p) => [p.workspaceKey, p]));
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
      await detachTarget(entry.targetId, false);
    }
  }

  async function attachTarget(target, snapshotProvider) {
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
    await client.send('Runtime.addBinding', { name: TELEMETRY_BINDING_NAME });
    await client.send('Runtime.addBinding', { name: ACTION_BINDING_NAME, executionContextId: isolatedContextId });

    const entry = {
      targetId: target.id,
      wsUrl: target.webSocketDebuggerUrl,
      client,
      isolatedContextId,
      bridgeNonce,
      headerMap: new Map(),
      capabilities: null
    };

    const telemetryRouter = createTelemetryRouter({
      expectedTargetId: target.id,
      onTelemetry: (snap) => {
        entry.capabilities = snap.capabilities || null;
        const convMap = { ...(getConversationMap?.() || {}) };
        for (const c of snap.conversations || []) {
          if (c?.id && c?.workspaceUri) {
            const k = normalizeWorkspaceKey(decodeFileUri(c.workspaceUri));
            if (k) convMap[c.id] = k;
          }
        }
        entry.headerMap = resolveHeaderIdentities(snap.headers, convMap);
        onTelemetry?.(target.id, { ...snap, resolvedHeaders: [...entry.headerMap.values()] });
        if (typeof snapshotProvider === 'function') {
          void pushToTarget(entry, snapshotProvider());
        }
      }
    });

    const actionRouter = createBindingActionRouter({
      expectedTargetId: target.id,
      expectedContextId: isolatedContextId,
      expectedNonce: bridgeNonce,
      resolveHid: (hid) => entry.headerMap.get(hid) || null,
      resolveConversation: (cid) => resolveWorkspaceForConversation?.(cid) || null,
      onValidAction: (act) => onAction?.(act)
    });

    client.onEvent((msg) => {
      if (msg.method === 'Runtime.bindingCalled') {
        if (msg.params?.name === TELEMETRY_BINDING_NAME) {
          telemetryRouter.handleBindingCall({ targetId: target.id, payload: msg.params.payload });
        } else if (msg.params?.name === ACTION_BINDING_NAME) {
          actionRouter.handleBindingCall({
            targetId: target.id,
            executionContextId: msg.params.executionContextId,
            payload: msg.params.payload
          });
        }
      } else if (msg.method === 'Page.frameNavigated' && msg.params?.frame?.id === frameId) {
        void detachTarget(target.id, false);
      }
    });

    client.ws.addEventListener('close', () => {
      if (attached.delete(target.id)) {
        onTargetDisconnected?.(target.id);
        if (attached.size === 0 && status.connected) {
          setStatus({ connected: false, targets: 0, reason: 'disconnected', capabilities: null });
        }
      }
    });

    // Inject Isolated-World renderer first, then Page-World read-only observer (emits initial snapshot)
    await client.send('Runtime.evaluate', {
      contextId: isolatedContextId,
      expression: buildIsolatedBootstrapSource(bridgeNonce)
    });
    await client.send('Runtime.evaluate', {
      expression: PAGE_WORLD_OBSERVER_EXPRESSION
    });

    attached.set(target.id, entry);
  }

  async function sendHeartbeats() {
    for (const entry of [...attached.values()]) {
      try {
        await entry.client.send('Runtime.evaluate', { expression: 'globalThis.__ptmodSpPageHeartbeat?.()' });
        await entry.client.send('Runtime.evaluate', {
          contextId: entry.isolatedContextId,
          expression: 'globalThis.__ptmodSpIsoHeartbeat?.()'
        });
      } catch {
        await detachTarget(entry.targetId, false);
      }
    }
  }

  async function pushNow(snapshotProvider) {
    if (typeof snapshotProvider !== 'function' || attached.size === 0) return;
    const fullSnap = snapshotProvider();
    for (const entry of [...attached.values()]) {
      await pushToTarget(entry, fullSnap);
    }
  }

  async function pollOnce(snapshotProvider) {
    if (stopped) return;
    const portFile = findDevToolsActivePortFile();
    if (!portFile) {
      for (const id of [...attached.keys()]) await detachTarget(id, false);
      setStatus({ connected: false, targets: 0, reason: 'no_devtools_port_file', capabilities: null });
      return;
    }

    let port = 0;
    try {
      port = Number(fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0]);
    } catch {
      setStatus({ connected: false, targets: 0, reason: 'port_file_unreadable', capabilities: null });
      return;
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setStatus({ connected: false, targets: 0, reason: 'invalid_cdp_port', capabilities: null });
      return;
    }

    let targets;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      targets = await res.json();
    } catch {
      for (const id of [...attached.keys()]) await detachTarget(id, false);
      setStatus({ connected: false, targets: 0, reason: 'cdp_unreachable', capabilities: null });
      return;
    }

    const hubs = Array.isArray(targets) ? targets.filter(isHubPageTarget) : [];
    const hubIds = new Set(hubs.map((t) => t.id));
    for (const id of [...attached.keys()]) {
      if (!hubIds.has(id)) await detachTarget(id, true);
    }

    for (const target of hubs) {
      const cur = attached.get(target.id);
      if (cur && cur.wsUrl === target.webSocketDebuggerUrl) continue;
      if (cur) await detachTarget(target.id, true);
      try {
        await attachTarget(target, snapshotProvider);
      } catch {}
    }

    const firstCaps = [...attached.values()].find((e) => e.capabilities)?.capabilities || null;
    setStatus({
      connected: attached.size > 0,
      targets: attached.size,
      reason: attached.size > 0 ? 'connected' : 'no_hub_targets',
      capabilities: firstCaps
    });
    await pushNow(snapshotProvider);
  }

  return {
    getStatus: () => {
      if (attached.size > 0) {
        const firstCaps = [...attached.values()].find((e) => e.capabilities)?.capabilities || status.capabilities;
        return { ...status, connected: true, targets: attached.size, capabilities: firstCaps };
      }
      return status;
    },
    start(snapshotProvider) {
      stopped = false;
      void pollOnce(snapshotProvider);
      pollTimer = setInterval(() => { void pollOnce(snapshotProvider); }, pollIntervalMs);
      pollTimer.unref?.();
      heartbeatTimer = setInterval(() => { void sendHeartbeats(); }, heartbeatIntervalMs);
      heartbeatTimer.unref?.();
    },
    pushNow,
    async stop() {
      stopped = true;
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
      for (const id of [...attached.keys()]) {
        await detachTarget(id, true);
      }
      setStatus({ connected: false, targets: 0, reason: 'stopped', capabilities: null });
    }
  };
}
