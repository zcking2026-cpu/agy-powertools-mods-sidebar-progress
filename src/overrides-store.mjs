import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  UNBOUND_WORKSPACE_KEY,
  displayNameFromWorkspacePath,
  getPluginDataDir,
  isLocalDiskWorkspacePath,
  isValidConversationId,
  normalizeWorkspaceKey
} from './paths.mjs';

export const OVERRIDES_SCHEMA_VERSION = 2;
export const MAX_DIAGNOSTIC_LINES = 200;

export const DEFAULT_SETTINGS = Object.freeze({
  showConversationBadges: true,
  tintSidebarRows: true,
  replaceNativeIcons: true,
  showUnboundBox: true,
  autoCollapseCompletedProjects: true,
  gitRefreshIntervalMs: 60_000,
  diskScanIntervalMs: 15_000
});

export const MANUAL_OVERRIDE_STATUSES = Object.freeze([
  'completed',
  'in_progress',
  'interrupted',
  'crashed',
  'needs_condition',
  'paused'
]);

const MANUAL_STATUS_SET = new Set(MANUAL_OVERRIDE_STATUSES);
const TRANSIENT_IO_CODES = new Set(['EBUSY', 'EACCES', 'EPERM', 'EMFILE', 'ENFILE', 'EAGAIN']);
const SLEEP_ARR = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return;
  try {
    Atomics.wait(SLEEP_ARR, 0, 0, Math.max(1, Math.floor(ms)));
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) { /* fallback */ }
  }
}

export function defaultIsPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err?.code === 'EPERM') return true;
    return false;
  }
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

export function validateStepTuple({ status, completedSteps, totalSteps }) {
  if (!Number.isInteger(completedSteps) || !Number.isInteger(totalSteps) || completedSteps < 0 || totalSteps < 0) {
    return { ok: false, code: 'INVALID_STEP_RANGE', message: 'completedSteps and totalSteps must be non-negative integers' };
  }
  if (totalSteps === 0 && completedSteps !== 0) {
    return { ok: false, code: 'INVALID_STEP_RANGE', message: 'completedSteps must be 0 when totalSteps is 0' };
  }
  if (totalSteps > 0 && completedSteps > totalSteps) {
    return { ok: false, code: 'INVALID_STEP_RANGE', message: 'completedSteps cannot exceed totalSteps' };
  }
  if (status === 'completed' && totalSteps > 0 && completedSteps !== totalSteps) {
    return { ok: false, code: 'INCONSISTENT_COMPLETED_STEPS', message: 'completed status requires completedSteps === totalSteps' };
  }
  return { ok: true };
}

export function createEmptyOverrides(now = Date.now()) {
  return {
    schemaVersion: OVERRIDES_SCHEMA_VERSION,
    updatedAtMs: now,
    registeredWorkspaces: {},
    projectOverrides: {},
    taskOverrides: {},
    ignoredWorkspaces: {},
    archivedTasks: {},
    settings: { ...DEFAULT_SETTINGS }
  };
}

function hydrateOverrides(parsed, now = Date.now()) {
  if (!isPlainObject(parsed) || parsed.schemaVersion !== OVERRIDES_SCHEMA_VERSION) {
    throw Object.assign(new SyntaxError('Invalid overrides schema'), { code: 'INVALID_SCHEMA' });
  }
  const base = createEmptyOverrides(now);
  const rawSettings = isPlainObject(parsed.settings) ? parsed.settings : {};
  return {
    schemaVersion: OVERRIDES_SCHEMA_VERSION,
    updatedAtMs: Number.isFinite(parsed.updatedAtMs) ? parsed.updatedAtMs : base.updatedAtMs,
    registeredWorkspaces: isPlainObject(parsed.registeredWorkspaces) ? parsed.registeredWorkspaces : {},
    projectOverrides: isPlainObject(parsed.projectOverrides) ? parsed.projectOverrides : {},
    taskOverrides: isPlainObject(parsed.taskOverrides) ? parsed.taskOverrides : {},
    ignoredWorkspaces: isPlainObject(parsed.ignoredWorkspaces) ? parsed.ignoredWorkspaces : {},
    archivedTasks: isPlainObject(parsed.archivedTasks) ? parsed.archivedTasks : {},
    settings: {
      ...DEFAULT_SETTINGS,
      ...rawSettings,
      showConversationBadges: typeof rawSettings.showConversationBadges === 'boolean'
        ? rawSettings.showConversationBadges
        : DEFAULT_SETTINGS.showConversationBadges,
      tintSidebarRows: typeof rawSettings.tintSidebarRows === 'boolean'
        ? rawSettings.tintSidebarRows
        : DEFAULT_SETTINGS.tintSidebarRows,
      replaceNativeIcons: typeof rawSettings.replaceNativeIcons === 'boolean'
        ? rawSettings.replaceNativeIcons
        : DEFAULT_SETTINGS.replaceNativeIcons,
      showUnboundBox: typeof rawSettings.showUnboundBox === 'boolean'
        ? rawSettings.showUnboundBox
        : DEFAULT_SETTINGS.showUnboundBox,
      autoCollapseCompletedProjects: typeof rawSettings.autoCollapseCompletedProjects === 'boolean'
        ? rawSettings.autoCollapseCompletedProjects
        : DEFAULT_SETTINGS.autoCollapseCompletedProjects
    }
  };
}

function migrateLegacyV1State(rawV1, now = Date.now()) {
  if (!isPlainObject(rawV1) || rawV1.schemaVersion !== 1) return null;
  const migrated = createEmptyOverrides(now);

  if (isPlainObject(rawV1.registeredWorkspaces)) {
    for (const [k, reg] of Object.entries(rawV1.registeredWorkspaces)) {
      if (!isPlainObject(reg) || typeof reg.workspacePath !== 'string' || !reg.workspacePath.trim()) continue;
      const key = normalizeWorkspaceKey(reg.workspacePath);
      if (!key) continue;
      migrated.registeredWorkspaces[key] = {
        workspaceKey: key,
        workspacePath: reg.workspacePath.trim(),
        displayName: String(reg.displayName || displayNameFromWorkspacePath(reg.workspacePath) || key),
        source: String(reg.source || 'v1_migrated'),
        addedAtMs: Number.isFinite(reg.addedAtMs) ? reg.addedAtMs : now
      };
    }
  }

  if (isPlainObject(rawV1.projects)) {
    for (const [k, proj] of Object.entries(rawV1.projects)) {
      if (!isPlainObject(proj)) continue;
      const key = typeof proj.workspacePath === 'string'
        ? normalizeWorkspaceKey(proj.workspacePath)
        : normalizeWorkspaceKey(k);
      if (!key) continue;
      if (proj.ignored === true) {
        migrated.ignoredWorkspaces[key] = true;
      }
      if (isPlainObject(proj.manualOverride) && MANUAL_STATUS_SET.has(proj.manualOverride.status)) {
        migrated.projectOverrides[key] = {
          status: proj.manualOverride.status,
          note: String(proj.manualOverride.note || '').trim(),
          setAtMs: Number.isFinite(proj.manualOverride.setAtMs) ? proj.manualOverride.setAtMs : now
        };
      }
      if (isPlainObject(proj.tasks)) {
        for (const [tid, task] of Object.entries(proj.tasks)) {
          if (!isPlainObject(task)) continue;
          const cid = String(task.conversationId || task.taskKey || tid).trim();
          if (!cid) continue;
          if (task.archived === true) {
            migrated.archivedTasks[cid] = true;
          }
          if (isPlainObject(task.manualOverride) && MANUAL_STATUS_SET.has(task.manualOverride.status)) {
            const ov = task.manualOverride;
            const totalSteps = Number.isInteger(ov.totalSteps) && ov.totalSteps >= 0 ? ov.totalSteps : 0;
            const completedSteps = Number.isInteger(ov.completedSteps) && ov.completedSteps >= 0
              ? (totalSteps > 0 ? Math.min(ov.completedSteps, totalSteps) : 0)
              : 0;
            migrated.taskOverrides[cid] = {
              workspaceKey: key,
              status: ov.status,
              completedSteps: ov.status === 'completed' && totalSteps > 0 ? totalSteps : completedSteps,
              totalSteps,
              conditionNote: String(ov.conditionNote || '').trim(),
              note: String(ov.note || '').trim(),
              setAtMs: Number.isFinite(ov.setAtMs) ? ov.setAtMs : now
            };
          }
        }
      }
    }
  }

  if (isPlainObject(rawV1.settings)) {
    if (typeof rawV1.settings.showConversationBadges === 'boolean') {
      migrated.settings.showConversationBadges = rawV1.settings.showConversationBadges;
    }
  }
  return migrated;
}

function readFileWithTransientRetry(filePath, { readFileSyncImpl = fs.readFileSync, retryDelaysMs = [50, 120, 250] } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return readFileSyncImpl(filePath, 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') return null;
      if (TRANSIENT_IO_CODES.has(err?.code)) {
        if (attempt < retryDelaysMs.length) {
          sleepSync(retryDelaysMs[attempt]);
          continue;
        }
        const wrapped = new Error(`Transient I/O error reading ${filePath}: ${err.message}`);
        wrapped.code = 'TRANSIENT_IO_ERROR';
        wrapped.cause = err;
        throw wrapped;
      }
      throw err;
    }
  }
}

function quarantineCorruptFile(filePath, now) {
  try {
    const corruptPath = `${filePath}.corrupt.${now}.${crypto.randomBytes(3).toString('hex')}`;
    fs.renameSync(filePath, corruptPath);
  } catch { /* best-effort quarantine */ }
}

function persistMigratedOverrides(dataDir, overrides) {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const target = path.join(dataDir, 'overrides.json');
    const bak = path.join(dataDir, 'overrides.json.bak');
    if (fs.existsSync(target)) return;
    const serialized = JSON.stringify(overrides, null, 2) + '\n';
    const tmp = `${target}.migrate.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
    fs.writeFileSync(tmp, serialized, 'utf8');
    fs.renameSync(tmp, target);
    try { fs.copyFileSync(target, bak); } catch {}
  } catch { /* non-fatal; returned in-memory */ }
}

function tryReadBackup(bakPath, now, opts) {
  const bakRaw = readFileWithTransientRetry(bakPath, opts);
  if (bakRaw === null) return null;
  try {
    return hydrateOverrides(JSON.parse(bakRaw), now);
  } catch {
    return null;
  }
}

export function readOverrides(dataDir = getPluginDataDir(), opts = {}) {
  const now = typeof opts.now === 'function' ? opts.now() : Date.now();
  const overridesPath = path.join(dataDir, 'overrides.json');
  const bakPath = path.join(dataDir, 'overrides.json.bak');

  const raw = readFileWithTransientRetry(overridesPath, opts);
  if (raw === null) {
    // Prefer a validated V2 backup before V1 migration or empty state
    const recoveredBak = tryReadBackup(bakPath, now, opts);
    if (recoveredBak) {
      return recoveredBak;
    }
    // One-way V1 migration from legacy state.json (read-only on state.json)
    if (opts.skipLegacyMigration !== true) {
      const legacyPath = path.join(dataDir, 'state.json');
      // Propagate TRANSIENT_IO_ERROR or other read failures so the first V2 write is deferred instead of skipping migration
      const legacyRaw = readFileWithTransientRetry(legacyPath, opts);
      if (legacyRaw !== null) {
        let migrated = null;
        try {
          migrated = migrateLegacyV1State(JSON.parse(legacyRaw), now);
        } catch {
          migrated = null;
        }
        if (migrated) {
          persistMigratedOverrides(dataDir, migrated);
          appendDiagnostic({ code: 'migrated_v1_state_to_overrides' }, dataDir);
          return migrated;
        }
      }
    }
    return createEmptyOverrides(now);
  }

  try {
    return hydrateOverrides(JSON.parse(raw), now);
  } catch (err) {
    if (err instanceof SyntaxError || err?.code === 'INVALID_SCHEMA') {
      quarantineCorruptFile(overridesPath, now);
      appendDiagnostic({ code: 'corrupt_overrides_quarantined', detail: err.message }, dataDir);
      const recovered = tryReadBackup(bakPath, now, opts);
      if (recovered) {
        appendDiagnostic({ code: 'overrides_recovered_from_bak' }, dataDir);
        return recovered;
      }
      return createEmptyOverrides(now);
    }
    throw err;
  }
}

function readLockJson(lockPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeExclusiveLock(lockPath, ownerToken, pid, nowMs) {
  const fd = fs.openSync(lockPath, 'wx');
  try {
    fs.writeFileSync(fd, JSON.stringify({ ownerToken, pid, createdAtMs: nowMs }), 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function statSignature(filePath) {
  try {
    const st = fs.statSync(filePath);
    return `${st.mtimeMs}:${st.size}`;
  } catch (err) {
    if (err?.code === 'ENOENT') return 'ENOENT';
    throw err;
  }
}

function tryReclaimDeadLock({ lockPath, reclaimPath, myOwnerToken, observed, now, staleLockMs, isPidAlive, onBeforeReclaim }) {
  if (!observed || !Number.isFinite(observed.createdAtMs)) return false;
  if (now() - observed.createdAtMs < staleLockMs) return false;
  if (isPidAlive(observed.pid)) return false;

  if (typeof onBeforeReclaim === 'function') {
    onBeforeReclaim();
  }

  const reclaimToken = crypto.randomUUID();
  let reclaimAcquired = false;
  try {
    writeExclusiveLock(reclaimPath, reclaimToken, process.pid, now());
    reclaimAcquired = true;
  } catch (err) {
    if (err?.code === 'EEXIST') {
      const recInfo = readLockJson(reclaimPath);
      if (recInfo && Number.isFinite(recInfo.createdAtMs) && (now() - recInfo.createdAtMs >= staleLockMs) && !isPidAlive(recInfo.pid)) {
        try { fs.unlinkSync(reclaimPath); } catch {}
      }
      return false;
    }
    return false;
  }

  try {
    const current = readLockJson(lockPath);
    if (!current || current.ownerToken !== observed.ownerToken || isPidAlive(current.pid)) {
      return false;
    }
    try { fs.unlinkSync(lockPath); } catch {}
    writeExclusiveLock(lockPath, myOwnerToken, process.pid, now());
    return true;
  } catch {
    return false;
  } finally {
    if (reclaimAcquired) {
      const recCurrent = readLockJson(reclaimPath);
      if (recCurrent?.ownerToken === reclaimToken) {
        try { fs.unlinkSync(reclaimPath); } catch {}
      }
    }
  }
}

function acquireLock({ dataDir, myOwnerToken, now, lockTimeoutMs, staleLockMs, isPidAlive, onBeforeReclaim }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const lockPath = path.join(dataDir, 'overrides.lock');
  const reclaimPath = path.join(dataDir, 'overrides.reclaim.lock');
  const deadline = Date.now() + lockTimeoutMs;

  while (true) {
    try {
      writeExclusiveLock(lockPath, myOwnerToken, process.pid, now());
      return lockPath;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
    }

    const existing = readLockJson(lockPath);
    if (existing && tryReclaimDeadLock({
      lockPath,
      reclaimPath,
      myOwnerToken,
      observed: existing,
      now,
      staleLockMs,
      isPidAlive,
      onBeforeReclaim
    })) {
      return lockPath;
    }

    if (Date.now() >= deadline) {
      const busy = new Error(`Timed out waiting for lock at ${lockPath}`);
      busy.code = 'LOCK_BUSY';
      throw busy;
    }
    sleepSync(15 + Math.floor(Math.random() * 20));
  }
}

function releaseLock(lockPath, myOwnerToken) {
  const current = readLockJson(lockPath);
  if (current?.ownerToken === myOwnerToken) {
    try { fs.unlinkSync(lockPath); } catch {}
  }
}

export function updateOverrides(mutator, opts = {}) {
  const dataDir = opts.dataDir || getPluginDataDir();
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const isPidAlive = typeof opts.isPidAlive === 'function' ? opts.isPidAlive : defaultIsPidAlive;
  const lockTimeoutMs = Number.isFinite(opts.lockTimeoutMs) ? opts.lockTimeoutMs : 2000;
  const staleLockMs = Number.isFinite(opts.staleLockMs) ? opts.staleLockMs : 10_000;
  const maxFenceRetries = 3;

  const overridesPath = path.join(dataDir, 'overrides.json');
  const bakPath = path.join(dataDir, 'overrides.json.bak');

  for (let fenceAttempt = 0; fenceAttempt < maxFenceRetries; fenceAttempt++) {
    const myOwnerToken = crypto.randomUUID();
    const lockPath = acquireLock({
      dataDir,
      myOwnerToken,
      now,
      lockTimeoutMs,
      staleLockMs,
      isPidAlive,
      onBeforeReclaim: opts.onBeforeReclaim
    });

    let tmpPath = '';
    try {
      const beforeSig = statSignature(overridesPath);
      const state = readOverrides(dataDir, {
        now,
        ...(opts.readFileSyncImpl ? { readFileSyncImpl: opts.readFileSyncImpl } : {}),
        ...(opts.retryDelaysMs ? { retryDelaysMs: opts.retryDelaysMs } : {})
      });
      const result = mutator(state);
      state.updatedAtMs = now();

      const serialized = JSON.stringify(state, null, 2) + '\n';
      tmpPath = path.join(dataDir, `overrides.json.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`);
      fs.writeFileSync(tmpPath, serialized, 'utf8');

      const lockOwner = readLockJson(lockPath);
      const currentSig = statSignature(overridesPath);
      if (lockOwner?.ownerToken !== myOwnerToken || currentSig !== beforeSig) {
        try { fs.unlinkSync(tmpPath); } catch {}
        tmpPath = '';
        continue;
      }

      for (let r = 0; ; r++) {
        try {
          fs.renameSync(tmpPath, overridesPath);
          tmpPath = '';
          break;
        } catch (err) {
          if (TRANSIENT_IO_CODES.has(err?.code) && r < 3) {
            sleepSync(25 * (r + 1));
            continue;
          }
          throw err;
        }
      }

      // Atomically refresh .bak to match the newly committed primary without risking a partial backup
      try {
        const bakTmp = `${bakPath}.tmp.${process.pid}.${crypto.randomBytes(3).toString('hex')}`;
        fs.writeFileSync(bakTmp, serialized, 'utf8');
        fs.renameSync(bakTmp, bakPath);
      } catch {}

      return { state, result };
    } finally {
      if (tmpPath) {
        try { fs.unlinkSync(tmpPath); } catch {}
      }
      releaseLock(lockPath, myOwnerToken);
    }
  }

  const err = new Error('Overrides commit aborted due to concurrent fence conflict');
  err.code = 'FENCE_CONFLICT';
  throw err;
}

export function applyOverrideAction(state, action) {
  if (!isPlainObject(action) || typeof action.type !== 'string') {
    return { ok: false, code: 'INVALID_ACTION', message: 'action.type is required' };
  }
  const now = Number.isFinite(action.now) ? action.now : Date.now();
  const type = action.type;

  if (type === 'update_settings') {
    if (!isPlainObject(action.settings)) {
      return { ok: false, code: 'INVALID_SETTINGS', message: 'settings object is required' };
    }
    for (const key of ['showConversationBadges', 'tintSidebarRows', 'replaceNativeIcons', 'showUnboundBox', 'autoCollapseCompletedProjects']) {
      if (typeof action.settings[key] === 'boolean') {
        state.settings[key] = action.settings[key];
      }
    }
    for (const key of ['gitRefreshIntervalMs', 'diskScanIntervalMs']) {
      if (Number.isInteger(action.settings[key]) && action.settings[key] >= 5000 && action.settings[key] <= 600_000) {
        state.settings[key] = action.settings[key];
      }
    }
    return { ok: true, settings: { ...state.settings } };
  }

  if (type === 'set_task_archived') {
    const cid = String(action.conversationId || action.taskKey || '').trim();
    if (!cid || !isValidConversationId(cid)) {
      return { ok: false, code: 'INVALID_CONVERSATION_ID', message: 'valid conversationId is required' };
    }
    if (action.archived === false) {
      delete state.archivedTasks[cid];
    } else {
      state.archivedTasks[cid] = true;
    }
    return { ok: true, conversationId: cid, archived: Boolean(state.archivedTasks[cid]) };
  }

  if (type === 'clear_task_override') {
    const cid = String(action.conversationId || action.taskKey || '').trim();
    if (!cid || !isValidConversationId(cid)) {
      return { ok: false, code: 'INVALID_CONVERSATION_ID', message: 'valid conversationId is required' };
    }
    delete state.taskOverrides[cid];
    return { ok: true, conversationId: cid };
  }

  if (type === 'set_task_override' || type === 'set_task_steps') {
    const cid = String(action.conversationId || action.taskKey || '').trim();
    if (!cid || !isValidConversationId(cid)) {
      return { ok: false, code: 'INVALID_CONVERSATION_ID', message: 'valid conversationId is required' };
    }
    const rawWsKey = typeof action.workspaceKey === 'string' ? action.workspaceKey.trim() : '';
    const workspaceKey = action.workspacePath
      ? normalizeWorkspaceKey(action.workspacePath)
      : (rawWsKey === UNBOUND_WORKSPACE_KEY ? UNBOUND_WORKSPACE_KEY : rawWsKey);
    const status = String(action.status || '').trim();
    if (!MANUAL_STATUS_SET.has(status)) {
      return { ok: false, code: 'INVALID_STATUS', message: `Unsupported status: ${status}` };
    }

    let completedSteps = 0;
    let totalSteps = 0;
    if (type === 'set_task_steps' || (action.completedSteps !== undefined && action.totalSteps !== undefined)) {
      completedSteps = Number(action.completedSteps);
      totalSteps = Number(action.totalSteps);
      const check = validateStepTuple({ status, completedSteps, totalSteps });
      if (!check.ok) return check;
    } else if (status === 'completed') {
      const existingTotal = Number.isInteger(action.currentTotalSteps) && action.currentTotalSteps >= 0 ? action.currentTotalSteps : 0;
      totalSteps = existingTotal;
      completedSteps = existingTotal;
    } else {
      const existingTotal = Number.isInteger(action.currentTotalSteps) && action.currentTotalSteps >= 0 ? action.currentTotalSteps : 0;
      const existingCompleted = Number.isInteger(action.currentCompletedSteps) && action.currentCompletedSteps >= 0
        ? (existingTotal > 0 ? Math.min(action.currentCompletedSteps, existingTotal) : 0)
        : 0;
      totalSteps = existingTotal;
      completedSteps = existingCompleted;
    }

    const conditionNote = status === 'needs_condition'
      ? (String(action.conditionNote || action.note || '').trim() || '等待前置条件满足')
      : String(action.conditionNote || '').trim();

    state.taskOverrides[cid] = {
      workspaceKey,
      status,
      completedSteps,
      totalSteps,
      conditionNote,
      note: String(action.note || '').trim(),
      setAtMs: now
    };
    return { ok: true, conversationId: cid, workspaceKey, override: state.taskOverrides[cid] };
  }

  // Workspace-scoped actions below
  const wsRaw = String(action.workspacePath || action.workspaceKey || '').trim();
  if (!wsRaw || wsRaw === UNBOUND_WORKSPACE_KEY) {
    return { ok: false, code: 'INVALID_WORKSPACE', message: 'valid workspacePath is required' };
  }
  const workspaceKey = normalizeWorkspaceKey(wsRaw);
  if (!workspaceKey) {
    return { ok: false, code: 'INVALID_WORKSPACE', message: 'valid workspacePath is required' };
  }

  if (type === 'register_workspace') {
    const driveOpts = action.resolveDriveTypes ? { resolveDriveTypes: action.resolveDriveTypes } : {};
    if (!isLocalDiskWorkspacePath(wsRaw, driveOpts)) {
      return { ok: false, code: 'UNSUPPORTED_NETWORK_WORKSPACE', message: `Workspace must be on a local drive: ${wsRaw}` };
    }
    if (action.validateExists !== false) {
      try {
        if (!fs.statSync(wsRaw).isDirectory()) {
          return { ok: false, code: 'WORKSPACE_NOT_DIRECTORY', message: `Path is not a directory: ${wsRaw}` };
        }
      } catch {
        return { ok: false, code: 'WORKSPACE_NOT_FOUND', message: `Directory does not exist: ${wsRaw}` };
      }
    }
    state.registeredWorkspaces[workspaceKey] = {
      workspaceKey,
      workspacePath: path.resolve(wsRaw),
      displayName: String(action.displayName || displayNameFromWorkspacePath(wsRaw) || workspaceKey),
      source: String(action.source || 'aux_manual'),
      addedAtMs: now
    };
    return { ok: true, workspaceKey, workspace: state.registeredWorkspaces[workspaceKey] };
  }

  if (type === 'unregister_workspace') {
    delete state.registeredWorkspaces[workspaceKey];
    return { ok: true, workspaceKey };
  }

  if (type === 'set_ignored') {
    if (action.ignored === false) {
      delete state.ignoredWorkspaces[workspaceKey];
    } else {
      state.ignoredWorkspaces[workspaceKey] = true;
    }
    return { ok: true, workspaceKey, ignored: Boolean(state.ignoredWorkspaces[workspaceKey]) };
  }

  if (type === 'clear_project_override' || type === 'clear_manual_override') {
    if (action.conversationId || action.taskKey) {
      return applyOverrideAction(state, { type: 'clear_task_override', conversationId: action.conversationId || action.taskKey });
    }
    delete state.projectOverrides[workspaceKey];
    return { ok: true, workspaceKey };
  }

  if (type === 'set_project_override' || type === 'set_manual_status') {
    if (action.conversationId || action.taskKey) {
      return applyOverrideAction(state, { ...action, type: 'set_task_override' });
    }
    const status = String(action.status || '').trim();
    if (!MANUAL_STATUS_SET.has(status)) {
      return { ok: false, code: 'INVALID_STATUS', message: `Unsupported status: ${status}` };
    }
    state.projectOverrides[workspaceKey] = {
      status,
      note: String(action.note || action.conditionNote || '').trim(),
      setAtMs: now
    };
    return { ok: true, workspaceKey, override: state.projectOverrides[workspaceKey] };
  }

  if (type === 'set_manual_steps') {
    return applyOverrideAction(state, { ...action, type: 'set_task_steps' });
  }

  return { ok: false, code: 'UNSUPPORTED_ACTION', message: `Unsupported action type: ${type}` };
}

export function appendDiagnostic(entry, dataDir = getPluginDataDir()) {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const diagPath = path.join(dataDir, 'diagnostics.jsonl');
    const line = JSON.stringify({ ts: Date.now(), ...entry });
    let existing = [];
    try {
      const raw = fs.readFileSync(diagPath, 'utf8').trim();
      if (raw) existing = raw.split('\n');
    } catch {}
    existing.push(line);
    if (existing.length > MAX_DIAGNOSTIC_LINES) {
      existing = existing.slice(existing.length - MAX_DIAGNOSTIC_LINES);
    }
    const tmp = `${diagPath}.tmp.${process.pid}.${crypto.randomBytes(3).toString('hex')}`;
    fs.writeFileSync(tmp, existing.join('\n') + '\n', 'utf8');
    fs.renameSync(tmp, diagPath);
  } catch { /* diagnostics must never throw */ }
}
