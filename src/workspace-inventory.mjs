import fs from 'node:fs';
import path from 'node:path';
import {
  UNBOUND_WORKSPACE_KEY,
  decodeFileUri,
  displayNameFromWorkspacePath,
  getAntigravityDataDir,
  isLocalDiskWorkspacePath,
  isValidConversationId,
  normalizeWorkspaceKey
} from './paths.mjs';
import { readConversationDbMetadata } from './db-reader.mjs';

const FILE_URI_RE = /file:\/\/\/[^\s"'<>|]+/gi;
const DEFAULT_MAX_ANNOTATIONS_PER_PASS = 150;
const MAX_ANNOTATION_BYTES = 32 * 1024;
const DEFAULT_MAX_DB_PER_PASS = 80;

function isExistingDirectory(dirPath) {
  if (!dirPath) return false;
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function statFileStamp(filePath) {
  try {
    const st = fs.lstatSync(filePath);
    if (!st.isFile() || st.isSymbolicLink()) return null;
    return { mtimeMs: st.mtimeMs || 0, size: st.size || 0 };
  } catch {
    return null;
  }
}

function buildDbEntryStamp(dbStat, walStat) {
  const dbPart = `${dbStat.mtimeMs}:${dbStat.size}`;
  const walPart = walStat ? `${walStat.mtimeMs}:${walStat.size}` : 'none';
  return `${dbPart}|${walPart}`;
}

export function createHostWorkspaceScanner(appDataDir = getAntigravityDataDir(), {
  maxDbPerPass = DEFAULT_MAX_DB_PER_PASS,
  maxAnnotationsPerPass = DEFAULT_MAX_ANNOTATIONS_PER_PASS,
  resolveDriveTypes = undefined,
  readDbMetadata = readConversationDbMetadata
} = {}) {
  const annIndex = new Map();
  const dbIndex = new Map();
  const driveOpts = resolveDriveTypes ? { resolveDriveTypes } : {};

  function scanPass() {
    const found = new Map();
    const conversationToWorkspace = {};
    const scannedConversations = [];

    const registerDir = (decoded, source) => {
      if (!decoded) return '';
      if (!isLocalDiskWorkspacePath(decoded, driveOpts)) return '';
      const key = normalizeWorkspaceKey(decoded);
      if (!key) return '';
      if (!isExistingDirectory(decoded)) return '';
      if (!found.has(key)) {
        found.set(key, {
          workspaceKey: key,
          workspacePath: path.resolve(decoded),
          displayName: displayNameFromWorkspacePath(decoded) || key,
          source
        });
      }
      return key;
    };

    // 1. Incremental scan of read-only annotations/*.pbtxt|*.json
    const annDir = path.join(appDataDir, 'annotations');
    let totalAnnCount = 0;
    try {
      if (fs.statSync(annDir).isDirectory()) {
        const currentAnnFiles = [];
        const liveAnnSet = new Set();
        for (const file of fs.readdirSync(annDir)) {
          if (!file.endsWith('.pbtxt') && !file.endsWith('.json')) continue;
          const fullPath = path.join(annDir, file);
          const st = statFileStamp(fullPath);
          if (!st || st.size > MAX_ANNOTATION_BYTES) continue;
          liveAnnSet.add(file);
          currentAnnFiles.push({ file, fullPath, stamp: `${st.mtimeMs}:${st.size}`, mtimeMs: st.mtimeMs });
        }
        for (const oldFile of [...annIndex.keys()]) {
          if (!liveAnnSet.has(oldFile)) annIndex.delete(oldFile);
        }
        currentAnnFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
        totalAnnCount = currentAnnFiles.length;

        let annBudget = maxAnnotationsPerPass;
        for (const item of currentAnnFiles) {
          const cached = annIndex.get(item.file);
          if (cached && cached.stamp === item.stamp) continue;
          if (annBudget <= 0) break;
          annBudget--;
          try {
            const raw = fs.readFileSync(item.fullPath, 'utf8');
            const cid = item.file.replace(/\.(?:pbtxt|json)$/i, '');
            const uris = raw.match(FILE_URI_RE) || [];
            const decodedPaths = uris.map((u) => decodeFileUri(u)).filter(Boolean);
            annIndex.set(item.file, { stamp: item.stamp, cid, decodedPaths });
          } catch {
            annIndex.set(item.file, { stamp: item.stamp, cid: '', decodedPaths: [] });
          }
        }

        for (const entry of annIndex.values()) {
          for (const decoded of entry.decodedPaths) {
            const key = registerDir(decoded, 'host_annotations');
            if (key && isValidConversationId(entry.cid) && !conversationToWorkspace[entry.cid]) {
              conversationToWorkspace[entry.cid] = key;
            }
          }
        }
      } else {
        annIndex.clear();
      }
    } catch {
      annIndex.clear();
    }

    // 2. Incremental scan of conversations/*.db (+ -wal change detection) via zero-write temp staging
    const convDir = path.join(appDataDir, 'conversations');
    let totalDbCount = 0;
    let failedDbCount = 0;
    try {
      if (fs.statSync(convDir).isDirectory()) {
        const dbFiles = [];
        const liveCids = new Set();
        for (const name of fs.readdirSync(convDir)) {
          if (!name.endsWith('.db')) continue;
          const cid = name.slice(0, -3);
          if (!isValidConversationId(cid) || /autocommit/i.test(cid)) continue;
          const fullDbPath = path.join(convDir, name);
          const dbStat = statFileStamp(fullDbPath);
          if (!dbStat) continue;
          const walStat = statFileStamp(`${fullDbPath}-wal`);
          const stamp = buildDbEntryStamp(dbStat, walStat);
          const mtimeMs = Math.max(dbStat.mtimeMs, walStat?.mtimeMs || 0);
          liveCids.add(cid);
          dbFiles.push({ cid, stamp, mtimeMs });
        }

        for (const oldCid of [...dbIndex.keys()]) {
          if (!liveCids.has(oldCid)) dbIndex.delete(oldCid);
        }

        dbFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
        totalDbCount = dbFiles.length;

        let dbBudget = maxDbPerPass;
        for (const item of dbFiles) {
          const cached = dbIndex.get(item.cid);
          if (cached && cached.stamp === item.stamp) continue;
          if (dbBudget <= 0) break;
          dbBudget--;

          const meta = readDbMetadata(item.cid, { appDataDir });
          const isPermanentSkip = !meta.ok && (
            meta.skippedReason === 'db_too_large'
            || meta.skippedReason === 'invalid_conversation_id'
            || meta.skippedReason === 'sqlite_unavailable'
          );
          if (!meta.ok && !isPermanentSkip) {
            // Do not cache retryable staging/read failures; keep visible in coverage so next pass retries
            dbIndex.delete(item.cid);
            failedDbCount++;
            continue;
          }
          dbIndex.set(item.cid, {
            stamp: item.stamp,
            ok: Boolean(meta.ok),
            workspacePath: meta.ok ? (meta.workspacePath || '') : '',
            hasSteps: Boolean(meta.ok && meta.hasSteps),
            lastGenError: meta.ok ? (meta.lastGenError || '') : '',
            updatedAtMs: (meta.ok && meta.updatedAtMs) ? meta.updatedAtMs : item.mtimeMs
          });
        }

        for (const [cid, entry] of dbIndex.entries()) {
          if (!entry.ok) continue;
          const key = entry.workspacePath ? registerDir(entry.workspacePath, 'host_db') : '';
          if (key) {
            conversationToWorkspace[cid] = key;
            scannedConversations.push({
              id: cid,
              title: cid,
              workspaceKey: key,
              workspacePath: found.get(key)?.workspacePath || entry.workspacePath,
              status: 1,
              hasHistory: Boolean(entry.hasSteps),
              lastGenError: entry.lastGenError || '',
              lastModifiedMs: entry.updatedAtMs || 0
            });
          } else if (entry.hasSteps || entry.lastGenError || entry.updatedAtMs > 0) {
            scannedConversations.push({
              id: cid,
              title: cid,
              workspaceKey: UNBOUND_WORKSPACE_KEY,
              workspacePath: '',
              status: 1,
              hasHistory: Boolean(entry.hasSteps),
              lastGenError: entry.lastGenError || '',
              lastModifiedMs: entry.updatedAtMs || 0
            });
          }
        }
      } else {
        dbIndex.clear();
      }
    } catch {
      dbIndex.clear();
    }

    const indexedDbCount = dbIndex.size;
    const indexedAnnCount = annIndex.size;
    const complete = failedDbCount === 0 && indexedDbCount >= totalDbCount && indexedAnnCount >= totalAnnCount;

    return {
      workspaces: [...found.values()],
      conversationToWorkspace,
      scannedConversations,
      scanCoverage: {
        indexedDbCount,
        totalDbCount,
        failedDbCount,
        indexedAnnCount,
        totalAnnCount,
        complete
      }
    };
  }

  function reset() {
    annIndex.clear();
    dbIndex.clear();
  }

  return { scanPass, reset };
}

export function scanLocalHostWorkspaces(appDataDir = getAntigravityDataDir(), {
  maxDbScan = DEFAULT_MAX_DB_PER_PASS,
  maxAnnotationsScan = DEFAULT_MAX_ANNOTATIONS_PER_PASS
} = {}) {
  return createHostWorkspaceScanner(appDataDir, {
    maxDbPerPass: maxDbScan,
    maxAnnotationsPerPass: maxAnnotationsScan
  }).scanPass();
}

export function collectAllWorkspaces({ overrides = null, state = null, cdpDiscovered = [], hostScanned = [] } = {}) {
  const merged = new Map();
  const regMap = overrides?.registeredWorkspaces || state?.registeredWorkspaces || {};
  const hostList = Array.isArray(hostScanned) ? hostScanned : (hostScanned?.workspaces || []);

  const add = (workspacePath, displayName, source) => {
    const key = normalizeWorkspaceKey(workspacePath);
    if (!key) return;
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, {
        workspaceKey: key,
        workspacePath: String(workspacePath).trim(),
        displayName: String(displayName || displayNameFromWorkspacePath(workspacePath) || key).trim(),
        sources: [source]
      });
    } else if (!existing.sources.includes(source)) {
      existing.sources.push(source);
    }
  };

  for (const reg of Object.values(regMap)) {
    if (reg?.workspacePath) add(reg.workspacePath, reg.displayName, reg.source || 'registered');
  }
  for (const proj of Object.values(state?.projects || {})) {
    if (proj?.workspacePath) add(proj.workspacePath, proj.displayName, 'state');
  }
  for (const item of hostList) {
    if (item?.workspacePath) add(item.workspacePath, item.displayName, item.source || 'host_metadata');
  }
  for (const item of cdpDiscovered || []) {
    if (item?.workspacePath) add(item.workspacePath, item.displayName, 'cdp');
  }

  return merged;
}
