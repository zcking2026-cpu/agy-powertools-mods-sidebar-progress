import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { isLocalDiskWorkspacePath, normalizeWorkspaceKey } from './paths.mjs';

export const MIN_GIT_VERSION = Object.freeze([2, 38, 0]);
const DEFAULT_TTL_MS = 15_000;
const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_CONCURRENCY = 3;
const MAX_BUFFER = 2 * 1024 * 1024;

export function parseGitVersion(raw = '') {
  const m = String(raw || '').match(/(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function isVersionAtLeast(actual, minimum) {
  if (!Array.isArray(actual) || actual.length < 3) return false;
  for (let i = 0; i < 3; i++) {
    if (actual[i] > minimum[i]) return true;
    if (actual[i] < minimum[i]) return false;
  }
  return true;
}

export function parseGitHubHost(remoteUrl = '') {
  const raw = String(remoteUrl || '').trim();
  if (!raw) return { isGitHub: false, host: '', slug: '' };

  // SCP-style git@github.com:owner/repo.git
  const scp = raw.match(/^(?:[^@\s]+@)?([a-zA-Z0-9.-]+):([^/].+)$/);
  if (scp && !/^[a-zA-Z]:\\/.test(raw) && !/^[a-zA-Z]+:\/\//.test(raw)) {
    const host = scp[1].toLowerCase();
    const slug = scp[2].replace(/\.git$/i, '').replace(/^\/+/, '');
    return { isGitHub: host === 'github.com', host, slug: host === 'github.com' ? slug : '' };
  }

  try {
    const parsed = new URL(raw);
    const host = (parsed.hostname || '').toLowerCase();
    const slug = (parsed.pathname || '').replace(/^\/+/, '').replace(/\.git$/i, '');
    return { isGitHub: host === 'github.com', host, slug: host === 'github.com' ? slug : '' };
  } catch {
    return { isGitHub: false, host: '', slug: '' };
  }
}

export function parsePorcelainV1Z(stdout = '') {
  const tokens = String(stdout || '').split('\0');
  let branch = '';
  let detached = false;
  let stagedCount = 0;
  let unstagedCount = 0;
  let untrackedCount = 0;
  let dirtyCount = 0;

  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i];
    if (!entry) continue;
    if (entry.startsWith('## ')) {
      const headLine = entry.slice(3).trim();
      if (/^HEAD\s*\(no branch\)/i.test(headLine)) {
        detached = true;
        branch = 'HEAD';
      } else {
        const noCommits = headLine.match(/^No commits yet on (.+)$/i);
        if (noCommits) {
          branch = noCommits[1].trim();
        } else {
          const dotIdx = headLine.indexOf('...');
          branch = (dotIdx >= 0 ? headLine.slice(0, dotIdx) : headLine.split(' ')[0]).trim();
        }
      }
      continue;
    }

    if (entry.length < 3) continue;
    const x = entry[0];
    const y = entry[1];
    if (x === '?' && y === '?') {
      untrackedCount += 1;
      dirtyCount += 1;
    } else if (x !== '!' || y !== '!') {
      if (x !== ' ' && x !== '?') stagedCount += 1;
      if (y !== ' ' && y !== '?') unstagedCount += 1;
      dirtyCount += 1;
    }

    // Rename or Copy in -z format is followed by a second NUL-terminated path (orig path)
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      i += 1;
    }
  }

  return { branch, detached, dirtyCount, stagedCount, unstagedCount, untrackedCount };
}

export function buildLocalOnlyGitCommand(args, baseEnv = process.env) {
  const isVersionOnly = args.length === 1 && args[0] === '--version';
  const fullArgs = isVersionOnly
    ? [...args]
    : [
        '--no-optional-locks',
        '-c', 'core.fsmonitor=false',
        '-c', 'core.untrackedCache=false',
        '-c', 'credential.helper=',
        '-c', 'core.hooksPath=',
        '-c', 'core.attributesFile=',
        ...args
      ];
  const env = {
    ...baseEnv,
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: '',
    GIT_SSH_COMMAND: 'false',
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never'
  };
  return { args: fullArgs, env, isVersionOnly };
}

function defaultExecGit(gitBin, timeoutMs, baseEnv) {
  return (cwd, args) => new Promise((resolve) => {
    const { args: fullArgs, env, isVersionOnly } = buildLocalOnlyGitCommand(args, baseEnv);

    execFile(gitBin, fullArgs, {
      cwd: isVersionOnly ? undefined : cwd,
      shell: false,
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: MAX_BUFFER,
      encoding: 'utf8',
      env
    }, (err, stdout, stderr) => {
      if (err) {
        resolve({
          ok: false,
          code: err.code ?? 1,
          timedOut: Boolean(err.killed && err.signal === 'SIGTERM') || /timed out/i.test(String(err.message || '')),
          stdout: String(stdout || ''),
          stderr: String(stderr || err.message || '')
        });
      } else {
        resolve({ ok: true, code: 0, timedOut: false, stdout: String(stdout || ''), stderr: String(stderr || '') });
      }
    });
  });
}

function buildResult(overrides) {
  return {
    state: 'unavailable',
    badgeText: 'GH ?',
    badgeTone: 'muted',
    isGitRepo: false,
    branch: '',
    detached: false,
    dirtyCount: 0,
    ahead: 0,
    behind: 0,
    upstreamRef: '',
    upstreamRemote: '',
    fetchHost: '',
    pushHost: '',
    pushDiffersFromFetch: false,
    hasAnyGitHubRemote: false,
    githubRepoSlug: '',
    stale: false,
    probeValid: false,
    probeError: '',
    checkedAtMs: Date.now(),
    ...overrides
  };
}

export function createGitInspector({
  gitBin = 'git',
  ttlMs = DEFAULT_TTL_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxConcurrency = DEFAULT_MAX_CONCURRENCY,
  env = process.env,
  execGit = null,
  resolveDriveTypes = undefined
} = {}) {
  const runGit = typeof execGit === 'function' ? execGit : defaultExecGit(gitBin, timeoutMs, env);
  const cache = new Map();
  let versionCheckPromise = null;

  async function checkGitVersion() {
    if (!versionCheckPromise) {
      versionCheckPromise = (async () => {
        const res = await runGit(process.cwd(), ['--version']);
        if (!res.ok) return { supported: false, version: null, error: 'git_unavailable' };
        const parsed = parseGitVersion(res.stdout);
        if (!parsed || !isVersionAtLeast(parsed, MIN_GIT_VERSION)) {
          return { supported: false, version: parsed, error: 'git_version_unsupported_for_no_lazy_fetch' };
        }
        return { supported: true, version: parsed, error: '' };
      })();
    }
    return versionCheckPromise;
  }

  function returnWithStaleFallback(key, prev, probeError) {
    if (prev && prev.probeValid) {
      const retained = { ...prev, stale: true, probeValid: false, probeError };
      cache.set(key, retained);
      return retained;
    }
    const unavailable = buildResult({ state: 'unavailable', badgeText: 'GH ?', badgeTone: 'muted', probeValid: false, probeError });
    cache.set(key, unavailable);
    return unavailable;
  }

  async function inspect(workspacePath, { force = false } = {}) {
    const driveOpts = resolveDriveTypes ? { resolveDriveTypes } : {};
    if (!isLocalDiskWorkspacePath(workspacePath, driveOpts)) {
      return buildResult({ probeError: 'unsupported_network_workspace' });
    }
    const key = normalizeWorkspaceKey(workspacePath);
    if (!key) return buildResult({ probeError: 'invalid_workspace' });

    const prev = cache.get(key) || null;
    if (!force && prev && ttlMs > 0 && (Date.now() - prev.checkedAtMs) < ttlMs) {
      return prev;
    }

    const ver = await checkGitVersion();
    if (!ver.supported) {
      return returnWithStaleFallback(key, prev, ver.error);
    }

    if (!execGit) {
      try {
        if (!fs.statSync(workspacePath).isDirectory()) {
          return returnWithStaleFallback(key, prev, 'directory_missing');
        }
      } catch {
        return returnWithStaleFallback(key, prev, 'directory_missing');
      }
    }

    // 1. Check whether directory is inside a git work tree
    const top = await runGit(workspacePath, ['rev-parse', '--show-toplevel']);
    if (!top.ok) {
      if (top.timedOut) return returnWithStaleFallback(key, prev, 'git_timeout');
      if (/not a git repository/i.test(top.stderr)) {
        const res = buildResult({
          state: 'no_github_remote',
          badgeText: '未绑GH',
          badgeTone: 'muted',
          isGitRepo: false,
          probeValid: true
        });
        cache.set(key, res);
        return res;
      }
      return returnWithStaleFallback(key, prev, top.stderr.trim() || 'git_rev_parse_failed');
    }

    // 2. Neutralize any configured external clean/smudge/process filters before worktree-aware status
    const filterCfg = await runGit(workspacePath, [
      'config', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|smudge|process|required)$'
    ]);
    if (!filterCfg.ok && !(filterCfg.code === 1 && !filterCfg.stderr.trim())) {
      return returnWithStaleFallback(key, prev, filterCfg.timedOut ? 'git_timeout' : 'git_filter_check_failed');
    }
    const filterDisableArgs = [];
    const filterPrefixes = new Set();
    for (const line of String(filterCfg.stdout || '').split(/\r?\n/)) {
      const m = line.trim().match(/^(filter\..+)\.(?:clean|smudge|process|required)$/i);
      if (m) filterPrefixes.add(m[1]);
    }
    for (const prefix of filterPrefixes) {
      filterDisableArgs.push(
        '-c', `${prefix}.clean=`,
        '-c', `${prefix}.smudge=`,
        '-c', `${prefix}.process=`,
        '-c', `${prefix}.required=false`
      );
    }

    // 3. NUL-delimited status for exact branch, detached, and dirty counts (skip submodule worktree recursion)
    const statusRes = await runGit(workspacePath, [
      ...filterDisableArgs,
      'status', '--porcelain=v1', '-z', '-b', '--ignore-submodules=dirty'
    ]);
    if (!statusRes.ok) {
      return returnWithStaleFallback(key, prev, statusRes.timedOut ? 'git_timeout' : (statusRes.stderr.trim() || 'git_status_failed'));
    }
    const parsedStatus = parsePorcelainV1Z(statusRes.stdout);

    // 3. Enumerate remotes to know if any GitHub remote exists at all
    const remotesRes = await runGit(workspacePath, ['remote', '-v']);
    if (!remotesRes.ok) {
      return returnWithStaleFallback(key, prev, remotesRes.timedOut ? 'git_timeout' : 'git_remote_failed');
    }
    let hasAnyGitHubRemote = false;
    let fallbackGhSlug = '';
    for (const line of remotesRes.stdout.split(/\r?\n/)) {
      const m = line.match(/^\S+\s+(\S+)\s+\((fetch|push)\)$/);
      if (!m) continue;
      const parsed = parseGitHubHost(m[1]);
      if (parsed.isGitHub) {
        hasAnyGitHubRemote = true;
        if (!fallbackGhSlug && parsed.slug) fallbackGhSlug = parsed.slug;
      }
    }

    if (!hasAnyGitHubRemote) {
      const res = buildResult({
        state: 'no_github_remote',
        badgeText: '未绑GH',
        badgeTone: 'muted',
        isGitRepo: true,
        branch: parsedStatus.branch,
        detached: parsedStatus.detached,
        dirtyCount: parsedStatus.dirtyCount,
        hasAnyGitHubRemote: false,
        probeValid: true
      });
      cache.set(key, res);
      return res;
    }

    if (parsedStatus.detached) {
      const res = buildResult({
        state: 'detached_head',
        badgeText: '游离HEAD',
        badgeTone: 'warning',
        isGitRepo: true,
        branch: 'HEAD',
        detached: true,
        dirtyCount: parsedStatus.dirtyCount,
        hasAnyGitHubRemote: true,
        githubRepoSlug: fallbackGhSlug,
        probeValid: true
      });
      cache.set(key, res);
      return res;
    }

    // 4. Resolve exact upstream ref & its owning remote (effective FETCH URL)
    const upRes = await runGit(workspacePath, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
    const upstreamRef = upRes.ok ? upRes.stdout.trim() : '';
    if (!upstreamRef) {
      const res = buildResult({
        state: 'no_upstream',
        badgeText: '无上游',
        badgeTone: 'warning',
        isGitRepo: true,
        branch: parsedStatus.branch,
        dirtyCount: parsedStatus.dirtyCount,
        hasAnyGitHubRemote: true,
        githubRepoSlug: fallbackGhSlug,
        probeValid: true
      });
      cache.set(key, res);
      return res;
    }

    const remoteCfg = await runGit(workspacePath, ['config', '--get', `branch.${parsedStatus.branch}.remote`]);
    const upstreamRemote = remoteCfg.ok && remoteCfg.stdout.trim()
      ? remoteCfg.stdout.trim()
      : upstreamRef.split('/')[0];

    const fetchUrlRes = await runGit(workspacePath, ['remote', 'get-url', upstreamRemote]);
    if (!fetchUrlRes.ok) {
      return returnWithStaleFallback(key, prev, 'git_get_url_failed');
    }
    const fetchInfo = parseGitHubHost(fetchUrlRes.stdout.trim());

    const pushUrlRes = await runGit(workspacePath, ['remote', 'get-url', '--push', upstreamRemote]);
    const pushInfo = pushUrlRes.ok ? parseGitHubHost(pushUrlRes.stdout.trim()) : fetchInfo;
    const pushDiffersFromFetch = Boolean(pushInfo.host && fetchInfo.host && pushInfo.host !== fetchInfo.host);

    if (!fetchInfo.isGitHub) {
      const res = buildResult({
        state: 'non_github_upstream',
        badgeText: '非GH上游',
        badgeTone: 'warning',
        isGitRepo: true,
        branch: parsedStatus.branch,
        dirtyCount: parsedStatus.dirtyCount,
        upstreamRef,
        upstreamRemote,
        fetchHost: fetchInfo.host,
        pushHost: pushInfo.host,
        pushDiffersFromFetch,
        hasAnyGitHubRemote: true,
        githubRepoSlug: fallbackGhSlug,
        probeValid: true
      });
      cache.set(key, res);
      return res;
    }

    // 5. Compare HEAD against local GitHub tracking ref (strictly local with GIT_NO_LAZY_FETCH=1)
    const countRes = await runGit(workspacePath, ['rev-list', '--left-right', '--count', '@{u}...HEAD']);
    if (!countRes.ok) {
      return returnWithStaleFallback(key, prev, countRes.timedOut ? 'git_timeout' : (countRes.stderr.trim() || 'git_rev_list_failed'));
    }
    const parts = countRes.stdout.trim().split(/\s+/);
    const behind = Number(parts[0] || 0);
    const ahead = Number(parts[1] || 0);
    if (!Number.isFinite(behind) || !Number.isFinite(ahead)) {
      return returnWithStaleFallback(key, prev, 'git_rev_list_parse_error');
    }

    let state = 'synced';
    let badgeText = 'GH ✓';
    let badgeTone = 'success';

    if (parsedStatus.dirtyCount > 0) {
      state = 'dirty';
      badgeTone = 'warning';
      const extra = [];
      if (ahead > 0) extra.push(`↑${ahead}`);
      if (behind > 0) extra.push(`↓${behind}`);
      badgeText = extra.length ? `GH ✎${parsedStatus.dirtyCount} ${extra.join('')}` : `GH ✎${parsedStatus.dirtyCount}`;
    } else if (ahead > 0 && behind > 0) {
      state = 'diverged';
      badgeTone = 'condition';
      badgeText = `GH ↑${ahead}↓${behind}`;
    } else if (ahead > 0) {
      state = 'ahead';
      badgeTone = 'primary';
      badgeText = `GH ↑${ahead}`;
    } else if (behind > 0) {
      state = 'behind';
      badgeTone = 'condition';
      badgeText = `GH ↓${behind}`;
    }

    const res = buildResult({
      state,
      badgeText,
      badgeTone,
      isGitRepo: true,
      branch: parsedStatus.branch,
      detached: false,
      dirtyCount: parsedStatus.dirtyCount,
      ahead,
      behind,
      upstreamRef,
      upstreamRemote,
      fetchHost: fetchInfo.host,
      pushHost: pushInfo.host,
      pushDiffersFromFetch,
      hasAnyGitHubRemote: true,
      githubRepoSlug: fetchInfo.slug || fallbackGhSlug,
      probeValid: true
    });
    cache.set(key, res);
    return res;
  }

  async function inspectMany(workspacePaths, opts = {}) {
    const unique = [];
    const seen = new Set();
    for (const p of workspacePaths || []) {
      const key = normalizeWorkspaceKey(p);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      unique.push({ key, workspacePath: p });
    }
    const results = new Map();
    let idx = 0;
    const workers = Array.from({ length: Math.min(maxConcurrency, Math.max(1, unique.length)) }, async () => {
      while (idx < unique.length) {
        const cur = unique[idx++];
        const snap = await inspect(cur.workspacePath, opts);
        results.set(cur.key, snap);
      }
    });
    await Promise.all(workers);
    return results;
  }

  return {
    checkGitVersion,
    inspect,
    inspectMany,
    getCached: (workspaceKey) => cache.get(workspaceKey) || null,
    getAllCached: () => new Map(cache),
    clearCache: () => cache.clear()
  };
}
