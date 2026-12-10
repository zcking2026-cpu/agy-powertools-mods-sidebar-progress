const EXT_ROOT_ID = 'agy-powertools-mods-sidebar-progress';
const STYLE_ID = 'ptmod-sp-style';

const STYLESHEET = `
.ptmod-sp-wrap{display:inline-flex;align-items:center;gap:4px;margin-left:auto;padding-left:6px;flex-shrink:0;max-width:62%;pointer-events:auto}
.ptmod-sp-row-wrap{display:inline-flex;align-items:center;gap:3px;margin-left:auto;padding-left:4px;flex-shrink:0;pointer-events:auto}
.ptmod-sp-pill{display:inline-flex;align-items:center;gap:3px;font-size:10.5px;line-height:1.25;font-weight:var(--agy-fw-semibold,600);padding:1.5px 6px;border-radius:999px;white-space:nowrap;border:1px solid transparent;cursor:pointer;user-select:none;transition:opacity .15s ease,filter .15s ease}
.ptmod-sp-pill:hover{filter:brightness(1.12)}
.ptmod-sp-tone-success{background:color-mix(in srgb,var(--success,#22c55e) 16%,transparent);color:var(--success,#4ade80);border-color:color-mix(in srgb,var(--success,#22c55e) 36%,transparent)}
.ptmod-sp-tone-error{background:color-mix(in srgb,var(--error,#ef4444) 18%,transparent);color:var(--error,#f87171);border-color:color-mix(in srgb,var(--error,#ef4444) 42%,transparent)}
.ptmod-sp-tone-warning{background:color-mix(in srgb,var(--warning,#f59e0b) 18%,transparent);color:var(--warning,#fbbf24);border-color:color-mix(in srgb,var(--warning,#f59e0b) 42%,transparent)}
.ptmod-sp-tone-condition{background:rgba(168,85,247,0.18);color:#c084fc;border-color:rgba(168,85,247,0.42)}
.ptmod-sp-tone-primary{background:color-mix(in srgb,var(--primary,#3b82f6) 18%,transparent);color:var(--primary,#60a5fa);border-color:color-mix(in srgb,var(--primary,#3b82f6) 42%,transparent)}
.ptmod-sp-tone-muted{background:color-mix(in srgb,var(--muted-foreground,#94a3b8) 14%,transparent);color:var(--muted-foreground,#94a3b8);border-color:color-mix(in srgb,var(--muted-foreground,#94a3b8) 28%,transparent)}
@keyframes ptmod-sp-pulse{0%,100%{opacity:1}50%{opacity:.55}}
.ptmod-sp-live{animation:ptmod-sp-pulse 1.5s ease-in-out infinite}
.ptmod-sp-float{position:fixed;z-index:2147483000;min-width:250px;max-width:360px;background:var(--card,#181b22);color:var(--foreground,#e6e8ee);border:1px solid var(--border,#2f3542);border-radius:10px;padding:10px 12px;box-shadow:0 10px 28px rgba(0,0,0,.35);font-size:12px;line-height:1.45}
.ptmod-sp-float-title{font-weight:var(--agy-fw-semibold,600);font-size:12.5px;margin-bottom:4px;word-break:break-word}
.ptmod-sp-float-sub{font-size:11px;color:var(--muted-foreground,#94a3b8);margin-bottom:6px;word-break:break-all}
.ptmod-sp-float-sec{margin-top:6px;padding-top:6px;border-top:1px solid var(--border,#2f3542)}
.ptmod-sp-float-item{margin:3px 0;font-size:11.5px}
.ptmod-sp-btn-row{display:flex;flex-wrap:wrap;gap:5px;margin-top:8px}
.ptmod-sp-btn{font-size:11px;padding:3px 8px;border-radius:6px;border:1px solid var(--border,#323846);background:var(--secondary,#232834);color:var(--secondary-foreground,inherit);cursor:pointer}
.ptmod-sp-btn:hover{border-color:var(--primary,#60a5fa)}
`;

function extractConvIdFromRow(row) {
  const link = row.querySelector('a[href^="/c/"]');
  if (!link) return '';
  const href = String(link.getAttribute('href') || '');
  const m = href.match(/^\/c\/([^/?#]+)/);
  return m ? decodeURIComponent(m[1]) : '';
}

function isTrustedUserEvent(ev) {
  return Boolean(ev && ev.isTrusted === true);
}

export function createSidebarRenderer(doc, {
  sendAction = () => {},
  globalObj = globalThis,
  heartbeatTtlMs = 35_000
} = {}) {
  if (typeof globalObj.__ptmodSidebarProgressDispose === 'function') {
    try { globalObj.__ptmodSidebarProgressDispose(); } catch {}
  }

  let disposed = false;
  let lastSnapshot = null;
  let activeFloat = null;
  let activeFloatTarget = null;
  let hoverTimer = null;
  let observer = null;
  let isRendering = false;
  let lastHeartbeatMs = Date.now();
  let watchdogTimer = null;

  function heartbeat() {
    if (!disposed) lastHeartbeatMs = Date.now();
  }

  if (Number.isFinite(heartbeatTtlMs) && heartbeatTtlMs > 0) {
    const checkMs = Math.max(20, Math.min(5000, Math.floor(heartbeatTtlMs / 3)));
    watchdogTimer = setInterval(() => {
      if (disposed) return;
      if (Date.now() - lastHeartbeatMs >= heartbeatTtlMs) {
        dispose();
      }
    }, checkMs);
    watchdogTimer.unref?.();
  }

  function el(tag, attrs, ...children) {
    const node = doc.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'className') node.setAttribute('class', String(v));
        else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
        else node.setAttribute(k, String(v));
      }
    }
    for (const ch of children.flat()) {
      if (ch === null || ch === undefined || ch === false) continue;
      if (typeof ch === 'string') {
        const textNode = typeof doc.createTextNode === 'function'
          ? doc.createTextNode(ch)
          : (() => { const s = doc.createElement('span'); s.textContent = ch; return s; })();
        node.appendChild(textNode);
      } else {
        node.appendChild(ch);
      }
    }
    return node;
  }

  function trustedBtn(label, handler) {
    return el('button', {
      className: 'ptmod-sp-btn',
      onClick: (ev) => {
        if (!isTrustedUserEvent(ev)) return;
        ev.stopPropagation?.();
        ev.preventDefault?.();
        handler(ev);
      }
    }, label);
  }

  function ensureStyle() {
    if (!doc.head) return;
    if (doc.getElementById(STYLE_ID)) return;
    const style = doc.createElement('style');
    style.setAttribute('id', STYLE_ID);
    style.setAttribute('data-agy-ext-root', EXT_ROOT_ID);
    style.textContent = STYLESHEET;
    doc.head.appendChild(style);
  }

  function closeFloat() {
    if (hoverTimer) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
    if (activeFloat) {
      activeFloat.remove();
      activeFloat = null;
    }
    activeFloatTarget = null;
  }

  function mountFloat(anchor, contentNode, isPopover = false, targetMeta = null) {
    closeFloat();
    if (!doc.body) return;
    const rect = typeof anchor.getBoundingClientRect === 'function'
      ? anchor.getBoundingClientRect()
      : { right: 260, top: 40 };
    const box = el('div', {
      className: 'ptmod-sp-float',
      'data-agy-ext-root': EXT_ROOT_ID,
      'data-ptmod-sp-popover': isPopover ? 'true' : 'false'
    }, contentNode);
    if (box.style) {
      box.style.left = `${Math.max(8, Math.round((rect.right || 240) + 8))}px`;
      box.style.top = `${Math.max(8, Math.round(rect.top || 20))}px`;
    }
    doc.body.appendChild(box);
    activeFloat = box;
    activeFloatTarget = isPopover ? targetMeta : null;
  }

  function buildProjectFloatContent(hid, proj, interactive, mappingRevision) {
    const summaryText = `内部任务汇总：已完成 ${proj.completedTaskCount || 0} 个 · 还差 ${proj.remainingTaskCount || 0} 个`
      + (proj.unknownTaskCount > 0 ? ` · 待确认 ${proj.unknownTaskCount} 个` : '');

    const frag = el('div', null,
      el('div', { className: 'ptmod-sp-float-title' }, proj.displayName || proj.workspaceKey),
      el('div', { className: 'ptmod-sp-float-sub' }, proj.workspacePath || ''),
      el('div', { className: 'ptmod-sp-float-item' }, summaryText)
    );

    if (proj.projectOverrideSuspendedReason) {
      frag.appendChild(el('div', { className: 'ptmod-sp-float-sub' }, proj.projectOverrideSuspendedReason));
    }

    const unfinished = (proj.tasks || []).filter((t) => !t.archived && t.effectiveStatus !== 'completed' && t.effectiveStatus !== 'idle');
    if (unfinished.length > 0) {
      const sec = el('div', { className: 'ptmod-sp-float-sec' },
        el('div', { className: 'ptmod-sp-float-title' }, '未完成 / 待确认任务')
      );
      for (const t of unfinished.slice(0, 6)) {
        const parts = [t.badge?.text || t.effectiveStatus, t.title || t.taskKey];
        if (t.totalSteps > 0) {
          parts.push(`(完${t.completedSteps}/共${t.totalSteps}, 剩${t.remainingSteps}${t.skippedSteps > 0 ? `, 跳${t.skippedSteps}` : ''})`);
        }
        if (t.conditionNote) parts.push(`条件: ${t.conditionNote}`);
        if (t.errorDetail) parts.push(`异常: ${t.errorDetail}`);
        sec.appendChild(el('div', { className: 'ptmod-sp-float-item' }, parts.join(' · ')));
      }
      frag.appendChild(sec);
    }

    if (proj.git) {
      const gitSec = el('div', { className: 'ptmod-sp-float-sec' },
        el('div', { className: 'ptmod-sp-float-item' },
          `GitHub: ${proj.git.badgeText}${proj.git.stale ? ' (缓存过期)' : ''} | 分支: ${proj.git.branch || '-'}`
        )
      );
      if (proj.git.upstreamRef) {
        gitSec.appendChild(el('div', { className: 'ptmod-sp-float-item' }, `跟踪分支: ${proj.git.upstreamRef} (本地只读对比)`));
      }
      if (proj.git.pushDiffersFromFetch && proj.git.pushHost) {
        gitSec.appendChild(el('div', { className: 'ptmod-sp-float-item' }, `推送目标主机: ${proj.git.pushHost}`));
      }
      if (proj.git.dirtyCount > 0) {
        gitSec.appendChild(el('div', { className: 'ptmod-sp-float-item' }, `工作区未提交改动: ${proj.git.dirtyCount} 项`));
      }
      frag.appendChild(gitSec);
    }

    if (interactive) {
      const boundPayload = () => ({
        hid,
        expectedWorkspaceKey: proj.workspaceKey,
        mappingRevision: (activeFloatTarget?.kind === 'project' && activeFloatTarget.hid === hid && Number.isInteger(activeFloatTarget.mappingRevision))
          ? activeFloatTarget.mappingRevision
          : (Number.isInteger(mappingRevision) ? mappingRevision : 0)
      });
      const btns = el('div', { className: 'ptmod-sp-btn-row' },
        trustedBtn('✓ 标记完成', () => { sendAction({ type: 'set_project_override', ...boundPayload(), status: 'completed' }); closeFloat(); }),
        trustedBtn('恢复自动', () => { sendAction({ type: 'clear_project_override', ...boundPayload() }); closeFloat(); }),
        trustedBtn('刷新 Git', () => { sendAction({ type: 'refresh_git', ...boundPayload() }); closeFloat(); }),
        trustedBtn('忽略项目', () => { sendAction({ type: 'set_ignored', ...boundPayload(), ignored: true }); closeFloat(); }),
        trustedBtn('关闭', () => closeFloat())
      );
      frag.appendChild(btns);
    }
    return frag;
  }

  function buildTaskFloatContent(task, interactive) {
    const frag = el('div', null,
      el('div', { className: 'ptmod-sp-float-title' }, task.title || task.taskKey),
      el('div', { className: 'ptmod-sp-float-item' },
        `状态：${task.badge?.text || task.effectiveStatus}` +
        (task.totalSteps > 0
          ? `（已完成 ${task.completedSteps} 步，还差 ${task.remainingSteps} 步${task.skippedSteps > 0 ? `，已跳过 ${task.skippedSteps} 步` : ''}）`
          : '')
      )
    );
    if (task.currentStepTitle) frag.appendChild(el('div', { className: 'ptmod-sp-float-item' }, `当前步骤：${task.currentStepTitle}`));
    if (task.conditionNote) frag.appendChild(el('div', { className: 'ptmod-sp-float-item' }, `需满足条件：${task.conditionNote}`));
    if (task.errorDetail) frag.appendChild(el('div', { className: 'ptmod-sp-float-item' }, `异常原因：${task.errorDetail}`));
    if (task.staleSteps) frag.appendChild(el('div', { className: 'ptmod-sp-float-sub' }, '日志较长，正在后台补扫最新步骤（当前展示最近缓存步数）'));
    if (interactive) {
      const cid = task.conversationId || task.taskKey;
      const bound = {
        conversationId: cid,
        expectedWorkspaceKey: task.workspaceKey || ''
      };
      frag.appendChild(el('div', { className: 'ptmod-sp-btn-row' },
        trustedBtn('✓ 完成', () => { sendAction({ type: 'set_task_override', ...bound, status: 'completed', currentTotalSteps: task.totalSteps || 0 }); closeFloat(); }),
        trustedBtn('⏳ 待条件', () => { sendAction({ type: 'set_task_override', ...bound, status: 'needs_condition', currentCompletedSteps: task.completedSteps || 0, currentTotalSteps: task.totalSteps || 0, conditionNote: '等待前置条件满足' }); closeFloat(); }),
        trustedBtn('✕ 异常', () => { sendAction({ type: 'set_task_override', ...bound, status: 'crashed', currentCompletedSteps: task.completedSteps || 0, currentTotalSteps: task.totalSteps || 0 }); closeFloat(); }),
        trustedBtn('恢复自动', () => { sendAction({ type: 'clear_task_override', ...bound }); closeFloat(); }),
        trustedBtn('归档', () => { sendAction({ type: 'set_task_archived', ...bound, archived: true }); closeFloat(); }),
        trustedBtn('关闭', () => closeFloat())
      ));
    }
    return frag;
  }

  function makePill(text, tone, isLive, onEnter, onLeave, onClick) {
    const pill = el('span', {
      className: `ptmod-sp-pill ptmod-sp-tone-${tone || 'muted'}${isLive ? ' ptmod-sp-live' : ''}`
    });
    pill.textContent = String(text || '');
    if (onEnter) pill.addEventListener('mouseenter', onEnter);
    if (onLeave) pill.addEventListener('mouseleave', onLeave);
    if (onClick) {
      pill.addEventListener('click', (ev) => {
        if (!isTrustedUserEvent(ev)) return;
        ev.stopPropagation?.();
        ev.preventDefault?.();
        onClick(ev, pill);
      });
    }
    return pill;
  }

  function clearContainer(hostEl) {
    const existing = hostEl.querySelectorAll(`[data-agy-ext-root="${EXT_ROOT_ID}"]`);
    for (const node of existing) node.remove();
  }

  function renderProjectHeader(headerEl, hid, proj, mappingRevision) {
    clearContainer(headerEl);
    if (!proj || proj.ignored) return;

    const wrap = el('span', {
      className: 'ptmod-sp-wrap',
      'data-agy-ext-root': EXT_ROOT_ID,
      'data-ptmod-sp-role': 'project-badges'
    });

    const onEnter = () => {
      if (activeFloat?.getAttribute('data-ptmod-sp-popover') === 'true') return;
      mountFloat(wrap, buildProjectFloatContent(hid, proj, false, mappingRevision), false);
    };
    const onLeave = () => {
      if (activeFloat?.getAttribute('data-ptmod-sp-popover') === 'true') return;
      hoverTimer = setTimeout(closeFloat, 150);
    };
    const onClick = () => {
      mountFloat(
        wrap,
        buildProjectFloatContent(hid, proj, true, mappingRevision),
        true,
        { kind: 'project', hid, workspaceKey: proj.workspaceKey, mappingRevision: Number.isInteger(mappingRevision) ? mappingRevision : 0 }
      );
    };

    if (proj.progressBadge?.visible) {
      const isLive = proj.headlineStatus === 'running';
      wrap.appendChild(makePill(proj.progressBadge.text, proj.progressBadge.tone, isLive, onEnter, onLeave, onClick));
    }

    if (proj.git?.badgeText) {
      wrap.appendChild(makePill(proj.git.badgeText, proj.git.badgeTone, false, onEnter, onLeave, onClick));
    }

    if (wrap.children.length > 0) {
      headerEl.appendChild(wrap);
    }
  }

  function renderConversationRow(rowEl, task) {
    clearContainer(rowEl);
    if (!task || !task.badge?.visible) return;

    const wrap = el('span', {
      className: 'ptmod-sp-row-wrap',
      'data-agy-ext-root': EXT_ROOT_ID,
      'data-ptmod-sp-role': 'task-badge'
    });
    const isLive = Boolean(task.isLive && task.effectiveStatus === 'running');
    const onEnter = () => {
      if (activeFloat?.getAttribute('data-ptmod-sp-popover') === 'true') return;
      mountFloat(wrap, buildTaskFloatContent(task, false), false);
    };
    const onLeave = () => {
      if (activeFloat?.getAttribute('data-ptmod-sp-popover') === 'true') return;
      hoverTimer = setTimeout(closeFloat, 150);
    };
    const onClick = () => {
      mountFloat(
        wrap,
        buildTaskFloatContent(task, true),
        true,
        { kind: 'task', conversationId: task.conversationId || task.taskKey, workspaceKey: task.workspaceKey || '' }
      );
    };
    wrap.appendChild(makePill(task.badge.text, task.badge.tone, isLive, onEnter, onLeave, onClick));
    rowEl.appendChild(wrap);
  }

  function renderDOM() {
    if (disposed || !lastSnapshot) return;
    isRendering = true;
    try {
      const snapshot = lastSnapshot;
      const mappingRevision = Number.isInteger(snapshot.mappingRevision) ? snapshot.mappingRevision : 0;
      ensureStyle();

      const headersByHid = snapshot.headersByHid || {};
      const headers = doc.querySelectorAll('[data-testid="project-header"]');
      for (const hEl of headers) {
        const hid = hEl.getAttribute('data-ptmod-sp-hid') || '';
        if (hid && headersByHid[hid]) {
          renderProjectHeader(hEl, hid, headersByHid[hid], mappingRevision);
        } else {
          clearContainer(hEl);
        }
      }

      const showConv = snapshot.settings?.showConversationBadges !== false;
      const tasksByCid = snapshot.tasksByConversationId || {};
      const rows = doc.querySelectorAll('.agy-sidebar-row');
      for (const row of rows) {
        if (!showConv) {
          clearContainer(row);
          continue;
        }
        const cid = extractConvIdFromRow(row);
        if (cid && tasksByCid[cid]) {
          renderConversationRow(row, tasksByCid[cid]);
        } else {
          clearContainer(row);
        }
      }
    } finally {
      isRendering = false;
    }
  }

  function applySnapshot(snapshot) {
    if (disposed || !snapshot) return;
    // Renew watchdog strictly on Sidecar snapshot receipt (never on DOM repaints)
    heartbeat();
    lastSnapshot = snapshot;

    // Close open popover immediately if its bound target changed or disappeared
    if (activeFloat && activeFloatTarget) {
      if (activeFloatTarget.kind === 'project') {
        const current = snapshot.headersByHid?.[activeFloatTarget.hid];
        if (!current || current.workspaceKey !== activeFloatTarget.workspaceKey) {
          closeFloat();
        } else if (Number.isInteger(snapshot.mappingRevision)) {
          activeFloatTarget.mappingRevision = snapshot.mappingRevision;
        }
      } else if (activeFloatTarget.kind === 'task') {
        const current = snapshot.tasksByConversationId?.[activeFloatTarget.conversationId];
        if (!current || current.workspaceKey !== activeFloatTarget.workspaceKey) {
          closeFloat();
        }
      }
    }

    renderDOM();
  }

  function isOwnedNode(node) {
    if (!node || typeof node !== 'object') return false;
    if (node.getAttribute?.('data-agy-ext-root') === EXT_ROOT_ID) return true;
    if (node.getAttribute?.('id') === STYLE_ID) return true;
    if (node.closest?.(`[data-agy-ext-root="${EXT_ROOT_ID}"]`)) return true;
    return false;
  }

  function isRelevantMutationRecord(r) {
    if (!r) return false;
    if (isOwnedNode(r.target)) return false;
    const added = Array.from(r.addedNodes || []);
    const removed = Array.from(r.removedNodes || []);
    if (added.length > 0 || removed.length > 0) {
      return [...added, ...removed].some((n) => !isOwnedNode(n));
    }
    return true;
  }

  function onDocClick(ev) {
    if (!activeFloat) return;
    let cur = ev?.target || null;
    while (cur) {
      if (cur === activeFloat || cur.getAttribute?.('data-agy-ext-root') === EXT_ROOT_ID) return;
      cur = cur.parentNode;
    }
    closeFloat();
  }

  doc.addEventListener('click', onDocClick);

  if (typeof globalObj.MutationObserver === 'function' && doc.body) {
    let scheduled = false;
    observer = new globalObj.MutationObserver((records) => {
      if (disposed || isRendering || !lastSnapshot || scheduled) return;
      const relevant = Array.from(records || []).some(isRelevantMutationRecord);
      if (!relevant) return;
      scheduled = true;
      setTimeout(() => {
        scheduled = false;
        if (!disposed && lastSnapshot) renderDOM();
      }, 80);
    });
    try {
      observer.observe(doc.body, { childList: true, subtree: true });
    } catch {}
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    closeFloat();
    if (watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
    if (observer) {
      try { observer.disconnect(); } catch {}
      observer = null;
    }
    doc.removeEventListener('click', onDocClick);
    for (const n of doc.querySelectorAll(`[data-agy-ext-root="${EXT_ROOT_ID}"]`)) n.remove();
    for (const h of doc.querySelectorAll('[data-ptmod-sp-hid]')) h.removeAttribute('data-ptmod-sp-hid');
    const style = doc.getElementById(STYLE_ID);
    if (style) style.remove();
    if (globalObj.__ptmodSidebarProgressDispose === dispose) {
      delete globalObj.__ptmodSidebarProgressDispose;
    }
  }

  globalObj.__ptmodSidebarProgressDispose = dispose;
  return { applySnapshot, heartbeat, dispose, getState: () => ({ disposed, lastHeartbeatMs }) };
}
