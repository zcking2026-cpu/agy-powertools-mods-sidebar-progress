import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

import { readConversationDbMetadata } from '../src/db-reader.mjs';
import { normalizeWorkspaceKey } from '../src/paths.mjs';

function encodeVarint(num) {
  const out = [];
  let n = num >>> 0;
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  out.push(n);
  return Buffer.from(out);
}

function encodeLengthDelimited(fieldNum, payloadBuf) {
  const tag = encodeVarint((fieldNum << 3) | 2);
  const len = encodeVarint(payloadBuf.length);
  return Buffer.concat([tag, len, payloadBuf]);
}

function snapshotDir(dir) {
  const entries = fs.readdirSync(dir).sort();
  return entries.map((name) => {
    const st = fs.statSync(path.join(dir, name));
    return { name, size: st.size, mtimeMs: st.mtimeMs };
  });
}

test('readConversationDbMetadata reads WAL SQLite via isolated temp copy with ZERO host directory writes', () => {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptmod-db-'));
  const convDir = path.join(appDir, 'conversations');
  fs.mkdirSync(convDir, { recursive: true });
  const cid = 'conv-wal-1';
  const dbPath = path.join(convDir, `${cid}.db`);

  let writerDb = null;
  try {
    writerDb = new DatabaseSync(dbPath);
    writerDb.exec('PRAGMA journal_mode = WAL;');
    writerDb.exec('CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB);');
    writerDb.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);');
    writerDb.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB);');

    // Keep an uncheckpointed write in WAL while writerDb remains open (portable across Windows & POSIX)
    const wsDir = path.join(appDir, 'demo-wal');
    fs.mkdirSync(wsDir, { recursive: true });
    const wsUri = pathToFileURL(wsDir).href;
    const wsPayload = encodeLengthDelimited(1, Buffer.from(wsUri, 'utf8'));
    const metaBlob = encodeLengthDelimited(1, wsPayload);
    writerDb.prepare('INSERT INTO trajectory_metadata_blob (id, data) VALUES (?, ?)').run('main', metaBlob);

    const genErrBlob = encodeLengthDelimited(5, Buffer.from('rate limit 429 error', 'utf8'));
    writerDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(0, genErrBlob);
    writerDb.prepare('INSERT INTO steps (idx, step_type, status, metadata) VALUES (?, ?, ?, ?)').run(0, 1, 3, Buffer.alloc(0));

    const before = snapshotDir(convDir);
    const meta = readConversationDbMetadata(cid, { appDataDir: appDir });
    const after = snapshotDir(convDir);

    assert.equal(meta.ok, true);
    assert.equal(meta.workspaceUri, wsUri);
    assert.equal(meta.workspaceKey, normalizeWorkspaceKey(wsDir));
    assert.equal(meta.lastGenError, 'rate limit 429 error');
    assert.equal(meta.hasSteps, true);
    // CRITICAL INVARIANT: native conversations/ directory completely untouched
    assert.deepEqual(after, before);
  } finally {
    try { writerDb?.close(); } catch {}
    fs.rmSync(appDir, { recursive: true, force: true });
  }
});

test('readConversationDbMetadata skips oversized db without staging or opening', () => {
  const appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptmod-db-big-'));
  const convDir = path.join(appDir, 'conversations');
  fs.mkdirSync(convDir, { recursive: true });
  const cid = 'conv-big-1';
  fs.writeFileSync(path.join(convDir, `${cid}.db`), Buffer.alloc(2048));
  try {
    const res = readConversationDbMetadata(cid, { appDataDir: appDir, maxStageBytes: 1024 });
    assert.equal(res.ok, false);
    assert.equal(res.skippedReason, 'db_too_large');
  } finally {
    fs.rmSync(appDir, { recursive: true, force: true });
  }
});
