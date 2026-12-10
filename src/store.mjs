import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getPluginDataDir } from './paths.mjs';

export const STATE_SCHEMA_VERSION = 1;
export const MAX_DIAGNOSTIC_LINES = 200;

export const DEFAULT_SETTINGS = Object.freeze({
  enforceStopCheckpoint: true,
  showConversationBadges: true,
  continuationGraceMs: 90_000,
  continuationRunMaxIdleMs: 180_000,
  staleRunningMs: 300_000,
  maxTurnLifetimeMs: 1_800_000
});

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

export function createEmptyState(now = Date.now()) {
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    updatedAtMs: now,
    registeredWorkspaces: {},
    projects: {},
    pendingCheckpoints: {},
    activeTurns: {},
    retiredInvocations: {},
    conversationToWorkspace: {},
    settings: { ...DEFAULT_SETTINGS }
  };
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function hydrateState(parsed, now = Date.now()) {
  if (!isPlainObject(parsed) || parsed.schemaVersion !== STATE_SCHEMA_VERSION) {
    throw Object.assign(new SyntaxError('Invalid state schema'), { code: 'INVALID_SCHEMA' });
  }
  const base = createEmptyState(now);
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    updatedAtMs: Number.isFinite(parsed.updatedAtMs) ? parsed.updatedAtMs : base.updatedAtMs,
    registeredWorkspaces: isPlainObject(parsed.registeredWorkspaces) ? parsed.registeredWorkspaces : {},
    projects: isPlainObject(parsed.projects) ? parsed.projects : {},
    pendingCheckpoints: isPlainObject(parsed.pendingCheckpoints) ? parsed.pendingCheckpoints : {},
    activeTurns: isPlainObject(parsed.activeTurns) ? parsed.activeTurns : {},
    retiredInvocations: isPlainObject(parsed.retiredInvocations) ? parsed.retiredInvocations : {},
    conversationToWorkspace: isPlainObject(parsed.conversationToWorkspace) ? parsed.conversationToWorkspace : {},
    settings: {
      ...DEFAULT_SETTINGS,
      ...(isPlainObject(parsed.settings) ? parsed.settings : {})
    }
  };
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

function quarantineCorruptState(statePath, now) {
  try {
    const corruptPath = `${statePath}.corrupt.${now}.${crypto.randomBytes(3).toString('hex')}`;
    fs.renameSync(statePath, corruptPath);
  } catch { /* best-effort quarantine */ }
}

export function readState(dataDir = getPluginDataDir(), opts = {}) {
  const now = typeof opts.now === 'function' ? opts.now() : Date.now();
  const statePath = path.join(dataDir, 'state.json');
  const bakPath = path.join(dataDir, 'state.json.bak');

  const raw = readFileWithTransientRetry(statePath, opts);
  if (raw === null) {
    return createEmptyState(now);
  }

  try {
    return hydrateState(JSON.parse(raw), now);
  } catch (err) {
    if (err instanceof SyntaxError || err?.code === 'INVALID_SCHEMA') {
      quarantineCorruptState(statePath, now);
      appendDiagnostic({ code: 'corrupt_state_quarantined', detail: err.message }, dataDir);
      const bakRaw = readFileWithTransientRetry(bakPath, opts);
      if (bakRaw !== null) {
        try {
          const recovered = hydrateState(JSON.parse(bakRaw), now);
          appendDiagnostic({ code: 'state_recovered_from_bak' }, dataDir);
          return recovered;
        } catch { /* fall through to empty state */ }
      }
      return createEmptyState(now);
    }
    throw err;
  }
}

function readLockJson(lockPath) {
  try {
    const raw = fs.readFileSync(lockPath, 'utf8');
    const parsed = JSON.parse(raw);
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

  // Acquire exclusive reclaim mutex so at most one contender can recover the dead lock
  const reclaimToken = crypto.randomUUID();
  let reclaimAcquired = false;
  try {
    writeExclusiveLock(reclaimPath, reclaimToken, process.pid, now());
    reclaimAcquired = true;
  } catch (err) {
    if (err?.code === 'EEXIST') {
      // Check if the reclaim lock itself belongs to a dead process past staleLockMs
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
  const lockPath = path.join(dataDir, 'state.lock');
  const reclaimPath = path.join(dataDir, 'state.reclaim.lock');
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

export function updateState(mutator, opts = {}) {
  const dataDir = opts.dataDir || getPluginDataDir();
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const isPidAlive = typeof opts.isPidAlive === 'function' ? opts.isPidAlive : defaultIsPidAlive;
  const lockTimeoutMs = Number.isFinite(opts.lockTimeoutMs) ? opts.lockTimeoutMs : 2000;
  const staleLockMs = Number.isFinite(opts.staleLockMs) ? opts.staleLockMs : 10_000;
  const maxFenceRetries = 3;

  const statePath = path.join(dataDir, 'state.json');
  const bakPath = path.join(dataDir, 'state.json.bak');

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
      const beforeSig = statSignature(statePath);
      const state = readState(dataDir, { now });
      const result = mutator(state);
      state.updatedAtMs = now();

      const serialized = JSON.stringify(state, null, 2) + '\n';
      tmpPath = path.join(dataDir, `state.json.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`);
      fs.writeFileSync(tmpPath, serialized, 'utf8');

      // Pre-commit ownership + stat fencing
      const lockOwner = readLockJson(lockPath);
      const currentSig = statSignature(statePath);
      if (lockOwner?.ownerToken !== myOwnerToken || currentSig !== beforeSig) {
        try { fs.unlinkSync(tmpPath); } catch {}
        tmpPath = '';
        continue;
      }

      // Preserve last known good snapshot in state.json.bak before replacing state.json
      if (beforeSig !== 'ENOENT') {
        try { fs.copyFileSync(statePath, bakPath); } catch {}
      }

      // Windows-safe rename with short transient retry
      for (let r = 0; ; r++) {
        try {
          fs.renameSync(tmpPath, statePath);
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

      if (beforeSig === 'ENOENT') {
        try { fs.copyFileSync(statePath, bakPath); } catch {}
      }

      return { state, result };
    } finally {
      if (tmpPath) {
        try { fs.unlinkSync(tmpPath); } catch {}
      }
      releaseLock(lockPath, myOwnerToken);
    }
  }

  const err = new Error('State commit aborted due to concurrent fence conflict');
  err.code = 'FENCE_CONFLICT';
  throw err;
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
