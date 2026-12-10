import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPluginDataDir, getPluginInstallDir, PLUGIN_ID } from '../src/paths.mjs';

export function uninstallPlugin({
  targetHome = os.homedir(),
  keepData = false
} = {}) {
  const installDir = getPluginInstallDir(targetHome);
  const dataDir = getPluginDataDir({}, targetHome);

  let removedPlugin = false;
  let removedData = false;

  if (fs.existsSync(installDir)) {
    fs.rmSync(installDir, { recursive: true, force: true });
    removedPlugin = true;
  }
  if (!keepData && fs.existsSync(dataDir)) {
    fs.rmSync(dataDir, { recursive: true, force: true });
    removedData = true;
  }

  return { ok: true, pluginId: PLUGIN_ID, installDir, dataDir, removedPlugin, removedData, keepData };
}

const isDirectRun = (() => {
  try {
    return process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase();
  } catch {
    return false;
  }
})();

if (isDirectRun) {
  const keepData = process.argv.includes('--keep-data');
  const res = uninstallPlugin({ keepData });
  console.log(`[${res.pluginId}] Uninstalled plugin directory: ${res.removedPlugin ? res.installDir : '(not present)'}`);
  if (keepData) {
    console.log(`Preserved plugin_data at: ${res.dataDir}`);
  } else {
    console.log(`Removed plugin_data: ${res.removedData ? res.dataDir : '(not present)'}`);
  }
  console.log('Please restart Antigravity Desktop to complete cleanup.');
}
