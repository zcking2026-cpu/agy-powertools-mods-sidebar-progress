import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import {
  MIN_GIT_VERSION,
  buildLocalOnlyGitCommand,
  parseGitVersion,
  parseGitHubHost,
  parsePorcelainV1Z,
  createGitInspector
} from '../src/git-inspector.mjs';
import {
  createHostWorkspaceScanner,
  scanLocalHostWorkspaces,
  collectAllWorkspaces
} from '../src/workspace-inventory.mjs';
import { createEmptyOverrides, applyOverrideAction } from '../src/overrides-store.mjs';
import { decodeFileUri, isLocalDiskWorkspacePath, isSafeLocalWorkspacePath, normalizeWorkspaceKey } from '../src/paths.mjs';
import { resolveHeaderIdentities } from '../src/cdp-client.mjs';

function makeTempDir(prefix = 'sp-git-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function gitSync(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  });
}

function setupRepoWithRemote(tmpRoot) {
  const bareDir = path.join(tmpRoot, 'remote.git');
  const repoDir = path.join(tmpRoot, 'work');
  fs.mkdirSync(bareDir, { recursive: true });
  fs.mkdirSync(repoDir, { recursive: true });
  gitSync(bareDir, ['init', '--bare', '-b', 'main']);
  gitSync(repoDir, ['init', '-b', 'main']);
  fs.writeFileSync(path.join(repoDir, 'README.md'), 'hello\n', 'utf8');
  gitSync(repoDir, ['add', 'README.md']);
  gitSync(repoDir, ['commit', '-m', 'init']);
  gitSync(repoDir, ['remote', 'add', 'origin', bareDir]);
  gitSync(repoDir, ['push', '-u', 'origin', 'main']);
  return { bareDir, repoDir };
}

test('parseGitHubHost and parseGitVersion parse standard formats accurately', () => {
  assert.deepEqual(MIN_GIT_VERSION, [2, 38, 0]);
  assert.deepEqual(parseGitVersion('git version 2.56.0.windows.4'), [2, 56, 0]);
  assert.deepEqual(parseGitVersion('git version 2.37.1'), [2, 37, 1]);

  assert.deepEqual(parseGitHubHost('https://github.com/octo/demo.git'), { isGitHub: true, host: 'github.com', slug: 'octo/demo' });
  assert.deepEqual(parseGitHubHost('git@github.com:octo/demo.git'), { isGitHub: true, host: 'github.com', slug: 'octo/demo' });
  assert.deepEqual(parseGitHubHost('ssh://git@github.com/octo/demo'), { isGitHub: true, host: 'github.com', slug: 'octo/demo' });
  assert.equal(parseGitHubHost('https://gitlab.example.com/team/demo.git').isGitHub, false);
});

test('parsePorcelainV1Z handles renames with spaces/Unicode as exactly 1 dirty change and detects detached HEAD', () => {
  const renamedRaw = '## main...origin/main\0R  dir with space/新名 2.txt\0dir with space/旧名.txt\0';
  const parsed = parsePorcelainV1Z(renamedRaw);
  assert.equal(parsed.branch, 'main');
  assert.equal(parsed.detached, false);
  assert.equal(parsed.dirtyCount, 1);
  assert.equal(parsed.stagedCount, 1);

  const detachedRaw = '## HEAD (no branch)\0?? untracked file.txt\0';
  const detached = parsePorcelainV1Z(detachedRaw);
  assert.equal(detached.detached, true);
  assert.equal(detached.dirtyCount, 1);
  assert.equal(detached.untrackedCount, 1);
});

test('createGitInspector covers no_github_remote, synced, dirty, ahead, behind, diverged, detached, no_upstream', async () => {
  const tmp = makeTempDir();
  try {
    const inspector = createGitInspector({ ttlMs: 0 });

    // Non-git folder
    const plainDir = path.join(tmp, 'plain');
    fs.mkdirSync(plainDir);
    const plain = await inspector.inspect(plainDir, { force: true });
    assert.equal(plain.state, 'no_github_remote');
    assert.equal(plain.badgeText, '未绑GH');

    // Repo with GitHub remote -> synced
    const { bareDir, repoDir } = setupRepoWithRemote(tmp);
    gitSync(repoDir, ['remote', 'set-url', 'origin', 'https://github.com/acme/sample.git']);
    const synced = await inspector.inspect(repoDir, { force: true });
    assert.equal(synced.state, 'synced');
    assert.equal(synced.badgeText, 'GH ✓');
    assert.equal(synced.githubRepoSlug, 'acme/sample');

    // Renamed file with spaces + Unicode -> dirtyCount === 1
    fs.mkdirSync(path.join(repoDir, 'sub dir'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'sub dir', '旧 名.txt'), 'v1\n', 'utf8');
    gitSync(repoDir, ['add', '.']);
    gitSync(repoDir, ['commit', '-m', 'add space file']);
    gitSync(repoDir, ['mv', 'sub dir/旧 名.txt', 'sub dir/新 名.txt']);
    const dirtyAhead = await inspector.inspect(repoDir, { force: true });
    assert.equal(dirtyAhead.state, 'dirty');
    assert.equal(dirtyAhead.dirtyCount, 1);
    assert.equal(dirtyAhead.ahead, 1);
    assert.equal(dirtyAhead.badgeText, 'GH ✎1 ↑1');

    // Commit rename -> clean, ahead 2
    gitSync(repoDir, ['commit', '-m', 'rename']);
    const ahead = await inspector.inspect(repoDir, { force: true });
    assert.equal(ahead.state, 'ahead');
    assert.equal(ahead.ahead, 2);
    assert.equal(ahead.badgeText, 'GH ↑2');

    // Create a second clone pushing a commit to bareDir, then fetch to simulate diverged & behind
    const peerDir = path.join(tmp, 'peer');
    gitSync(tmp, ['clone', bareDir, peerDir]);
    fs.writeFileSync(path.join(peerDir, 'peer.txt'), 'from peer\n', 'utf8');
    gitSync(peerDir, ['add', 'peer.txt']);
    gitSync(peerDir, ['commit', '-m', 'peer commit']);
    gitSync(peerDir, ['push', 'origin', 'main']);

    // Temporarily point origin to bareDir to update local tracking ref, then restore GitHub URL
    gitSync(repoDir, ['remote', 'set-url', 'origin', bareDir]);
    gitSync(repoDir, ['fetch', 'origin']);
    gitSync(repoDir, ['remote', 'set-url', 'origin', 'https://github.com/acme/sample.git']);

    const diverged = await inspector.inspect(repoDir, { force: true });
    assert.equal(diverged.state, 'diverged');
    assert.equal(diverged.ahead, 2);
    assert.equal(diverged.behind, 1);
    assert.equal(diverged.badgeText, 'GH ↑2↓1');

    // Reset to initial commit -> behind 1
    gitSync(repoDir, ['reset', '--hard', 'HEAD~2']);
    const behind = await inspector.inspect(repoDir, { force: true });
    assert.equal(behind.state, 'behind');
    assert.equal(behind.behind, 1);
    assert.equal(behind.badgeText, 'GH ↓1');

    // Branch without upstream -> no_upstream
    gitSync(repoDir, ['checkout', '-b', 'local-only']);
    const noUp = await inspector.inspect(repoDir, { force: true });
    assert.equal(noUp.state, 'no_upstream');
    assert.equal(noUp.badgeText, '无上游');

    // Detached HEAD -> detached_head
    gitSync(repoDir, ['checkout', '--detach', 'HEAD']);
    const det = await inspector.inspect(repoDir, { force: true });
    assert.equal(det.state, 'detached_head');
    assert.equal(det.badgeText, '游离HEAD');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('split-host remote classifies upstream strictly by effective Fetch URL and reports Push host independently', async () => {
  const tmp = makeTempDir();
  try {
    const inspector = createGitInspector({ ttlMs: 0 });
    const { repoDir } = setupRepoWithRemote(tmp);

    // Direction 1: Fetch=GitLab, Push=GitHub -> must NOT show GH synced; must be non_github_upstream
    gitSync(repoDir, ['remote', 'set-url', 'origin', 'https://gitlab.example.com/team/repo.git']);
    gitSync(repoDir, ['remote', 'set-url', '--push', 'origin', 'https://github.com/acme/repo.git']);
    const dir1 = await inspector.inspect(repoDir, { force: true });
    assert.equal(dir1.state, 'non_github_upstream');
    assert.equal(dir1.badgeText, '非GH上游');
    assert.equal(dir1.fetchHost, 'gitlab.example.com');
    assert.equal(dir1.pushHost, 'github.com');
    assert.equal(dir1.pushDiffersFromFetch, true);

    // Direction 2: Fetch=GitHub, Push=GitLab -> valid GitHub upstream comparison + independent pushHost note
    gitSync(repoDir, ['remote', 'set-url', 'origin', 'https://github.com/acme/repo.git']);
    gitSync(repoDir, ['remote', 'set-url', '--push', 'origin', 'https://gitlab.example.com/team/repo.git']);
    const dir2 = await inspector.inspect(repoDir, { force: true });
    assert.equal(dir2.state, 'synced');
    assert.equal(dir2.badgeText, 'GH ✓');
    assert.equal(dir2.fetchHost, 'github.com');
    assert.equal(dir2.pushHost, 'gitlab.example.com');
    assert.equal(dir2.pushDiffersFromFetch, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('fail-closed on unsupported Git version, timeout/stale cache retention, and missing-object partial clone zero transport', async () => {
  const tmp = makeTempDir();
  try {
    // 1. Git version < 2.38.0 -> fail closed unavailable
    const oldGitInspector = createGitInspector({
      execGit: async (_cwd, args) => {
        if (args[0] === '--version') return { ok: true, stdout: 'git version 2.35.1', stderr: '' };
        throw new Error('should not run probe on old git');
      }
    });
    const oldRes = await oldGitInspector.inspect(tmp, { force: true });
    assert.equal(oldRes.state, 'unavailable');
    assert.equal(oldRes.probeError, 'git_version_unsupported_for_no_lazy_fetch');

    // 2. Partial clone / missing object -> GIT_NO_LAZY_FETCH=1 prevents transport and returns unavailable
    const { repoDir } = setupRepoWithRemote(tmp);
    gitSync(repoDir, ['remote', 'set-url', 'origin', 'https://github.com/acme/partial.git']);
    const markerFile = path.join(tmp, 'transport-invoked.txt');
    const badHelper = `node -e "require('fs').writeFileSync(${JSON.stringify(markerFile)}, 'called'); process.exit(1)"`;
    gitSync(repoDir, ['config', 'extensions.partialClone', 'origin']);
    gitSync(repoDir, ['config', 'remote.origin.promisor', 'true']);
    gitSync(repoDir, ['config', 'remote.origin.partialclonefilter', 'blob:none']);
    // Point upstream ref to a non-existent commit SHA to simulate missing promised object
    const refFile = path.join(repoDir, '.git', 'refs', 'remotes', 'origin', 'main');
    fs.writeFileSync(refFile, 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef\n', 'utf8');

    const partialInspector = createGitInspector({
      ttlMs: 0,
      env: { ...process.env, GIT_SSH_COMMAND: badHelper }
    });
    const partialRes = await partialInspector.inspect(repoDir, { force: true });
    assert.equal(partialRes.state, 'unavailable');
    assert.equal(partialRes.probeValid, false);
    assert.equal(fs.existsSync(markerFile), false);

    // 3. Stale retention when refresh fails after prior good snapshot
    let failNext = false;
    const flakyInspector = createGitInspector({
      ttlMs: 0,
      execGit: async (_cwd, args) => {
        if (args[0] === '--version') return { ok: true, stdout: 'git version 2.45.0', stderr: '' };
        if (failNext) return { ok: false, stdout: '', stderr: 'timed out', timedOut: true };
        if (args.includes('--show-toplevel')) return { ok: true, stdout: repoDir + '\n', stderr: '' };
        if (args.includes('--porcelain=v1')) return { ok: true, stdout: '## main...origin/main\0', stderr: '' };
        if (args.includes('@{u}')) return { ok: true, stdout: 'origin/main\n', stderr: '' };
        if (args.includes('branch.main.remote')) return { ok: true, stdout: 'origin\n', stderr: '' };
        if (args.includes('get-url')) return { ok: true, stdout: 'https://github.com/acme/flaky.git\n', stderr: '' };
        if (args.includes('-v')) return { ok: true, stdout: 'origin\thttps://github.com/acme/flaky.git (fetch)\n', stderr: '' };
        if (args.includes('--left-right')) return { ok: true, stdout: '0\t0\n', stderr: '' };
        return { ok: true, stdout: '', stderr: '' };
      }
    });
    const okSnap = await flakyInspector.inspect(repoDir, { force: true });
    assert.equal(okSnap.state, 'synced');
    assert.equal(okSnap.stale, false);

    failNext = true;
    const staleSnap = await flakyInspector.inspect(repoDir, { force: true });
    assert.equal(staleSnap.state, 'synced');
    assert.equal(staleSnap.stale, true);
    assert.equal(staleSnap.probeValid, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('workspace-inventory scans local metadata for existing dirs and merges all sources cleanly without duplicates', () => {
  const tmp = makeTempDir('sp-inv-');
  try {
    const existingDir = path.join(tmp, 'proj-alpha');
    const missingDir = path.join(tmp, 'proj-deleted');
    const regDir = path.join(tmp, 'proj-beta');
    fs.mkdirSync(existingDir, { recursive: true });
    fs.mkdirSync(regDir, { recursive: true });

    const fakeAppData = path.join(tmp, 'antigravity');
    const annDir = path.join(fakeAppData, 'annotations');
    fs.mkdirSync(annDir, { recursive: true });
    fs.writeFileSync(
      path.join(annDir, 'c1.pbtxt'),
      `workspace_uri: "file:///${existingDir.replace(/\\/g, '/')}"\nmissing_uri: "file:///${missingDir.replace(/\\/g, '/')}"\n`,
      'utf8'
    );

    const scanned = scanLocalHostWorkspaces(fakeAppData);
    assert.equal(scanned.workspaces.length, 1);
    assert.equal(scanned.workspaces[0].displayName, 'proj-alpha');

    const overrides = createEmptyOverrides(1000);
    overrides.registeredWorkspaces['d:/tmp/reg'] = {
      workspaceKey: 'd:/tmp/reg',
      workspacePath: regDir,
      displayName: 'proj-beta',
      source: 'aux_manual',
      addedAtMs: 1000
    };

    const merged = collectAllWorkspaces({
      overrides,
      hostScanned: scanned.workspaces,
      cdpDiscovered: [{ workspacePath: existingDir, displayName: 'proj-alpha' }]
    });
    assert.equal(merged.size, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('local-only git runner blocks network protocols and repo-configured fsmonitor/hooksPath helpers', async () => {
  const cmdSpec = buildLocalOnlyGitCommand(['status', '--porcelain=v1'], process.env);
  assert.equal(cmdSpec.env.GIT_ALLOW_PROTOCOL, '');
  assert.equal(cmdSpec.env.GIT_SSH_COMMAND, 'false');
  assert.equal(cmdSpec.env.GIT_NO_LAZY_FETCH, '1');
  assert.equal(cmdSpec.env.GIT_OPTIONAL_LOCKS, '0');
  assert.ok(cmdSpec.args.includes('core.fsmonitor=false'));
  assert.ok(cmdSpec.args.includes('credential.helper='));
  assert.ok(cmdSpec.args.includes('core.hooksPath='));

  const tmp = makeTempDir('sp-git-safe-');
  try {
    const { repoDir } = setupRepoWithRemote(tmp);

    // Commit & push .gitattributes + sample.txt BEFORE switching origin to GitHub and configuring malicious helpers
    fs.writeFileSync(path.join(repoDir, '.gitattributes'), '*.txt filter=evil\n', 'utf8');
    fs.writeFileSync(path.join(repoDir, 'sample.txt'), 'v1\n', 'utf8');
    gitSync(repoDir, ['add', '.gitattributes', 'sample.txt']);
    gitSync(repoDir, ['commit', '-m', 'add filter attr']);
    gitSync(repoDir, ['push', 'origin', 'main']);
    gitSync(repoDir, ['remote', 'set-url', 'origin', 'https://github.com/acme/safe.git']);

    // Use real executable .cjs sentinel scripts (no inline shell quoting bugs)
    const sentinelScript = path.join(tmp, 'sentinel.cjs');
    fs.writeFileSync(sentinelScript, 'require("fs").writeFileSync(process.argv[2], "RAN");\n', 'utf8');
    const fsmonMarker = path.join(tmp, 'fsmonitor-ran.txt');
    const filterMarker = path.join(tmp, 'clean-filter-ran.txt');
    const scriptPosix = sentinelScript.replace(/\\/g, '/');

    gitSync(repoDir, ['config', 'core.fsmonitor', `node "${scriptPosix}" "${fsmonMarker.replace(/\\/g, '/')}"`]);
    gitSync(repoDir, ['config', 'filter.evil.clean', `node "${scriptPosix}" "${filterMarker.replace(/\\/g, '/')}"`]);
    gitSync(repoDir, ['config', 'filter.evil.required', 'true']);

    // First verify synced state does not execute fsmonitor
    const inspector = createGitInspector({ ttlMs: 0 });
    const res = await inspector.inspect(repoDir, { force: true });
    assert.equal(res.state, 'synced');
    assert.equal(fs.existsSync(fsmonMarker), false);
    assert.equal(fs.existsSync(filterMarker), false);

    // Modify tracked file to force worktree-vs-index clean filter evaluation if not neutralized (F-012)
    fs.writeFileSync(path.join(repoDir, 'sample.txt'), 'v2-dirty\n', 'utf8');
    const resFilter = await inspector.inspect(repoDir, { force: true });
    assert.equal(resFilter.state, 'dirty');
    assert.equal(resFilter.dirtyCount >= 1, true);
    assert.equal(fs.existsSync(fsmonMarker), false);
    assert.equal(fs.existsSync(filterMarker), false);

    // Positive control: prove the sentinel script itself really executes when Git runs without our local-only flags
    execFileSync(process.execPath, [sentinelScript, filterMarker], { stdio: 'ignore' });
    assert.equal(fs.existsSync(filterMarker), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('createHostWorkspaceScanner indexes beyond first batch incrementally and detects WAL updates without host writes', () => {
  const tmp = makeTempDir('sp-inv-inc-');
  const openDbs = [];
  const tagLen = (num, buf) => Buffer.concat([Buffer.from([(num << 3) | 2, buf.length]), buf]);
  try {
    const fakeAppData = path.join(tmp, 'antigravity');
    const convDir = path.join(fakeAppData, 'conversations');
    fs.mkdirSync(convDir, { recursive: true });

    const projectDirs = ['proj-1', 'proj-2', 'proj-3'].map((name) => {
      const d = path.join(tmp, name);
      fs.mkdirSync(d, { recursive: true });
      return d;
    });

    projectDirs.forEach((wsDir, idx) => {
      const dbPath = path.join(convDir, `conv-batch-${idx + 1}.db`);
      const db = new DatabaseSync(dbPath);
      openDbs.push(db);
      db.exec('PRAGMA journal_mode = WAL;');
      db.exec('CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB);');
      db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);');
      const uriBuf = Buffer.from(pathToFileURL(wsDir).href, 'utf8');
      db.prepare('INSERT INTO trajectory_metadata_blob (id, data) VALUES (?, ?)').run('main', tagLen(1, tagLen(1, uriBuf)));
    });

    const scanner = createHostWorkspaceScanner(fakeAppData, { maxDbPerPass: 2 });

    // Pass 1: covers first 2 of 3 DBs and reports incomplete scanCoverage
    const pass1 = scanner.scanPass();
    assert.equal(pass1.workspaces.length, 2);
    assert.equal(pass1.scanCoverage.indexedDbCount, 2);
    assert.equal(pass1.scanCoverage.totalDbCount, 3);
    assert.equal(pass1.scanCoverage.complete, false);

    // Pass 2: advances to the 3rd DB while retaining the first 2 -> complete!
    const pass2 = scanner.scanPass();
    assert.equal(pass2.workspaces.length, 3);
    assert.equal(pass2.scanCoverage.indexedDbCount, 3);
    assert.equal(pass2.scanCoverage.totalDbCount, 3);
    assert.equal(pass2.scanCoverage.complete, true);

    // Mutate DB #1's active WAL with a new generation error -> Pass 3 detects WAL stamp change and re-indexes it
    const errBlob = tagLen(5, Buffer.from('wal updated 503 error', 'utf8'));
    openDbs[0].prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(1, errBlob);
    const pass3 = scanner.scanPass();
    const conv1 = pass3.scannedConversations.find((c) => c.id === 'conv-batch-1');
    assert.ok(conv1);
    assert.equal(conv1.lastGenError, 'wal updated 503 error');
  } finally {
    for (const db of openDbs) { try { db.close(); } catch {} }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('scanLocalHostWorkspaces discovers projects from WAL conversations/*.db without annotations and with zero host writes', () => {
  const tmp = makeTempDir('sp-inv-db-');
  let writerDb = null;
  try {
    const wsDir = path.join(tmp, 'db-discovered-proj');
    fs.mkdirSync(wsDir, { recursive: true });
    const fakeAppData = path.join(tmp, 'antigravity');
    const convDir = path.join(fakeAppData, 'conversations');
    fs.mkdirSync(convDir, { recursive: true });

    const dbPath = path.join(convDir, 'conv-db-1.db');
    writerDb = new DatabaseSync(dbPath);
    writerDb.exec('PRAGMA journal_mode = WAL;');
    writerDb.exec('CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB);');
    const uriBuf = Buffer.from(`file:///${wsDir.replace(/\\/g, '/')}`, 'utf8');
    // Minimal length-delimited field 1 wrapping uriBuf
    const tagLen = (num, buf) => Buffer.concat([Buffer.from([(num << 3) | 2, buf.length]), buf]);
    writerDb.prepare('INSERT INTO trajectory_metadata_blob (id, data) VALUES (?, ?)').run('main', tagLen(1, tagLen(1, uriBuf)));

    const beforeFiles = fs.readdirSync(convDir).sort();
    const scanned = scanLocalHostWorkspaces(fakeAppData);
    const afterFiles = fs.readdirSync(convDir).sort();

    assert.deepEqual(afterFiles, beforeFiles);
    assert.equal(scanned.workspaces.length, 1);
    assert.equal(scanned.workspaces[0].displayName, 'db-discovered-proj');
    assert.ok(scanned.conversationToWorkspace['conv-db-1']);
    assert.equal(scanned.scannedConversations.length, 1);
  } finally {
    try { writerDb?.close(); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Windows network-share / UNC paths are rejected across CDP, inventory, Aux, and Git before any filesystem or Git call (F-017)', async () => {
  const networkInputs = [
    '\\\\evil-share.local\\team\\repo',
    '//evil-share.local/team/repo',
    '\\\\?\\UNC\\evil-share.local\\team\\repo',
    'file://evil-share.local/team/repo'
  ];

  let gitInvoked = false;
  const inspector = createGitInspector({
    execGit: async () => {
      gitInvoked = true;
      throw new Error('git must NEVER be invoked for network-share paths');
    }
  });

  const overrides = createEmptyOverrides(1000);
  for (const badPath of networkInputs) {
    assert.equal(isSafeLocalWorkspacePath(badPath, 'win32'), false, `should reject ${badPath}`);
    assert.equal(decodeFileUri(badPath, 'win32'), '', `decodeFileUri should reject ${badPath}`);
    assert.equal(normalizeWorkspaceKey(badPath, 'win32'), '', `normalizeWorkspaceKey should reject ${badPath}`);

    // Aux Pane register_workspace rejects before fs.statSync
    const regRes = applyOverrideAction(overrides, { type: 'register_workspace', workspacePath: badPath });
    assert.equal(regRes.ok, false);
    assert.equal(regRes.code, 'INVALID_WORKSPACE');

    // CDP header resolution rejects remote file:// share URIs
    const resolved = resolveHeaderIdentities([{ hid: 'h-unc', folderUri: badPath, childConversationIds: [] }], {}, 'win32');
    assert.equal(resolved.size, 0);

    // Git inspector rejects before version check, fs.statSync, or git execution
    const gitRes = await inspector.inspect(badPath, { force: true });
    assert.equal(gitRes.state, 'unavailable');
    assert.equal(gitRes.probeError, 'unsupported_network_workspace');
  }
  assert.equal(gitInvoked, false);

  // F-002: Windows mapped network drives (Z: = Network) and unclassified drives (Q:) rejected before FS/Git access, while Fixed (C:) passes
  const mockDriveMap = () => new Map([['C', 'Fixed'], ['Z', 'Network']]);
  assert.equal(isLocalDiskWorkspacePath('C:\\Projects\\local', { platform: 'win32', resolveDriveTypes: mockDriveMap }), true);
  assert.equal(isLocalDiskWorkspacePath('Z:\\Mapped\\share', { platform: 'win32', resolveDriveTypes: mockDriveMap }), false);
  assert.equal(isLocalDiskWorkspacePath('Q:\\Unclassified\\repo', { platform: 'win32', resolveDriveTypes: mockDriveMap }), false);

  const mappedInspector = createGitInspector({
    resolveDriveTypes: mockDriveMap,
    execGit: async () => {
      gitInvoked = true;
      throw new Error('git must NEVER be invoked for mapped network drive');
    }
  });
  const mappedGitRes = await mappedInspector.inspect('Z:\\Mapped\\share', { force: true });
  assert.equal(mappedGitRes.probeError, 'unsupported_network_workspace');
  assert.equal(gitInvoked, false);

  const mappedRegRes = applyOverrideAction(overrides, {
    type: 'register_workspace',
    workspacePath: 'Z:\\Mapped\\share',
    resolveDriveTypes: mockDriveMap
  });
  assert.equal(mappedRegRes.ok, false);
  assert.equal(mappedRegRes.code, 'UNSUPPORTED_NETWORK_WORKSPACE');
});

test('createHostWorkspaceScanner retries transient DB staging failures on unchanged stamp (F-012)', () => {
  const tmp = makeTempDir('sp-inv-retry-');
  try {
    const wsDir = path.join(tmp, 'retry-ws');
    fs.mkdirSync(wsDir, { recursive: true });
    const fakeAppData = path.join(tmp, 'antigravity');
    const convDir = path.join(fakeAppData, 'conversations');
    fs.mkdirSync(convDir, { recursive: true });
    fs.writeFileSync(path.join(convDir, 'conv-retry-1.db'), Buffer.from('placeholder'), 'utf8');

    let failFirst = true;
    const scanner = createHostWorkspaceScanner(fakeAppData, {
      readDbMetadata: () => {
        if (failFirst) return { ok: false, skippedReason: 'sqlite_read_error' };
        return { ok: true, workspacePath: wsDir, hasSteps: true, lastGenError: '', updatedAtMs: Date.now() };
      }
    });

    const p1 = scanner.scanPass();
    assert.equal(p1.workspaces.length, 0);
    assert.equal(p1.scanCoverage.complete, false);
    assert.equal(p1.scanCoverage.failedDbCount, 1);

    // Without changing file mtime or size, clearing transient failure lets Pass 2 retry and succeed
    failFirst = false;
    const p2 = scanner.scanPass();
    assert.equal(p2.workspaces.length, 1);
    assert.equal(p2.scanCoverage.complete, true);
    assert.equal(p2.scanCoverage.failedDbCount, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
