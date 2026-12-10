import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { getPluginDataDir, normalizeWorkspaceKey } from './paths.mjs';
import { readState, updateState } from './store.mjs';
import { commitCheckpoint, validateStepTuple } from './domain-actions.mjs';
import { buildSharedSnapshot } from './view-model.mjs';

const SERVER_INFO = {
  name: 'sidebar-progress',
  version: '1.0.0'
};

const MAX_PENDING_CHECKPOINTS = 32;

const TOOLS = [
  {
    name: 'sidebar_progress_update',
    description: 'Update structured progress for the current project task so Antigravity left sidebar displays completed/remaining task counts, interrupted step k/N, crashed exit, or needs_condition status. Always pass turn_token from the [SidebarProgress] PreInvocation message.',
    inputSchema: {
      type: 'object',
      required: ['workspace_path', 'status', 'completed_steps', 'total_steps', 'current_step_title'],
      properties: {
        workspace_path: { type: 'string', description: 'Absolute path to the workspace/project root.' },
        status: {
          type: 'string',
          enum: ['in_progress', 'completed', 'interrupted', 'crashed', 'needs_condition', 'paused'],
          description: 'Task status: completed, in_progress, interrupted, crashed (abnormal exit/error), needs_condition (waiting on external precondition/secret/approval), or paused.'
        },
        completed_steps: { type: 'integer', minimum: 0, description: 'Number of completed steps (0 when total_steps is 0).' },
        total_steps: { type: 'integer', minimum: 0, description: 'Total steps in this task (0 if not broken down).' },
        current_step_title: { type: 'string', description: 'Short title of the current or stopped step.' },
        task_id: { type: 'string', description: 'Optional sub-task key within the project; defaults to current conversation.' },
        task_title: { type: 'string', description: 'Optional display title for this task.' },
        condition_note: { type: 'string', description: 'Required context when status is needs_condition: what precondition must be satisfied.' },
        next_action: { type: 'string', description: 'Concise next action to resume from.' },
        steps: {
          type: 'array',
          items: {
            type: 'object',
            required: ['title', 'status'],
            properties: {
              title: { type: 'string' },
              status: { type: 'string', enum: ['done', 'in_progress', 'pending', 'skipped', 'failed', 'needs_condition'] }
            }
          }
        },
        turn_token: { type: 'string', description: 'Turn verification token injected by [SidebarProgress] PreInvocation.' },
        conversation_id: { type: 'string', description: 'Optional conversation ID.' }
      }
    }
  },
  {
    name: 'sidebar_progress_get',
    description: 'Read current tracked project task counts (completed vs remaining) and internal task progress.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace_path: { type: 'string', description: 'Optional absolute workspace path to filter by.' }
      }
    }
  }
];

function toolResponse(id, payload, isError = false) {
  return {
    jsonrpc: '2.0',
    id,
    result: {
      content: [{ type: 'text', text: JSON.stringify(payload) }],
      ...(isError ? { isError: true } : {})
    }
  };
}

function handleUpdateTool(id, args, opts) {
  const dataDir = opts.dataDir || getPluginDataDir();
  const now = typeof opts.now === 'function' ? opts.now() : Date.now();
  const workspacePath = String(args?.workspace_path || '').trim();
  const workspaceKey = normalizeWorkspaceKey(workspacePath);

  if (!workspaceKey) {
    return toolResponse(id, { ok: false, code: 'INVALID_WORKSPACE', message: 'workspace_path is required' }, true);
  }

  const status = String(args?.status || '').trim();
  const completedSteps = args?.completed_steps;
  const totalSteps = args?.total_steps;
  const tupleCheck = validateStepTuple({ status, completedSteps, totalSteps });
  if (!tupleCheck.ok) {
    return toolResponse(id, tupleCheck, true);
  }

  const turnToken = String(args?.turn_token || '').trim();
  const conversationId = String(args?.conversation_id || '').trim();
  const taskKey = String(args?.task_id || '').trim();

  const { result } = updateState((state) => {
    // Path A: turn_token provided -> resolve activeTurn & verify workspace BEFORE mutating
    if (turnToken) {
      const matchedTurn = Object.values(state.activeTurns || {}).find((t) => t && t.turnToken === turnToken) || null;
      if (!matchedTurn) {
        return { ok: false, code: 'INVALID_TURN_TOKEN', message: 'turn_token does not match any active turn' };
      }
      if (matchedTurn.workspaceKey !== workspaceKey) {
        return {
          ok: false,
          code: 'WORKSPACE_TURN_MISMATCH',
          message: `Active turn belongs to ${matchedTurn.workspaceKey}, not ${workspaceKey}`
        };
      }
      if (conversationId && matchedTurn.conversationId && conversationId !== matchedTurn.conversationId) {
        return {
          ok: false,
          code: 'CONVERSATION_TURN_MISMATCH',
          message: 'conversation_id does not match active turn'
        };
      }

      const committed = commitCheckpoint(state, {
        workspacePath,
        taskKey: taskKey || matchedTurn.taskKey,
        taskTitle: args?.task_title,
        conversationId: matchedTurn.conversationId,
        status,
        completedSteps,
        totalSteps,
        currentStepTitle: args?.current_step_title,
        conditionNote: args?.condition_note,
        nextAction: args?.next_action,
        steps: args?.steps,
        source: 'mcp',
        inferred: false,
        activeTurn: matchedTurn,
        now
      });
      if (!committed.ok) return committed;
      return { ...committed, staged: false };
    }

    // Path B: tokenless call -> stage into pendingCheckpoints with ZERO project mutation;
    // authoritative PostToolUse will verify host (conversationId, invocationNum, workspaceKey) and commit atomically.
    const checkpointId = `chk_stg_${crypto.randomBytes(6).toString('hex')}`;
    if (!state.pendingCheckpoints || typeof state.pendingCheckpoints !== 'object') {
      state.pendingCheckpoints = {};
    }
    const keys = Object.keys(state.pendingCheckpoints);
    if (keys.length >= MAX_PENDING_CHECKPOINTS) {
      const oldest = keys.sort((a, b) => (state.pendingCheckpoints[a]?.createdAtMs || 0) - (state.pendingCheckpoints[b]?.createdAtMs || 0));
      for (const k of oldest.slice(0, keys.length - MAX_PENDING_CHECKPOINTS + 1)) {
        delete state.pendingCheckpoints[k];
      }
    }
    state.pendingCheckpoints[checkpointId] = {
      checkpointId,
      workspaceKey,
      workspacePath,
      payload: {
        taskKey: taskKey || '',
        taskTitle: args?.task_title || '',
        status,
        completedSteps,
        totalSteps,
        currentStepTitle: String(args?.current_step_title || '').trim(),
        conditionNote: String(args?.condition_note || '').trim(),
        nextAction: String(args?.next_action || '').trim(),
        steps: Array.isArray(args?.steps) ? args.steps : undefined,
        source: 'mcp',
        inferred: false
      },
      createdAtMs: now
    };
    return { ok: true, staged: true, checkpointId, workspaceKey };
  }, { dataDir, now: () => now });

  return toolResponse(id, result, !result.ok);
}

function handleGetTool(id, args, opts) {
  const dataDir = opts.dataDir || getPluginDataDir();
  const state = readState(dataDir);
  const filterKey = args?.workspace_path ? normalizeWorkspaceKey(args.workspace_path) : '';
  const snapshot = buildSharedSnapshot({ state });
  const projects = filterKey
    ? snapshot.projects.filter((p) => p.workspaceKey === filterKey)
    : snapshot.projects;
  return toolResponse(id, { ok: true, projects });
}

export function handleMcpMessage(msg, opts = {}) {
  if (!msg || typeof msg !== 'object') return null;
  const { id, method, params } = msg;

  if (method === 'notifications/initialized' || method === 'initialized') {
    return null;
  }
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params?.protocolVersion || '2024-11-05',
        serverInfo: SERVER_INFO,
        capabilities: { tools: {} }
      }
    };
  }
  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }
  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
  }
  if (method === 'tools/call') {
    const toolName = String(params?.name || '');
    const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    if (toolName === 'sidebar_progress_update') return handleUpdateTool(id, args, opts);
    if (toolName === 'sidebar_progress_get') return handleGetTool(id, args, opts);
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Unknown tool: ${toolName}` }
    };
  }

  if (id === undefined || id === null) return null;
  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` }
  };
}

export function startStdioMcpServer(opts = {}) {
  let buffer = Buffer.alloc(0);
  let framingMode = 'auto'; // 'lsp' (Content-Length) or 'ndjson'

  function writeMessage(obj) {
    if (!obj) return;
    const json = JSON.stringify(obj);
    if (framingMode === 'lsp') {
      const byteLen = Buffer.byteLength(json, 'utf8');
      process.stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
    } else {
      process.stdout.write(`${json}\n`);
    }
  }

  function processBuffer() {
    while (buffer.length > 0) {
      if (framingMode === 'auto') {
        const prefix = buffer.subarray(0, Math.min(buffer.length, 32)).toString('utf8').trimStart();
        if (!prefix) {
          buffer = Buffer.alloc(0);
          return;
        }
        framingMode = prefix.startsWith('Content-Length:') ? 'lsp' : 'ndjson';
      }

      if (framingMode === 'lsp') {
        const sepIdx = buffer.indexOf('\r\n\r\n');
        if (sepIdx < 0) return;
        const header = buffer.subarray(0, sepIdx).toString('utf8');
        const m = header.match(/Content-Length:\s*(\d+)/i);
        if (!m) {
          buffer = buffer.subarray(sepIdx + 4);
          continue;
        }
        const len = Number(m[1]);
        const bodyStart = sepIdx + 4;
        if (buffer.length < bodyStart + len) return;
        const body = buffer.subarray(bodyStart, bodyStart + len).toString('utf8');
        buffer = buffer.subarray(bodyStart + len);
        try {
          const reply = handleMcpMessage(JSON.parse(body), opts);
          writeMessage(reply);
        } catch {}
      } else {
        const nlIdx = buffer.indexOf(0x0a);
        if (nlIdx < 0) return;
        const line = buffer.subarray(0, nlIdx).toString('utf8').trim();
        buffer = buffer.subarray(nlIdx + 1);
        if (!line) continue;
        try {
          const reply = handleMcpMessage(JSON.parse(line), opts);
          writeMessage(reply);
        } catch {}
      }
    }
  }

  process.stdin.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8')]);
    processBuffer();
  });
}

const isDirectRun = (() => {
  try {
    return process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase();
  } catch {
    return false;
  }
})();

if (isDirectRun) {
  startStdioMcpServer();
}
