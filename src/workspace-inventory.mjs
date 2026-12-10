import fs from 'node:fs';
import path from 'node:path';
import {
  decodeFileUri,
  displayNameFromWorkspacePath,
  getAntigravityDataDir,
  isValidConversationId,
  normalizeWorkspaceKey
} from './paths.mjs';
import { readConversationDbMetadata } from './db-reader.mjs';

const FILE_URI_RE = /file:\/\/\/[^\s"'<>|]+/gi;
const MAX_ANNOTATION_FILES = 150;
const MAX_ANNOTATION_BYTES = 32 * 1024;
const DEFAULT_MAX_DB_SCAN = 80;

function isExistingDirectory(dirPath) {
  if (!dirPath) return false;
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

export function scanLocalHostWorkspaces(appDataDir = getAntigravityDataDir(), { maxDbScan = DEFAULT_MAX_DB_SCAN } = {}) {
  const found = new Map();
  const conversationToWorkspace = {};
  const scannedConversations = [];

  const registerDir = (decoded, source) => {
    if (!decoded) return '';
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

  // 1. Scan read-only annotations/*.pbtxt
  const annDir = path.join(appDataDir, 'annotations');
  try {
    if (fs.statSync(annDir).isDirectory()) {
      const files = fs.readdirSync(annDir)
        .filter((f) => f.endsWith('.pbtxt') || f.endsWith('.json'))
        .slice(0, MAX_ANNOTATION_FILES);

      for (const file of files) {
        const fullPath = path.join(annDir, file);
        let raw = '';
        try {
          const st = fs.lstatSync(fullPath);
          if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_ANNOTATION_BYTES) continue;
          raw = fs.readFileSync(fullPath, 'utf8');
        } catch {
          continue;
        }
        const cid = file.replace(/\.(?:pbtxt|json)$/i, '');
        const matches = raw.match(FILE_URI_RE) || [];
        for (const uri of matches) {
          const key = registerDir(decodeFileUri(uri), 'host_annotations');
          if (key && isValidConversationId(cid) && !conversationToWorkspace[cid]) {
            conversationToWorkspace[cid] = key;
          }
        }
      }
    }
  } catch { /* annotations dir optional */ }

  // 2. Scan recent conversations/*.db via zero-write temp staging
  const convDir = path.join(appDataDir, 'conversations');
  try {
    if (fs.statSync(convDir).isDirectory()) {
      const dbFiles = [];
      for (const name of fs.readdirSync(convDir)) {
        if (!name.endsWith('.db')) continue;
        const cid = name.slice(0, -3);
        if (!isValidConversationId(cid)) continue;
        try {
          const st = fs.lstatSync(path.join(convDir, name));
          if (st.isFile() && !st.isSymbolicLink()) {
            dbFiles.push({ cid, mtimeMs: st.mtimeMs || 0 });
          }
        } catch { /* skip */ }
      }
      dbFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);

      for (const entry of dbFiles.slice(0, maxDbScan)) {
        const meta = readConversationDbMetadata(entry.cid, { appDataDir });
        if (!meta.ok) continue;
        const key = meta.workspacePath ? registerDir(meta.workspacePath, 'host_db') : '';
        if (key) {
          conversationToWorkspace[entry.cid] = key;
          scannedConversations.push({
            id: entry.cid,
            title: entry.cid,
            workspaceKey: key,
            workspacePath: found.get(key)?.workspacePath || meta.workspacePath,
            status: 1,
            hasHistory: Boolean(meta.hasSteps),
            lastGenError: meta.lastGenError || '',
            lastModifiedMs: meta.updatedAtMs || entry.mtimeMs
          });
        }
      }
    }
  } catch { /* conversations dir optional */ }

  return {
    workspaces: [...found.values()],
    conversationToWorkspace,
    scannedConversations
  };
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
