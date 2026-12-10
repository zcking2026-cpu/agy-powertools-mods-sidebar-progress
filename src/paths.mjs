import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PLUGIN_ID = 'agy-powertools-mods-sidebar-progress';
const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export function isValidConversationId(id) {
  return typeof id === 'string' && SAFE_ID_RE.test(id);
}

export function decodeFileUri(uri, platform = process.platform) {
  if (typeof uri !== 'string') return '';
  const trimmed = uri.trim();
  if (!trimmed) return '';
  if (!/^file:\/\//i.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    let pathname = decodeURIComponent(parsed.pathname || '');
    if (platform === 'win32') {
      if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') {
        return `//${parsed.hostname}${pathname}`;
      }
      if (/^\/[a-zA-Z]:/.test(pathname)) {
        pathname = pathname.slice(1);
      }
    }
    return pathname;
  } catch {
    return '';
  }
}

export function normalizeWorkspaceKey(inputPath, platform = process.platform) {
  if (typeof inputPath !== 'string') return '';
  let raw = inputPath.trim();
  if (!raw) return '';
  if (/^file:\/\//i.test(raw)) {
    raw = decodeFileUri(raw, platform);
    if (!raw) return '';
  }
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const resolved = pathApi.resolve(raw);
  let normalized = resolved.replace(/\\/g, '/');
  if (platform === 'win32') {
    if (/^[a-zA-Z]:\/+$/.test(normalized)) {
      normalized = `${normalized[0].toLowerCase()}:/`;
    } else {
      normalized = normalized.replace(/\/+$/, '');
      normalized = normalized.toLowerCase();
    }
  } else if (normalized.length > 1) {
    normalized = normalized.replace(/\/+$/, '');
  }
  return normalized;
}

export function displayNameFromWorkspacePath(workspacePath, platform = process.platform) {
  if (typeof workspacePath !== 'string' || !workspacePath.trim()) return '';
  const decoded = /^file:\/\//i.test(workspacePath) ? decodeFileUri(workspacePath, platform) : workspacePath.trim();
  const clean = decoded.replace(/[\\/]+$/, '');
  if (!clean) return decoded;
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const base = pathApi.basename(clean);
  return base || clean;
}

export function getAntigravityDataDir(env = process.env, home = os.homedir()) {
  const override = typeof env?.ANTIGRAVITY_APP_DATA_DIR === 'string' ? env.ANTIGRAVITY_APP_DATA_DIR.trim() : '';
  if (override) return path.resolve(override);
  return path.join(path.resolve(home), '.gemini', 'antigravity');
}

export function getPluginDataDir(env = process.env, home = os.homedir()) {
  const override = typeof env?.SIDEBAR_PROGRESS_DATA_DIR === 'string' ? env.SIDEBAR_PROGRESS_DATA_DIR.trim() : '';
  if (override) return path.resolve(override);
  return path.join(getAntigravityDataDir(env, home), 'plugin_data', PLUGIN_ID);
}

export function getPluginInstallDir(home = os.homedir()) {
  return path.join(path.resolve(home), '.gemini', 'config', 'plugins', PLUGIN_ID);
}

export function assertSafeBrainPath(targetPath, conversationId, appDataDir = getAntigravityDataDir()) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) return null;
  if (!isValidConversationId(conversationId)) return null;
  try {
    const brainRoot = path.resolve(appDataDir, 'brain', conversationId);
    const rootStat = fs.lstatSync(brainRoot);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return null;
    const realRoot = fs.realpathSync(brainRoot);

    const candidate = path.resolve(targetPath);
    const relLogical = path.relative(brainRoot, candidate);
    if (!relLogical || relLogical.startsWith('..') || path.isAbsolute(relLogical)) return null;

    // Reject any symlink segment along path
    let cur = brainRoot;
    for (const seg of relLogical.split(/[\\/]/)) {
      cur = path.join(cur, seg);
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink()) return null;
    }

    const realTarget = fs.realpathSync(candidate);
    const relReal = path.relative(realRoot, realTarget);
    if (!relReal || relReal.startsWith('..') || path.isAbsolute(relReal)) return null;
    if (!fs.statSync(realTarget).isFile()) return null;
    return realTarget;
  } catch {
    return null;
  }
}
