import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  decodeFileUri,
  getAntigravityDataDir,
  isValidConversationId,
  normalizeWorkspaceKey
} from './paths.mjs';

export const MAX_STAGE_DB_BYTES = 64 * 1024 * 1024;
const FILE_URI_RE = /file:\/\/\/[^\s"'<>|\x00-\x1f]+/i;

function readVarint(buf, offset) {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < buf.length && shift < 64n) {
    const byte = buf[pos++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: Number(result), next: pos };
    }
    shift += 7n;
  }
  return null;
}

function parseProtoFields(buf) {
  const fields = new Map();
  let pos = 0;
  while (pos < buf.length) {
    const tagInfo = readVarint(buf, pos);
    if (!tagInfo) break;
    pos = tagInfo.next;
    const fieldNum = tagInfo.value >>> 3;
    const wireType = tagInfo.value & 7;
    if (fieldNum <= 0) break;

    let val;
    if (wireType === 0) {
      const v = readVarint(buf, pos);
      if (!v) break;
      val = v.value;
      pos = v.next;
    } else if (wireType === 1) {
      if (pos + 8 > buf.length) break;
      val = buf.subarray(pos, pos + 8);
      pos += 8;
    } else if (wireType === 2) {
      const lenInfo = readVarint(buf, pos);
      if (!lenInfo) break;
      pos = lenInfo.next;
      if (lenInfo.value < 0 || pos + lenInfo.value > buf.length) break;
      val = buf.subarray(pos, pos + lenInfo.value);
      pos += lenInfo.value;
    } else if (wireType === 5) {
      if (pos + 4 > buf.length) break;
      val = buf.subarray(pos, pos + 4);
      pos += 4;
    } else {
      break;
    }

    const list = fields.get(fieldNum) || [];
    list.push(val);
    fields.set(fieldNum, list);
  }
  return fields;
}

function findFileUriInProtobuf(buf, depth = 0) {
  if (!buf || !buf.length || depth > 5) return '';
  const fields = parseProtoFields(buf);
  for (const values of fields.values()) {
    for (const v of values) {
      if (!Buffer.isBuffer(v) && !(v instanceof Uint8Array)) continue;
      const b = Buffer.isBuffer(v) ? v : Buffer.from(v);
      const asText = b.toString('utf8');
      if (/^file:\/\//i.test(asText.trim())) {
        return asText.trim();
      }
      const nested = findFileUriInProtobuf(b, depth + 1);
      if (nested) return nested;
    }
  }
  // Safe regex fallback inside decoded UTF-8 text
  const m = Buffer.from(buf).toString('utf8').match(FILE_URI_RE);
  return m ? m[0].trim() : '';
}

function decodeGenerationError(buf) {
  if (!buf || !buf.length) return '';
  const fields = parseProtoFields(Buffer.isBuffer(buf) ? buf : Buffer.from(buf));
  const f5 = fields.get(5);
  if (f5 && f5.length > 0 && (Buffer.isBuffer(f5[0]) || f5[0] instanceof Uint8Array)) {
    return Buffer.from(f5[0]).toString('utf8').trim().slice(0, 220);
  }
  return '';
}

function emptyMeta(skippedReason = '') {
  return {
    ok: false,
    ...(skippedReason ? { skippedReason } : {}),
    workspaceUri: '',
    workspacePath: '',
    workspaceKey: '',
    lastGenError: '',
    hasSteps: false,
    updatedAtMs: null
  };
}

/**
 * Zero-write SQLite metadata reader:
 * Copies target .db (and optional -wal) into an isolated temp directory before opening
 * with node:sqlite so ZERO -shm/-wal/checkpoint writes ever touch the host conversations/ directory.
 */
export function readConversationDbMetadata(conversationId, {
  appDataDir = getAntigravityDataDir(),
  maxStageBytes = MAX_STAGE_DB_BYTES
} = {}) {
  if (!isValidConversationId(conversationId)) {
    return emptyMeta('invalid_conversation_id');
  }

  const convDir = path.join(appDataDir, 'conversations');
  const dbPath = path.join(convDir, `${conversationId}.db`);
  const walPath = `${dbPath}-wal`;

  let dbStat;
  try {
    dbStat = fs.lstatSync(dbPath);
    if (!dbStat.isFile() || dbStat.isSymbolicLink()) return emptyMeta('not_a_regular_file');
  } catch {
    return emptyMeta('not_found');
  }

  let walStat = null;
  try {
    const ws = fs.lstatSync(walPath);
    if (ws.isFile() && !ws.isSymbolicLink()) walStat = ws;
  } catch { /* no wal */ }

  const totalBytes = dbStat.size + (walStat ? walStat.size : 0);
  if (totalBytes > maxStageBytes) {
    return emptyMeta('db_too_large');
  }

  const updatedAtMs = Math.max(dbStat.mtimeMs || 0, walStat?.mtimeMs || 0) || null;
  let stageDir = '';
  let db = null;

  try {
    stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptmod-sp-db-'));
    const stagedDb = path.join(stageDir, 'conv.db');
    fs.copyFileSync(dbPath, stagedDb);
    if (walStat) {
      fs.copyFileSync(walPath, `${stagedDb}-wal`);
    }

    // Open staged temp copy (never the native path) so SQLite can replay copied WAL cleanly
    db = new DatabaseSync(stagedDb);

    let workspaceUri = '';
    try {
      const row = db.prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'").get();
      if (row?.data) {
        workspaceUri = findFileUriInProtobuf(Buffer.from(row.data));
      }
    } catch { /* table optional */ }

    let lastGenError = '';
    try {
      const genRow = db.prepare('SELECT data FROM gen_metadata ORDER BY idx DESC LIMIT 1').get();
      if (genRow?.data) {
        lastGenError = decodeGenerationError(Buffer.from(genRow.data));
      }
    } catch { /* table optional */ }

    let hasSteps = false;
    try {
      const stepRow = db.prepare('SELECT 1 AS ok FROM steps LIMIT 1').get();
      hasSteps = Boolean(stepRow?.ok);
    } catch { /* table optional */ }

    const workspacePath = workspaceUri ? decodeFileUri(workspaceUri) : '';
    const workspaceKey = workspacePath ? normalizeWorkspaceKey(workspacePath) : '';

    return {
      ok: true,
      workspaceUri,
      workspacePath,
      workspaceKey,
      lastGenError,
      hasSteps,
      updatedAtMs
    };
  } catch (err) {
    return emptyMeta(`sqlite_read_error:${err?.code || err?.message || 'unknown'}`);
  } finally {
    if (db) {
      try { db.close(); } catch {}
    }
    if (stageDir) {
      try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch {}
    }
  }
}
