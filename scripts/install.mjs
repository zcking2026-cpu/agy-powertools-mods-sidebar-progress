import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPluginInstallDir, PLUGIN_ID } from '../src/paths.mjs';

const COPY_ITEMS = [
  'package.json',
  'plugin.json',
  'README.md',
  'sidecars',
  'src'
];

const LEGACY_V1_ENTRIES = [
  'hooks.json',
  'mcp_config.json',
  'rules'
];

function copyTreeRecursive(srcPath, destPath) {
  const st = fs.lstatSync(srcPath);
  if (st.isSymbolicLink()) return;
  if (st.isDirectory()) {
    fs.mkdirSync(destPath, { recursive: true });
    for (const entry of fs.readdirSync(srcPath)) {
      copyTreeRecursive(path.join(srcPath, entry), path.join(destPath, entry));
    }
    return;
  }
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.copyFileSync(srcPath, destPath);
}

function writeInstalledManifests(installDir, nodeExec) {
  const sidecarScript = path.join(installDir, 'src', 'sidecar-main.mjs');
  const sidecarPath = path.join(installDir, 'sidecars', 'progress-monitor', 'sidecar.json');
  const sidecarJson = JSON.parse(fs.readFileSync(sidecarPath, 'utf8'));
  sidecarJson.command = nodeExec;
  sidecarJson.args = [sidecarScript];
  fs.writeFileSync(sidecarPath, JSON.stringify(sidecarJson, null, 2) + '\n', 'utf8');
}

function cleanDirectoryInPlace(dirPath, rmSyncImpl = fs.rmSync) {
  if (!fs.existsSync(dirPath)) return;
  try {
    rmSyncImpl(dirPath, { recursive: true, force: true });
    return;
  } catch (err) {
    if (err?.code !== 'EPERM' && err?.code !== 'EBUSY') throw err;
  }
  for (const entry of fs.readdirSync(dirPath)) {
    const child = path.join(dirPath, entry);
    try {
      rmSyncImpl(child, { recursive: true, force: true });
    } catch (err) {
      if ((err?.code === 'EPERM' || err?.code === 'EBUSY') && fs.lstatSync(child).isDirectory()) {
        cleanDirectoryInPlace(child, rmSyncImpl);
      } else {
        throw err;
      }
    }
  }
}

export function installPlugin({
  sourceDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  targetHome = os.homedir(),
  nodeExec = process.execPath,
  rmSyncImpl = fs.rmSync
} = {}) {
  const installDir = getPluginInstallDir(targetHome);
  fs.mkdirSync(path.dirname(installDir), { recursive: true });

  const removedLegacyManifests = LEGACY_V1_ENTRIES.some((entry) =>
    fs.existsSync(path.join(installDir, entry))
  );

  // Clean previous installed code directory (falls back to in-place cleanup if locked as a running Sidecar cwd on Windows)
  cleanDirectoryInPlace(installDir, rmSyncImpl);
  fs.mkdirSync(installDir, { recursive: true });

  for (const item of COPY_ITEMS) {
    const src = path.join(sourceDir, item);
    if (!fs.existsSync(src)) continue;
    copyTreeRecursive(src, path.join(installDir, item));
  }

  writeInstalledManifests(installDir, nodeExec);
  return { ok: true, pluginId: PLUGIN_ID, installDir, nodeExec, removedLegacyManifests };
}

const isDirectRun = (() => {
  try {
    return process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase();
  } catch {
    return false;
  }
})();

if (isDirectRun) {
  const res = installPlugin();
  console.log(`[${res.pluginId}] Installed V2 Sidecar-only plugin cleanly to: ${res.installDir}`);
  console.log(`Runtime Node: ${res.nodeExec}`);
  if (res.removedLegacyManifests) {
    console.log('Removed legacy V1 manifests (hooks.json / mcp_config.json / rules). Existing plugin_data preserved for automatic one-way migration.');
  }
  console.log('Please restart Antigravity Desktop for the Sidecar to take effect.');
}
