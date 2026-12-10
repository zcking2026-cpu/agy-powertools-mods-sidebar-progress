import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getAntigravityDataDir, getPluginDataDir } from './paths.mjs';
import { appendDiagnostic, readState, updateState } from './store.mjs';
import { applyManualAction } from './domain-actions.mjs';
import { reconcileActiveTurns } from './reconciler.mjs';
import { createGitInspector } from './git-inspector.mjs';
import { collectAllWorkspaces, scanLocalHostWorkspaces } from './workspace-inventory.mjs';
import { buildSharedSnapshot } from './view-model.mjs';
import { startAuxPaneServer } from './aux-pane-server.mjs';
import { createCdpController } from './cdp-client.mjs';

export async function startSidecar(opts = {}) {
  const dataDir = opts.dataDir || getPluginDataDir();
  const appDataDir = opts.appDataDir || getAntigravityDataDir();
  const gitInspector = createGitInspector();

  let hostScanned = scanLocalHostWorkspaces(appDataDir);
  let cdpDiscovered = [];
  let cdpLiveConversationIds = null;
  let watcher = null;
  let reconcileTimer = null;
  let gitTimer = null;

  function currentSnapshot() {
    const state = readState(dataDir);
    const discovered = collectAllWorkspaces({ state, cdpDiscovered, hostScanned });
    return buildSharedSnapshot({
      state,
      discoveredWorkspaces: discovered,
      gitByWorkspaceKey: gitInspector.getAllCached(),
      cdpStatus: cdp.getStatus()
    });
  }

  async function refreshGit(targetWorkspacePath = '', force = false) {
    if (targetWorkspacePath) {
      await gitInspector.inspect(targetWorkspacePath, { force: true });
      await cdp.pushNow(currentSnapshot);
      return { ok: true };
    }
    const state = readState(dataDir);
    const all = collectAllWorkspaces({ state, cdpDiscovered, hostScanned });
    const paths = [...all.values()].map((w) => w.workspacePath);
    await gitInspector.inspectMany(paths, { force });
    await cdp.pushNow(currentSnapshot);
    return { ok: true, count: paths.length };
  }

  async function handleAction(action) {
    if (action?.type === 'refresh_git') {
      return refreshGit(action.workspacePath || '', true);
    }
    const { result } = updateState((state) => applyManualAction(state, action), { dataDir });
    if (action?.type === 'register_workspace' && result?.ok) {
      void refreshGit(action.workspacePath, true);
    } else {
      void cdp.pushNow(currentSnapshot);
    }
    return result;
  }

  function runReconcile() {
    try {
      const { result } = updateState((state) => reconcileActiveTurns(state, {
        appDataDir,
        cdpLiveConversationIds
      }), { dataDir });
      if (result?.changed) {
        void cdp.pushNow(currentSnapshot);
      }
    } catch (err) {
      appendDiagnostic({ code: 'reconciler_tick_error', detail: err?.message || String(err) }, dataDir);
    }
  }

  const cdp = createCdpController({
    getConversationMap: () => readState(dataDir).conversationToWorkspace || {},
    resolveWorkspaceForConversation: (cid) => {
      const st = readState(dataDir);
      const key = st.conversationToWorkspace?.[cid];
      if (!key) return null;
      const wsPath = st.projects?.[key]?.workspacePath || st.registeredWorkspaces?.[key]?.workspacePath || key;
      return { workspaceKey: key, workspacePath: wsPath };
    },
    onDiscoveredWorkspaces: (items) => {
      cdpDiscovered = items;
      void refreshGit('', false);
    },
    onLiveConversations: (liveSet) => {
      cdpLiveConversationIds = liveSet;
    },
    onAction: (action) => {
      void handleAction(action);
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
        hostScanned = scanLocalHostWorkspaces(appDataDir);
        await refreshGit('', true);
        return { ok: true, discovered: hostScanned.length };
      }
    });
  }

  // Initial reconcile & git probe
  runReconcile();
  void refreshGit('', false);
  cdp.start(currentSnapshot);

  // Watch state.json changes from hooks/MCP
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    let watchDebounce = null;
    watcher = fs.watch(dataDir, (_ev, filename) => {
      if (filename && !String(filename).startsWith('state.json')) return;
      if (watchDebounce) clearTimeout(watchDebounce);
      watchDebounce = setTimeout(() => {
        watchDebounce = null;
        void cdp.pushNow(currentSnapshot);
      }, 120);
    });
  } catch {}

  reconcileTimer = setInterval(runReconcile, 15_000);
  reconcileTimer.unref?.();

  gitTimer = setInterval(() => { void refreshGit('', false); }, 30_000);
  gitTimer.unref?.();

  return {
    auxServer,
    cdp,
    async stop() {
      if (watcher) {
        try { watcher.close(); } catch {}
        watcher = null;
      }
      if (reconcileTimer) clearInterval(reconcileTimer);
      if (gitTimer) clearInterval(gitTimer);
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
