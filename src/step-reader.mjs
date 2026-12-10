import fs from 'node:fs';
import path from 'node:path';
import {
  assertSafeBrainPath,
  getAntigravityDataDir,
  isValidConversationId
} from './paths.mjs';

const STATUS_MAP = Object.freeze({
  done: 'done',
  in_progress: 'in_progress',
  running: 'in_progress',
  pending: 'pending',
  todo: 'pending',
  skipped: 'skipped',
  failed: 'failed',
  error: 'failed'
});

export function parseChecklistMarkdown(markdown) {
  const lines = String(markdown || '').split(/\r?\n/);
  const matches = [];
  for (const line of lines) {
    const m = line.match(/^(\s*)[-*+]\s+\[([ xX/\-])\]\s+(.+)/);
    if (!m) continue;
    const marker = m[2];
    const status = /x/i.test(marker) ? 'done' : /[/\-]/.test(marker) ? 'in_progress' : 'pending';
    const title = m[3].replace(/\*\*|`/g, '').trim();
    if (!title) continue;
    matches.push({ depth: m[1].length, title, status });
  }
  // Keep leaf items only so parent checkboxes do not double-count child steps
  return matches
    .filter((item, idx) => !matches[idx + 1] || matches[idx + 1].depth <= item.depth)
    .map(({ title, status }) => ({ title, status }));
}

export function normalizeNativeSteps(rawSteps) {
  const list = Array.isArray(rawSteps) ? rawSteps : [];
  const steps = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const title = String(item.title || item.label || '').trim();
    if (!title) continue;
    const rawStatus = typeof item.status === 'string' ? item.status.trim().toLowerCase() : 'pending';
    const status = STATUS_MAP[rawStatus] || 'pending';
    steps.push({ title, status });
  }

  let completedSteps = 0;
  let skippedSteps = 0;
  let hasFailedStep = false;
  let firstFailed = -1;
  let firstInProgress = -1;
  let firstPending = -1;

  for (let i = 0; i < steps.length; i++) {
    const st = steps[i].status;
    if (st === 'done') completedSteps++;
    else if (st === 'skipped') skippedSteps++;
    else if (st === 'failed') {
      hasFailedStep = true;
      if (firstFailed === -1) firstFailed = i;
    } else if (st === 'in_progress') {
      if (firstInProgress === -1) firstInProgress = i;
    } else if (st === 'pending') {
      if (firstPending === -1) firstPending = i;
    }
  }

  const totalSteps = steps.length;
  const remainingSteps = Math.max(0, totalSteps - completedSteps - skippedSteps);
  const focusIdx = firstFailed !== -1
    ? firstFailed
    : (firstInProgress !== -1 ? firstInProgress : firstPending);
  const currentStepIndex = focusIdx !== -1 ? focusIdx + 1 : totalSteps;
  const currentStepTitle = focusIdx !== -1
    ? steps[focusIdx].title
    : (totalSteps > 0 ? steps[totalSteps - 1].title : '');

  return {
    steps,
    completedSteps,
    skippedSteps,
    totalSteps,
    remainingSteps,
    hasFailedStep,
    currentStepIndex,
    currentStepTitle
  };
}

function readTailBounded(filePath, maxBytes) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { text: '', truncated: false, bytesRead: 0, mtimeMs: 0 };
    const start = Math.max(0, st.size - maxBytes);
    const len = st.size - start;
    if (len <= 0) return { text: '', truncated: false, bytesRead: 0, mtimeMs: st.mtimeMs };
    const buf = Buffer.alloc(len);
    const bytesRead = fs.readSync(fd, buf, 0, len, start);
    return {
      text: buf.toString('utf8', 0, bytesRead),
      truncated: start > 0,
      bytesRead,
      mtimeMs: st.mtimeMs
    };
  } catch {
    return { text: '', truncated: false, bytesRead: 0, mtimeMs: 0 };
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function extractUpdateStepsFromEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (entry.type && entry.type !== 'PLANNER_RESPONSE') return null;
  const calls = Array.isArray(entry.tool_calls) ? entry.tool_calls : [];
  let latest = null;
  for (const call of calls) {
    const name = typeof call?.name === 'string' ? call.name : '';
    if (name !== 'update_steps' && !/(?:^|[:.])update_steps$/.test(name)) continue;
    let raw = call?.args?.steps;
    if (typeof raw === 'string') {
      try { raw = JSON.parse(raw); } catch { continue; }
    }
    if (!Array.isArray(raw) || raw.length === 0) continue;
    if (normalizeNativeSteps(raw).totalSteps === 0) continue;
    latest = raw;
  }
  return latest;
}

function parseLinesReverse(text, { dropFirstLine = false } = {}) {
  const lines = text.split('\n');
  if (dropFirstLine && lines.length > 0) lines.shift();
  const parsed = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const raw = lines[i].trim();
    if (!raw) continue;
    try {
      const obj = JSON.parse(raw);
      if (obj && typeof obj === 'object') parsed.push(obj);
    } catch {
      // Tolerate truncated final/first JSONL line
    }
  }
  return parsed;
}

function inspectEntryTimestamp(entry, fallbackMs) {
  if (typeof entry?.created_at === 'string') {
    const parsed = Date.parse(entry.created_at);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  if (Number.isFinite(entry?.timestamp_ms) && entry.timestamp_ms > 0) {
    return entry.timestamp_ms;
  }
  return fallbackMs || null;
}

function listSafeTranscriptFiles(appDataDir, conversationId) {
  const logsDir = path.join(appDataDir, 'brain', conversationId, '.system_generated', 'logs');
  const chunksDir = path.join(logsDir, 'chunks', 'transcript');
  const files = [];

  try {
    const st = fs.lstatSync(chunksDir);
    if (st.isDirectory() && !st.isSymbolicLink()) {
      const names = fs.readdirSync(chunksDir)
        .filter((n) => n.endsWith('.jsonl'))
        .sort()
        .reverse();
      for (const name of names) {
        const safe = assertSafeBrainPath(path.join(chunksDir, name), conversationId, appDataDir);
        if (safe) files.push({ path: safe, name });
      }
    }
  } catch { /* no chunks dir */ }

  if (files.length === 0) {
    for (const candidate of ['transcript.jsonl', 'transcript_full.jsonl']) {
      const safe = assertSafeBrainPath(path.join(logsDir, candidate), conversationId, appDataDir);
      if (safe) {
        files.push({ path: safe, name: candidate });
        break;
      }
    }
  }
  return files;
}

function fileStamp(filePath) {
  try {
    const st = fs.statSync(filePath);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return '0:0';
  }
}

function emptyResult(conversationId, scanStatus = 'missing') {
  return {
    conversationId,
    scanStatus,
    source: 'none',
    steps: [],
    completedSteps: 0,
    skippedSteps: 0,
    totalSteps: 0,
    remainingSteps: 0,
    hasFailedStep: false,
    currentStepIndex: 0,
    currentStepTitle: '',
    trailingError: { hasError: false, message: '' },
    hasCompletionEvidence: false,
    staleSteps: false,
    deepAttempted: false,
    stamp: '',
    updatedAtMs: null,
    lastTranscriptMs: null
  };
}

export function createStepReader({
  appDataDir = getAntigravityDataDir(),
  maxCacheEntries = 512,
  maxDeepCacheEntries = 4096,
  defaultMaxChunks = 8,
  defaultMaxBytes = 512 * 1024,
  deepMaxChunks = 24,
  deepMaxBytes = 2 * 1024 * 1024
} = {}) {
  const cache = new Map();
  const deepResults = new Map();
  const deepPending = new Set();

  function touchCache(key, entry) {
    cache.delete(key);
    cache.set(key, entry);
    if (cache.size > maxCacheEntries) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  }

  function touchDeepResult(key, entry) {
    deepResults.delete(key);
    deepResults.set(key, entry);
    const cap = Math.max(maxDeepCacheEntries, maxCacheEntries * 4, 64);
    if (deepResults.size > cap) {
      const oldest = deepResults.keys().next().value;
      if (oldest !== undefined) deepResults.delete(oldest);
    }
  }

  function readConversationSteps(conversationId, { deep = false } = {}) {
    if (!isValidConversationId(conversationId)) {
      return emptyResult(String(conversationId || ''), 'missing');
    }

    const transcriptFiles = listSafeTranscriptFiles(appDataDir, conversationId);
    const taskMdPath = assertSafeBrainPath(path.join(appDataDir, 'brain', conversationId, 'task.md'), conversationId, appDataDir);
    if (transcriptFiles.length === 0 && !taskMdPath) {
      return emptyResult(conversationId, 'missing');
    }

    const latestFile = transcriptFiles[0] || null;
    const stamp = [
      latestFile ? `${latestFile.name}:${fileStamp(latestFile.path)}:${transcriptFiles.length}` : 'no-tx',
      taskMdPath ? fileStamp(taskMdPath) : 'no-md'
    ].join('|');

    const prevDeep = deepResults.get(conversationId);
    if (prevDeep && prevDeep.stamp === stamp) {
      touchDeepResult(conversationId, prevDeep);
      return prevDeep.result;
    }

    const prev = cache.get(conversationId) || prevDeep || null;
    if (prev && prev.stamp === stamp && (!deep || prev.deepDone || prev.result.scanStatus !== 'budget_exhausted')) {
      touchCache(conversationId, prev);
      return prev.result;
    }

    const maxChunks = deep ? deepMaxChunks : defaultMaxChunks;
    const maxBytes = deep ? deepMaxBytes : defaultMaxBytes;

    let remainingBytes = maxBytes;
    let foundUpdateSteps = null;
    let foundStepsTs = null;
    let lastTranscriptMs = null;
    let trailingErrorResolved = false;
    let outcomeResolved = false;
    let hasCompletionEvidence = false;
    let trailingError = { hasError: false, message: '' };
    let hitBudget = false;
    let scannedChunks = 0;

    for (const file of transcriptFiles) {
      if (scannedChunks >= maxChunks || remainingBytes <= 0) {
        hitBudget = true;
        break;
      }
      scannedChunks++;
      const chunk = readTailBounded(file.path, remainingBytes);
      remainingBytes -= chunk.bytesRead;
      if (chunk.mtimeMs && (!lastTranscriptMs || chunk.mtimeMs > lastTranscriptMs)) {
        lastTranscriptMs = chunk.mtimeMs;
      }
      if (chunk.truncated) hitBudget = true;

      const entries = parseLinesReverse(chunk.text, { dropFirstLine: chunk.truncated });
      for (const entry of entries) {
        const entryType = String(entry.type || '');
        const hasPlannerContent = entryType === 'PLANNER_RESPONSE'
          && typeof entry.content === 'string'
          && entry.content.trim().length > 0;
        const hasPlannerTools = entryType === 'PLANNER_RESPONSE'
          && Array.isArray(entry.tool_calls)
          && entry.tool_calls.length > 0;

        if (!trailingErrorResolved) {
          if (entryType === 'ERROR_MESSAGE') {
            trailingErrorResolved = true;
            trailingError = {
              hasError: true,
              message: String(entry.content || entry.error || 'Execution error').trim().slice(0, 220)
            };
          } else if (hasPlannerContent || hasPlannerTools) {
            trailingErrorResolved = true;
          }
        }

        if (!outcomeResolved) {
          if (entryType === 'ERROR_MESSAGE') {
            outcomeResolved = true;
            hasCompletionEvidence = false;
          } else if (hasPlannerContent || hasPlannerTools) {
            outcomeResolved = true;
            hasCompletionEvidence = hasPlannerContent && !hasPlannerTools;
          } else if (
            entryType === 'USER_REQUEST'
            || entryType === 'USER_MESSAGE'
            || entryType === 'TOOL_RESULT'
            || entryType === 'TOOL_OUTPUT'
          ) {
            outcomeResolved = true;
            hasCompletionEvidence = false;
          }
        }

        if (!foundUpdateSteps) {
          const steps = extractUpdateStepsFromEntry(entry);
          if (steps) {
            foundUpdateSteps = steps;
            foundStepsTs = inspectEntryTimestamp(entry, chunk.mtimeMs);
          }
        }

        if (foundUpdateSteps && trailingErrorResolved && outcomeResolved) break;
      }

      if (foundUpdateSteps && trailingErrorResolved && outcomeResolved) break;
    }

    // Check optional task.md
    let mdTasks = [];
    let mdMtimeMs = null;
    if (taskMdPath) {
      try {
        const st = fs.statSync(taskMdPath);
        if (st.size <= 256 * 1024) {
          mdMtimeMs = st.mtimeMs;
          mdTasks = parseChecklistMarkdown(fs.readFileSync(taskMdPath, 'utf8'));
        }
      } catch { /* ignore */ }
    }

    let chosenSteps = null;
    let source = 'none';
    let updatedAtMs = lastTranscriptMs;
    let scanStatus = 'confirmed_none';
    let staleSteps = false;

    const hasMd = mdTasks.length > 0;
    const hasNative = Array.isArray(foundUpdateSteps) && foundUpdateSteps.length > 0;

    if (hasNative && hasMd) {
      if (Number.isFinite(mdMtimeMs) && Number.isFinite(foundStepsTs) && mdMtimeMs > foundStepsTs) {
        chosenSteps = mdTasks;
        source = 'task.md';
        updatedAtMs = mdMtimeMs;
      } else {
        chosenSteps = foundUpdateSteps;
        source = 'update_steps';
        updatedAtMs = foundStepsTs ?? lastTranscriptMs;
      }
      scanStatus = 'found';
    } else if (hasNative) {
      chosenSteps = foundUpdateSteps;
      source = 'update_steps';
      updatedAtMs = foundStepsTs ?? lastTranscriptMs;
      scanStatus = 'found';
    } else if (hitBudget) {
      scanStatus = 'budget_exhausted';
      // Preserve previously cached valid step counts rather than erasing them or regressing to older task.md
      const cachedValid = prev?.lastKnownGoodSteps || null;
      if (cachedValid && cachedValid.totalSteps > 0) {
        chosenSteps = cachedValid.steps;
        source = cachedValid.source;
        updatedAtMs = cachedValid.updatedAtMs;
        staleSteps = true;
      }
    } else if (hasMd) {
      chosenSteps = mdTasks;
      source = 'task.md';
      updatedAtMs = mdMtimeMs;
      scanStatus = 'found';
    }

    const normalized = chosenSteps
      ? normalizeNativeSteps(chosenSteps)
      : normalizeNativeSteps([]);

    const deepAttempted = Boolean(deep || (prev && prev.stamp === stamp && prev.deepDone));
    const result = {
      conversationId,
      scanStatus,
      source,
      ...normalized,
      trailingError,
      hasCompletionEvidence,
      staleSteps,
      deepAttempted,
      stamp,
      updatedAtMs,
      lastTranscriptMs
    };

    const lastKnownGoodSteps = scanStatus === 'found' && normalized.totalSteps > 0
      ? { steps: normalized.steps, source, totalSteps: normalized.totalSteps, updatedAtMs }
      : (prev?.lastKnownGoodSteps || null);

    const entry = { stamp, result, lastKnownGoodSteps, deepDone: deepAttempted };
    touchCache(conversationId, entry);
    if (deepAttempted) {
      touchDeepResult(conversationId, entry);
    }
    return result;
  }

  function hasRenderChange(a, b) {
    if (!a || !b) return true;
    return a.scanStatus !== b.scanStatus
      || a.source !== b.source
      || a.completedSteps !== b.completedSteps
      || a.skippedSteps !== b.skippedSteps
      || a.totalSteps !== b.totalSteps
      || a.staleSteps !== b.staleSteps
      || a.hasCompletionEvidence !== b.hasCompletionEvidence
      || Boolean(a.trailingError?.hasError) !== Boolean(b.trailingError?.hasError)
      || String(a.trailingError?.message || '') !== String(b.trailingError?.message || '');
  }

  function scheduleDeepScan(conversationId, onComplete) {
    if (!isValidConversationId(conversationId)) return false;
    const cached = cache.get(conversationId);
    if (!cached || cached.result.scanStatus !== 'budget_exhausted' || cached.deepDone) return false;
    const prevDeep = deepResults.get(conversationId);
    if (prevDeep && prevDeep.stamp === cached.stamp) return false;
    const pendingKey = `${conversationId}|${cached.stamp}`;
    if (deepPending.has(pendingKey)) return false;

    const beforeResult = cached.result;
    deepPending.add(pendingKey);
    setImmediate(() => {
      deepPending.delete(pendingKey);
      try {
        const res = readConversationSteps(conversationId, { deep: true });
        if (hasRenderChange(beforeResult, res)) {
          onComplete?.(res);
        }
      } catch { /* best-effort background deep scan */ }
    });
    return true;
  }

  function clearCache() {
    cache.clear();
    deepResults.clear();
    deepPending.clear();
  }

  return { readConversationSteps, scheduleDeepScan, clearCache };
}
