const READ_ONLY_TOOLS = new Set([
  'read_file',
  'batch_search',
  'mcp_agy-fast_fast_batch_search',
  'quick_outline',
  'mcp_agy-fast_fast_quick_outline',
  'read_slices',
  'mcp_agy-fast_fast_read_slices',
  'search_web',
  'list_resources',
  'read_resource',
  'sidebar_progress_get',
  'mcp_sidebar-progress_sidebar_progress_get'
]);

const SUBSTANTIVE_WRITE_TOOLS = new Set([
  'edit_file',
  'write_file',
  'write_to_file',
  'replace_file_content',
  'multi_replace_file_content',
  'apply_edits',
  'mcp_agy-fast_fast_apply_edits'
]);

const SHELL_TOOLS = new Set([
  'run_command',
  'run_checks',
  'mcp_agy-fast_fast_run_checks'
]);

const PURE_READ_COMMANDS = new Set([
  'ls', 'dir', 'pwd', 'cat', 'type', 'head', 'tail',
  'rg', 'grep', 'findstr', 'which', 'where', 'echo', 'stat', 'wc'
]);

const VERSION_ONLY_COMMANDS = new Set(['node', 'npm', 'pnpm', 'yarn', 'bun', 'python', 'python3', 'go', 'cargo', 'rustc']);

const SUBSTANTIVE_BINARIES = new Set([
  'rm', 'del', 'erase', 'rmdir', 'rd', 'mv', 'move', 'cp', 'copy', 'xcopy', 'robocopy',
  'mkdir', 'md', 'touch', 'chmod', 'chown', 'pytest', 'vitest', 'jest', 'tsc', 'eslint', 'prettier'
]);

const READ_ONLY_GIT_BRANCH_FLAGS = new Set([
  '-a', '--all', '-r', '--remotes', '-v', '-vv', '--verbose', '-l', '--list',
  '--show-current', '--contains', '--no-contains', '--merged', '--no-merged', '--sort', '--format'
]);

const READ_ONLY_GIT_FLAGS = {
  status: new Set(['-s', '--short', '-b', '--branch', '--porcelain', '--porcelain=v1', '--porcelain=v2', '-z', '-u', '--untracked-files', '--ignored']),
  diff: new Set(['--stat', '--name-only', '--name-status', '--cached', '--staged', '--shortstat', '--numstat', '-p', '--patch', '--color', '--no-color', '-U', '--unified', '--check', '-w', '--ignore-all-space', '--']),
  log: new Set(['--oneline', '--stat', '--graph', '--decorate', '--all', '--name-only', '--name-status', '-n', '--max-count', '--format', '--pretty', '--since', '--until', '--author', '--grep', '--']),
  show: new Set(['--stat', '--name-only', '--name-status', '--oneline', '--format', '--pretty', '--no-patch', '-s', '--']),
  'rev-parse': new Set(['--show-toplevel', '--abbrev-ref', '--symbolic-full-name', '--short', '--git-dir', '--is-inside-work-tree', '--verify', '--quiet', '-q']),
  remote: new Set(['-v', '--verbose', 'get-url', '--push', '--all', 'show'])
};

const MUTATING_GIT_SUBCOMMANDS = new Set([
  'add', 'commit', 'push', 'pull', 'fetch', 'merge', 'rebase', 'reset', 'checkout', 'switch',
  'restore', 'cherry-pick', 'revert', 'stash', 'tag', 'init', 'clone', 'clean', 'rm', 'mv', 'am', 'apply'
]);

function splitShellSubcommands(commandText) {
  const text = String(commandText || '').trim();
  if (!text) return { segments: [], hasRedirection: false, hasSubstitution: false };

  const segments = [];
  let cur = '';
  let quote = '';
  let escape = false;
  let hasRedirection = false;
  let hasSubstitution = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1] || '';

    if (escape) {
      cur += ch;
      escape = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      cur += ch;
      escape = true;
      continue;
    }
    if (quote) {
      cur += ch;
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '`' || (ch === '$' && next === '(')) {
      hasSubstitution = true;
      cur += ch;
      continue;
    }
    if (ch === '>') {
      hasRedirection = true;
      cur += ch;
      continue;
    }
    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      if (cur.trim()) segments.push(cur.trim());
      cur = '';
      i += 1;
      continue;
    }
    if (ch === ';' || ch === '|') {
      if (cur.trim()) segments.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) segments.push(cur.trim());
  return { segments, hasRedirection, hasSubstitution };
}

function tokenizeArgs(segment) {
  const tokens = [];
  let cur = '';
  let quote = '';
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (quote) {
      if (ch === quote) quote = '';
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = '';
      }
      continue;
    }
    cur += ch;
  }
  if (cur) tokens.push(cur);
  return tokens;
}

function classifyGitSegment(args) {
  // Skip global read-only -C <dir> / --no-pager / --no-optional-locks
  let idx = 0;
  while (idx < args.length) {
    const a = args[idx];
    if (a === '-C' && idx + 1 < args.length) { idx += 2; continue; }
    if (a === '--no-pager' || a === '--no-optional-locks') { idx += 1; continue; }
    if (a === '-c' && idx + 1 < args.length) { idx += 2; continue; }
    break;
  }
  const sub = args[idx] || '';
  const rest = args.slice(idx + 1);
  if (!sub) return { kind: 'read_only', reason: 'git_help' };
  if (sub === '--version' || sub === '-v') return { kind: 'read_only', reason: 'git_version' };

  if (MUTATING_GIT_SUBCOMMANDS.has(sub)) {
    return { kind: 'substantive', reason: `git_${sub}` };
  }

  // Explicitly detect file-output flags such as git diff --output=... / -o
  for (const arg of rest) {
    if (arg === '--output' || arg.startsWith('--output=') || (sub === 'diff' && arg === '-o')) {
      return { kind: 'substantive', reason: `git_${sub}_output_file` };
    }
  }

  if (sub === 'branch') {
    for (const arg of rest) {
      if (arg === '-d' || arg === '-D' || arg === '-m' || arg === '-M' || arg === '-c' || arg === '-C' || arg === '-f' || arg === '--force' || arg === '--delete' || arg === '--move' || arg === '--set-upstream-to' || arg === '-u') {
        return { kind: 'substantive', reason: 'git_branch_mutate' };
      }
      if (!arg.startsWith('-')) {
        return { kind: 'substantive', reason: 'git_branch_create' };
      }
      const flagName = arg.split('=')[0];
      if (!READ_ONLY_GIT_BRANCH_FLAGS.has(flagName)) {
        return { kind: 'unknown', reason: `git_branch_unknown_flag:${flagName}` };
      }
    }
    return { kind: 'read_only', reason: 'git_branch_list' };
  }

  if (sub === 'remote') {
    const mutatingRemote = new Set(['add', 'remove', 'rm', 'rename', 'set-url', 'set-head', 'set-branches', 'prune', 'update']);
    if (rest.length === 0) return { kind: 'read_only', reason: 'git_remote_list' };
    if (mutatingRemote.has(rest[0])) return { kind: 'substantive', reason: `git_remote_${rest[0]}` };
    if (rest[0] === '-v' || rest[0] === '--verbose' || rest[0] === 'get-url' || rest[0] === 'show') {
      return { kind: 'read_only', reason: `git_remote_${rest[0]}` };
    }
    return { kind: 'unknown', reason: `git_remote_unknown:${rest[0]}` };
  }

  const allowedFlags = READ_ONLY_GIT_FLAGS[sub];
  if (allowedFlags) {
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i];
      if (arg === '--') break;
      if (arg.startsWith('-')) {
        const flagName = arg.split('=')[0];
        if (/^-\d+$/.test(arg) && sub === 'log') continue;
        if (allowedFlags.has(arg) || allowedFlags.has(flagName)) continue;
        return { kind: 'unknown', reason: `git_${sub}_unknown_flag:${flagName}` };
      }
    }
    return { kind: 'read_only', reason: `git_${sub}` };
  }

  return { kind: 'unknown', reason: `git_unknown:${sub}` };
}

function classifySingleSegment(segment) {
  const tokens = tokenizeArgs(segment);
  if (tokens.length === 0) return { kind: 'read_only', reason: 'empty' };

  // Strip leading VAR=val env assignments
  let idx = 0;
  while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) idx++;
  const binRaw = tokens[idx] || '';
  const bin = binRaw.replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase();
  const args = tokens.slice(idx + 1);

  if (!bin) return { kind: 'read_only', reason: 'env_only' };
  if (bin === 'git') return classifyGitSegment(args);
  if (PURE_READ_COMMANDS.has(bin)) return { kind: 'read_only', reason: `read_cmd:${bin}` };
  if (SUBSTANTIVE_BINARIES.has(bin)) return { kind: 'substantive', reason: `write_cmd:${bin}` };

  if (VERSION_ONLY_COMMANDS.has(bin)) {
    if (args.length === 1 && (args[0] === '-v' || args[0] === '--version' || args[0] === '-V')) {
      return { kind: 'read_only', reason: `version:${bin}` };
    }
    if (['npm', 'pnpm', 'yarn', 'bun'].includes(bin)) {
      const sub = (args[0] || '').toLowerCase();
      if (['install', 'i', 'add', 'remove', 'rm', 'uninstall', 'update', 'build', 'test', 'run', 'exec', 'publish', 'init'].includes(sub)) {
        return { kind: 'substantive', reason: `${bin}_${sub}` };
      }
      return { kind: 'unknown', reason: `${bin}_${sub || 'unknown'}` };
    }
    if (bin === 'node' || bin === 'python' || bin === 'python3') {
      if (args.length > 0) return { kind: 'substantive', reason: `${bin}_exec` };
    }
    if (bin === 'go' || bin === 'cargo') {
      const sub = (args[0] || '').toLowerCase();
      if (['test', 'build', 'run', 'install', 'get', 'mod', 'generate', 'fmt', 'check'].includes(sub)) {
        return { kind: 'substantive', reason: `${bin}_${sub}` };
      }
      return { kind: 'unknown', reason: `${bin}_${sub || 'unknown'}` };
    }
  }

  return { kind: 'unknown', reason: `unknown_cmd:${bin}` };
}

export function classifyCommand(commandText) {
  const { segments, hasRedirection, hasSubstitution } = splitShellSubcommands(commandText);
  if (segments.length === 0) return { kind: 'read_only', reason: 'empty' };
  if (hasRedirection) return { kind: 'substantive', reason: 'shell_redirection' };
  if (hasSubstitution) return { kind: 'unknown', reason: 'shell_substitution' };

  let hasUnknown = false;
  let unknownReason = '';
  for (const seg of segments) {
    const res = classifySingleSegment(seg);
    if (res.kind === 'substantive') return res;
    if (res.kind === 'unknown') {
      hasUnknown = true;
      unknownReason = unknownReason || res.reason;
    }
  }
  if (hasUnknown) return { kind: 'unknown', reason: unknownReason || 'unknown' };
  return { kind: 'read_only', reason: 'all_read_only' };
}

function extractTouchedPaths(toolInput) {
  const found = [];
  if (!toolInput || typeof toolInput !== 'object') return found;
  for (const key of ['path', 'Path', 'TargetFile', 'file_path', 'filePath']) {
    if (typeof toolInput[key] === 'string' && toolInput[key].trim()) {
      found.push(toolInput[key].trim());
    }
  }
  if (Array.isArray(toolInput.edits)) {
    for (const edit of toolInput.edits) {
      if (typeof edit?.path === 'string' && edit.path.trim()) found.push(edit.path.trim());
    }
  }
  return [...new Set(found)];
}

export function classifyToolEvent(toolName, toolInput) {
  const name = String(toolName || '').trim();
  if (/sidebar_progress_update$/i.test(name)) {
    return { kind: 'progress_checkpoint', touchedFiles: [], taskMdTouched: false };
  }
  if (READ_ONLY_TOOLS.has(name)) {
    return { kind: 'read_only', touchedFiles: [], taskMdTouched: false };
  }
  if (SUBSTANTIVE_WRITE_TOOLS.has(name) || /apply_edits$/i.test(name)) {
    const touchedFiles = extractTouchedPaths(toolInput);
    const taskMdTouched = touchedFiles.some((p) => /(?:^|[\\/])task\.md$/i.test(p));
    return { kind: 'substantive', touchedFiles, taskMdTouched };
  }
  if (SHELL_TOOLS.has(name)) {
    if (Array.isArray(toolInput?.commands)) {
      let hasUnknown = false;
      for (const item of toolInput.commands) {
        const c = classifyCommand(typeof item === 'string' ? item : item?.command || '');
        if (c.kind === 'substantive') return { kind: 'substantive', touchedFiles: [], taskMdTouched: false };
        if (c.kind === 'unknown') hasUnknown = true;
      }
      return { kind: hasUnknown ? 'unknown' : 'read_only', touchedFiles: [], taskMdTouched: false };
    }
    const cmdText = String(toolInput?.command || toolInput?.CommandLine || toolInput?.cmd || '');
    const c = classifyCommand(cmdText);
    return { kind: c.kind, touchedFiles: [], taskMdTouched: false, reason: c.reason };
  }
  return { kind: 'unknown', touchedFiles: [], taskMdTouched: false };
}
