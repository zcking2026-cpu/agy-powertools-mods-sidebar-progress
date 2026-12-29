import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  UNBOUND_WORKSPACE_KEY,
  decodeFileUri,
  displayNameFromWorkspacePath,
  isValidConversationId,
  normalizeWorkspaceKey
} from './paths.mjs';

export const TELEMETRY_BINDING_NAME = '__ptmodSpTelemetry';
export const ACTION_BINDING_NAME = '__ptmodSpAction';
export const HEARTBEAT_INTERVAL_MS = 10_000;
export const HEARTBEAT_TTL_MS = 35_000;
const ISOLATED_WORLD_NAME = 'agy-sidebar-progress';

function hash64Hex(str) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

export function computeStableHeaderHid({ folderUri = '', projectId = '' } = {}, platform = process.platform) {
  const uri = String(folderUri || '').trim();
  if (uri) {
    const decoded = decodeFileUri(uri, platform);
    const isAbsoluteDecoded = platform === 'win32'
      ? /^[a-zA-Z]:[/\\]/.test(decoded)
      : decoded.startsWith('/');
    if (decoded && isAbsoluteDecoded) {
      const canonicalKey = normalizeWorkspaceKey(decoded, platform);
      if (canonicalKey) {
        return 'ptsp_u_' + hash64Hex(canonicalKey);
      }
    }
  }
  const pid = String(projectId || '').trim();
  if (pid) {
    return 'ptsp_p_' + hash64Hex(pid);
  }
  return '';
}

export function reconcileKnownHeaderMap(prevKnown, snap, nextMap, platform = process.platform) {
  const authoritativeEmptyOrLive = snap?.capabilities?.projectsReadOk === true;
  const nextKnown = authoritativeEmptyOrLive ? new Map() : new Map(prevKnown || []);
  for (const p of snap?.projects || []) {
    if (!p?.folderUri) continue;
    const decoded = decodeFileUri(p.folderUri, platform);
    const workspaceKey = normalizeWorkspaceKey(decoded, platform);
    if (!workspaceKey) continue;
    const meta = {
      projectId: String(p.projectId || ''),
      workspaceKey,
      workspacePath: decoded,
      displayName: p.name || displayNameFromWorkspacePath(decoded, platform),
      tier: 1
    };
    const uriHid = computeStableHeaderHid({ folderUri: p.folderUri }, platform);
    if (uriHid) nextKnown.set(uriHid, { hid: uriHid, ...meta });
    if (p.projectId) {
      const pidHid = computeStableHeaderHid({ projectId: p.projectId }, platform);
      if (pidHid) nextKnown.set(pidHid, { hid: pidHid, ...meta });
    }
  }
  for (const [hid, meta] of (nextMap || new Map()).entries()) {
    if (meta?.tier === 1 && !meta.fromProviderFallback && (hid.startsWith('ptsp_u_') || hid.startsWith('ptsp_p_'))) {
      nextKnown.set(hid, meta);
    }
  }
  return nextKnown;
}

export function mergeHeaderIdentityMaps(knownHeaderMap, visibleMap, rawHeaders = []) {
  const combinedMap = new Map(knownHeaderMap || []);
  for (const [hid, meta] of (visibleMap || new Map()).entries()) {
    const existing = combinedMap.get(hid);
    if (existing && existing.tier === 1 && meta?.tier !== 1) {
      continue;
    }
    combinedMap.set(hid, meta);
  }

  const resolvedHeaders = [];
  const seenVisibleHids = new Set();
  for (const h of rawHeaders || []) {
    const hid = typeof h?.hid === 'string' ? h.hid : '';
    if (!hid || seenVisibleHids.has(hid)) continue;
    seenVisibleHids.add(hid);
    const winner = combinedMap.get(hid);
    if (winner) resolvedHeaders.push(winner);
  }
  for (const [hid, meta] of (visibleMap || new Map()).entries()) {
    if (!hid || seenVisibleHids.has(hid)) continue;
    seenVisibleHids.add(hid);
    resolvedHeaders.push(combinedMap.get(hid) || meta);
  }

  return { combinedMap, resolvedHeaders };
}

export function reconcileKnownProjects(prevProjects, snap) {
  if (snap?.capabilities?.projectsReadOk === true) {
    return Array.isArray(snap.projects) ? snap.projects.map((p) => ({ ...p })) : [];
  }
  if (snap?.capabilities?.projectsReadOk === false) {
    return Array.isArray(prevProjects) ? prevProjects.map((p) => ({ ...p })) : [];
  }
  if (Array.isArray(snap?.projects) && snap.projects.length > 0) {
    return snap.projects.map((p) => ({ ...p }));
  }
  return Array.isArray(prevProjects) ? prevProjects.map((p) => ({ ...p })) : [];
}

export function reconcileTelemetryHeaderState(
  prevKnown,
  snap,
  baseConversationMap = {},
  platform = process.platform,
  prevKnownProjects = []
) {
  const knownProjects = reconcileKnownProjects(prevKnownProjects, snap);
  const effectiveSnap = snap ? { ...snap, projects: knownProjects } : { projects: knownProjects };
  const convMap = { ...(baseConversationMap || {}) };
  for (const c of effectiveSnap.conversations || []) {
    if (c?.id && c?.workspaceUri) {
      const k = normalizeWorkspaceKey(decodeFileUri(c.workspaceUri, platform), platform);
      if (k) convMap[c.id] = k;
    }
  }
  const visibleMap = resolveHeaderIdentities(effectiveSnap.headers, convMap, platform, knownProjects);
  const knownHeaderMap = reconcileKnownHeaderMap(prevKnown, effectiveSnap, visibleMap, platform);
  const { combinedMap, resolvedHeaders } = mergeHeaderIdentityMaps(knownHeaderMap, visibleMap, effectiveSnap.headers);
  return { knownHeaderMap, knownProjects, visibleMap, combinedMap, resolvedHeaders };
}

export function buildRendererPayload(headerMap, mappingRevision, fullSnap) {
  const projByKey = new Map((fullSnap?.projects || []).map((p) => [p.workspaceKey, p]));
  const headersByHid = {};
  for (const [hid, meta] of (headerMap || new Map()).entries()) {
    if (!meta?.workspaceKey || meta.workspaceKey === UNBOUND_WORKSPACE_KEY) continue;
    const proj = projByKey.get(meta.workspaceKey);
    if (proj) headersByHid[hid] = proj;
  }
  return {
    mappingRevision,
    settings: fullSnap?.settings || {},
    headersByHid,
    unboundProject: fullSnap?.unboundProject || null,
    tasksByConversationId: fullSnap?.tasksByConversationId || {},
    conversationWorkspaceById: fullSnap?.conversationWorkspaceById || {}
  };
}

const ALLOWED_CDP_ACTIONS = new Set([
  'navigate_conversation',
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

const TASK_CONV_ACTIONS = new Set([
  'set_task_override',
  'clear_task_override',
  'set_task_steps',
  'set_manual_status',
  'set_manual_steps',
  'clear_manual_override',
  'set_task_archived'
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
export function buildPageWorldObserverExpression(platform = process.platform) {
  return `(() => {
  try { globalThis.__ptmodSpPageDispose?.(); } catch {}
  const TELEMETRY_FN = ${JSON.stringify(TELEMETRY_BINDING_NAME)};
  const TTL_MS = ${HEARTBEAT_TTL_MS};
  const PLATFORM = ${JSON.stringify(platform)};
  const SIDEBAR_SEL = '[role="navigation"][aria-label="Sidebar"], [role="navigation"][data-agy-original-aria-label="Sidebar"]';
  const SIDEBAR_ANCHOR_SEL = '[data-testid="conversation-list-sidebar"], [data-testid="sidebar-navigation-items"]';
  const EXPLICIT_INPUT_SEL = '[aria-label="Message input"], [data-agy-original-aria-label="Message input"]';
  const COMBOBOX_INPUT_SEL = '[contenteditable="true"][role="combobox"]';
  const GENERIC_EDITABLE_SEL = '[contenteditable="true"]';
  let disposed = false;
  let lastBeat = Date.now();
  let lastEmitSig = '';
  let emitTimer = null;
  let unsubStore = null;
  let unsubProjects = null;
  let unsubAgent = null;
  let boundAgentProvider = null;
  let sidebarObserver = null;
  let cachedProjectUriById = {};
  let seq = 0;

  function hash64Hex(str) {
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b1;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      h1 ^= c;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= c;
      h2 = Math.imul(h2, 0x85ebca6b);
    }
    return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
  }

  function canonicalizeWorkspaceKeyForHid(input) {
    if (typeof input !== 'string') return '';
    const trimmed = input.trim();
    if (!trimmed || trimmed.includes('\\0')) return '';
    let candidate = trimmed;
    if (/^file:\\/\\//i.test(trimmed)) {
      if (typeof URL === 'function') {
        try {
          const parsed = new URL(trimmed);
          if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') return '';
          candidate = decodeURIComponent(parsed.pathname || '');
        } catch {
          return '';
        }
      } else {
        const rest = trimmed.slice(7).replace(/\\\\/g, '/').split(/[?#]/)[0];
        const slashIdx = rest.indexOf('/');
        if (slashIdx === -1) return '';
        const host = rest.slice(0, slashIdx);
        if (host && host.toLowerCase() !== 'localhost') return '';
        try { candidate = decodeURIComponent(rest.slice(slashIdx)); } catch { return ''; }
      }
      if (PLATFORM === 'win32' && /^\\/[a-zA-Z]:/.test(candidate)) {
        candidate = candidate.slice(1);
      }
    } else if (/^[a-zA-Z][a-zA-Z0-9+.-]+:/.test(trimmed)) {
      return '';
    }
    if (!candidate || candidate.includes('\\0')) return '';
    candidate = candidate.trim();
    if (!candidate || candidate.includes('\\0')) return '';
    if (/^[/\\\\]{2}/.test(candidate)) return '';

    if (PLATFORM === 'win32') {
      const slashes = candidate.replace(/\\\\/g, '/');
      const m = slashes.match(/^([a-zA-Z]):(\\/.*)?$/);
      if (!m || !m[2]) return '';
      const drive = m[1].toLowerCase();
      const parts = m[2].split('/');
      const stack = [];
      for (const seg of parts) {
        if (!seg || seg === '.') continue;
        if (seg === '..') {
          if (stack.length > 0) stack.pop();
        } else {
          stack.push(seg);
        }
      }
      return stack.length === 0 ? (drive + ':/') : (drive + ':/' + stack.join('/').toLowerCase());
    }

    if (!candidate.startsWith('/')) return '';
    const parts = candidate.split('/');
    const stack = [];
    for (const seg of parts) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        if (stack.length > 0) stack.pop();
      } else {
        stack.push(seg);
      }
    }
    let normalized = ('/' + stack.join('/')).replace(/\\\\/g, '/');
    if (normalized.length > 1) normalized = normalized.replace(/\\/+$/, '') || '/';
    return normalized;
  }

  function selectEffectiveHeaderUri(folderUri, projectId, uriByIdMap) {
    if (folderUri && canonicalizeWorkspaceKeyForHid(folderUri)) {
      return folderUri;
    }
    const cached = projectId && uriByIdMap ? (uriByIdMap[projectId] || '') : '';
    if (cached && canonicalizeWorkspaceKeyForHid(cached)) {
      return cached;
    }
    return '';
  }

  function computeStableHeaderHid(folderUri, projectId) {
    const canonicalKey = canonicalizeWorkspaceKeyForHid(String(folderUri || ''));
    if (canonicalKey) {
      return 'ptsp_u_' + hash64Hex(canonicalKey);
    }
    const pid = String(projectId || '').trim();
    if (pid) {
      return 'ptsp_p_' + hash64Hex(pid);
    }
    return '';
  }

  function findSidebarNav() {
    const explicit = document.querySelector(SIDEBAR_SEL);
    if (explicit) return explicit;
    const anchor = document.querySelector(SIDEBAR_ANCHOR_SEL);
    return anchor?.closest?.('[role="navigation"], nav, aside') || anchor?.parentElement || null;
  }

  function nodeTouchesSidebarOrHeader(n) {
    if (!n || typeof n !== 'object') return false;
    if (n.matches?.(SIDEBAR_SEL) || n.querySelector?.(SIDEBAR_SEL)) return true;
    if (n.matches?.(SIDEBAR_ANCHOR_SEL) || n.querySelector?.(SIDEBAR_ANCHOR_SEL)) return true;
    if (n.matches?.('[data-testid="project-header"], [data-ptmod-sp-hid]') || n.querySelector?.('[data-testid="project-header"], [data-ptmod-sp-hid]')) return true;
    return false;
  }

  function assignHeaderHid(hEl, effectiveUri, projectId) {
    let hid = computeStableHeaderHid(effectiveUri, projectId);
    if (!hid) {
      const existing = hEl.getAttribute('data-ptmod-sp-hid') || '';
      hid = existing.startsWith('ptsp_e_')
        ? existing
        : ('ptsp_e_' + (++seq) + '_' + Math.random().toString(36).slice(2, 8));
    }
    const changed = hEl.getAttribute('data-ptmod-sp-hid') !== hid;
    if (changed) hEl.setAttribute('data-ptmod-sp-hid', hid);
    return { hid, changed };
  }

  function clearStaleHeaderHids() {
    let cleared = false;
    for (const el of document.querySelectorAll('[data-ptmod-sp-hid]')) {
      if (!el.matches?.('[data-testid="project-header"]')) {
        el.removeAttribute('data-ptmod-sp-hid');
        cleared = true;
      }
    }
    return cleared;
  }

  function tagVisibleHeaders(uriByIdMap) {
    let anyChanged = clearStaleHeaderHids();
    const sidebar = findSidebarNav() || document;
    const headerEls = [...sidebar.querySelectorAll('[data-testid="project-header"]')];
    for (const hEl of headerEls) {
      const { folderUri, projectId } = extractHeaderFolderUri(hEl);
      const effectiveUri = selectEffectiveHeaderUri(folderUri, projectId, uriByIdMap);
      if (assignHeaderHid(hEl, effectiveUri, projectId).changed) anyChanged = true;
    }
    return anyChanged;
  }

  function resolveCommittedFiber(fiber) {
    if (!fiber || typeof fiber !== 'object') return null;
    if (!fiber.alternate || typeof fiber.alternate !== 'object') return fiber;
    const findRoot = (start) => {
      let cur = start;
      for (let i = 0; cur && i < 200; i++, cur = cur.return) {
        if (cur.tag === 3 && cur.stateNode && typeof cur.stateNode === 'object' && cur.stateNode.current) {
          return cur;
        }
      }
      return null;
    };
    const rootA = findRoot(fiber);
    if (rootA) return rootA.stateNode.current === rootA ? fiber : fiber.alternate;
    const rootB = findRoot(fiber.alternate);
    if (rootB) return rootB.stateNode.current === rootB ? fiber.alternate : fiber;
    return fiber;
  }

  function fiberOf(el) {
    if (!el || typeof el !== 'object') return null;
    const keys = Object.keys(el);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i].startsWith('__reactFiber$') || keys[i].startsWith('__reactInternalInstance$')) {
        return resolveCommittedFiber(el[keys[i]]);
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

  function pageSources() {
    const out = [];
    const seen = new Set();
    const add = (el) => {
      if (el && !seen.has(el)) {
        seen.add(el);
        out.push(el);
      }
    };
    add(document.querySelector('[aria-label="Message input"],[data-agy-original-aria-label="Message input"]'));
    add(document.querySelector('[contenteditable="true"][role="combobox"]'));
    add(document.querySelector('[contenteditable="true"]'));
    add(document.querySelector('a[href="/customizations"]'));
    add(document.querySelector('#root')?.firstElementChild);
    add(document.body?.firstElementChild);
    return out;
  }

  function findStore() {
    for (const seed of pageSources()) {
      for (const v of providersOf(seed)) {
        if (v && v.store && typeof v.store.getState === 'function') return v.store;
      }
    }
    return null;
  }

  function findProjectService() {
    for (const seed of pageSources()) {
      for (const v of providersOf(seed)) {
        if (v && v.core && v.core.projectManagementService) return v.core.projectManagementService;
      }
    }
    return null;
  }

  function isCandidateVisible(el) {
    if (!el || typeof el !== 'object') return false;
    let cur = el;
    while (cur && cur !== document) {
      if (cur.hasAttribute?.('hidden') || cur.getAttribute?.('aria-hidden') === 'true') return false;
      if (cur.style?.display === 'none' || cur.style?.visibility === 'hidden') return false;
      cur = cur.parentNode;
    }
    return true;
  }

  function hasUsableAgentState(prov) {
    if (!prov || typeof prov.getState !== 'function') return false;
    try {
      const st = prov.getState();
      return Boolean(st && typeof st.conversationId === 'string' && st.conversationId.trim());
    } catch {
      return false;
    }
  }

  function findActiveAgentProvider() {
    const tiers = [
      [...document.querySelectorAll(EXPLICIT_INPUT_SEL)],
      [...document.querySelectorAll(COMBOBOX_INPUT_SEL)],
      [...document.querySelectorAll(GENERIC_EDITABLE_SEL)],
      pageSources()
    ];
    let fallbackProv = null;
    const seenEls = new Set();
    for (const rawList of tiers) {
      const visible = [];
      const hidden = [];
      for (const el of rawList) {
        if (!el || seenEls.has(el)) continue;
        seenEls.add(el);
        if (isCandidateVisible(el)) visible.push(el);
        else hidden.push(el);
      }
      for (const el of [...visible, ...hidden]) {
        for (const v of providersOf(el)) {
          const prov = (v && v.cascadeContext && v.cascadeContext.state && v.cascadeContext.state.agentStateProvider)
            || (v && v.agentStateProvider);
          if (prov && typeof prov.getState === 'function') {
            if (hasUsableAgentState(prov)) return prov;
            if (!fallbackProv) fallbackProv = prov;
          }
        }
      }
    }
    return fallbackProv;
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
    let rawProjects = [];
    let projectsReadOk = false;
    if (typeof pms?.projectsStateProvider?.getState === 'function') {
      try {
        const res = pms.projectsStateProvider.getState();
        if (Array.isArray(res)) {
          rawProjects = res;
          projectsReadOk = true;
        }
      } catch {}
    }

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

    if (projectsReadOk) {
      cachedProjectUriById = projectUriById;
    }
    const activeProjectUriById = projectsReadOk ? projectUriById : cachedProjectUriById;

    const conversations = [];
    const excludedConversationIds = [];
    const seenConvIds = new Set();
    const summaries = storeState?.trajectorySummaries?.summaries;
    if (summaries && typeof summaries === 'object') {
      for (const [cid, summary] of Object.entries(summaries)) {
        if (isChildOrInternalSummary(cid, summary)) {
          excludedConversationIds.push(String(cid));
          continue;
        }
        seenConvIds.add(cid);
        const meta = summary.trajectoryMetadata || {};
        const pid = String(meta.projectId || summary.projectId || '').trim();
        const wsUri = extractWorkspaceUriFromSummary(summary) || (pid ? (activeProjectUriById[pid] || '') : '');
        const tsObj = summary.lastModifiedTime || meta.createdAt || summary.createdTime;
        const modMs = tsObj
          ? (Number(tsObj.seconds || 0) * 1000) + Math.floor(Number(tsObj.nanos || 0) / 1e6)
          : 0;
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
          lastModifiedMs: Number.isFinite(modMs) && modMs > 0 ? modMs : 0,
          liveUpdateSteps: liveHit?.liveUpdateSteps || null,
          lastGenError: liveHit?.errorText || '',
          fromLiveAgent: Boolean(liveHit)
        });
      }
    }

    // Emit active-agent conversation independently when Redux store is unavailable or summary not yet populated
    if (
      liveAgent
      && liveAgent.conversationId
      && !seenConvIds.has(liveAgent.conversationId)
      && !excludedConversationIds.includes(liveAgent.conversationId)
      && !/autocommit/i.test(liveAgent.conversationId)
    ) {
      conversations.push({
        id: liveAgent.conversationId,
        title: liveAgent.conversationId,
        projectId: '',
        workspaceUri: '',
        status: liveAgent.status,
        terminationReason: liveAgent.terminationReason,
        waiting: Boolean(liveAgent.waiting),
        waitingToolName: liveAgent.waitingToolName || '',
        notFullyIdle: false,
        hasRunningSubagents: false,
        archived: false,
        stepCount: 0,
        lastModifiedMs: 0,
        liveUpdateSteps: liveAgent.liveUpdateSteps || null,
        lastGenError: liveAgent.errorText || '',
        fromLiveAgent: true
      });
    }

    clearStaleHeaderHids();
    const sidebar = findSidebarNav() || document;
    const headerEls = [...sidebar.querySelectorAll('[data-testid="project-header"]')];
    const headers = [];
    for (const hEl of headerEls) {
      const { folderUri, projectId } = extractHeaderFolderUri(hEl);
      const effectiveUri = selectEffectiveHeaderUri(folderUri, projectId, activeProjectUriById);
      const { hid } = assignHeaderHid(hEl, effectiveUri, projectId);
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
      excludedConversationIds,
      headers,
      capabilities: {
        hasStore: Boolean(s),
        hasProjectService: Boolean(pms),
        projectsReadOk,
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
    const sig = JSON.stringify({
      projects: snap.projects.map((p) => [p.projectId, p.name, p.folderUri]),
      headers: snap.headers.map((h) => [h.hid, h.projectId, h.folderUri, h.childConversationIds]),
      excludedConversationIds: snap.excludedConversationIds,
      conversations: snap.conversations.map((c) => [
        c.id,
        c.title,
        c.projectId,
        c.workspaceUri,
        c.status,
        c.terminationReason,
        c.waiting,
        c.waitingToolName,
        c.notFullyIdle,
        c.hasRunningSubagents,
        c.archived,
        c.stepCount,
        c.lastModifiedMs,
        c.lastGenError,
        c.fromLiveAgent,
        Array.isArray(c.liveUpdateSteps)
          ? c.liveUpdateSteps.map((st) => [String(st?.status || ''), String(st?.title || st?.label || '')])
          : null
      ]),
      capabilities: snap.capabilities
    });
    if (!force && sig === lastEmitSig) return;
    lastEmitSig = sig;
    try {
      const fn = globalThis[TELEMETRY_FN];
      if (typeof fn === 'function') fn(JSON.stringify(snap));
    } catch {}
  }

  function scheduleEmit(delayMs = 250) {
    if (disposed) return;
    if (emitTimer) {
      if (delayMs < 100) {
        clearTimeout(emitTimer);
        emitTimer = null;
      } else {
        return;
      }
    }
    emitTimer = setTimeout(() => {
      emitTimer = null;
      emit(false);
    }, delayMs);
  }

  function ensureBindings() {
    if (!unsubStore) {
      const s = findStore();
      if (s && typeof s.subscribe === 'function') {
        try { unsubStore = s.subscribe(() => scheduleEmit(250)); } catch {}
      }
    }
    if (!unsubProjects) {
      const pms = findProjectService();
      if (pms?.projectsStateProvider && typeof pms.projectsStateProvider.subscribe === 'function') {
        try { unsubProjects = pms.projectsStateProvider.subscribe(() => scheduleEmit(250)); } catch {}
      }
    }
    if (!sidebarObserver && typeof MutationObserver === 'function' && document.body) {
      sidebarObserver = new MutationObserver((records) => {
        if (disposed) return;
        const nav = findSidebarNav();
        const relevant = Array.from(records || []).some((r) => {
          if (!r || !r.target) return false;
          if (r.target.closest?.('[data-agy-ext-root="agy-powertools-mods-sidebar-progress"]')) return false;
          const added = Array.from(r.addedNodes || []);
          const removed = Array.from(r.removedNodes || []);
          const nonOwned = [...added, ...removed].filter((n) => !n.getAttribute?.('data-agy-ext-root') && !n.closest?.('[data-agy-ext-root="agy-powertools-mods-sidebar-progress"]'));
          if (added.length > 0 || removed.length > 0) {
            if (nonOwned.length === 0) return false;
          }
          if (!nav) {
            if (r.type === 'childList') return nonOwned.some(nodeTouchesSidebarOrHeader);
            return nodeTouchesSidebarOrHeader(r.target);
          }
          if (r.target === nav || nav.contains?.(r.target)) return true;
          return nonOwned.some((n) => n === nav || n.contains?.(nav));
        });
        if (!relevant) return;
        const hidChanged = tagVisibleHeaders(cachedProjectUriById);
        scheduleEmit(hidChanged ? 32 : 250);
      });
      try {
        sidebarObserver.observe(document.body, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['data-testid', 'role', 'aria-expanded', 'data-state', 'aria-label', 'data-agy-original-aria-label', 'title', 'style', 'data-index']
        });
      } catch {}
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
}

export const PAGE_WORLD_OBSERVER_EXPRESSION = buildPageWorldObserverExpression(process.platform);

export const PAGE_WORLD_CLEANUP_EXPRESSION = `(() => {
  try { globalThis.__ptmodSpPageDispose?.(); } catch {}
  const nodes = document.querySelectorAll('[data-ptmod-sp-hid]');
  for (const n of nodes) n.removeAttribute('data-ptmod-sp-hid');
})()`;

/**
 * One-shot, Sidecar-authorized Main-World SPA navigation expression.
 * Evaluated strictly on the issuing Hub target after targetId + isolatedContextId + nonce + conversationLookup verification.
 * Uses Antigravity's in-app TanStack Router ONLY — zero full-document reload fallback, zero persistent listener.
 */
export function buildNavigateConversationExpression(conversationId, projectId = '') {
  const cidJson = JSON.stringify(String(conversationId || ''));
  const pidJson = JSON.stringify(String(projectId || ''));
  return `(async () => {
  const cid = ${cidJson};
  const pid = ${pidJson};
  if (!cid) return { ok: false, confirmed: false, method: 'none', reason: 'invalid_conversation_id' };

  function resolveCommittedFiber(fiber) {
    if (!fiber || typeof fiber !== 'object') return null;
    if (!fiber.alternate || typeof fiber.alternate !== 'object') return fiber;
    const findRoot = (start) => {
      let cur = start;
      for (let i = 0; cur && i < 200; i++, cur = cur.return) {
        if (cur.tag === 3 && cur.stateNode && typeof cur.stateNode === 'object' && cur.stateNode.current) {
          return cur;
        }
      }
      return null;
    };
    const rootA = findRoot(fiber);
    if (rootA) return rootA.stateNode.current === rootA ? fiber : fiber.alternate;
    const rootB = findRoot(fiber.alternate);
    if (rootB) return rootB.stateNode.current === rootB ? fiber.alternate : fiber;
    return fiber;
  }

  function fiberOf(el) {
    if (!el || typeof el !== 'object') return null;
    const keys = Object.keys(el);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i].startsWith('__reactFiber$') || keys[i].startsWith('__reactInternalInstance$')) {
        return resolveCommittedFiber(el[keys[i]]);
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

  function isTanStackRouter(v) {
    return Boolean(v && typeof v === 'object' && typeof v.navigate === 'function' && typeof v.buildRouteTree === 'function');
  }

  function findTanStackRouter() {
    const seeds = [
      document.querySelector('[aria-label="Message input"],[data-agy-original-aria-label="Message input"]'),
      document.querySelector('[contenteditable="true"][role="combobox"]'),
      document.querySelector('[contenteditable="true"]'),
      document.querySelector('a[href="/customizations"]'),
      document.querySelector('#root')?.firstElementChild,
      document.body?.firstElementChild
    ];
    const visited = new Set();
    for (const seed of seeds) {
      if (!seed || visited.has(seed)) continue;
      visited.add(seed);
      for (const v of providersOf(seed)) {
        if (isTanStackRouter(v)) return v;
        if (v && isTanStackRouter(v.router)) return v.router;
      }
    }
    return null;
  }

  const router = findTanStackRouter();
  if (!router) {
    return { ok: false, confirmed: false, method: 'none', reason: 'spa_router_unavailable' };
  }

  try {
    const navOpts = pid
      ? { to: '/c/$cascadeId', params: { cascadeId: cid }, search: { project: pid } }
      : { to: '/c/$cascadeId', params: { cascadeId: cid } };
    await router.navigate(navOpts);
    const curPath = String((typeof location !== 'undefined' && location && location.pathname) || '');
    const confirmed = curPath === ('/c/' + encodeURIComponent(cid)) || curPath === ('/c/' + cid);
    return { ok: true, confirmed, method: 'tanstack_router' };
  } catch (err) {
    return {
      ok: false,
      confirmed: false,
      method: 'none',
      reason: 'navigate_error',
      detail: String(err && err.message ? err.message : err || '').slice(0, 180)
    };
  }
})()`;
}

export function resolveHeaderIdentities(probeHeaders, conversationToWorkspace = {}, platform = process.platform, knownProjects = []) {
  const providerByProjectId = new Map();
  for (const p of knownProjects || []) {
    const pid = typeof p?.projectId === 'string' ? p.projectId.trim() : '';
    if (!pid || typeof p?.folderUri !== 'string' || !p.folderUri.trim()) continue;
    const decoded = decodeFileUri(p.folderUri, platform);
    const workspaceKey = normalizeWorkspaceKey(decoded, platform);
    if (!workspaceKey) continue;
    providerByProjectId.set(pid, {
      projectId: pid,
      workspaceKey,
      workspacePath: decoded,
      displayName: p.name || displayNameFromWorkspacePath(decoded, platform),
      tier: 1
    });
  }

  const resolved = new Map();
  for (const item of probeHeaders || []) {
    if (!item || !item.hid) continue;

    // Tier 1a: Canonical folderUri from React Fiber / projectManagementService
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

    // Tier 1b: Retained/current canonical provider inventory by projectId (binds to actual emitted hid before Tier-2 fallback)
    const pid = typeof item.projectId === 'string' ? item.projectId.trim() : '';
    if (pid && providerByProjectId.has(pid)) {
      const prov = providerByProjectId.get(pid);
      resolved.set(item.hid, {
        hid: item.hid,
        ...prov,
        tier: 1,
        fromProviderFallback: true
      });
      continue;
    }

    // Tier 2: Strictly consistent mapped child conversations (zero display-name fallback)
    const childKeys = new Set();
    const childIds = Array.isArray(item.childConversationIds) ? item.childConversationIds : [];
    for (const cid of childIds) {
      if (typeof cid !== 'string' || !cid) continue;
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

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function validateAndProjectTelemetry(msg) {
  if (!isPlainObject(msg) || msg.kind !== 'telemetry_snapshot') return null;
  for (const forbidden of MUTATION_ONLY_KEYS) {
    if (Object.hasOwn(msg, forbidden)) return null;
  }

  if (msg.projects !== undefined && !Array.isArray(msg.projects)) return null;
  if (msg.conversations !== undefined && !Array.isArray(msg.conversations)) return null;
  if (msg.excludedConversationIds !== undefined && !Array.isArray(msg.excludedConversationIds)) return null;
  if (msg.headers !== undefined && !Array.isArray(msg.headers)) return null;
  if (msg.capabilities !== undefined && !isPlainObject(msg.capabilities)) return null;

  const excludedConversationIds = [];
  for (const cid of msg.excludedConversationIds || []) {
    if (typeof cid !== 'string') return null;
    if (cid.trim()) excludedConversationIds.push(cid.trim().slice(0, 200));
  }

  const projects = [];
  for (const p of msg.projects || []) {
    if (!isPlainObject(p) || typeof p.folderUri !== 'string') return null;
    projects.push({
      projectId: typeof p.projectId === 'string' ? p.projectId.slice(0, 160) : '',
      name: typeof p.name === 'string' ? p.name.slice(0, 200) : '',
      folderUri: p.folderUri.slice(0, 1024)
    });
  }

  const headers = [];
  for (const h of msg.headers || []) {
    if (!isPlainObject(h) || typeof h.hid !== 'string' || !h.hid.trim()) return null;
    if (h.projectId !== undefined && typeof h.projectId !== 'string') return null;
    if (h.folderUri !== undefined && typeof h.folderUri !== 'string') return null;
    if (h.childConversationIds !== undefined && !Array.isArray(h.childConversationIds)) return null;
    const childConversationIds = [];
    for (const cid of h.childConversationIds || []) {
      if (typeof cid !== 'string') return null;
      if (cid.trim()) childConversationIds.push(cid.trim().slice(0, 200));
    }
    headers.push({
      hid: h.hid.trim().slice(0, 128),
      projectId: typeof h.projectId === 'string' ? h.projectId.slice(0, 160) : '',
      folderUri: typeof h.folderUri === 'string' ? h.folderUri.slice(0, 1024) : '',
      childConversationIds
    });
  }

  const conversations = [];
  for (const c of msg.conversations || []) {
    if (!isPlainObject(c) || typeof c.id !== 'string' || !c.id.trim()) return null;
    let liveUpdateSteps = null;
    if (c.liveUpdateSteps !== undefined && c.liveUpdateSteps !== null) {
      if (!Array.isArray(c.liveUpdateSteps)) return null;
      liveUpdateSteps = [];
      for (const st of c.liveUpdateSteps) {
        if (!isPlainObject(st)) return null;
        liveUpdateSteps.push({
          title: typeof st.title === 'string' ? st.title.slice(0, 300) : (typeof st.label === 'string' ? st.label.slice(0, 300) : ''),
          status: typeof st.status === 'string' ? st.status.slice(0, 40) : 'pending'
        });
      }
    }
    conversations.push({
      id: c.id.trim().slice(0, 200),
      title: typeof c.title === 'string' ? c.title.slice(0, 200) : c.id.trim().slice(0, 200),
      projectId: typeof c.projectId === 'string' ? c.projectId.slice(0, 160) : '',
      workspaceUri: typeof c.workspaceUri === 'string' ? c.workspaceUri.slice(0, 1024) : '',
      status: Number.isFinite(Number(c.status)) ? Number(c.status) : 0,
      terminationReason: Number.isInteger(c.terminationReason) ? c.terminationReason : null,
      waiting: Boolean(c.waiting),
      waitingToolName: typeof c.waitingToolName === 'string' ? c.waitingToolName.slice(0, 120) : '',
      notFullyIdle: Boolean(c.notFullyIdle),
      hasRunningSubagents: Boolean(c.hasRunningSubagents),
      archived: Boolean(c.archived),
      stepCount: Number.isFinite(Number(c.stepCount)) ? Number(c.stepCount) : 0,
      lastModifiedMs: Number.isFinite(Number(c.lastModifiedMs)) && Number(c.lastModifiedMs) >= 0 ? Number(c.lastModifiedMs) : 0,
      liveUpdateSteps,
      lastGenError: typeof c.lastGenError === 'string' ? c.lastGenError.slice(0, 300) : '',
      fromLiveAgent: Boolean(c.fromLiveAgent)
    });
  }

  const rawCaps = msg.capabilities || {};
  const capabilities = {
    hasStore: Boolean(rawCaps.hasStore),
    hasProjectService: Boolean(rawCaps.hasProjectService),
    projectsReadOk: Boolean(rawCaps.projectsReadOk),
    hasAgentState: Boolean(rawCaps.hasAgentState),
    storeSubscribed: Boolean(rawCaps.storeSubscribed),
    projectsSubscribed: Boolean(rawCaps.projectsSubscribed),
    agentSubscribed: Boolean(rawCaps.agentSubscribed),
    fallbackPolling: Boolean(rawCaps.fallbackPolling)
  };

  return {
    projects,
    conversations,
    excludedConversationIds,
    headers,
    capabilities,
    capturedAtMs: Number.isFinite(msg.capturedAtMs) ? msg.capturedAtMs : Date.now()
  };
}

export function createTelemetryRouter({ expectedTargetId, onTelemetry }) {
  return {
    handleBindingCall({ targetId, payload }) {
      if (targetId !== expectedTargetId) return false;
      let msg;
      try { msg = JSON.parse(String(payload || '')); } catch { return false; }
      const projected = validateAndProjectTelemetry(msg);
      if (!projected) return false;
      try {
        onTelemetry?.({ targetId, ...projected });
      } catch {
        return false;
      }
      return true;
    }
  };
}

export function createBindingActionRouter({
  expectedTargetId,
  expectedContextId,
  expectedNonce,
  getMappingRevision = null,
  resolveHid,
  resolveConversation,
  onValidAction,
  onNavigate = null
}) {
  return {
    handleBindingCall({ targetId, executionContextId, payload }) {
      if (targetId !== expectedTargetId) return false;
      if (executionContextId !== expectedContextId) return false;

      let msg;
      try { msg = JSON.parse(String(payload || '')); } catch { return false; }
      if (!isPlainObject(msg)) return false;
      if (typeof msg.nonce !== 'string' || !expectedNonce) return false;
      const a = Buffer.from(msg.nonce, 'utf8');
      const b = Buffer.from(expectedNonce, 'utf8');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;

      if (!ALLOWED_CDP_ACTIONS.has(msg.type)) return false;

      if (msg.type === 'navigate_conversation') {
        const cid = typeof msg.conversationId === 'string' ? msg.conversationId.trim() : '';
        const expectedKey = typeof msg.expectedWorkspaceKey === 'string' ? msg.expectedWorkspaceKey.trim() : '';
        if (!cid || !isValidConversationId(cid) || !expectedKey) return false;
        const hit = resolveConversation?.(cid);
        if (!hit || hit.workspaceKey !== expectedKey) return false;
        onNavigate?.({
          type: 'navigate_conversation',
          targetId: expectedTargetId,
          conversationId: cid,
          projectId: String(hit.projectId || ''),
          workspaceKey: hit.workspaceKey
        });
        return true;
      }

      let workspacePath = '';
      let workspaceKey = '';
      if (msg.type !== 'update_settings') {
        const expectedKey = typeof msg.expectedWorkspaceKey === 'string' ? msg.expectedWorkspaceKey.trim() : '';
        if (!expectedKey) return false;

        if (msg.hid) {
          if (typeof getMappingRevision === 'function') {
            if (!Number.isInteger(msg.mappingRevision) || msg.mappingRevision !== getMappingRevision()) {
              return false;
            }
          }
          const hit = resolveHid?.(msg.hid);
          if (!hit?.workspacePath || hit.workspaceKey === UNBOUND_WORKSPACE_KEY || hit.workspaceKey !== expectedKey) {
            return false;
          }
          workspacePath = hit.workspacePath;
          workspaceKey = hit.workspaceKey;
        } else if (msg.conversationId) {
          const cid = typeof msg.conversationId === 'string' ? msg.conversationId.trim() : '';
          if (!cid || !isValidConversationId(cid)) return false;
          const hit = resolveConversation?.(cid);
          if (!hit || hit.workspaceKey !== expectedKey) return false;
          if (hit.workspaceKey === UNBOUND_WORKSPACE_KEY) {
            if (!TASK_CONV_ACTIONS.has(msg.type)) return false;
            workspaceKey = UNBOUND_WORKSPACE_KEY;
            workspacePath = '';
          } else {
            if (!hit.workspacePath) return false;
            workspaceKey = hit.workspaceKey;
            workspacePath = hit.workspacePath;
          }
        } else {
          return false;
        }
      }

      const sanitized = {
        type: msg.type,
        workspacePath,
        ...(workspaceKey ? { workspaceKey } : {}),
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

export function isValidLoopbackDebuggerUrl(wsUrl, expectedPort, expectedHost = '127.0.0.1') {
  if (typeof wsUrl !== 'string' || !wsUrl.trim()) return false;
  if (!Number.isInteger(expectedPort) || expectedPort < 1 || expectedPort > 65535) return false;
  if (expectedHost !== '127.0.0.1' && expectedHost !== '[::1]') return false;
  try {
    const u = new URL(wsUrl);
    if (u.protocol !== 'ws:') return false;
    if (u.hostname !== expectedHost) return false;
    if (Number(u.port) !== expectedPort) return false;
    if (!u.pathname.startsWith('/devtools/page/') || u.pathname.length <= '/devtools/page/'.length) return false;
    return true;
  } catch {
    return false;
  }
}

const HUB_TITLE_RE = /(?:(?:^| - |\(\d+\) )Antigravity(?:\s*(?:\([^)]+\)|\[[^\]]+\]))?|(?:\s|^)(?:\((?:SSH|WSL):\s*[^)]+\)|\[(?:SSH|WSL):\s*[^\]]+\]))$/;
const HUB_PATH_RE = /^\/(?:c\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}|powertools|customizations|automations)(?:\/|$)/;
const AUTH_SCREEN_PATH_RE = /^\/(?:onboarding|login|signin|welcome)(?:\/|$)/;

function matchesHubTargetMetadata(target, url) {
  return HUB_TITLE_RE.test(String(target?.title || ''))
    || HUB_PATH_RE.test(url.pathname)
    || AUTH_SCREEN_PATH_RE.test(url.pathname);
}

export function buildHubVerificationExpression(expectedOrigin) {
  const originJson = JSON.stringify(String(expectedOrigin || ''));
  return `(() => {
  try {
    if (typeof location === 'undefined' || location.origin !== ${originJson}) return false;
    return Boolean(
      globalThis.electronNative
      || globalThis.sshRemote
      || globalThis.createFileRoute
      || (typeof document !== 'undefined' && document.querySelector?.('[data-testid="conversation-list-sidebar"],[data-testid="sidebar-navigation-items"]'))
    );
  } catch {
    return false;
  }
})()`;
}

export function isHubPageTarget(target, expectedPort = null, expectedHost = '127.0.0.1') {
  if (!target || target.type !== 'page' || typeof target.webSocketDebuggerUrl !== 'string') return false;
  if (expectedPort !== null && !isValidLoopbackDebuggerUrl(target.webSocketDebuggerUrl, expectedPort, expectedHost)) {
    return false;
  }
  try {
    const u = new URL(target.url || '');
    if (u.username || u.password) return false;
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) return false;
    // Pre-2.40 Antigravity Hub used https:// loopback; 2.40+ uses http:// on a dynamic port
    if (u.protocol === 'https:') return true;
    if (u.protocol === 'http:') {
      const p = Number(u.port);
      if (!Number.isInteger(p) || p < 1 || p > 65535) return false;
      return matchesHubTargetMetadata(target, u);
    }
    return false;
  } catch {
    return false;
  }
}

export async function discoverHubTargets(port, { fetchImpl = fetch, host = '127.0.0.1', timeoutMs = 3000 } = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return [];
  const res = await fetchImpl(`http://${host}:${port}/json/list`, {
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const targets = await res.json();
  if (!Array.isArray(targets)) return [];
  return targets.filter((t) => isHubPageTarget(t, port, host));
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
        for (const fn of listeners) {
          try { fn(msg); } catch { /* contain synchronous listener errors */ }
        }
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

const RENDERER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'sidebar-renderer.js');

export function readRendererStamp(rendererPath = RENDERER_PATH) {
  try {
    const st = fs.statSync(rendererPath);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return '';
  }
}

function buildIsolatedBootstrapSource(bridgeNonce, rendererPath = RENDERER_PATH) {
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
  onDiagnostic = null,
  pollIntervalMs = 5000,
  heartbeatIntervalMs = HEARTBEAT_INTERVAL_MS,
  findPortFile = findDevToolsActivePortFile,
  readPort = (portFile) => Number(fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0]),
  discoverTargets = discoverHubTargets,
  connectSocket = connectCdpSocket
} = {}) {
  const attached = new Map();
  let pollTimer = null;
  let heartbeatTimer = null;
  let pollInFlight = null;
  let stopped = false;
  let status = { connected: false, targets: 0, reason: 'initializing', capabilities: null };

  function setStatus(next) {
    const changed = status.connected !== next.connected || status.targets !== next.targets || status.reason !== next.reason;
    status = next;
    if (changed) onStatusChange?.(status);
  }

  async function detachTarget(targetId, sendCleanup = true, expectedEntry = null) {
    const entry = attached.get(targetId);
    if (!entry) return;
    if (expectedEntry && entry !== expectedEntry) return;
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
    if (!entry || !fullSnap || attached.get(entry.targetId) !== entry) return;
    const payload = buildRendererPayload(entry.headerMap, entry.mappingRevision, fullSnap);
    try {
      await entry.client.send('Runtime.evaluate', {
        contextId: entry.isolatedContextId,
        expression: `globalThis.__ptmodSpApplySnapshot?.(${JSON.stringify(payload)})`
      });
    } catch {
      await detachTarget(entry.targetId, false, entry);
    }
  }

  async function attachTarget(target, snapshotProvider, expectedPort, expectedHost = '127.0.0.1') {
    if (!isValidLoopbackDebuggerUrl(target.webSocketDebuggerUrl, expectedPort, expectedHost)) {
      throw new Error('Rejected non-loopback or unexpected CDP debugger WebSocket URL');
    }
    const client = await connectSocket(target.webSocketDebuggerUrl);
    let unsubEvent = null;
    let emittedTelemetry = false;
    let entry = null;

    try {
      await client.send('Page.enable');
      await client.send('Runtime.enable');

      // Verify this loopback page is a genuine Antigravity Hub before injecting any world or bindings
      let expectedOrigin = '';
      try { expectedOrigin = new URL(target.url || '').origin; } catch {}
      if (!expectedOrigin) {
        throw new Error('Invalid target origin');
      }
      const verifyRes = await client.send('Runtime.evaluate', {
        expression: buildHubVerificationExpression(expectedOrigin),
        returnByValue: true
      });
      if (verifyRes?.exceptionDetails || verifyRes?.result?.value !== true) {
        throw new Error('Rejected non-Hub loopback target');
      }

      const tree = await client.send('Page.getFrameTree');
      const frameId = tree?.frameTree?.frame?.id || '';
      if (!frameId) {
        throw new Error('No main frameId');
      }

      const isolated = await client.send('Page.createIsolatedWorld', {
        frameId,
        worldName: ISOLATED_WORLD_NAME,
        grantUniveralAccess: false
      });
      const isolatedContextId = isolated?.executionContextId || 0;
      if (!isolatedContextId) {
        throw new Error('Failed to create isolated world');
      }

      const bridgeNonce = crypto.randomBytes(16).toString('hex');
      await client.send('Runtime.addBinding', { name: TELEMETRY_BINDING_NAME });
      await client.send('Runtime.addBinding', { name: ACTION_BINDING_NAME, executionContextId: isolatedContextId });

      entry = {
        targetId: target.id,
        wsUrl: target.webSocketDebuggerUrl,
        client,
        isolatedContextId,
        bridgeNonce,
        headerMap: new Map(),
        knownHeaderMap: new Map(),
        knownProjects: [],
        headerMapSig: '',
        mappingRevision: 0,
        capabilities: null
      };

      const telemetryRouter = createTelemetryRouter({
        expectedTargetId: target.id,
        onTelemetry: (snap) => {
          entry.capabilities = snap.capabilities || null;
          // Pre-seed deterministic hids for all known projects (including offscreen projects below the fold),
          // retain the last successful provider project inventory across failed reads, clear provider-derived
          // aliases and inventory on an authoritative empty project-provider read, and preserve Tier-1
          // canonical identities over conflicting Tier-2 child-conversation fallbacks.
          const { knownHeaderMap, knownProjects, combinedMap, resolvedHeaders } = reconcileTelemetryHeaderState(
            entry.knownHeaderMap,
            snap,
            getConversationMap?.() || {},
            process.platform,
            entry.knownProjects
          );
          entry.knownHeaderMap = knownHeaderMap;
          entry.knownProjects = knownProjects;

          const nextSig = JSON.stringify([...combinedMap.entries()].map(([h, m]) => [h, m.workspaceKey]).sort());
          if (nextSig !== entry.headerMapSig) {
            entry.headerMapSig = nextSig;
            entry.mappingRevision += 1;
          }
          entry.headerMap = combinedMap;
          emittedTelemetry = true;
          onTelemetry?.(target.id, { ...snap, projects: knownProjects, resolvedHeaders });
          if (typeof snapshotProvider === 'function') {
            void pushToTarget(entry, snapshotProvider());
          }
        }
      });

      const actionRouter = createBindingActionRouter({
        expectedTargetId: target.id,
        expectedContextId: isolatedContextId,
        expectedNonce: bridgeNonce,
        getMappingRevision: () => entry.mappingRevision,
        resolveHid: (hid) => entry.headerMap.get(hid) || null,
        resolveConversation: (cid) => resolveWorkspaceForConversation?.(cid) || null,
        onValidAction: (act) => onAction?.(act),
        onNavigate: (nav) => {
          void (async () => {
            if (attached.get(target.id) !== entry) return;
            try {
              const evalRes = await entry.client.send('Runtime.evaluate', {
                expression: buildNavigateConversationExpression(nav.conversationId, nav.projectId),
                returnByValue: true,
                awaitPromise: true
              });
              const val = evalRes?.result?.value;
              if (!val?.ok) {
                onDiagnostic?.({
                  code: 'cdp_navigate_failed',
                  targetId: target.id,
                  conversationId: nav.conversationId,
                  reason: String(val?.reason || evalRes?.exceptionDetails?.text || 'unknown')
                });
              } else if (!val.confirmed) {
                onDiagnostic?.({
                  code: 'cdp_navigate_unconfirmed',
                  targetId: target.id,
                  conversationId: nav.conversationId,
                  method: String(val.method || '')
                });
              }
            } catch (err) {
              onDiagnostic?.({
                code: 'cdp_navigate_error',
                targetId: target.id,
                conversationId: nav.conversationId,
                detail: err?.message || String(err)
              });
            }
          })();
        }
      });

      unsubEvent = client.onEvent((msg) => {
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
          void detachTarget(target.id, false, entry);
        }
      });

      // Inject Isolated-World renderer first, then Page-World read-only observer (emits initial snapshot)
      const initialStamp = readRendererStamp();
      const isoEval = await client.send('Runtime.evaluate', {
        contextId: isolatedContextId,
        expression: buildIsolatedBootstrapSource(bridgeNonce)
      });
      if (isoEval?.exceptionDetails) {
        throw new Error(isoEval.exceptionDetails.text || 'Isolated bootstrap evaluation failed');
      }
      entry.rendererStamp = initialStamp;

      const pageEval = await client.send('Runtime.evaluate', {
        expression: PAGE_WORLD_OBSERVER_EXPRESSION
      });
      if (pageEval?.exceptionDetails) {
        throw new Error(pageEval.exceptionDetails.text || 'Page observer bootstrap evaluation failed');
      }

      client.ws?.addEventListener?.('close', () => {
        if (attached.get(target.id) === entry) {
          attached.delete(target.id);
          onTargetDisconnected?.(target.id);
          if (attached.size === 0 && status.connected) {
            setStatus({ connected: false, targets: 0, reason: 'disconnected', capabilities: null });
          }
        }
      });

      attached.set(target.id, entry);
    } catch (err) {
      try { unsubEvent?.(); } catch {}
      if (entry && attached.get(target.id) === entry) {
        attached.delete(target.id);
      }
      if (emittedTelemetry) {
        try { onTargetDisconnected?.(target.id); } catch {}
      }
      try { client.close(); } catch {}
      throw err;
    }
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
        await detachTarget(entry.targetId, false, entry);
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
    if (pollInFlight) return pollInFlight;
    pollInFlight = (async () => {
      const portFile = findPortFile();
      if (!portFile) {
        for (const id of [...attached.keys()]) await detachTarget(id, false);
        setStatus({ connected: false, targets: 0, reason: 'no_devtools_port_file', capabilities: null });
        return;
      }

      let port = 0;
      try {
        port = Number(readPort(portFile));
      } catch {
        setStatus({ connected: false, targets: 0, reason: 'port_file_unreadable', capabilities: null });
        return;
      }
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        setStatus({ connected: false, targets: 0, reason: 'invalid_cdp_port', capabilities: null });
        return;
      }

      let hubs;
      try {
        hubs = await discoverTargets(port, { host: '127.0.0.1', timeoutMs: 3000 });
      } catch {
        for (const id of [...attached.keys()]) await detachTarget(id, false);
        setStatus({ connected: false, targets: 0, reason: 'cdp_unreachable', capabilities: null });
        return;
      }

      const hubIds = new Set(hubs.map((t) => t.id));
      for (const id of [...attached.keys()]) {
        if (!hubIds.has(id)) await detachTarget(id, true);
      }

      const latestRendererStamp = readRendererStamp();
      for (const target of hubs) {
        const cur = attached.get(target.id);
        if (cur && cur.wsUrl === target.webSocketDebuggerUrl) {
          if (latestRendererStamp && cur.rendererStamp && cur.rendererStamp !== latestRendererStamp) {
            let source = '';
            try {
              source = buildIsolatedBootstrapSource(cur.bridgeNonce);
            } catch {
              continue;
            }
            try {
              await cur.client.send('Runtime.evaluate', {
                contextId: cur.isolatedContextId,
                expression: source
              });
              cur.rendererStamp = latestRendererStamp;
            } catch {
              await detachTarget(target.id, false, cur);
            }
          }
          continue;
        }
        if (cur) await detachTarget(target.id, true, cur);
        try {
          await attachTarget(target, snapshotProvider, port, '127.0.0.1');
        } catch {}
      }

      const firstCaps = [...attached.values()].find((e) => e.capabilities)?.capabilities || null;
      setStatus({
        connected: attached.size > 0,
        targets: attached.size,
        reason: attached.size > 0 ? 'connected' : 'no_hub_targets',
        capabilities: firstCaps
      });
      try {
        await pushNow(snapshotProvider);
      } catch { /* transient snapshot errors retry on next poll */ }
    })().finally(() => {
      pollInFlight = null;
    });
    return pollInFlight;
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
      void pollOnce(snapshotProvider).catch(() => {});
      pollTimer = setInterval(() => { void pollOnce(snapshotProvider).catch(() => {}); }, pollIntervalMs);
      pollTimer.unref?.();
      heartbeatTimer = setInterval(() => { void sendHeartbeats().catch(() => {}); }, heartbeatIntervalMs);
      heartbeatTimer.unref?.();
    },
    pollOnce,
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
