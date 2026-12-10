import fs from 'node:fs';
import path from 'node:path';
import {
  decodeFileUri,
  displayNameFromWorkspacePath,
  getAntigravityDataDir,
  normalizeWorkspaceKey
} from './paths.mjs';

const FILE_URI_RE = /file:\/\/\/[^\s"'<>|]+/gi;
const MAX_ANNOTATION_FILES = 150;
const MAX_ANNOTATION_BYTES = 32 * 1024;

function isExistingDirectory(dirPath) {
  if (!dirPath) return false;
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

export function scanLocalHostWorkspaces(appDataDir = getAntigravityDataDir()) {
  const found = new Map();
  const annDir = path.join(appDataDir, 'annotations');
  try {
    if (!fs.statSync(annDir).isDirectory()) return [];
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

      const matches = raw.match(FILE_URI_RE) || [];
      for (const uri of matches) {
        const decoded = decodeFileUri(uri);
        if (!decoded) continue;
        const key = normalizeWorkspaceKey(decoded);
        if (!key || found.has(key)) continue;
        if (!isExistingDirectory(decoded)) continue;
        found.set(key, {
          workspaceKey: key,
          workspacePath: path.resolve(decoded),
          displayName: displayNameFromWorkspacePath(decoded) || key,
          source: 'host_metadata'
        });
      }
    }
  } catch {
    return [];
  }
  return [...found.values()];
}

export function collectAllWorkspaces({ state, cdpDiscovered = [], hostScanned = [] } = {}) {
  const merged = new Map();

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

  for (const reg of Object.values(state?.registeredWorkspaces || {})) {
    if (reg?.workspacePath) add(reg.workspacePath, reg.displayName, reg.source || 'registered');
  }
  for (const proj of Object.values(state?.projects || {})) {
    if (proj?.workspacePath) add(proj.workspacePath, proj.displayName, 'state');
  }
  for (const item of hostScanned || []) {
    if (item?.workspacePath) add(item.workspacePath, item.displayName, item.source || 'host_metadata');
  }
  for (const item of cdpDiscovered || []) {
    if (item?.workspacePath) add(item.workspacePath, item.displayName, 'cdp');
  }

  return merged;
}
