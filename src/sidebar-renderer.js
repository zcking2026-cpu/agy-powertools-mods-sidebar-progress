const EXT_ROOT_ID = 'agy-powertools-mods-sidebar-progress';
const STYLE_ID = 'ptmod-sp-style';
const SVG_NS = 'http://www.w3.org/2000/svg';
const PROTECTED_SELECTOR = '[data-agy-ext-root],[data-agy-powertools-root],[data-agy-management-page]';

const TONE_COLOR = Object.freeze({
  success: 'var(--success,#22c55e)',
  error: 'var(--error,#ef4444)',
  warning: 'var(--warning,#f59e0b)',
  condition: '#a855f7',
  primary: 'var(--primary,#3b82f6)',
  muted: 'var(--muted-foreground,#94a3b8)'
});

const STATUS_TONE = Object.freeze({
  crashed: 'error',
  needs_condition: 'condition',
  interrupted: 'warning',
  running: 'primary',
  in_progress: 'primary',
  paused: 'muted',
  unknown: 'muted',
  completed: 'success',
  idle: 'muted'
});

const STYLESHEET = `
[data-ptmod-sp-native-icon="hidden"]{display:none!important}
[data-ptmod-sp-project-row="true"]{background:color-mix(in srgb,var(--primary,#3b82f6) 9%,transparent);border-radius:7px;box-shadow:inset 0 -1px 0 color-mix(in srgb,var(--border,#2f3542) 45%,transparent);transition:background .15s ease}
[data-ptmod-sp-project-row="true"]:hover{background:color-mix(in srgb,var(--primary,#3b82f6) 14%,transparent)}
.agy-sidebar-row[data-ptmod-sp-task-status]{position:relative;border-radius:6px;transition:background .15s ease}
.agy-sidebar-row[data-ptmod-sp-task-status]::before{content:"";position:absolute;left:2px;top:5px;bottom:5px;width:2.5px;border-radius:999px;pointer-events:none;background:var(--ptmod-sp-accent,transparent)}
.agy-sidebar-row[data-ptmod-sp-task-status="completed"]{--ptmod-sp-accent:var(--success,#22c55e);background:color-mix(in srgb,var(--success,#22c55e) 7%,transparent)}
.agy-sidebar-row[data-ptmod-sp-task-status="completed"]:hover{background:color-mix(in srgb,var(--success,#22c55e) 11%,transparent)}
.agy-sidebar-row[data-ptmod-sp-task-status="running"]{--ptmod-sp-accent:var(--primary,#3b82f6);background:color-mix(in srgb,var(--primary,#3b82f6) 11%,transparent)}
.agy-sidebar-row[data-ptmod-sp-task-status="running"]:hover{background:color-mix(in srgb,var(--primary,#3b82f6) 15%,transparent)}
.agy-sidebar-row[data-ptmod-sp-task-status="running"]::before{animation:ptmod-sp-pulse 1.5s ease-in-out infinite}
.agy-sidebar-row[data-ptmod-sp-task-status="needs_condition"]{--ptmod-sp-accent:#a855f7;background:color-mix(in srgb,#a855f7 12%,transparent)}
.agy-sidebar-row[data-ptmod-sp-task-status="needs_condition"]:hover{background:color-mix(in srgb,#a855f7 16%,transparent)}
.agy-sidebar-row[data-ptmod-sp-task-status="interrupted"]{--ptmod-sp-accent:var(--warning,#f59e0b);background:color-mix(in srgb,var(--warning,#f59e0b) 11%,transparent)}
.agy-sidebar-row[data-ptmod-sp-task-status="interrupted"]:hover{background:color-mix(in srgb,var(--warning,#f59e0b) 15%,transparent)}
.agy-sidebar-row[data-ptmod-sp-task-status="crashed"]{--ptmod-sp-accent:var(--error,#ef4444);background:color-mix(in srgb,var(--error,#ef4444) 13%,transparent)}
.agy-sidebar-row[data-ptmod-sp-task-status="crashed"]:hover{background:color-mix(in srgb,var(--error,#ef4444) 17%,transparent)}
.agy-sidebar-row[data-ptmod-sp-task-status="in_progress"]{--ptmod-sp-accent:var(--primary,#3b82f6);background:color-mix(in srgb,var(--primary,#3b82f6) 8%,transparent)}
.agy-sidebar-row[data-ptmod-sp-task-status="in_progress"]:hover{background:color-mix(in srgb,var(--primary,#3b82f6) 12%,transparent)}
.agy-sidebar-row[data-ptmod-sp-task-status="paused"]{--ptmod-sp-accent:var(--muted-foreground,#94a3b8);background:color-mix(in srgb,var(--muted-foreground,#94a3b8) 7%,transparent)}
.agy-sidebar-row[data-ptmod-sp-task-status="paused"]:hover{background:color-mix(in srgb,var(--muted-foreground,#94a3b8) 11%,transparent)}
.agy-sidebar-row[data-ptmod-sp-task-status="unknown"]{--ptmod-sp-accent:color-mix(in srgb,var(--muted-foreground,#94a3b8) 65%,transparent);background:color-mix(in srgb,var(--muted-foreground,#94a3b8) 5%,transparent)}
.agy-sidebar-row[data-ptmod-sp-task-status="unknown"]:hover{background:color-mix(in srgb,var(--muted-foreground,#94a3b8) 9%,transparent)}
.ptmod-sp-icon-slot{display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;vertical-align:middle}
.ptmod-sp-folder-slot{width:15px;height:15px;color:var(--primary,#60a5fa)}
.ptmod-sp-task-icon{width:14px;height:14px;pointer-events:auto}
.ptmod-sp-icon-prepended{margin-right:5px}
.ptmod-sp-svg{display:block;flex-shrink:0}
.ptmod-sp-wrap{display:inline-flex;align-items:center;gap:5px;margin-left:auto;padding-left:6px;flex-shrink:0;max-width:48%;pointer-events:auto}
.ptmod-sp-row-wrap{display:inline-flex;align-items:center;gap:4px;margin-left:auto;padding-left:6px;flex-shrink:0;pointer-events:auto}
.ptmod-sp-trigger{display:inline-flex;align-items:center;gap:2.5px;font-size:11px;line-height:1.2;font-weight:var(--agy-fw-medium,500);font-variant-numeric:tabular-nums;padding:1px 3px;border-radius:4px;white-space:nowrap;border:none;background:transparent;cursor:pointer;user-select:none;transition:background .15s ease,opacity .15s ease}
.ptmod-sp-trigger:hover{background:color-mix(in srgb,var(--foreground,#e6e8ee) 10%,transparent)}
.ptmod-sp-row-action-dot{opacity:0;padding:1px 2px}
.agy-sidebar-row:hover .ptmod-sp-row-action-dot,.ptmod-sp-row-action-dot:focus-visible{opacity:.78}
.ptmod-sp-tone-success{color:var(--success,#4ade80)}
.ptmod-sp-tone-error{color:var(--error,#f87171)}
.ptmod-sp-tone-warning{color:var(--warning,#fbbf24)}
.ptmod-sp-tone-condition{color:#c084fc}
.ptmod-sp-tone-primary{color:var(--primary,#60a5fa)}
.ptmod-sp-tone-muted{color:var(--muted-foreground,#94a3b8)}
@keyframes ptmod-sp-pulse{0%,100%{opacity:1}50%{opacity:.45}}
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

function getToneForStatus(status) {
  return STATUS_TONE[status] || 'muted';
}

function readElClassString(el) {
  if (!el) return '';
  if (typeof el.className === 'string') return el.className;
  return String(el.className?.baseVal || el.getAttribute?.('class') || '');
}

function hasAttr(el, name) {
  if (!el) return false;
  if (typeof el.hasAttribute === 'function') return el.hasAttribute(name);
  const val = el.getAttribute?.(name);
  return val !== null && val !== undefined;
}

function isProtectedElement(el) {
  return Boolean(
    hasAttr(el, 'data-agy-ext-root')
    || hasAttr(el, 'data-agy-powertools-root')
    || hasAttr(el, 'data-agy-management-page')
  );
}

function isInsideProtectedSubtree(el) {
  if (!el) return false;
  if (isProtectedElement(el)) return true;
  return Boolean(el.closest?.(PROTECTED_SELECTOR));
}

function containsProtectedElement(el) {
  if (!el) return false;
  if (isProtectedElement(el)) return true;
  return Boolean(el.querySelector?.(PROTECTED_SELECTOR));
}

function isOwnInteractiveControl(el) {
  if (!el) return false;
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return true;
  return el.getAttribute?.('role') === 'button';
}

function isInsideExcludedSubtree(el, boundaryEl, { skipButtons = true, skipLinks = false } = {}) {
  if (!el) return true;
  if (isInsideProtectedSubtree(el)) return true;
  if (skipButtons && isOwnInteractiveControl(el)) return true;
  let cur = el.parentNode;
  while (cur && cur !== boundaryEl) {
    if (isProtectedElement(cur)) return true;
    const tag = String(cur.tagName || '').toUpperCase();
    if (skipButtons && isOwnInteractiveControl(cur)) return true;
    if (skipLinks && tag === 'A') return true;
    cur = cur.parentNode;
  }
  return false;
}

function isSmallFootprint(el) {
  const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
  if (!rect) return true;
  const wOk = !Number.isFinite(rect.width) || rect.width <= 32;
  const hOk = !Number.isFinite(rect.height) || rect.height <= 32;
  return wOk && hOk;
}

function hasDirectNonWhitespaceText(node) {
  if (!node) return false;
  if (node.nodeType === 3 || node.tagName === '#TEXT') {
    return String(node.nodeValue ?? node.textContent ?? '').trim().length > 0;
  }
  const kids = node.childNodes ? node.childNodes : node.children;
  if ((!kids || kids.length === 0) && typeof node.textContent === 'string' && node.textContent.trim().length > 0) {
    return true;
  }
  return false;
}

function collectLeadingNativeSvgs(rootEl, rowEl, { skipButtons = true, skipLinks = false } = {}) {
  if (!rootEl) return [];
  const leading = [];
  let hitTitleText = false;

  function walk(parent) {
    const kids = parent.childNodes ? [...parent.childNodes] : (parent.children ? [...parent.children] : []);
    for (const child of kids) {
      if (hitTitleText) return;
      if (!child) continue;
      if (child.nodeType === 3 || child.tagName === '#TEXT') {
        if (String(child.nodeValue ?? child.textContent ?? '').trim()) {
          hitTitleText = true;
          return;
        }
        continue;
      }
      if (typeof child.nodeType === 'number' && child.nodeType !== 1) continue;
      if (isProtectedElement(child)) continue;
      if (skipButtons && isOwnInteractiveControl(child)) continue;
      const tag = String(child.tagName || '').toUpperCase();
      if (skipLinks && tag === 'A') continue;
      if (rowEl) {
        const nearestRow = child.closest?.('.agy-sidebar-row,[data-testid="subagent-node"]');
        if (nearestRow && nearestRow !== rowEl) continue;
      }
      if (tag === 'SVG') {
        if (!isInsideProtectedSubtree(child) && !containsProtectedElement(child)) {
          leading.push(child);
        }
        continue;
      }
      if (hasDirectNonWhitespaceText(child)) {
        hitTitleText = true;
        return;
      }
      walk(child);
    }
  }

  walk(rootEl);
  return leading;
}

function findProjectFolderIcon(headerEl) {
  const candidates = collectLeadingNativeSvgs(headerEl, null, { skipButtons: true, skipLinks: true });
  if (candidates.length >= 2) return candidates[1];
  if (candidates.length === 1) return candidates[0];
  return null;
}

function findLinkLeadingNativeIcon(linkEl, rowEl) {
  const candidates = collectLeadingNativeSvgs(linkEl, rowEl, { skipButtons: true, skipLinks: false });
  return candidates[0] || null;
}

function resolveVisibleInsertionPoint(containerEl, candidateRef) {
  if (!candidateRef || !candidateRef.parentNode || !containerEl.contains?.(candidateRef)) {
    return { parent: containerEl, before: containerEl.firstChild, replacedInPlace: false };
  }
  let target = candidateRef;
  let cur = candidateRef.parentNode;
  while (cur && cur !== containerEl) {
    if (cur.getAttribute?.('data-ptmod-sp-native-icon') === 'hidden') {
      target = cur;
    }
    cur = cur.parentNode;
  }
  if (target.parentNode && target.parentNode.getAttribute?.('data-ptmod-sp-native-icon') !== 'hidden') {
    return { parent: target.parentNode, before: target, replacedInPlace: true };
  }
  return { parent: containerEl, before: containerEl.firstChild, replacedInPlace: false };
}

function findNativeSpinners(rowEl) {
  if (!rowEl || typeof rowEl.querySelectorAll !== 'function') return [];
  const candidates = [...rowEl.querySelectorAll('*')];
  const matches = [];
  const hasRelatedMatch = (el) => matches.some((m) => m === el || m.contains?.(el) || el.contains?.(m));
  const skipTags = new Set(['A', 'PATH', 'CIRCLE', 'RECT', 'G', 'DEFS', 'LINE', 'POLYLINE', 'POLYGON', 'ELLIPSE']);

  for (let i = 0; i < candidates.length; i++) {
    const el = candidates[i];
    if (!el || el === rowEl) continue;
    if (isInsideProtectedSubtree(el) || containsProtectedElement(el)) continue;
    const nearestRow = el.closest?.('.agy-sidebar-row,[data-testid="subagent-node"]');
    if (nearestRow && nearestRow !== rowEl) continue;
    if (isInsideExcludedSubtree(el, rowEl, { skipButtons: true, skipLinks: false })) continue;
    if (hasRelatedMatch(el)) continue;

    const tag = String(el.tagName || '').toUpperCase();
    if (skipTags.has(tag)) continue;
    if (el.querySelector?.('button,[role="button"],a[href]')) continue;
    if (String(el.textContent || '').trim()) continue;

    // 1. SVG with 4+ geometric dot primitives (Antigravity 2x2 dot spinner)
    if (tag === 'SVG') {
      const dots = el.querySelectorAll?.('circle,rect,ellipse') || [];
      if (dots.length >= 4 && isSmallFootprint(el)) {
        matches.push(el);
        continue;
      }
    } else {
      // 2. HTML 2x2 dot grid container (4 empty non-interactive children)
      const kids = el.children ? [...el.children] : [];
      if (
        kids.length === 4
        && kids.every((k) => !String(k.textContent || '').trim() && !isInsideExcludedSubtree(k, rowEl, { skipButtons: true, skipLinks: true }) && !containsProtectedElement(k))
        && isSmallFootprint(el)
      ) {
        matches.push(el);
        continue;
      }
    }

    // 3. Explicit spinner/loading testid, aria-label, or class with empty text
    const marker = `${el.getAttribute?.('data-testid') || ''} ${el.getAttribute?.('aria-label') || ''} ${readElClassString(el)}`;
    if (/(?:dot[-_ ]?spinner|loading[-_ ]?dots|running[-_ ]?indicator|status[-_ ]?spinner|four[-_ ]?dots|animate-spin)/i.test(marker)) {
      matches.push(el);
    }
  }
  return matches;
}

function deriveFallbackCompactProgress(proj) {
  if (!proj) return { visible: false, tone: 'muted', text: '', dotTone: 'muted' };
  const total = Number.isInteger(proj.totalVisibleTasks)
    ? proj.totalVisibleTasks
    : ((proj.completedTaskCount || 0) + (proj.remainingTaskCount || 0) + (proj.unknownTaskCount || 0));
  const completed = proj.completedTaskCount || 0;
  const remaining = proj.remainingTaskCount || 0;
  const unknown = proj.unknownTaskCount || 0;
  const tone = proj.progressBadge?.tone || getToneForStatus(proj.headlineStatus);
  if (!proj.progressBadge?.visible && total === 0) {
    return { visible: false, tone: 'muted', text: '', dotTone: 'muted' };
  }
  if (proj.headlineStatus === 'completed' || (remaining === 0 && unknown === 0 && completed > 0)) {
    return { visible: true, tone: 'success', text: '✓', dotTone: 'success' };
  }
  if (total > 0) {
    return { visible: true, tone, text: `${completed}/${total}`, dotTone: tone };
  }
  return {
    visible: Boolean(proj.progressBadge?.visible),
    tone,
    text: proj.progressBadge?.icon || '',
    dotTone: tone
  };
}

function deriveFallbackCompactGit(git) {
  if (!git || typeof git !== 'object') {
    return { visible: false, tone: 'muted', iconKind: 'muted', text: '' };
  }
  const state = git.state || '';
  const tone = git.badgeTone || 'muted';
  if (state === 'synced') return { visible: true, tone: 'success', iconKind: 'check', text: '' };
  if (state === 'ahead') return { visible: true, tone: tone || 'primary', iconKind: 'branch', text: `↑${git.ahead || 0}` };
  if (state === 'behind') return { visible: true, tone: tone || 'condition', iconKind: 'branch', text: `↓${git.behind || 0}` };
  if (state === 'diverged') return { visible: true, tone: tone || 'condition', iconKind: 'branch', text: `↑${git.ahead || 0}↓${git.behind || 0}` };
  if (state === 'dirty') {
    const parts = [`✎${git.dirtyCount || 0}`];
    if (git.ahead > 0) parts.push(`↑${git.ahead}`);
    if (git.behind > 0) parts.push(`↓${git.behind}`);
    return { visible: true, tone: tone || 'warning', iconKind: 'dirty', text: parts.join('') };
  }
  if (state === 'detached_head' || state === 'no_upstream' || state === 'non_github_upstream') {
    return { visible: true, tone: tone || 'warning', iconKind: 'alert', text: '!' };
  }
  if (state === 'no_github_remote' || state === 'loading' || state === 'unavailable') {
    return { visible: true, tone: 'muted', iconKind: 'muted', text: '' };
  }
  if (git.badgeText) {
    const cleaned = String(git.badgeText).replace(/^GH\s*/, '').trim();
    if (cleaned === '✓') return { visible: true, tone: 'success', iconKind: 'check', text: '' };
    return { visible: true, tone, iconKind: 'branch', text: cleaned };
  }
  return { visible: false, tone: 'muted', iconKind: 'muted', text: '' };
}

function deriveFallbackCompactStep(task) {
  if (!task || task.effectiveStatus === 'idle' || task.effectiveStatus === 'completed' || !(task.totalSteps > 0)) {
    return { visible: false, tone: 'muted', text: '' };
  }
  return {
    visible: true,
    tone: task.badge?.tone || getToneForStatus(task.effectiveStatus),
    text: `${task.completedSteps || 0}/${task.totalSteps}`
  };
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
  const decoratedHeaders = new Set();
  const decoratedSurfaces = new Set();
  const decoratedRows = new Set();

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

  function svgEl(tag, attrs, ...children) {
    const node = typeof doc.createElementNS === 'function'
      ? doc.createElementNS(SVG_NS, tag)
      : doc.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'className') node.setAttribute('class', String(v));
        else node.setAttribute(k, String(v));
      }
    }
    for (const ch of children.flat()) {
      if (ch) node.appendChild(ch);
    }
    return node;
  }

  function buildFolderIconSvg(dotTone, showDot) {
    const kids = [
      svgEl('path', {
        d: 'M2 4.25A1.25 1.25 0 0 1 3.25 3h2.9c.36 0 .7.16.93.44l.66.78c.19.22.46.35.76.35h4.25A1.25 1.25 0 0 1 14 5.82v5.93A1.25 1.25 0 0 1 12.75 13H3.25A1.25 1.25 0 0 1 2 11.75Z',
        fill: 'currentColor',
        'fill-opacity': '0.14',
        stroke: 'currentColor',
        'stroke-width': '1.35',
        'stroke-linejoin': 'round'
      })
    ];
    if (showDot) {
      kids.push(svgEl('circle', {
        cx: '12.6',
        cy: '12.1',
        r: '2.65',
        fill: TONE_COLOR[dotTone] || TONE_COLOR.muted,
        stroke: 'var(--sidebar,#14171f)',
        'stroke-width': '1.2'
      }));
    }
    return svgEl('svg', {
      className: 'ptmod-sp-svg',
      width: '15',
      height: '15',
      viewBox: '0 0 16 16',
      fill: 'none',
      'aria-hidden': 'true'
    }, ...kids);
  }

  function buildTaskStatusSvg(status, size = 14) {
    const isLive = status === 'running';
    const baseCircle = svgEl('circle', {
      cx: '8',
      cy: '8',
      r: '6',
      fill: 'currentColor',
      'fill-opacity': '0.15',
      stroke: 'currentColor',
      'stroke-width': '1.35'
    });
    const shapes = [];
    if (status === 'completed') {
      shapes.push(
        baseCircle,
        svgEl('path', {
          d: 'M5.2 8.2L7.1 10.1L11 6.1',
          stroke: 'currentColor',
          'stroke-width': '1.6',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round'
        })
      );
    } else if (status === 'crashed') {
      shapes.push(
        baseCircle,
        svgEl('path', {
          d: 'M5.7 5.7L10.3 10.3M10.3 5.7L5.7 10.3',
          stroke: 'currentColor',
          'stroke-width': '1.6',
          'stroke-linecap': 'round'
        })
      );
    } else if (status === 'needs_condition') {
      shapes.push(
        baseCircle,
        svgEl('path', {
          d: 'M8 4.8V8.1L10.3 9.5',
          stroke: 'currentColor',
          'stroke-width': '1.55',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round'
        })
      );
    } else if (status === 'interrupted') {
      shapes.push(
        baseCircle,
        svgEl('path', {
          d: 'M6.3 5.4V10.6M9.7 5.4V10.6',
          stroke: 'currentColor',
          'stroke-width': '1.6',
          'stroke-linecap': 'round'
        })
      );
    } else if (status === 'running') {
      shapes.push(
        svgEl('circle', {
          cx: '8',
          cy: '8',
          r: '5.7',
          fill: 'currentColor',
          'fill-opacity': '0.16',
          stroke: 'currentColor',
          'stroke-width': '1.35',
          'stroke-opacity': '0.6'
        }),
        svgEl('circle', {
          cx: '8',
          cy: '8',
          r: '2.7',
          fill: 'currentColor'
        })
      );
    } else if (status === 'in_progress') {
      shapes.push(
        baseCircle,
        svgEl('path', {
          d: 'M8 2.6A5.4 5.4 0 0 1 8 13.4Z',
          fill: 'currentColor',
          'fill-opacity': '0.55'
        })
      );
    } else if (status === 'paused') {
      shapes.push(
        baseCircle,
        svgEl('path', {
          d: 'M5.4 8H10.6',
          stroke: 'currentColor',
          'stroke-width': '1.6',
          'stroke-linecap': 'round'
        })
      );
    } else {
      shapes.push(
        baseCircle,
        svgEl('path', {
          d: 'M6.5 6.4a1.65 1.65 0 1 1 2.35 1.48c-.55.28-.85.6-.85 1.12',
          stroke: 'currentColor',
          'stroke-width': '1.45',
          'stroke-linecap': 'round'
        }),
        svgEl('circle', { cx: '8', cy: '11.2', r: '0.85', fill: 'currentColor' })
      );
    }
    return svgEl('svg', {
      className: `ptmod-sp-svg${isLive ? ' ptmod-sp-live' : ''}`,
      width: String(size),
      height: String(size),
      viewBox: '0 0 16 16',
      fill: 'none',
      'aria-hidden': 'true'
    }, ...shapes);
  }

  function buildGitIconSvg(iconKind) {
    if (iconKind === 'muted') {
      return svgEl('svg', {
        className: 'ptmod-sp-svg',
        width: '12',
        height: '12',
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true'
      }, svgEl('circle', {
        cx: '8',
        cy: '8',
        r: '2.5',
        fill: 'currentColor',
        'fill-opacity': '0.55'
      }));
    }
    const shapes = [
      svgEl('circle', { cx: '4.4', cy: '3.6', r: '1.5', stroke: 'currentColor', 'stroke-width': '1.35' }),
      svgEl('circle', { cx: '4.4', cy: '12.4', r: '1.5', stroke: 'currentColor', 'stroke-width': '1.35' }),
      svgEl('path', { d: 'M4.4 5.1V10.9', stroke: 'currentColor', 'stroke-width': '1.35', 'stroke-linecap': 'round' })
    ];
    if (iconKind === 'check') {
      shapes.push(svgEl('path', {
        d: 'M8.2 8.4L10 10.2L13.5 6.4',
        stroke: 'currentColor',
        'stroke-width': '1.6',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round'
      }));
    } else if (iconKind === 'dirty') {
      shapes.push(
        svgEl('circle', { cx: '11.6', cy: '5.5', r: '2.1', fill: 'currentColor' }),
        svgEl('path', { d: 'M11.6 7.6C11.6 9.8 9.7 10.6 4.4 10.6', stroke: 'currentColor', 'stroke-width': '1.35', 'stroke-linecap': 'round' })
      );
    } else if (iconKind === 'alert') {
      shapes.push(
        svgEl('path', { d: 'M11.6 4V8.5', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round' }),
        svgEl('circle', { cx: '11.6', cy: '11.4', r: '0.95', fill: 'currentColor' })
      );
    } else {
      shapes.push(
        svgEl('circle', { cx: '11.6', cy: '5.5', r: '1.5', stroke: 'currentColor', 'stroke-width': '1.35' }),
        svgEl('path', { d: 'M11.6 7C11.6 9.6 9.7 10.6 4.4 10.6', stroke: 'currentColor', 'stroke-width': '1.35', 'stroke-linecap': 'round' })
      );
    }
    return svgEl('svg', {
      className: 'ptmod-sp-svg',
      width: '12',
      height: '12',
      viewBox: '0 0 16 16',
      fill: 'none',
      'aria-hidden': 'true'
    }, ...shapes);
  }

  function buildMoreDotsSvg() {
    return svgEl('svg', {
      className: 'ptmod-sp-svg',
      width: '12',
      height: '12',
      viewBox: '0 0 16 16',
      fill: 'currentColor',
      'aria-hidden': 'true'
    },
    svgEl('circle', { cx: '3.5', cy: '8', r: '1.25' }),
    svgEl('circle', { cx: '8', cy: '8', r: '1.25' }),
    svgEl('circle', { cx: '12.5', cy: '8', r: '1.25' }));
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
      const viewportH = Number.isFinite(globalObj.innerHeight) && globalObj.innerHeight > 120 ? globalObj.innerHeight : 900;
      const topPx = Math.min(Math.max(8, Math.round(rect.top || 20)), Math.max(8, viewportH - 220));
      box.style.left = `${Math.max(8, Math.round((rect.right || 240) + 8))}px`;
      box.style.top = `${topPx}px`;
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

  function makeTrigger({ className = '', tone = 'muted', isLive = false, onEnter, onLeave, onClick }, ...children) {
    const cls = [
      'ptmod-sp-trigger',
      className,
      `ptmod-sp-tone-${tone || 'muted'}`,
      isLive ? 'ptmod-sp-live' : ''
    ].filter(Boolean).join(' ');
    const node = el('span', { className: cls }, ...children);
    if (onEnter) node.addEventListener('mouseenter', onEnter);
    if (onLeave) node.addEventListener('mouseleave', onLeave);
    if (onClick) {
      node.addEventListener('click', (ev) => {
        if (!isTrustedUserEvent(ev)) return;
        ev.stopPropagation?.();
        ev.preventDefault?.();
        onClick(ev, node);
      });
    }
    return node;
  }

  function clearContainer(hostEl) {
    const existing = hostEl.querySelectorAll(`[data-agy-ext-root="${EXT_ROOT_ID}"]`);
    for (const node of existing) node.remove();
  }

  function restoreNativeIcons(hostEl) {
    const hidden = hostEl.querySelectorAll('[data-ptmod-sp-native-icon]');
    for (const node of hidden) node.removeAttribute('data-ptmod-sp-native-icon');
  }

  function getProjectSurfaceEl(headerEl) {
    return headerEl.closest?.('[data-testid="project-header-container"]') || headerEl;
  }

  function restoreProjectHeader(headerEl) {
    if (!headerEl) return;
    clearContainer(headerEl);
    restoreNativeIcons(headerEl);
    const surfaceEl = getProjectSurfaceEl(headerEl);
    surfaceEl.removeAttribute('data-ptmod-sp-project-row');
    surfaceEl.removeAttribute('data-ptmod-sp-project-tone');
    headerEl.removeAttribute('data-ptmod-sp-project-row');
    headerEl.removeAttribute('data-ptmod-sp-project-tone');
    decoratedHeaders.delete(headerEl);
    decoratedSurfaces.delete(surfaceEl);
    decoratedSurfaces.delete(headerEl);
  }

  function restoreConversationRow(rowEl) {
    if (!rowEl) return;
    clearContainer(rowEl);
    restoreNativeIcons(rowEl);
    rowEl.removeAttribute('data-ptmod-sp-task-status');
    decoratedRows.delete(rowEl);
  }

  function restoreSubtree(rootNode) {
    if (!rootNode || typeof rootNode !== 'object') return;
    if (isOwnedNode(rootNode)) return;
    const prevRendering = isRendering;
    isRendering = true;
    try {
      if (rootNode.matches?.('[data-testid="project-header"]')) {
        restoreProjectHeader(rootNode);
      }
      if (rootNode.matches?.('.agy-sidebar-row')) {
        restoreConversationRow(rootNode);
      }
      if (rootNode.getAttribute?.('data-ptmod-sp-project-row') !== null) {
        rootNode.removeAttribute?.('data-ptmod-sp-project-row');
        rootNode.removeAttribute?.('data-ptmod-sp-project-tone');
        decoratedSurfaces.delete(rootNode);
      }
      if (typeof rootNode.querySelectorAll === 'function') {
        for (const h of rootNode.querySelectorAll('[data-testid="project-header"]')) restoreProjectHeader(h);
        for (const r of rootNode.querySelectorAll('.agy-sidebar-row')) restoreConversationRow(r);
        for (const s of rootNode.querySelectorAll('[data-ptmod-sp-project-row]')) {
          s.removeAttribute('data-ptmod-sp-project-row');
          s.removeAttribute('data-ptmod-sp-project-tone');
          decoratedSurfaces.delete(s);
        }
        clearContainer(rootNode);
        restoreNativeIcons(rootNode);
      }
    } finally {
      isRendering = prevRendering;
    }
  }

  function renderProjectHeader(headerEl, hid, proj, mappingRevision, { tintSidebarRows, replaceNativeIcons }) {
    restoreProjectHeader(headerEl);
    if (!proj || proj.ignored) return;

    const compactProgress = proj.compactProgress || deriveFallbackCompactProgress(proj);
    const compactGit = proj.compactGit || deriveFallbackCompactGit(proj.git);
    const dotTone = compactProgress.dotTone || getToneForStatus(proj.headlineStatus);
    const showDot = Boolean(compactProgress.visible || (proj.headlineStatus && proj.headlineStatus !== 'idle'));

    const surfaceEl = getProjectSurfaceEl(headerEl);
    decoratedHeaders.add(headerEl);
    if (tintSidebarRows) {
      surfaceEl.setAttribute('data-ptmod-sp-project-row', 'true');
      surfaceEl.setAttribute('data-ptmod-sp-project-tone', dotTone);
      decoratedSurfaces.add(surfaceEl);
    }

    if (replaceNativeIcons) {
      const folderSvg = findProjectFolderIcon(headerEl);
      if (folderSvg) {
        folderSvg.setAttribute('data-ptmod-sp-native-icon', 'hidden');
      }
      const mount = resolveVisibleInsertionPoint(headerEl, folderSvg);
      const slot = el('span', {
        className: `ptmod-sp-icon-slot ptmod-sp-folder-slot${mount.replacedInPlace ? '' : ' ptmod-sp-icon-prepended'}`,
        'data-agy-ext-root': EXT_ROOT_ID,
        'data-ptmod-sp-role': 'project-icon',
        'aria-hidden': 'true'
      }, buildFolderIconSvg(dotTone, showDot));

      mount.parent.insertBefore(slot, mount.before);
    }

    const wrap = el('span', {
      className: 'ptmod-sp-wrap',
      'data-agy-ext-root': EXT_ROOT_ID,
      'data-ptmod-sp-role': 'project-badges'
    });

    const onEnter = () => {
      if (activeFloat?.getAttribute('data-ptmod-sp-popover') === 'true') return;
      mountFloat(surfaceEl, buildProjectFloatContent(hid, proj, false, mappingRevision), false);
    };
    const onLeave = () => {
      if (activeFloat?.getAttribute('data-ptmod-sp-popover') === 'true') return;
      hoverTimer = setTimeout(closeFloat, 150);
    };
    const onClick = () => {
      mountFloat(
        surfaceEl,
        buildProjectFloatContent(hid, proj, true, mappingRevision),
        true,
        { kind: 'project', hid, workspaceKey: proj.workspaceKey, mappingRevision: Number.isInteger(mappingRevision) ? mappingRevision : 0 }
      );
    };

    if (compactProgress.visible && compactProgress.text) {
      const isLive = proj.headlineStatus === 'running';
      wrap.appendChild(makeTrigger(
        { className: 'ptmod-sp-meta-item', tone: compactProgress.tone, isLive, onEnter, onLeave, onClick },
        compactProgress.text
      ));
    }

    if (compactGit.visible) {
      const gitKids = [buildGitIconSvg(compactGit.iconKind)];
      if (compactGit.text) gitKids.push(el('span', null, compactGit.text));
      wrap.appendChild(makeTrigger(
        { className: 'ptmod-sp-git-item', tone: compactGit.tone, isLive: false, onEnter, onLeave, onClick },
        ...gitKids
      ));
    }

    if (wrap.children.length > 0) {
      headerEl.appendChild(wrap);
    }
  }

  function renderConversationRow(rowEl, task, { tintSidebarRows, replaceNativeIcons }) {
    restoreConversationRow(rowEl);
    if (!task || !task.effectiveStatus || task.effectiveStatus === 'idle') return;

    const status = task.effectiveStatus;
    const tone = task.badge?.tone || getToneForStatus(status);
    const compactStep = task.compactStep || deriveFallbackCompactStep(task);
    const linkEl = rowEl.querySelector('a[href^="/c/"]');

    decoratedRows.add(rowEl);
    if (tintSidebarRows) {
      rowEl.setAttribute('data-ptmod-sp-task-status', status);
    }

    const onEnter = () => {
      if (activeFloat?.getAttribute('data-ptmod-sp-popover') === 'true') return;
      mountFloat(rowEl, buildTaskFloatContent(task, false), false);
    };
    const onLeave = () => {
      if (activeFloat?.getAttribute('data-ptmod-sp-popover') === 'true') return;
      hoverTimer = setTimeout(closeFloat, 150);
    };
    const onClick = () => {
      mountFloat(
        rowEl,
        buildTaskFloatContent(task, true),
        true,
        { kind: 'task', conversationId: task.conversationId || task.taskKey, workspaceKey: task.workspaceKey || '' }
      );
    };

    if (replaceNativeIcons) {
      const leadingLinkSvg = linkEl ? findLinkLeadingNativeIcon(linkEl, rowEl) : null;
      if (leadingLinkSvg) {
        leadingLinkSvg.setAttribute('data-ptmod-sp-native-icon', 'hidden');
      }

      const nativeSpinners = findNativeSpinners(rowEl);
      for (const sp of nativeSpinners) sp.setAttribute('data-ptmod-sp-native-icon', 'hidden');

      const hostTarget = linkEl || rowEl;
      const mount = resolveVisibleInsertionPoint(hostTarget, leadingLinkSvg);
      const iconSlot = el('span', {
        className: `ptmod-sp-icon-slot ptmod-sp-task-icon ptmod-sp-tone-${tone}${mount.replacedInPlace ? '' : ' ptmod-sp-icon-prepended'}`,
        'data-agy-ext-root': EXT_ROOT_ID,
        'data-ptmod-sp-role': 'task-icon',
        onMouseenter: onEnter,
        onMouseleave: onLeave
      }, buildTaskStatusSvg(status, 14));

      mount.parent.insertBefore(iconSlot, mount.before);
    }

    const wrap = el('span', {
      className: 'ptmod-sp-row-wrap',
      'data-agy-ext-root': EXT_ROOT_ID,
      'data-ptmod-sp-role': 'task-badge'
    });

    const isLive = Boolean(task.isLive && status === 'running');
    if (compactStep.visible && compactStep.text) {
      const kids = [];
      if (!replaceNativeIcons) kids.push(buildTaskStatusSvg(status, 12));
      kids.push(compactStep.text);
      wrap.appendChild(makeTrigger(
        { className: 'ptmod-sp-step', tone: compactStep.tone || tone, isLive, onEnter, onLeave, onClick },
        ...kids
      ));
    } else if (!replaceNativeIcons) {
      wrap.appendChild(makeTrigger(
        { className: 'ptmod-sp-step-icon-only', tone, isLive, onEnter, onLeave, onClick },
        buildTaskStatusSvg(status, 13)
      ));
    } else {
      wrap.appendChild(makeTrigger(
        { className: 'ptmod-sp-row-action-dot', tone, isLive: false, onEnter, onLeave, onClick },
        buildMoreDotsSvg()
      ));
    }

    if (wrap.children.length > 0) {
      rowEl.appendChild(wrap);
    }
  }

  function renderDOM() {
    if (disposed || !lastSnapshot) return;
    isRendering = true;
    try {
      const snapshot = lastSnapshot;
      const mappingRevision = Number.isInteger(snapshot.mappingRevision) ? snapshot.mappingRevision : 0;
      const tintSidebarRows = snapshot.settings?.tintSidebarRows !== false;
      const replaceNativeIcons = snapshot.settings?.replaceNativeIcons !== false;
      const visualOpts = { tintSidebarRows, replaceNativeIcons };
      ensureStyle();

      const headersByHid = snapshot.headersByHid || {};
      const headers = doc.querySelectorAll('[data-testid="project-header"]');
      const activeSurfaces = new Set();
      for (const hEl of headers) {
        const hid = hEl.getAttribute('data-ptmod-sp-hid') || '';
        const proj = hid ? headersByHid[hid] : null;
        if (proj && !proj.ignored) {
          renderProjectHeader(hEl, hid, proj, mappingRevision, visualOpts);
          if (tintSidebarRows) activeSurfaces.add(getProjectSurfaceEl(hEl));
        } else {
          restoreProjectHeader(hEl);
        }
      }
      for (const surface of doc.querySelectorAll('[data-ptmod-sp-project-row]')) {
        if (!activeSurfaces.has(surface)) {
          surface.removeAttribute('data-ptmod-sp-project-row');
          surface.removeAttribute('data-ptmod-sp-project-tone');
          decoratedSurfaces.delete(surface);
        }
      }

      const showConv = snapshot.settings?.showConversationBadges !== false;
      const tasksByCid = snapshot.tasksByConversationId || {};
      const rows = doc.querySelectorAll('.agy-sidebar-row');
      for (const row of rows) {
        if (!showConv) {
          restoreConversationRow(row);
          continue;
        }
        const cid = extractConvIdFromRow(row);
        if (cid && tasksByCid[cid]) {
          renderConversationRow(row, tasksByCid[cid], visualOpts);
        } else {
          restoreConversationRow(row);
        }
      }

      // Prune & restore any tracked nodes that were detached from the document without leaking memory
      if (doc.body && typeof doc.body.contains === 'function') {
        for (const h of [...decoratedHeaders]) {
          if (!doc.body.contains(h)) restoreProjectHeader(h);
        }
        for (const s of [...decoratedSurfaces]) {
          if (!doc.body.contains(s)) {
            s.removeAttribute('data-ptmod-sp-project-row');
            s.removeAttribute('data-ptmod-sp-project-tone');
            decoratedSurfaces.delete(s);
          }
        }
        for (const r of [...decoratedRows]) {
          if (!doc.body.contains(r)) restoreConversationRow(r);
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
      if (disposed || isRendering || !lastSnapshot) return;
      const recs = Array.from(records || []);
      for (const rec of recs) {
        for (const removed of Array.from(rec?.removedNodes || [])) {
          if (removed && !isOwnedNode(removed)) restoreSubtree(removed);
        }
      }
      if (scheduled) return;
      const relevant = recs.some(isRelevantMutationRecord);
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
    for (const h of [...decoratedHeaders]) {
      restoreProjectHeader(h);
      h.removeAttribute?.('data-ptmod-sp-hid');
    }
    for (const s of [...decoratedSurfaces]) {
      s.removeAttribute?.('data-ptmod-sp-project-row');
      s.removeAttribute?.('data-ptmod-sp-project-tone');
      decoratedSurfaces.delete(s);
    }
    for (const r of [...decoratedRows]) {
      restoreConversationRow(r);
    }
    decoratedHeaders.clear();
    decoratedSurfaces.clear();
    decoratedRows.clear();
    for (const n of doc.querySelectorAll(`[data-agy-ext-root="${EXT_ROOT_ID}"]`)) n.remove();
    for (const n of doc.querySelectorAll('[data-ptmod-sp-native-icon]')) n.removeAttribute('data-ptmod-sp-native-icon');
    for (const n of doc.querySelectorAll('[data-ptmod-sp-project-row]')) n.removeAttribute('data-ptmod-sp-project-row');
    for (const n of doc.querySelectorAll('[data-ptmod-sp-project-tone]')) n.removeAttribute('data-ptmod-sp-project-tone');
    for (const n of doc.querySelectorAll('[data-ptmod-sp-task-status]')) n.removeAttribute('data-ptmod-sp-task-status');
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
