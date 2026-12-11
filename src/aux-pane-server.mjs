import crypto from 'node:crypto';
import http from 'node:http';
import { UNBOUND_WORKSPACE_KEY } from './paths.mjs';

const MAX_BODY_BYTES = 128 * 1024;

function constantTimeTokenMatch(provided, expected) {
  if (!expected || typeof provided !== 'string') return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function renderAuxClientScript() {
  return `(() => {
  const params = new URLSearchParams(location.search);
  const token = params.get('token') || '';
  const root = document.getElementById('app');
  const openArchivedKeys = new Set();

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'className') node.className = String(v);
        else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
        else node.setAttribute(k, String(v));
      }
    }
    for (const ch of children.flat()) {
      if (ch === null || ch === undefined || ch === false) continue;
      node.appendChild(typeof ch === 'string' ? document.createTextNode(ch) : ch);
    }
    return node;
  }

  async function api(path, method = 'GET', body = null) {
    const headers = { 'x-sidecar-token': token };
    const init = { method, headers };
    if (body !== null) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const res = await fetch(path, init);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || data.error || ('HTTP ' + res.status));
    return data;
  }

  async function sendAction(action) {
    await api('/api/action', 'POST', action);
    await refresh();
  }

  function renderTaskRow(proj, t, isArchived) {
    const cid = t.conversationId || t.taskKey || '';
    const detailParts = [];
    if (t.totalSteps > 0) {
      let stepMsg = '步骤 ' + (t.completedSteps || 0) + '/' + t.totalSteps + '，剩余 ' + (t.remainingSteps || 0) + ' 步';
      if (t.skippedSteps > 0) stepMsg += '（跳过 ' + t.skippedSteps + ' 步）';
      detailParts.push(stepMsg);
    }
    if (t.currentStepTitle) detailParts.push('当前: ' + t.currentStepTitle);
    if (t.conditionNote) detailParts.push('待满足条件: ' + t.conditionNote);
    if (t.errorDetail) detailParts.push('异常: ' + t.errorDetail);
    if (t.staleSteps) detailParts.push('历史缓存步骤');
    if (t.taskOverrideSuspendedReason) detailParts.push('原手工完成已因新进展自动挂起');

    const baseTarget = {
      workspacePath: proj.workspacePath || '',
      ...(proj.workspaceKey ? { workspaceKey: proj.workspaceKey } : {}),
      conversationId: cid
    };

    const btnRow = isArchived
      ? el('div', { className: 'btn-row' },
          el('button', {
            onClick: () => sendAction({ type: 'set_task_archived', ...baseTarget, archived: false })
          }, '恢复显示')
        )
      : el('div', { className: 'btn-row' },
          el('button', {
            onClick: () => sendAction({
              type: 'set_task_override',
              ...baseTarget,
              status: 'completed',
              currentTotalSteps: t.totalSteps || 0
            })
          }, '✓ 完成'),
          el('button', {
            onClick: () => sendAction({
              type: 'set_task_override',
              ...baseTarget,
              status: 'needs_condition',
              currentTotalSteps: t.totalSteps || 0,
              currentCompletedSteps: t.completedSteps || 0,
              conditionNote: prompt('请输入需要满足的条件：', t.conditionNote || '') || '等待前置条件满足'
            })
          }, '⏳ 待条件'),
          el('button', {
            onClick: () => sendAction({
              type: 'set_task_override',
              ...baseTarget,
              status: 'crashed',
              currentTotalSteps: t.totalSteps || 0,
              currentCompletedSteps: t.completedSteps || 0
            })
          }, '✕ 异常'),
          (t.hasManualOverride || t.overrideSuspended)
            ? el('button', {
                onClick: () => sendAction({ type: 'clear_task_override', ...baseTarget })
              }, '恢复自动')
            : null,
          el('button', {
            onClick: () => sendAction({ type: 'set_task_archived', ...baseTarget, archived: true })
          }, '归档')
        );

    return el('div', { className: 'task-row' + (isArchived ? ' is-archived' : '') },
      el('div', { className: 'task-top' },
        el('span', { className: 'task-name' }, t.title || cid),
        t.badge && t.badge.visible
          ? el('span', { className: 'pill tone-' + t.badge.tone }, t.badge.text)
          : null
      ),
      detailParts.length ? el('div', { className: 'task-meta' }, detailParts.join(' · ')) : null,
      btnRow
    );
  }

  function renderArchivedSection(proj, archivedTasks) {
    const key = String(proj.workspaceKey || proj.workspacePath || 'unbound');
    if (archivedTasks.length === 0) {
      openArchivedKeys.delete(key);
      return null;
    }
    const details = el('details', {
      className: 'archived-box',
      open: openArchivedKeys.has(key) ? 'open' : null,
      onToggle: (e) => {
        const target = e?.currentTarget || e?.target;
        if (target && (target.open || target.hasAttribute?.('open'))) {
          openArchivedKeys.add(key);
        } else {
          openArchivedKeys.delete(key);
        }
      }
    },
    el('summary', null, '已归档任务 (' + archivedTasks.length + ')'),
    el('div', { className: 'task-list' }, archivedTasks.map((t) => renderTaskRow(proj, t, true))));
    return details;
  }

  function renderUnboundCard(unbound) {
    const header = el('div', { className: 'card-head' },
      el('div', { className: 'card-title-wrap' },
        el('strong', { className: 'card-title' }, unbound.displayName || '无目录会话'),
        el('span', { className: 'card-path' }, '未绑定本地项目目录的临时 / Playground 会话')
      ),
      el('div', { className: 'badges' },
        unbound.progressBadge && unbound.progressBadge.visible
          ? el('span', { className: 'pill tone-' + unbound.progressBadge.tone }, unbound.progressBadge.text)
          : el('span', { className: 'pill tone-muted' }, '已归档 / 空闲')
      )
    );

    const summaryParts = [];
    if ((unbound.totalVisibleTasks || 0) > 0) {
      summaryParts.push('任务统计: 已完成 ' + (unbound.completedTaskCount || 0) + ' · 未完成 ' + (unbound.remainingTaskCount || 0));
      if ((unbound.unknownTaskCount || 0) > 0) summaryParts.push('待确认 ' + unbound.unknownTaskCount);
    }
    const summaryLine = summaryParts.length
      ? el('div', { className: 'meta-line' }, summaryParts.join(' | '))
      : null;

    const visibleTasks = (unbound.tasks || []).filter((t) => !t.archived);
    const allList = Array.isArray(unbound.allTasks) ? unbound.allTasks : (unbound.tasks || []);
    const archivedTasks = allList.filter((t) => t.archived);

    const taskList = visibleTasks.length > 0
      ? el('div', { className: 'task-list' }, visibleTasks.map((t) => renderTaskRow(unbound, t, false)))
      : null;

    const archivedSection = renderArchivedSection(unbound, archivedTasks);

    return el('section', { className: 'card card-unbound' }, header, summaryLine, taskList, archivedSection);
  }

  function renderProjectCard(proj) {
    const header = el('div', { className: 'card-head' },
      el('div', { className: 'card-title-wrap' },
        el('strong', { className: 'card-title' }, proj.displayName),
        el('span', { className: 'card-path' }, proj.workspacePath)
      ),
      el('div', { className: 'badges' },
        proj.progressBadge && proj.progressBadge.visible
          ? el('span', { className: 'pill tone-' + proj.progressBadge.tone }, proj.progressBadge.text)
          : el('span', { className: 'pill tone-muted' }, '空闲'),
        proj.git ? el('span', { className: 'pill tone-' + proj.git.badgeTone }, proj.git.badgeText + (proj.git.stale ? ' (过期)' : '')) : null
      )
    );

    const summaryParts = [];
    if ((proj.totalVisibleTasks || 0) > 0) {
      summaryParts.push('任务统计: 已完成 ' + (proj.completedTaskCount || 0) + ' · 未完成 ' + (proj.remainingTaskCount || 0));
      if ((proj.unknownTaskCount || 0) > 0) summaryParts.push('待确认 ' + proj.unknownTaskCount);
    }
    if (proj.projectOverrideSuspendedReason) {
      summaryParts.push('提示: 原项目完成标记已因后续新活动自动恢复为实时状态');
    }

    const summaryLine = summaryParts.length
      ? el('div', { className: 'meta-line' }, summaryParts.join(' | '))
      : null;

    const gitLine = proj.git
      ? el('div', { className: 'meta-line' },
          'Git: ' + (proj.git.branch || '-') +
          (proj.git.upstreamRef ? ' -> ' + proj.git.upstreamRef : '') +
          (proj.git.pushDiffersFromFetch ? ' | Push: ' + proj.git.pushHost : '') +
          (proj.git.dirtyCount > 0 ? ' | 未提交: ' + proj.git.dirtyCount : '') +
          (proj.git.probeError ? ' | ' + proj.git.probeError : '')
        )
      : null;

    const actions = el('div', { className: 'btn-row' },
      el('button', { onClick: () => sendAction({ type: 'set_project_override', workspacePath: proj.workspacePath, status: 'completed' }) }, '✓ 标已完成'),
      (proj.hasManualOverride || proj.manualOverride)
        ? el('button', { onClick: () => sendAction({ type: 'clear_project_override', workspacePath: proj.workspacePath }) }, '恢复自动')
        : null,
      el('button', { onClick: () => api('/api/refresh-git', 'POST', { workspacePath: proj.workspacePath }).then(refresh) }, '刷新 Git'),
      el('button', { onClick: () => sendAction({ type: 'set_ignored', workspacePath: proj.workspacePath, ignored: !proj.ignored }) }, proj.ignored ? '恢复追踪' : '忽略项目')
    );

    const visibleTasks = (proj.tasks || []).filter((t) => !t.archived);
    const archivedTasks = (proj.tasks || []).filter((t) => t.archived);

    const taskList = visibleTasks.length > 0
      ? el('div', { className: 'task-list' }, visibleTasks.map((t) => renderTaskRow(proj, t, false)))
      : null;

    const archivedSection = renderArchivedSection(proj, archivedTasks);

    return el('section', { className: 'card' + (proj.ignored ? ' is-ignored' : '') }, header, summaryLine, gitLine, actions, taskList, archivedSection);
  }

  function render(snap) {
    while (root.firstChild) root.removeChild(root.firstChild);

    const addInput = el('input', { type: 'text', placeholder: '输入本地项目目录路径（如 D:\\\\Project\\\\demo）', className: 'path-input' });
    const addBtn = el('button', {
      onClick: async () => {
        const val = addInput.value.trim();
        if (!val) return;
        await sendAction({ type: 'register_workspace', workspacePath: val });
        addInput.value = '';
      }
    }, '+ 添加本地项目目录');

    const cdpBadgeText = snap.cdpStatus?.connected
      ? ('左侧栏已挂载 (CDP' + (snap.capabilities?.hasStore === false ? ' · 降级' : '') + ')')
      : 'Aux 独立模式 (无 CDP)';

    const topBar = el('header', { className: 'topbar' },
      el('div', { className: 'topbar-row' },
        el('h1', null, '项目进度与 GitHub 同步'),
        el('span', { className: 'pill ' + (snap.cdpStatus?.connected ? 'tone-success' : 'tone-warning') }, cdpBadgeText)
      ),
      snap.noCdpNotice
        ? el('div', { className: 'notice-banner' }, snap.noCdpNotice)
        : null,
      el('div', { className: 'topbar-row' },
        addInput,
        addBtn,
        el('button', { onClick: () => api('/api/rescan', 'POST', {}).then(refresh) }, '重扫本地项目'),
        el('button', { onClick: () => api('/api/refresh-git', 'POST', {}).then(refresh) }, '全部刷新 Git')
      ),
      el('div', { className: 'settings-row' },
        el('label', null,
          el('input', {
            type: 'checkbox',
            checked: snap.settings?.showConversationBadges !== false ? 'checked' : null,
            onChange: (e) => sendAction({ type: 'update_settings', settings: { showConversationBadges: e.target.checked } })
          }),
          ' 左侧栏显示内部任务行状态'
        ),
        el('label', null,
          el('input', {
            type: 'checkbox',
            checked: snap.settings?.tintSidebarRows !== false ? 'checked' : null,
            onChange: (e) => sendAction({ type: 'update_settings', settings: { tintSidebarRows: e.target.checked } })
          }),
          ' 目录与子任务状态着色'
        ),
        el('label', null,
          el('input', {
            type: 'checkbox',
            checked: snap.settings?.replaceNativeIcons !== false ? 'checked' : null,
            onChange: (e) => sendAction({ type: 'update_settings', settings: { replaceNativeIcons: e.target.checked } })
          }),
          ' 替换原生目录与任务图标'
        ),
        el('label', null,
          el('input', {
            type: 'checkbox',
            checked: snap.settings?.showUnboundBox !== false ? 'checked' : null,
            onChange: (e) => sendAction({ type: 'update_settings', settings: { showUnboundBox: e.target.checked } })
          }),
          ' 无目录会话置顶框'
        ),
        el('label', null,
          el('input', {
            type: 'checkbox',
            checked: snap.settings?.autoCollapseCompletedProjects !== false ? 'checked' : null,
            onChange: (e) => sendAction({ type: 'update_settings', settings: { autoCollapseCompletedProjects: e.target.checked } })
          }),
          ' 已完成目录自动折叠'
        )
      )
    );

    const unboundAll = Array.isArray(snap.unboundProject?.allTasks)
      ? snap.unboundProject.allTasks
      : (Array.isArray(snap.unboundProject?.tasks) ? snap.unboundProject.tasks : []);
    const cards = [];
    if (snap.unboundProject && unboundAll.length > 0) {
      cards.push(renderUnboundCard(snap.unboundProject));
    }
    for (const proj of (snap.projects || [])) {
      cards.push(renderProjectCard(proj));
    }

    const list = el('main', { className: 'list' },
      cards.length === 0
        ? el('div', { className: 'empty' }, '暂无已发现项目，请在上方添加本地项目目录或在任意项目发起会话。')
        : cards
    );

    root.appendChild(topBar);
    root.appendChild(list);
  }

  async function refresh() {
    try {
      const snap = await api('/api/snapshot');
      render(snap);
    } catch (err) {
      while (root.firstChild) root.removeChild(root.firstChild);
      root.appendChild(el('div', { className: 'empty' }, '加载失败：' + (err?.message || String(err))));
    }
  }

  refresh();
  setInterval(refresh, 5000);
})();`;
}

function renderAuxHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Sidebar Progress & GitHub Sync</title>
<style>
  :root { color-scheme: light dark; font-family: system-ui, -apple-system, sans-serif; }
  body { margin: 0; padding: 12px; background: var(--background, #111318); color: var(--foreground, #e6e8ee); font-size: 13px; }
  .topbar { display: flex; flex-direction: column; gap: 8px; padding-bottom: 10px; border-bottom: 1px solid var(--border, #2b303b); margin-bottom: 12px; }
  .topbar-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .settings-row { display: flex; gap: 14px; flex-wrap: wrap; font-size: 12px; opacity: 0.9; }
  .notice-banner { font-size: 12px; line-height: 1.45; padding: 7px 10px; border-radius: 6px; background: rgba(245,158,11,0.12); border: 1px solid rgba(245,158,11,0.35); color: #fcd34d; }
  h1 { font-size: 15px; margin: 0; flex: 1; }
  .path-input { flex: 1; min-width: 180px; padding: 5px 8px; border-radius: 6px; border: 1px solid var(--border, #323846); background: var(--card, #1a1d24); color: inherit; }
  button { padding: 4px 8px; border-radius: 6px; border: 1px solid var(--border, #323846); background: var(--card, #1f2430); color: inherit; cursor: pointer; font-size: 12px; }
  button:hover { border-color: var(--primary, #4f8cff); }
  .list { display: flex; flex-direction: column; gap: 10px; }
  .card { background: var(--card, #181b22); border: 1px solid var(--border, #2b303b); border-radius: 8px; padding: 10px; display: flex; flex-direction: column; gap: 6px; }
  .card.is-ignored { opacity: 0.55; }
  .card-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; }
  .card-title-wrap { display: flex; flex-direction: column; min-width: 0; }
  .card-title { font-size: 13px; }
  .card-path { font-size: 11px; color: var(--muted-foreground, #8b93a6); word-break: break-all; }
  .badges { display: flex; gap: 4px; flex-wrap: wrap; justify-content: flex-end; }
  .pill { font-size: 11px; padding: 2px 7px; border-radius: 999px; font-weight: 600; white-space: nowrap; border: 1px solid transparent; }
  .tone-success { background: rgba(34,197,94,0.16); color: #4ade80; border-color: rgba(34,197,94,0.35); }
  .tone-error { background: rgba(239,68,68,0.18); color: #f87171; border-color: rgba(239,68,68,0.4); }
  .tone-warning { background: rgba(245,158,11,0.18); color: #fbbf24; border-color: rgba(245,158,11,0.4); }
  .tone-condition { background: rgba(168,85,247,0.18); color: #c084fc; border-color: rgba(168,85,247,0.4); }
  .tone-primary { background: rgba(59,130,246,0.18); color: #60a5fa; border-color: rgba(59,130,246,0.4); }
  .tone-muted { background: rgba(148,163,184,0.15); color: #94a3b8; border-color: rgba(148,163,184,0.3); }
  .meta-line { font-size: 11px; color: var(--muted-foreground, #9aa3b8); }
  .btn-row { display: flex; gap: 6px; flex-wrap: wrap; }
  .task-list { display: flex; flex-direction: column; gap: 6px; margin-top: 4px; padding-top: 6px; border-top: 1px dashed var(--border, #2b303b); }
  .task-row { display: flex; flex-direction: column; gap: 4px; padding: 6px; border-radius: 6px; background: rgba(255,255,255,0.02); }
  .task-row.is-archived { opacity: 0.68; }
  .task-top { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
  .task-name { font-weight: 500; }
  .task-meta { font-size: 11px; color: var(--muted-foreground, #9aa3b8); }
  .archived-box { margin-top: 4px; font-size: 12px; color: var(--muted-foreground, #9aa3b8); }
  .archived-box summary { cursor: pointer; }
  .empty { text-align: center; padding: 24px; color: var(--muted-foreground, #8b93a6); }
</style>
</head>
<body>
<div id="app"></div>
<script src="/aux-client.js"></script>
</body>
</html>`;
}

export function startAuxPaneServer({
  port = Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || 0),
  token = String(process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || '').trim(),
  getSnapshot,
  onAction,
  onRefreshGit,
  onRescanInventory
} = {}) {
  const clientJs = renderAuxClientScript();
  const htmlPage = renderAuxHtml();

  function isAuthorized(req, url) {
    if (!token) return false;
    const rawHeader = req.headers['x-sidecar-token'];
    const headerToken = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
    const provided = String(headerToken || url.searchParams.get('token') || '');
    return constantTimeTokenMatch(provided, token);
  }

  function sendJson(res, statusCode, payload) {
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify(payload));
  }

  const server = http.createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      sendJson(res, 400, { ok: false, error: 'invalid_url' });
      return;
    }

    try {
      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(htmlPage);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/aux-client.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(clientJs);
        return;
      }

      if (!isAuthorized(req, url)) {
        sendJson(res, 401, { ok: false, error: 'unauthorized' });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/snapshot') {
        const snap = await getSnapshot?.();
        sendJson(res, 200, snap || { projects: [], cdpStatus: { connected: false } });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/action') {
        const body = await readJsonBody(req);
        if (
          body?.type === 'refresh_git'
          && (
            String(body.workspacePath || '').trim() === UNBOUND_WORKSPACE_KEY
            || String(body.workspaceKey || '').trim() === UNBOUND_WORKSPACE_KEY
          )
        ) {
          sendJson(res, 400, { ok: false, code: 'INVALID_WORKSPACE', message: 'Cannot refresh git for unbound conversations' });
          return;
        }
        const result = await onAction?.(body);
        sendJson(res, result?.ok === false ? 400 : 200, result || { ok: true });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/refresh-git') {
        const body = await readJsonBody(req);
        const rawWs = String(body?.workspacePath || '').trim();
        const rawKey = String(body?.workspaceKey || '').trim();
        if (rawWs === UNBOUND_WORKSPACE_KEY || rawKey === UNBOUND_WORKSPACE_KEY) {
          sendJson(res, 400, { ok: false, code: 'INVALID_WORKSPACE', message: 'Cannot refresh git for unbound conversations' });
          return;
        }
        const result = await onRefreshGit?.(rawWs);
        sendJson(res, result?.ok === false ? 400 : 200, result || { ok: true });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/rescan') {
        const result = await onRescanInventory?.();
        sendJson(res, 200, result || { ok: true });
        return;
      }
      sendJson(res, 404, { ok: false, error: 'not_found' });
    } catch (err) {
      if (!res.headersSent) {
        sendJson(res, err?.statusCode || 500, { ok: false, error: err?.message || 'internal_error' });
      }
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : port;
      resolve({
        port: boundPort,
        url: `http://127.0.0.1:${boundPort}`,
        close: () => new Promise((done) => server.close(() => done()))
      });
    });
  });
}
