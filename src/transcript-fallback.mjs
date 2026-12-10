import fs from 'node:fs';
import path from 'node:path';
import { assertSafeBrainPath, getAntigravityDataDir, isValidConversationId } from './paths.mjs';

const DEFAULT_MAX_BYTES = 256 * 1024;
const DEFAULT_BUDGET_MS = 500;

const STEP_STATUS_MAP = Object.freeze({
  done: 'done',
  complete: 'done',
  completed: 'done',
  in_progress: 'in_progress',
  running: 'in_progress',
  pending: 'pending',
  skipped: 'skipped',
  failed: 'failed',
  needs_condition: 'needs_condition'
});

function parseChecklistMarkdown(markdown) {
  const lines = String(markdown || '').split(/\r?\n/);
  const items = [];
  for (const line of lines) {
    const m = line.match(/^(\s*)[-*+]\s+\[([ xX/\-])\]\s+(.+)/);
    if (!m) continue;
    const mark = m[2];
    const status = /x/i.test(mark) ? 'done' : /[/\-]/.test(mark) ? 'in_progress' : 'pending';
    const title = m[3].replace(/\*\*|`/g, '').trim().slice(0, 200);
    if (title) items.push({ depth: m[1].length, title, status });
  }
  // Keep leaf tasks only so parent headers are not double counted
  return items
    .filter((item, idx) => !items[idx + 1] || items[idx + 1].depth <= item.depth)
    .map(({ title, status }) => ({ title, status }));
}

function readTailBounded(filePath, maxBytes) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size === 0) return '';
    const start = Math.max(0, st.size - maxBytes);
    const len = st.size - start;
    const buf = Buffer.allocUnsafe(len);
    const bytesRead = fs.readSync(fd, buf, 0, len, start);
    let text = buf.toString('utf8', 0, bytesRead);
    if (start > 0) {
      const nl = text.indexOf('\n');
      text = nl >= 0 ? text.slice(nl + 1) : '';
    }
    return text;
  } finally {
    fs.closeSync(fd);
  }
}

function findLatestTranscriptFile(conversationId, explicitPath, appDataDir) {
  if (explicitPath) {
    const safe = assertSafeBrainPath(explicitPath, conversationId, appDataDir);
    if (safe) return safe;
  }
  const direct = path.join(appDataDir, 'brain', conversationId, '.system_generated', 'logs', 'transcript.jsonl');
  const safeDirect = assertSafeBrainPath(direct, conversationId, appDataDir);
  if (safeDirect) return safeDirect;

  const chunksDir = path.join(appDataDir, 'brain', conversationId, '.system_generated', 'logs', 'chunks', 'transcript');
  try {
    const st = fs.lstatSync(chunksDir);
    if (!st.isDirectory() || st.isSymbolicLink()) return null;
    const files = fs.readdirSync(chunksDir).filter((f) => f.endsWith('.jsonl')).sort();
    if (!files.length) return null;
    return assertSafeBrainPath(path.join(chunksDir, files[files.length - 1]), conversationId, appDataDir);
  } catch {
    return null;
  }
}

export function extractTurnFallback({
  conversationId,
  transcriptPath = '',
  initialNumSteps = 0,
  taskMdTouchedInTurn = false,
  appDataDir = getAntigravityDataDir(),
  maxBytes = DEFAULT_MAX_BYTES,
  budgetMs = DEFAULT_BUDGET_MS
} = {}) {
  if (!isValidConversationId(conversationId)) return null;
  const startMs = Date.now();
  const minStep = Number.isInteger(initialNumSteps) && initialNumSteps >= 0 ? initialNumSteps : 0;

  let steps = [];
  let source = 'transcript_fallback';
  let sawTaskMdWrite = Boolean(taskMdTouchedInTurn);
  const unobservedWrites = new Set();

  const resolvedTranscript = findLatestTranscriptFile(conversationId, transcriptPath, appDataDir);
  if (resolvedTranscript && (Date.now() - startMs) < budgetMs) {
    try {
      const text = readTailBounded(resolvedTranscript, maxBytes);
      const lines = text.split('\n');
      for (const line of lines) {
        if ((Date.now() - startMs) >= budgetMs) break;
        const trimmed = line.trim();
        if (!trimmed) continue;
        let rec;
        try { rec = JSON.parse(trimmed); } catch { continue; }
        if (!rec || typeof rec !== 'object') continue;
        const stepIdx = Number.isInteger(rec.step_index) ? rec.step_index : -1;
        if (stepIdx < minStep) continue;

        const calls = Array.isArray(rec.tool_calls) ? rec.tool_calls : [];
        for (const call of calls) {
          const callName = String(call?.name || '').trim();
          const args = call?.args && typeof call.args === 'object' ? call.args : {};

          if (callName === 'update_steps' || /(?:^|[:.])update_steps$/.test(callName)) {
            let rawSteps = args.steps;
            if (typeof rawSteps === 'string') {
              try { rawSteps = JSON.parse(rawSteps); } catch { rawSteps = null; }
            }
            if (Array.isArray(rawSteps)) {
              const parsed = [];
              for (const item of rawSteps) {
                if (!item || typeof item !== 'object') continue;
                const title = String(item.title || '').trim().slice(0, 200);
                if (!title) continue;
                const status = STEP_STATUS_MAP[String(item.status || 'pending').trim().toLowerCase()] || 'pending';
                parsed.push({ title, status });
              }
              if (parsed.length > 0) {
                steps = parsed;
                source = 'transcript_fallback';
              }
            }
          }

          if (['edit_file', 'write_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content'].includes(callName) || /apply_edits$/.test(callName)) {
            const p = String(args.path || args.Path || args.TargetFile || '').trim();
            if (p) {
              unobservedWrites.add(p);
              if (/(?:^|[\\/])task\.md$/i.test(p)) sawTaskMdWrite = true;
            }
          }
        }
      }
    } catch { /* bounded best-effort */ }
  }

  // Only fall back to task.md if explicitly attributed to current turn
  if (steps.length === 0 && sawTaskMdWrite && (Date.now() - startMs) < budgetMs) {
    const taskMdCandidate = path.join(appDataDir, 'brain', conversationId, 'task.md');
    const safeTaskMd = assertSafeBrainPath(taskMdCandidate, conversationId, appDataDir);
    if (safeTaskMd) {
      try {
        const md = readTailBounded(safeTaskMd, Math.min(maxBytes, 64 * 1024));
        const parsedMd = parseChecklistMarkdown(md);
        if (parsedMd.length > 0) {
          steps = parsedMd;
          source = 'task_md_fallback';
        }
      } catch { /* best-effort */ }
    }
  }

  const completedSteps = steps.filter((s) => s.status === 'done').length;
  const totalSteps = steps.length;
  const currentStep = steps.find((s) => s.status === 'in_progress' || s.status === 'failed' || s.status === 'needs_condition')
    || steps.find((s) => s.status === 'pending')
    || steps[steps.length - 1];

  return {
    steps,
    completedSteps,
    totalSteps,
    currentStepTitle: currentStep?.title || '',
    source,
    inferred: true,
    unobservedWrites: [...unobservedWrites].slice(0, 10)
  };
}
