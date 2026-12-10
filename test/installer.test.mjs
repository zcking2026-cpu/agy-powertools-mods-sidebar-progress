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

test('source manifests are strictly V2 Sidecar-only with zero Hook/MCP/rules files', () => {
  const pluginJsonPath = path.resolve('plugin.json');
  const pluginRaw = fs.readFileSync(pluginJsonPath, 'utf8');
  assert.ok(Buffer.byteLength(pluginRaw, 'utf8') <= 32 * 1024);
  const plugin = JSON.parse(pluginRaw);
  assert.equal(plugin.name, PLUGIN_ID);
  assert.match(plugin.name, /^agy-powertools-mods-[a-z0-9][a-z0-9-]{0,47}$/);
  assert.equal(plugin.suggestedPrompts, undefined);

  // Legacy V1 manifests and rules must be absent
  for (const forbidden of [
    'hooks.json',
    'mcp_config.json',
    'rules/AGENTS.md',
    'src/hook-handler.mjs',
    'src/mcp-server.mjs',
    'src/command-classifier.mjs',
    'src/reconciler.mjs',
    'src/transcript-fallback.mjs',
    'src/store.mjs',
    'src/domain-actions.mjs'
  ]) {
    assert.equal(fs.existsSync(path.resolve(forbidden)), false, `${forbidden} must be removed in V2`);
  }

  const sidecar = JSON.parse(fs.readFileSync(path.resolve('sidecars/progress-monitor/sidecar.json'), 'utf8'));
  assert.equal(sidecar.has_web_ui, true);
  assert.equal(sidecar.ui_config.views[0].entrypoint, 'SIDECAR_UI_ENTRYPOINT_AUX_PANE');
});

test('installPlugin upgrades V1 -> V2 cleanly, removes legacy hooks/mcp/rules, preserves plugin_data and agy-powertools', () => {
  const tmp = makeTempDir();
  const fakeHome = path.join(tmp, '用户 目录 with space');
  const installDir = path.join(fakeHome, '.gemini', 'config', 'plugins', PLUGIN_ID);
  const powertoolsDir = path.join(fakeHome, '.gemini', 'config', 'plugins', 'agy-powertools');
  const dataDir = path.join(fakeHome, '.gemini', 'antigravity', 'plugin_data', PLUGIN_ID);

  // Seed simulated legacy V1 installation
  fs.mkdirSync(path.join(installDir, 'rules'), { recursive: true });
  fs.writeFileSync(path.join(installDir, 'hooks.json'), '{"legacy":true}\n', 'utf8');
  fs.writeFileSync(path.join(installDir, 'mcp_config.json'), '{"legacy":true}\n', 'utf8');
  fs.writeFileSync(path.join(installDir, 'rules', 'AGENTS.md'), '# legacy\n', 'utf8');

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
    assert.equal(res.removedLegacyManifests, true);

    // Legacy manifests completely removed from installed directory
    assert.equal(fs.existsSync(path.join(res.installDir, 'hooks.json')), false);
    assert.equal(fs.existsSync(path.join(res.installDir, 'mcp_config.json')), false);
    assert.equal(fs.existsSync(path.join(res.installDir, 'rules')), false);

    // Sidecar manifest rewritten with resolved absolute Node + sidecar-main.mjs path
    const installedSidecar = JSON.parse(fs.readFileSync(path.join(res.installDir, 'sidecars', 'progress-monitor', 'sidecar.json'), 'utf8'));
    assert.equal(installedSidecar.command, process.execPath);
    assert.equal(fs.existsSync(installedSidecar.args[0]), true);
    assert.ok(installedSidecar.args[0].endsWith('sidecar-main.mjs'));

    // Re-install over clean V2 directory reports removedLegacyManifests: false
    const res2 = installPlugin({
      sourceDir: path.resolve('.'),
      targetHome: fakeHome,
      nodeExec: process.execPath
    });
    assert.equal(res2.ok, true);
    assert.equal(res2.removedLegacyManifests, false);

    // Sibling agy-powertools and pre-existing plugin_data/state.json preserved for one-way migration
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

test('installPlugin upgrades cleanly in place when target root directory is locked with EPERM on Windows', () => {
  const tmp = makeTempDir('sp-inst-lock-');
  const fakeHome = path.join(tmp, 'home');
  const installDir = path.join(fakeHome, '.gemini', 'config', 'plugins', PLUGIN_ID);
  fs.mkdirSync(path.join(installDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(installDir, 'hooks.json'), '{"legacy":true}\n', 'utf8');
  fs.writeFileSync(path.join(installDir, 'src', 'obsolete.mjs'), '// stale\n', 'utf8');

  try {
    const res = installPlugin({
      sourceDir: path.resolve('.'),
      targetHome: fakeHome,
      nodeExec: process.execPath,
      rmSyncImpl: (target, opts) => {
        if (path.resolve(target) === path.resolve(installDir)) {
          const err = new Error('directory locked by running sidecar');
          err.code = 'EPERM';
          throw err;
        }
        return fs.rmSync(target, opts);
      }
    });
    assert.equal(res.ok, true);
    assert.equal(res.removedLegacyManifests, true);
    assert.equal(fs.existsSync(path.join(installDir, 'hooks.json')), false);
    assert.equal(fs.existsSync(path.join(installDir, 'src', 'obsolete.mjs')), false);
    assert.equal(fs.existsSync(path.join(installDir, 'src', 'sidebar-renderer.js')), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
