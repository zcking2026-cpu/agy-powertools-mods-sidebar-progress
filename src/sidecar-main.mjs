import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  UNBOUND_WORKSPACE_KEY,
  decodeFileUri,
  displayNameFromWorkspacePath,
  getAntigravityDataDir,
  getPluginDataDir,
  normalizeWorkspaceKey
} from './paths.mjs';
import {
  DEFAULT_SETTINGS,
  appendDiagnostic,
  applyOverrideAction,
  readOverrides,
  updateOverrides
} from './overrides-store.mjs';
import { createStepReader, normalizeNativeSteps } from './step-reader.mjs';
import { createGitInspector } from './git-inspector.mjs';
import { collectAllWorkspaces, createHostWorkspaceScanner } from './workspace-inventory.mjs';
import { TERMINATION_COMPLETE_REASONS } from './status-classifier.mjs';
import { buildSharedSnapshot } from './view-model.mjs';
import { startAuxPaneServer } from './aux-pane-server.mjs';
import { createCdpController } from './cdp-client.mjs';

function buildLiveStepInfo(liveUpdateSteps, updatedAtMs) {
  if (!Array.isArray(liveUpdateSteps) || liveUpdateSteps.length === 0) return null;
  const normalized = normalizeNativeSteps(liveUpdateSteps);
  if (normalized.totalSteps === 0) return null;
  return {
    scanStatus: 'found',
    source: 'update_steps',
    ...normalized,
    trailingError: { hasError: false, message: '' },
    staleSteps: false,
    updatedAtMs: updatedAtMs || Date.now(),
    lastTranscriptMs: updatedAtMs || Date.now()
  };
}

function mergeConversationRecords(existing, candidate) {
  if (!existing) return candidate;

  // Choose summary metadata by freshest timestamp independently of active-agent provenance
  const candNewerSummary = (candidate.lastModifiedMs || 0) >= (existing.lastModifiedMs || 0);
  const summarySrc = candNewerSummary ? candidate : existing;
  const fallbackSrc = candNewerSummary ? existing : candidate;

  // Active-agent provenance (`fromLiveAgent: true`) takes precedence for live execution fields over Redux-only duplicates
  let liveSrc;
  if (existing.fromLiveAgent && !candidate.fromLiveAgent) {
    liveSrc = existing;
  } else if (candidate.fromLiveAgent && !existing.fromLiveAgent) {
    liveSrc = candidate;
  } else if ((candidate.lastModifiedMs || 0) > (existing.lastModifiedMs || 0)) {
    liveSrc = candidate;
  } else if ((existing.lastModifiedMs || 0) > (candidate.lastModifiedMs || 0)) {
    liveSrc = existing;
  } else {
    liveSrc = (candidate.liveStepInfo && !existing.liveStepInfo) || (candidate.waiting && !existing.waiting)
      ? candidate
      : existing;
  }

  const realSummaryKey = summarySrc.workspaceKey && summarySrc.workspaceKey !== UNBOUND_WORKSPACE_KEY ? summarySrc.workspaceKey : '';
  const realFallbackKey = fallbackSrc.workspaceKey && fallbackSrc.workspaceKey !== UNBOUND_WORKSPACE_KEY ? fallbackSrc.workspaceKey : '';
  const resolvedWorkspaceKey = realSummaryKey || realFallbackKey || summarySrc.workspaceKey || fallbackSrc.workspaceKey || '';
  const resolvedWorkspacePath = resolvedWorkspaceKey === UNBOUND_WORKSPACE_KEY
    ? ''
    : (summarySrc.workspacePath || fallbackSrc.workspacePath || '');

  return {
    ...summarySrc,
    title: (summarySrc.title && summarySrc.title !== summarySrc.id) ? summarySrc.title : (fallbackSrc.title || summarySrc.id),
    projectId: summarySrc.projectId || fallbackSrc.projectId || '',
    workspaceUri: summarySrc.workspaceUri || fallbackSrc.workspaceUri || '',
    workspaceKey: resolvedWorkspaceKey,
    workspacePath: resolvedWorkspacePath,
    status: liveSrc.status,
    terminationReason: liveSrc.terminationReason ?? fallbackSrc.terminationReason ?? null,
    waiting: Boolean(liveSrc.waiting),
    waitingToolName: liveSrc.waitingToolName || '',
    notFullyIdle: Boolean(liveSrc.notFullyIdle),
    hasRunningSubagents: Boolean(liveSrc.hasRunningSubagents),
    liveUpdateSteps: liveSrc.liveUpdateSteps || null,
    ...(liveSrc.liveStepInfo ? { liveStepInfo: liveSrc.liveStepInfo } : {}),
    lastGenError: liveSrc.lastGenError || '',
    fromLiveAgent: Boolean(existing.fromLiveAgent || candidate.fromLiveAgent)
  };
}

export function mergeTelemetryAndDiskState({
  telemetryList = [],
  hostScanned = { workspaces: [], conversationToWorkspace: {}, scannedConversations: [] },
  stepReader = null,
  overrides = {},
  onScheduleDeepScan = null
} = {}) {
  const cdpDiscovered = [];
  const convToWorkspace = {};
  for (const [cid, wsKey] of Object.entries(hostScanned.conversationToWorkspace || {})) {
    if (cid && wsKey && wsKey !== UNBOUND_WORKSPACE_KEY) {
      convToWorkspace[cid] = wsKey;
    }
  }
  const mergedConvsById = new Map();
  const excludedIds = new Set();

  const diskConvById = new Map();
  for (const dc of hostScanned.scannedConversations || []) {
    if (dc?.id) diskConvById.set(String(dc.id), dc);
  }

  // First pass: collect projects, resolved headers, header child mappings, and excluded child/internal IDs
  for (const tele of telemetryList) {
    for (const exId of tele.excludedConversationIds || []) {
      if (typeof exId === 'string' && exId) excludedIds.add(exId);
    }
    const headerByHid = new Map();
    for (const hdr of tele.resolvedHeaders || []) {
      if (hdr?.workspaceKey && hdr.workspaceKey !== UNBOUND_WORKSPACE_KEY && hdr?.workspacePath) {
        headerByHid.set(hdr.hid, hdr);
        cdpDiscovered.push({
          workspaceKey: hdr.workspaceKey,
          workspacePath: hdr.workspacePath,
          displayName: hdr.displayName || displayNameFromWorkspacePath(hdr.workspacePath) || hdr.workspaceKey
        });
      }
    }
    for (const rawHdr of tele.headers || []) {
      const resolved = headerByHid.get(rawHdr?.hid);
      if (resolved?.workspaceKey && resolved.workspaceKey !== UNBOUND_WORKSPACE_KEY && Array.isArray(rawHdr.childConversationIds)) {
        for (const childId of rawHdr.childConversationIds) {
          if (childId && !convToWorkspace[childId]) {
            convToWorkspace[childId] = resolved.workspaceKey;
          }
        }
      }
    }
    for (const proj of tele.projects || []) {
      if (!proj?.folderUri) continue;
      const decoded = decodeFileUri(proj.folderUri);
      const key = normalizeWorkspaceKey(decoded);
      if (key) {
        cdpDiscovered.push({
          workspaceKey: key,
          workspacePath: decoded,
          displayName: proj.name || displayNameFromWorkspacePath(decoded) || key
        });
      }
    }
    // Pre-collect conversation workspace bindings from every Hub target before merging rows (F-004)
    for (const conv of tele.conversations || []) {
      const cid = String(conv?.id || '').trim();
      if (!cid || !conv.workspaceUri) continue;
      const decoded = decodeFileUri(conv.workspaceUri);
      const wsKey = normalizeWorkspaceKey(decoded);
      if (wsKey) {
        if (!convToWorkspace[cid]) convToWorkspace[cid] = wsKey;
        cdpDiscovered.push({
          workspaceKey: wsKey,
          workspacePath: decoded,
          displayName: displayNameFromWorkspacePath(decoded) || wsKey
        });
      }
    }
  }

  // Second pass: collect & merge CDP telemetry conversations (preserving active-agent provenance)
  for (const tele of telemetryList) {
    for (const conv of tele.conversations || []) {
      const cid = String(conv?.id || '').trim();
      if (!cid || excludedIds.has(cid) || /autocommit/i.test(cid)) continue;
      let realWsKey = '';
      if (conv.workspaceUri) {
        const decoded = decodeFileUri(conv.workspaceUri);
        const k = normalizeWorkspaceKey(decoded);
        if (k && k !== UNBOUND_WORKSPACE_KEY) {
          realWsKey = k;
          cdpDiscovered.push({
            workspaceKey: k,
            workspacePath: decoded,
            displayName: displayNameFromWorkspacePath(decoded) || k
          });
        }
      }
      if (!realWsKey && convToWorkspace[cid] && convToWorkspace[cid] !== UNBOUND_WORKSPACE_KEY) {
        realWsKey = convToWorkspace[cid];
      }
      const wsKey = realWsKey || UNBOUND_WORKSPACE_KEY;
      if (realWsKey) {
        convToWorkspace[cid] = realWsKey;
      }

      const liveStepInfo = buildLiveStepInfo(conv.liveUpdateSteps, conv.lastModifiedMs || tele.capturedAtMs);
      const candidate = {
        ...conv,
        workspaceKey: wsKey,
        ...(wsKey === UNBOUND_WORKSPACE_KEY ? { workspacePath: '' } : {}),
        ...(liveStepInfo ? { liveStepInfo } : {})
      };
      mergedConvsById.set(cid, mergeConversationRecords(mergedConvsById.get(cid), candidate));
    }
  }

  // 2. Supplement with zero-write local host DB conversations (respecting excludedIds)
  for (const conv of hostScanned.scannedConversations || []) {
    const cid = String(conv?.id || '').trim();
    if (!cid || excludedIds.has(cid) || /autocommit/i.test(cid) || mergedConvsById.has(cid)) continue;
    const realWsKey = (conv.workspaceKey && conv.workspaceKey !== UNBOUND_WORKSPACE_KEY ? conv.workspaceKey : '')
      || (convToWorkspace[cid] && convToWorkspace[cid] !== UNBOUND_WORKSPACE_KEY ? convToWorkspace[cid] : '');
    if (realWsKey) {
      mergedConvsById.set(cid, { ...conv, workspaceKey: realWsKey });
    } else if (conv.workspaceKey === UNBOUND_WORKSPACE_KEY) {
      mergedConvsById.set(cid, { ...conv, workspaceKey: UNBOUND_WORKSPACE_KEY, workspacePath: '' });
    }
  }

  // 3. Supplement annotation-only conversations that have brain/<cid> artifacts (respecting excludedIds)
  if (stepReader) {
    for (const [cid, wsKey] of Object.entries(hostScanned.conversationToWorkspace || {})) {
      if (!cid || !wsKey || wsKey === UNBOUND_WORKSPACE_KEY || excludedIds.has(cid) || /autocommit/i.test(cid) || mergedConvsById.has(cid)) continue;
      const probe = stepReader.readConversationSteps(cid);
      if (probe.scanStatus !== 'missing') {
        mergedConvsById.set(cid, {
          id: cid,
          title: cid,
          workspaceKey: wsKey,
          status: 1,
          hasHistory: true,
          lastModifiedMs: probe.lastTranscriptMs || probe.updatedAtMs || 0
        });
      }
    }
  }

  const discoveredWorkspaces = collectAllWorkspaces({ overrides, cdpDiscovered, hostScanned });
  discoveredWorkspaces.delete(UNBOUND_WORKSPACE_KEY);
  const nativeConversationsByWorkspace = new Map();
  const stepInfoByConversationId = new Map();
  const conversationLookupById = new Map();

  for (const conv of mergedConvsById.values()) {
    let stepRes = null;
    if (!conv.liveStepInfo && stepReader) {
      stepRes = stepReader.readConversationSteps(conv.id);
      stepInfoByConversationId.set(conv.id, stepRes);
      if (stepRes.scanStatus === 'budget_exhausted' && !stepRes.deepAttempted && typeof onScheduleDeepScan === 'function') {
        onScheduleDeepScan(conv.id);
      }
    }

    // F-006: Merge eligible SQLite generation error into matching idle rows (use actual waiting/running signals, not mere view attachment)
    const isLiveNow = Boolean(
      conv.waiting
      || conv.notFullyIdle
      || conv.hasRunningSubagents
      || conv.status === 2
      || conv.status === 3
      || conv.status === 4
    );
    if (!isLiveNow && !conv.lastGenError && !TERMINATION_COMPLETE_REASONS.has(conv.terminationReason)) {
      const diskConv = diskConvById.get(conv.id);
      if (diskConv?.lastGenError) {
        const txOutcome = stepRes || (stepReader ? stepReader.readConversationSteps(conv.id) : null);
        const newerSuccess = Boolean(
          txOutcome?.hasCompletionEvidence && (txOutcome.lastTranscriptMs || 0) > (diskConv.lastModifiedMs || 0)
        );
        if (!newerSuccess) {
          conv.lastGenError = diskConv.lastGenError;
        }
      }
    }

    const list = nativeConversationsByWorkspace.get(conv.workspaceKey) || [];
    list.push(conv);
    nativeConversationsByWorkspace.set(conv.workspaceKey, list);

    const resolvedWsPath = conv.workspaceKey === UNBOUND_WORKSPACE_KEY
      ? ''
      : (discoveredWorkspaces.get(conv.workspaceKey)?.workspacePath
        || overrides?.registeredWorkspaces?.[conv.workspaceKey]?.workspacePath
        || conv.workspacePath
        || conv.workspaceKey);
    conversationLookupById.set(conv.id, {
      workspaceKey: conv.workspaceKey,
      workspacePath: resolvedWsPath,
      projectId: String(conv.projectId || '')
    });
  }

  return {
    discoveredWorkspaces,
    nativeConversationsByWorkspace,
    stepInfoByConversationId,
    convToWorkspace,
    conversationLookupById
  };
}

export async function startSidecar(opts = {}) {
  const dataDir = opts.dataDir || getPluginDataDir();
  const appDataDir = opts.appDataDir || getAntigravityDataDir();
  const readOverridesOpts = opts.readOverridesOpts || {};
  const gitInspector = createGitInspector();
  const stepReader = createStepReader({ appDataDir });
  const hostScanner = createHostWorkspaceScanner(appDataDir);

  let hostScanned = hostScanner.scanPass();
  const telemetryByTarget = new Map();
  const knownWorkspaceKeys = new Set();
  let watcher = null;
  let diskScanTimer = null;
  let gitTimer = null;
  let stopped = false;

  function safePushNow(source) {
    if (stopped) return Promise.resolve();
    return Promise.resolve()
      .then(() => cdp.pushNow(currentSnapshot))
      .catch((err) => {
        appendDiagnostic({
          code: `${source}_push_error`,
          errorCode: String(err?.code || ''),
          detail: err?.message || String(err)
        }, dataDir);
      });
  }

  function buildAggregatedState(overrides) {
    return mergeTelemetryAndDiskState({
      telemetryList: [...telemetryByTarget.values()],
      hostScanned,
      stepReader,
      overrides,
      onScheduleDeepScan: stopped
        ? null
        : (cid) => {
            stepReader.scheduleDeepScan(cid, () => {
              void safePushNow('deep_scan');
            });
          }
    });
  }

  function currentSnapshot() {
    const overrides = readOverrides(dataDir, readOverridesOpts);
    const {
      discoveredWorkspaces,
      nativeConversationsByWorkspace,
      stepInfoByConversationId
    } = buildAggregatedState(overrides);

    return buildSharedSnapshot({
      overrides,
      discoveredWorkspaces,
      nativeConversationsByWorkspace,
      stepInfoByConversationId,
      gitByWorkspaceKey: gitInspector.getAllCached(),
      cdpStatus: cdp.getStatus(),
      scanCoverage: hostScanned.scanCoverage
    });
  }

  async function refreshGit(targetWorkspacePath = '', force = false) {
    try {
      const trimmedTarget = String(targetWorkspacePath || '').trim();
      if (trimmedTarget === UNBOUND_WORKSPACE_KEY) {
        return { ok: false, code: 'INVALID_WORKSPACE', message: 'Cannot refresh git for unbound conversations' };
      }
      if (trimmedTarget) {
        await gitInspector.inspect(trimmedTarget, { force: true });
        await safePushNow('git_single');
        return { ok: true };
      }
      const overrides = readOverrides(dataDir, readOverridesOpts);
      const { discoveredWorkspaces } = buildAggregatedState(overrides);
      const paths = [...discoveredWorkspaces.values()]
        .filter((w) => w.workspaceKey !== UNBOUND_WORKSPACE_KEY && w.workspacePath && w.workspacePath !== UNBOUND_WORKSPACE_KEY)
        .map((w) => w.workspacePath);
      for (const key of discoveredWorkspaces.keys()) {
        if (key !== UNBOUND_WORKSPACE_KEY) knownWorkspaceKeys.add(key);
      }
      await gitInspector.inspectMany(paths, { force });
      await safePushNow('git_batch');
      return { ok: true, count: paths.length };
    } catch (err) {
      appendDiagnostic({
        code: 'background_git_refresh_error',
        errorCode: String(err?.code || ''),
        detail: err?.message || String(err)
      }, dataDir);
      return { ok: false, code: err?.code || 'GIT_REFRESH_ERROR', message: err?.message || 'Git refresh failed' };
    }
  }

  async function handleAction(action) {
    if (action?.type === 'refresh_git') {
      const targetWs = String(action.workspacePath || action.workspaceKey || '').trim();
      if (targetWs === UNBOUND_WORKSPACE_KEY) {
        return { ok: false, code: 'INVALID_WORKSPACE', message: 'Cannot refresh git for unbound conversations' };
      }
      try {
        return await refreshGit(targetWs, true);
      } catch (err) {
        appendDiagnostic({ code: 'refresh_git_action_error', detail: err?.message || String(err) }, dataDir);
        return { ok: false, code: err?.code || 'GIT_REFRESH_ERROR', message: err?.message || 'Failed to refresh git' };
      }
    }
    let result;
    try {
      ({ result } = updateOverrides(
        (st) => applyOverrideAction(st, action),
        { ...(opts.updateOverridesOpts || {}), dataDir }
      ));
    } catch (err) {
      appendDiagnostic({
        code: 'override_action_error',
        actionType: String(action?.type || ''),
        errorCode: String(err?.code || ''),
        detail: err?.message || String(err)
      }, dataDir);
      return { ok: false, code: err?.code || 'STORE_ERROR', message: err?.message || 'Failed to update overrides' };
    }
    if (action?.type === 'register_workspace' && result?.ok) {
      void refreshGit(action.workspacePath, true);
    } else {
      void safePushNow('override_action');
    }
    return result;
  }

  const cdp = createCdpController({
    getConversationMap: () => {
      try {
        const overrides = readOverrides(dataDir, readOverridesOpts);
        return buildAggregatedState(overrides).convToWorkspace;
      } catch (err) {
        appendDiagnostic({ code: 'cdp_conv_map_error', detail: err?.message || String(err) }, dataDir);
        return { ...(hostScanned.conversationToWorkspace || {}) };
      }
    },
    resolveWorkspaceForConversation: (cid) => {
      try {
        const overrides = readOverrides(dataDir, readOverridesOpts);
        const { conversationLookupById, discoveredWorkspaces } = buildAggregatedState(overrides);
        const hit = conversationLookupById.get(cid);
        if (hit) return hit;
        const fallbackKey = hostScanned.conversationToWorkspace?.[cid];
        if (!fallbackKey || fallbackKey === UNBOUND_WORKSPACE_KEY) return null;
        const wsPath = discoveredWorkspaces.get(fallbackKey)?.workspacePath
          || overrides.registeredWorkspaces?.[fallbackKey]?.workspacePath
          || fallbackKey;
        return { workspaceKey: fallbackKey, workspacePath: wsPath, projectId: '' };
      } catch (err) {
        appendDiagnostic({ code: 'cdp_resolve_conv_error', detail: err?.message || String(err) }, dataDir);
        return null;
      }
    },
    onTelemetry: (targetId, snap) => {
      telemetryByTarget.set(targetId, snap);
      let hasNewWorkspace = false;
      for (const proj of snap.projects || []) {
        const key = proj?.folderUri ? normalizeWorkspaceKey(decodeFileUri(proj.folderUri)) : '';
        if (key && !knownWorkspaceKeys.has(key)) {
          knownWorkspaceKeys.add(key);
          hasNewWorkspace = true;
        }
      }
      for (const hdr of snap.resolvedHeaders || []) {
        if (hdr?.workspaceKey && !knownWorkspaceKeys.has(hdr.workspaceKey)) {
          knownWorkspaceKeys.add(hdr.workspaceKey);
          hasNewWorkspace = true;
        }
      }
      if (hasNewWorkspace) {
        void refreshGit('', false);
      }
    },
    onTargetDisconnected: (targetId) => {
      telemetryByTarget.delete(targetId);
      void safePushNow('cdp_disconnect');
    },
    onAction: (action) => {
      void handleAction(action).catch((err) => {
        appendDiagnostic({ code: 'cdp_action_unhandled_error', detail: err?.message || String(err) }, dataDir);
      });
    },
    onDiagnostic: (entry) => {
      appendDiagnostic(entry, dataDir);
    }
  });

  // Start Aux Pane web server whenever ANTIGRAVITY_SIDECAR_WEB_PORT is supplied
  const auxPort = Number(opts.auxPort ?? process.env.ANTIGRAVITY_SIDECAR_WEB_PORT ?? 0);
  const auxToken = String(opts.auxToken ?? process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN ?? '').trim();
  let auxServer = null;
  if (Number.isInteger(auxPort) && auxPort > 0 && auxPort <= 65535) {
    auxServer = await startAuxPaneServer({
      port: auxPort,
      token: auxToken,
      getSnapshot: currentSnapshot,
      onAction: handleAction,
      onRefreshGit: (ws) => refreshGit(ws, true),
      onRescanInventory: async () => {
        hostScanned = hostScanner.scanPass();
        await refreshGit('', true);
        return { ok: true, discovered: hostScanned.workspaces.length, scanCoverage: hostScanned.scanCoverage };
      }
    });
  }

  // Initial local Git probe & optional CDP observer start
  void refreshGit('', false);
  if (opts.enableCdp !== false) {
    cdp.start(currentSnapshot);
  }

  // Watch overrides.json changes
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    let watchDebounce = null;
    watcher = fs.watch(dataDir, (_ev, filename) => {
      if (filename && !String(filename).startsWith('overrides.json')) return;
      if (watchDebounce) clearTimeout(watchDebounce);
      watchDebounce = setTimeout(() => {
        watchDebounce = null;
        void safePushNow('overrides_watch');
      }, 120);
    });
  } catch (err) {
    appendDiagnostic({ code: 'overrides_watch_error', detail: err?.message || String(err) }, dataDir);
  }

  let initialSettings = DEFAULT_SETTINGS;
  try {
    initialSettings = readOverrides(dataDir, readOverridesOpts).settings || DEFAULT_SETTINGS;
  } catch (err) {
    appendDiagnostic({ code: 'initial_settings_read_error', detail: err?.message || String(err) }, dataDir);
  }
  const diskScanMs = opts.diskScanIntervalMs || initialSettings.diskScanIntervalMs || 15_000;
  const gitRefreshMs = opts.gitRefreshIntervalMs || initialSettings.gitRefreshIntervalMs || 60_000;

  function runDiskScanTick() {
    try {
      hostScanned = hostScanner.scanPass();
    } catch (err) {
      appendDiagnostic({ code: 'disk_scan_error', detail: err?.message || String(err) }, dataDir);
    }
    return safePushNow('disk_scan');
  }

  function runGitRefreshTick() {
    return refreshGit('', false);
  }

  diskScanTimer = setInterval(() => { void runDiskScanTick(); }, diskScanMs);
  diskScanTimer.unref?.();

  gitTimer = setInterval(() => { void runGitRefreshTick(); }, gitRefreshMs);
  gitTimer.unref?.();

  return {
    auxServer,
    cdp,
    getSnapshot: currentSnapshot,
    handleAction,
    runDiskScanTick,
    runGitRefreshTick,
    async stop() {
      stopped = true;
      if (watcher) {
        try { watcher.close(); } catch {}
        watcher = null;
      }
      if (diskScanTimer) { clearInterval(diskScanTimer); diskScanTimer = null; }
      if (gitTimer) { clearInterval(gitTimer); gitTimer = null; }
      await cdp.stop();
      if (auxServer) await auxServer.close();
    }
  };
}

const isDirectRun = (() => {
  try {
    return process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase();
  } catch {
    return false;
  }
})();

if (isDirectRun) {
  const runtime = await startSidecar();
  const shutdown = () => {
    void runtime.stop().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
