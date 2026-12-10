import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPluginInstallDir, PLUGIN_ID } from '../src/paths.mjs';

const COPY_ITEMS = [
  'package.json',
  'plugin.json',
  'mcp_config.json',
  'hooks.json',
  'README.md',
  'rules',
  'sidecars',
  'src'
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

function quoteCommandArg(arg) {
  return `"${String(arg).replace(/"/g, '\\"')}"`;
}

function writeInstalledManifests(installDir, nodeExec) {
  const hookScript = path.join(installDir, 'src', 'hook-handler.mjs');
  const mcpScript = path.join(installDir, 'src', 'mcp-server.mjs');
  const sidecarScript = path.join(installDir, 'src', 'sidecar-main.mjs');

  const mkHookCmd = (eventName) => `${quoteCommandArg(nodeExec)} ${quoteCommandArg(hookScript)} ${eventName}`;

  // 1. Rewrite hooks.json with resolved absolute Node + script paths (safe for spaces/non-ASCII)
  const hooksPath = path.join(installDir, 'hooks.json');
  const hooksJson = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
  const group = hooksJson['sidebar-progress-hooks'];
  group.PreInvocation[0].command = mkHookCmd('PreInvocation');
  group.PostToolUse[0].hooks[0].command = mkHookCmd('PostToolUse');
  group.Stop[0].command = mkHookCmd('Stop');
  fs.writeFileSync(hooksPath, JSON.stringify(hooksJson, null, 2) + '\n', 'utf8');

  // 2. Rewrite mcp_config.json
  const mcpPath = path.join(installDir, 'mcp_config.json');
  const mcpJson = JSON.parse(fs.readFileSync(mcpPath, 'utf8'));
  mcpJson.mcpServers['sidebar-progress'].command = nodeExec;
  mcpJson.mcpServers['sidebar-progress'].args = [mcpScript];
  fs.writeFileSync(mcpPath, JSON.stringify(mcpJson, null, 2) + '\n', 'utf8');

  // 3. Rewrite sidecars/progress-monitor/sidecar.json
  const sidecarPath = path.join(installDir, 'sidecars', 'progress-monitor', 'sidecar.json');
  const sidecarJson = JSON.parse(fs.readFileSync(sidecarPath, 'utf8'));
  sidecarJson.command = nodeExec;
  sidecarJson.args = [sidecarScript];
  fs.writeFileSync(sidecarPath, JSON.stringify(sidecarJson, null, 2) + '\n', 'utf8');
}

export function installPlugin({
  sourceDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  targetHome = os.homedir(),
  nodeExec = process.execPath
} = {}) {
  const installDir = getPluginInstallDir(targetHome);
  fs.mkdirSync(path.dirname(installDir), { recursive: true });

  // Clean previous installed code directory (never touches plugin_data or sibling agy-powertools)
  if (fs.existsSync(installDir)) {
    fs.rmSync(installDir, { recursive: true, force: true });
  }
  fs.mkdirSync(installDir, { recursive: true });

  for (const item of COPY_ITEMS) {
    const src = path.join(sourceDir, item);
    if (!fs.existsSync(src)) continue;
    copyTreeRecursive(src, path.join(installDir, item));
  }

  writeInstalledManifests(installDir, nodeExec);
  return { ok: true, pluginId: PLUGIN_ID, installDir, nodeExec };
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
  console.log(`[${res.pluginId}] Installed cleanly to: ${res.installDir}`);
  console.log(`Runtime Node: ${res.nodeExec}`);
  console.log('Please restart Antigravity Desktop for the plugin, hooks, MCP tools, and sidecar to take effect.');
}
