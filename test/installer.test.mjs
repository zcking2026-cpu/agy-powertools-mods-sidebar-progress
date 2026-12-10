import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PLUGIN_ID } from '../src/paths.mjs';
import { installPlugin } from '../scripts/install.mjs';
import { uninstallPlugin } from '../scripts/uninstall.mjs';

function makeTempDir(prefix = 'sp-inst-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('source manifests conform to Antigravity 2.0 and agy-powertools companion plugin constraints', () => {
  const pluginJsonPath = path.resolve('plugin.json');
  const pluginRaw = fs.readFileSync(pluginJsonPath, 'utf8');
  assert.ok(Buffer.byteLength(pluginRaw, 'utf8') <= 32 * 1024);
  const plugin = JSON.parse(pluginRaw);
  assert.equal(plugin.name, PLUGIN_ID);
  assert.match(plugin.name, /^agy-powertools-mods-[a-z0-9][a-z0-9-]{0,47}$/);

  const hooks = JSON.parse(fs.readFileSync(path.resolve('hooks.json'), 'utf8'));
  const group = hooks['sidebar-progress-hooks'];
  assert.ok(Array.isArray(group.PreInvocation));
  assert.ok(Array.isArray(group.Stop));
  assert.ok(Array.isArray(group.PostToolUse));
  assert.ok(group.PostToolUse[0].matcher);
  assert.ok(Array.isArray(group.PostToolUse[0].hooks));

  const mcp = JSON.parse(fs.readFileSync(path.resolve('mcp_config.json'), 'utf8'));
  assert.equal(mcp.mcpServers['sidebar-progress'].tools.sidebar_progress_update.eager, true);
  assert.equal(mcp.mcpServers['sidebar-progress'].tools.sidebar_progress_get.eager, true);

  const sidecar = JSON.parse(fs.readFileSync(path.resolve('sidecars/progress-monitor/sidecar.json'), 'utf8'));
  assert.equal(sidecar.has_web_ui, true);
  assert.equal(sidecar.ui_config.views[0].entrypoint, 'SIDECAR_UI_ENTRYPOINT_AUX_PANE');

  const rules = fs.readFileSync(path.resolve('rules/AGENTS.md'), 'utf8');
  assert.match(rules, /sidebar_progress_update/);
  assert.match(rules, /needs_condition/);
  assert.match(rules, /crashed/);
});

test('installPlugin handles spaces & Chinese home paths, preserves plugin_data and sibling agy-powertools, and uninstallPlugin respects --keep-data', () => {
  const tmp = makeTempDir();
  const fakeHome = path.join(tmp, '用户 目录 with space');
  const powertoolsDir = path.join(fakeHome, '.gemini', 'config', 'plugins', 'agy-powertools');
  const dataDir = path.join(fakeHome, '.gemini', 'antigravity', 'plugin_data', PLUGIN_ID);
  fs.mkdirSync(powertoolsDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(powertoolsDir, 'sentinel.txt'), 'untouched', 'utf8');
  fs.writeFileSync(path.join(dataDir, 'state.json'), '{"schemaVersion":1,"keep":true}\n', 'utf8');

  try {
    const res = installPlugin({
      sourceDir: path.resolve('.'),
      targetHome: fakeHome,
      nodeExec: process.execPath
    });
    assert.equal(res.ok, true);

    const installedHooks = JSON.parse(fs.readFileSync(path.join(res.installDir, 'hooks.json'), 'utf8'));
    const preCmd = installedHooks['sidebar-progress-hooks'].PreInvocation[0].command;
    assert.ok(preCmd.includes('hook-handler.mjs'));
    assert.ok(preCmd.includes('"'));

    const installedMcp = JSON.parse(fs.readFileSync(path.join(res.installDir, 'mcp_config.json'), 'utf8'));
    assert.equal(installedMcp.mcpServers['sidebar-progress'].command, process.execPath);
    assert.equal(fs.existsSync(installedMcp.mcpServers['sidebar-progress'].args[0]), true);

    const installedSidecar = JSON.parse(fs.readFileSync(path.join(res.installDir, 'sidecars', 'progress-monitor', 'sidecar.json'), 'utf8'));
    assert.equal(installedSidecar.command, process.execPath);
    assert.equal(fs.existsSync(installedSidecar.args[0]), true);

    // Sibling agy-powertools and pre-existing plugin_data preserved
    assert.equal(fs.readFileSync(path.join(powertoolsDir, 'sentinel.txt'), 'utf8'), 'untouched');
    assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8')).keep, true);

    // Uninstall with keepData: true removes plugin dir but preserves plugin_data
    const unKeep = uninstallPlugin({ targetHome: fakeHome, keepData: true });
    assert.equal(unKeep.ok, true);
    assert.equal(fs.existsSync(res.installDir), false);
    assert.equal(fs.existsSync(path.join(dataDir, 'state.json')), true);
    assert.equal(fs.readFileSync(path.join(powertoolsDir, 'sentinel.txt'), 'utf8'), 'untouched');

    // Reinstall & uninstall with keepData: false cleans both
    installPlugin({ sourceDir: path.resolve('.'), targetHome: fakeHome, nodeExec: process.execPath });
    const unAll = uninstallPlugin({ targetHome: fakeHome, keepData: false });
    assert.equal(unAll.ok, true);
    assert.equal(fs.existsSync(res.installDir), false);
    assert.equal(fs.existsSync(dataDir), false);
    assert.equal(fs.readFileSync(path.join(powertoolsDir, 'sentinel.txt'), 'utf8'), 'untouched');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
