const EXT_ROOT_ID = 'agy-powertools-mods-sidebar-progress';
const STYLE_ID = 'ptmod-sp-style';
const SVG_NS = 'http://www.w3.org/2000/svg';
const UNBOUND_WORKSPACE_KEY = '__unbound__';
const PROTECTED_SELECTOR = '[data-agy-ext-root],[data-agy-powertools-root],[data-agy-management-page]';
const SIDEBAR_ROOT_SELECTOR = '[role="navigation"][aria-label="Sidebar"],[role="navigation"][data-agy-original-aria-label="Sidebar"]';
const SIDEBAR_ANCHOR_SELECTOR = '[data-testid="conversation-list-sidebar"],[data-testid="sidebar-navigation-items"]';

const TONE_COLOR = Object.freeze({
  success: 'var(--success,#22c55e)',
  error: 'var(--error,#ef4444)',
  warning: 'var(--warning,#f59e0b)',
  condition: '#a855f7',
  primary: 'var(--primary,#60a5fa)',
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
[data-testid="project-header-container"][data-ptmod-sp-project-row="true"],
[data-testid="project-header"][data-ptmod-sp-project-row="true"]{
  --ptmod-sp-proj-bg:color-mix(in srgb,var(--primary,#60a5fa) 12%,var(--sidebar-accent,var(--secondary,#1e2330)));
  background-color:var(--ptmod-sp-proj-bg);
  border-radius:7px;
  box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--primary,#60a5fa) 16%,var(--sidebar-border,var(--border,rgba(148,163,184,0.16))))
}
[data-testid="project-header-container"][data-ptmod-sp-project-row="true"]:hover,
[data-testid="project-header"][data-ptmod-sp-project-row="true"]:hover{
  background-color:color-mix(in srgb,var(--primary,#60a5fa) 17%,var(--sidebar-accent,var(--secondary,#252b3b)))
}
[data-testid="project-header-container"][data-ptmod-sp-project-row="true"] [data-testid="project-header"]{background:transparent}
.agy-sidebar-row[data-ptmod-sp-task-status]{
  position:relative;
  border-radius:6px;
  background-color:var(--ptmod-sp-row-bg,transparent)
}
.agy-sidebar-row[data-ptmod-sp-task-status]::before{
  content:"";
  position:absolute;
  left:2px;
  top:5px;
  bottom:5px;
  width:2.5px;
  border-radius:999px;
  pointer-events:none;
  background:var(--ptmod-sp-accent,transparent)
}
.agy-sidebar-row[data-ptmod-sp-task-status] .agy-row-actions{
  --sidebar:var(--ptmod-sp-row-bg);
  --sidebar-accent:var(--ptmod-sp-row-bg);
  --sidebar-secondary:var(--ptmod-sp-row-bg);
  background:linear-gradient(to left,var(--ptmod-sp-row-bg) 68%,transparent)!important
}
.agy-sidebar-row[data-ptmod-sp-task-status="completed"],
.ptmod-sp-unbound-row[data-ptmod-sp-task-status="completed"]{
  --ptmod-sp-accent:var(--success,#22c55e);
  --ptmod-sp-row-bg:color-mix(in srgb,var(--success,#22c55e) 8%,var(--sidebar,#14171f))
}
.agy-sidebar-row[data-ptmod-sp-task-status="completed"]:hover,
.ptmod-sp-unbound-row[data-ptmod-sp-task-status="completed"]:hover{
  --ptmod-sp-row-bg:color-mix(in srgb,var(--success,#22c55e) 12%,var(--sidebar,#14171f))
}
.agy-sidebar-row[data-ptmod-sp-task-status="running"],
.ptmod-sp-unbound-row[data-ptmod-sp-task-status="running"]{
  --ptmod-sp-accent:var(--primary,#3b82f6);
  --ptmod-sp-row-bg:color-mix(in srgb,var(--primary,#3b82f6) 11%,var(--sidebar,#14171f))
}
.agy-sidebar-row[data-ptmod-sp-task-status="running"]:hover,
.ptmod-sp-unbound-row[data-ptmod-sp-task-status="running"]:hover{
  --ptmod-sp-row-bg:color-mix(in srgb,var(--primary,#3b82f6) 15%,var(--sidebar,#14171f))
}
.agy-sidebar-row[data-agy-sb-running="true"][data-ptmod-sp-task-status="running"]::before{opacity:.65}
.agy-sidebar-row[data-ptmod-sp-task-status="needs_condition"],
.ptmod-sp-unbound-row[data-ptmod-sp-task-status="needs_condition"]{
  --ptmod-sp-accent:#a855f7;
  --ptmod-sp-row-bg:color-mix(in srgb,#a855f7 12%,var(--sidebar,#14171f))
}
.agy-sidebar-row[data-ptmod-sp-task-status="needs_condition"]:hover,
.ptmod-sp-unbound-row[data-ptmod-sp-task-status="needs_condition"]:hover{
  --ptmod-sp-row-bg:color-mix(in srgb,#a855f7 16%,var(--sidebar,#14171f))
}
.agy-sidebar-row[data-ptmod-sp-task-status="interrupted"],
.ptmod-sp-unbound-row[data-ptmod-sp-task-status="interrupted"]{
  --ptmod-sp-accent:var(--warning,#f59e0b);
  --ptmod-sp-row-bg:color-mix(in srgb,var(--warning,#f59e0b) 11%,var(--sidebar,#14171f))
}
.agy-sidebar-row[data-ptmod-sp-task-status="interrupted"]:hover,
.ptmod-sp-unbound-row[data-ptmod-sp-task-status="interrupted"]:hover{
  --ptmod-sp-row-bg:color-mix(in srgb,var(--warning,#f59e0b) 15%,var(--sidebar,#14171f))
}
.agy-sidebar-row[data-ptmod-sp-task-status="crashed"],
.ptmod-sp-unbound-row[data-ptmod-sp-task-status="crashed"]{
  --ptmod-sp-accent:var(--error,#ef4444);
  --ptmod-sp-row-bg:color-mix(in srgb,var(--error,#ef4444) 13%,var(--sidebar,#14171f))
}
.agy-sidebar-row[data-ptmod-sp-task-status="crashed"]:hover,
.ptmod-sp-unbound-row[data-ptmod-sp-task-status="crashed"]:hover{
  --ptmod-sp-row-bg:color-mix(in srgb,var(--error,#ef4444) 17%,var(--sidebar,#14171f))
}
.agy-sidebar-row[data-ptmod-sp-task-status="in_progress"],
.ptmod-sp-unbound-row[data-ptmod-sp-task-status="in_progress"]{
  --ptmod-sp-accent:var(--primary,#3b82f6);
  --ptmod-sp-row-bg:color-mix(in srgb,var(--primary,#3b82f6) 8%,var(--sidebar,#14171f))
}
.agy-sidebar-row[data-ptmod-sp-task-status="in_progress"]:hover,
.ptmod-sp-unbound-row[data-ptmod-sp-task-status="in_progress"]:hover{
  --ptmod-sp-row-bg:color-mix(in srgb,var(--primary,#3b82f6) 12%,var(--sidebar,#14171f))
}
.agy-sidebar-row[data-ptmod-sp-task-status="paused"],
.ptmod-sp-unbound-row[data-ptmod-sp-task-status="paused"]{
  --ptmod-sp-accent:var(--muted-foreground,#94a3b8);
  --ptmod-sp-row-bg:color-mix(in srgb,var(--muted-foreground,#94a3b8) 7%,var(--sidebar,#14171f))
}
.agy-sidebar-row[data-ptmod-sp-task-status="paused"]:hover,
.ptmod-sp-unbound-row[data-ptmod-sp-task-status="paused"]:hover{
  --ptmod-sp-row-bg:color-mix(in srgb,var(--muted-foreground,#94a3b8) 11%,var(--sidebar,#14171f))
}
.agy-sidebar-row[data-ptmod-sp-task-status="unknown"],
.ptmod-sp-unbound-row[data-ptmod-sp-task-status="unknown"]{
  --ptmod-sp-accent:color-mix(in srgb,var(--muted-foreground,#94a3b8) 65%,transparent);
  --ptmod-sp-row-bg:color-mix(in srgb,var(--muted-foreground,#94a3b8) 5%,var(--sidebar,#14171f))
}
.agy-sidebar-row[data-ptmod-sp-task-status="unknown"]:hover,
.ptmod-sp-unbound-row[data-ptmod-sp-task-status="unknown"]:hover{
  --ptmod-sp-row-bg:color-mix(in srgb,var(--muted-foreground,#94a3b8) 9%,var(--sidebar,#14171f))
}
.ptmod-sp-unbound-box{
  margin:4px 6px 6px 6px;
  border-radius:8px;
  background-color:color-mix(in srgb,var(--primary,#60a5fa) 7%,var(--sidebar-accent,var(--secondary,#1a1f2b)));
  box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--primary,#60a5fa) 15%,var(--sidebar-border,var(--border,rgba(148,163,184,0.16))));
  overflow:hidden;
  flex-shrink:0
}
.ptmod-sp-unbound-head{
  display:flex;
  align-items:center;
  gap:5px;
  width:100%;
  padding:6px 8px;
  border:none;
  background:transparent;
  color:var(--sidebar-foreground,var(--foreground,#e5e7eb));
  font-size:12px;
  font-weight:var(--agy-fw-medium,500);
  cursor:pointer;
  text-align:left;
  user-select:none
}
.ptmod-sp-unbound-head:hover{
  background-color:color-mix(in srgb,var(--foreground,#e6e8ee) 6%,transparent)
}
.ptmod-sp-unbound-chevron{transition:transform .14s ease;opacity:.75;flex-shrink:0}
.ptmod-sp-unbound-box[data-ptmod-sp-collapsed="true"] .ptmod-sp-unbound-chevron{transform:rotate(-90deg)}
.ptmod-sp-unbound-label{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ptmod-sp-unbound-meta{display:inline-flex;align-items:center;gap:3px;font-size:11px;font-variant-numeric:tabular-nums;flex-shrink:0}
.ptmod-sp-unbound-list{
  display:flex;
  flex-direction:column;
  gap:2px;
  padding:0 5px 6px 5px;
  max-height:210px;
  overflow-y:auto;
  overscroll-behavior:contain
}
.ptmod-sp-unbound-box[data-ptmod-sp-collapsed="true"] .ptmod-sp-unbound-list{display:none}
.ptmod-sp-unbound-row{
  position:relative;
  display:flex;
  align-items:center;
  min-height:28px;
  padding:3px 4px 3px 2px;
  border-radius:6px;
  cursor:pointer;
  user-select:none;
  background-color:var(--ptmod-sp-row-bg,transparent);
  color:var(--sidebar-foreground,var(--foreground,#e5e7eb));
  font-size:12.5px;
  line-height:1.3
}
.ptmod-sp-unbound-row::before{
  content:"";
  position:absolute;
  left:2px;
  top:5px;
  bottom:5px;
  width:2.5px;
  border-radius:999px;
  pointer-events:none;
  background:var(--ptmod-sp-accent,transparent)
}
.ptmod-sp-unbound-row[data-ptmod-sp-active="true"]{
  box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ptmod-sp-accent,var(--primary,#60a5fa)) 48%,transparent);
  font-weight:var(--agy-fw-medium,500)
}
.ptmod-sp-unbound-title{
  flex:1 1 auto;
  min-width:0;
  overflow:hidden;
  text-overflow:ellipsis;
  white-space:nowrap
}
.ptmod-sp-unbound-row:hover .ptmod-sp-row-action-dot,
.ptmod-sp-unbound-row .ptmod-sp-row-action-dot:focus-visible{opacity:.75}
.ptmod-sp-icon-slot{display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;vertical-align:middle}
.ptmod-sp-folder-slot{width:15px;height:15px;color:color-mix(in srgb,var(--sidebar-foreground,var(--foreground,#e5e7eb)) 72%,transparent)}
.ptmod-sp-task-icon{width:14px;height:14px;margin-left:6px;margin-right:5px;pointer-events:auto}
.ptmod-sp-icon-prepended{margin-right:5px}
.ptmod-sp-svg{display:block;flex-shrink:0}
@keyframes ptmod-sp-spin{to{transform:rotate(360deg)}}
.ptmod-sp-spin{transform-origin:50% 50%;animation:ptmod-sp-spin 1.05s linear infinite}
.ptmod-sp-wrap{display:inline-flex;align-items:center;gap:5px;margin-left:auto;padding-left:6px;flex-shrink:0;max-width:48%;pointer-events:auto}
.ptmod-sp-row-wrap{display:inline-flex;align-items:center;gap:4px;margin-left:auto;padding-left:6px;padding-right:4px;flex-shrink:0;pointer-events:auto}
.ptmod-sp-trigger{display:inline-flex;align-items:center;gap:2.5px;font-size:11px;line-height:1.2;font-weight:var(--agy-fw-medium,500);font-variant-numeric:tabular-nums;padding:1px 3px;border-radius:4px;white-space:nowrap;border:none;background:transparent;cursor:pointer;user-select:none;transition:background-color .15s ease,opacity .15s ease}
.ptmod-sp-trigger:hover{background-color:color-mix(in srgb,var(--foreground,#e6e8ee) 10%,transparent)}
.ptmod-sp-row-action-dot{opacity:0;padding:1px 2px}
.agy-sidebar-row:hover .ptmod-sp-row-action-dot,.ptmod-sp-row-action-dot:focus-visible{opacity:.75}
.ptmod-sp-tone-success{color:var(--success,#4ade80)}
.ptmod-sp-tone-error{color:var(--error,#f87171)}
.ptmod-sp-tone-warning{color:var(--warning,#fbbf24)}
.ptmod-sp-tone-condition{color:#c084fc}
.ptmod-sp-tone-primary{color:var(--primary,#60a5fa)}
.ptmod-sp-tone-muted{color:var(--muted-foreground,#94a3b8)}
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
  const ownCid = row?.getAttribute?.('data-ptmod-sp-conv-id') || '';
  if (ownCid) return ownCid;
  const link = row?.querySelector?.('a[href^="/c/"]');
  if (!link) return '';
  const href = String(link.getAttribute('href') || '');
  const m = href.match(/^\/c\/([^/?#]+)/);
  if (!m) return '';
  try { return decodeURIComponent(m[1]); } catch { return m[1]; }
}

function isTrustedUserEvent(ev) {
  return Boolean(ev && ev.isTrusted === true);
}

function getToneForStatus(status) {
  return STATUS_TONE[status] || 'muted';
}

function setAttrIfChanged(el, name, val) {
  if (!el) return;
  const next = String(val);
  if (el.getAttribute?.(name) !== next) el.setAttribute(name, next);
}

function removeAttrIfPresent(el, name) {
  if (!el) return;
  if (hasAttr(el, name)) el.removeAttribute(name);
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
  heartbeatTtlMs = 35_000,
  now = () => Date.now()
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
  let lastHeartbeatMs = now();
  let watchdogTimer = null;
  let unboundCollapsed = false;
  let unboundBoxEl = null;
  let isProgrammaticCollapse = false;
  let settleTimer = null;
  const decoratedHeaders = new Set();
  const decoratedSurfaces = new Set();
  const decoratedRows = new Set();
  const latestHeaderContext = new WeakMap();
  const latestRowContext = new WeakMap();
  const unboundRowByCid = new Map();
  const userExpandedCompleted = new Set();
  const pendingManualGesture = new Map();
  const prevProjectStatusByKey = new Map();
  const collapseAttemptsByKey = new Map();

  const scheduleTimeout = typeof globalObj?.setTimeout === 'function' ? globalObj.setTimeout.bind(globalObj) : setTimeout;
  const cancelTimeout = typeof globalObj?.clearTimeout === 'function' ? globalObj.clearTimeout.bind(globalObj) : clearTimeout;

  function heartbeat() {
    if (!disposed) lastHeartbeatMs = now();
  }

  if (Number.isFinite(heartbeatTtlMs) && heartbeatTtlMs > 0) {
    const checkMs = Math.max(20, Math.min(5000, Math.floor(heartbeatTtlMs / 3)));
    watchdogTimer = setInterval(() => {
      if (disposed) return;
      if (now() - lastHeartbeatMs >= heartbeatTtlMs) {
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

  // Native Lucide-matched monochrome outline folder (closed vs open) + subtle top-right status dot
  function buildFolderIconSvg(dotTone, showDot, isExpanded = false) {
    const folderPath = isExpanded
      ? 'M2 12.2V4.5A1.25 1.25 0 0 1 3.25 3.25h2.55c.35 0 .68.16.9.43l.6.73c.18.22.45.34.73.34h3.97A1.2 1.2 0 0 1 13.2 5.95V7M2.15 12.3l1.35-4.35A1.1 1.1 0 0 1 4.55 7.2h8.75a.9.9 0 0 1 .86 1.16l-1.15 3.85A1.2 1.2 0 0 1 11.86 13H3.2a1.1 1.1 0 0 1-1.05-.7Z'
      : 'M2 4.5A1.25 1.25 0 0 1 3.25 3.25h2.65c.35 0 .68.16.9.43l.64.78c.18.22.45.35.74.35h4.57A1.25 1.25 0 0 1 14 6.06v5.69A1.25 1.25 0 0 1 12.75 13h-9.5A1.25 1.25 0 0 1 2 11.75Z';
    const kids = [
      svgEl('path', {
        d: folderPath,
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': '1.5',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round'
      })
    ];
    if (showDot) {
      kids.push(svgEl('circle', {
        cx: '13.2',
        cy: '3.4',
        r: '2.05',
        fill: TONE_COLOR[dotTone] || TONE_COLOR.muted
      }));
    }
    return svgEl('svg', {
      className: 'ptmod-sp-svg',
      width: '15',
      height: '15',
      viewBox: '0 0 16 16',
      fill: 'none',
      'data-ptmod-sp-folder-state': isExpanded ? 'open' : 'closed',
      'aria-hidden': 'true'
    }, ...kids);
  }

  // Native Lucide-matched clean open-stroke task status icons (smooth Loader2 arc for running)
  function buildTaskStatusSvg(status, size = 14) {
    const ring = svgEl('circle', {
      cx: '8',
      cy: '8',
      r: '6',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '1.55',
      'stroke-opacity': '0.82'
    });
    const shapes = [];
    if (status === 'completed') {
      shapes.push(
        ring,
        svgEl('path', {
          d: 'M5.4 8.2L7.1 9.9L10.8 6.1',
          stroke: 'currentColor',
          'stroke-width': '1.65',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round'
        })
      );
    } else if (status === 'crashed') {
      shapes.push(
        ring,
        svgEl('path', {
          d: 'M5.8 5.8L10.2 10.2M10.2 5.8L5.8 10.2',
          stroke: 'currentColor',
          'stroke-width': '1.65',
          'stroke-linecap': 'round'
        })
      );
    } else if (status === 'needs_condition') {
      shapes.push(
        ring,
        svgEl('path', {
          d: 'M8 4.9V8.1L10.2 9.4',
          stroke: 'currentColor',
          'stroke-width': '1.6',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round'
        })
      );
    } else if (status === 'interrupted') {
      shapes.push(
        ring,
        svgEl('path', {
          d: 'M6.45 5.6V10.4M9.55 5.6V10.4',
          stroke: 'currentColor',
          'stroke-width': '1.65',
          'stroke-linecap': 'round'
        })
      );
    } else if (status === 'running') {
      shapes.push(
        svgEl('circle', {
          cx: '8',
          cy: '8',
          r: '5.8',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '1.55',
          'stroke-opacity': '0.22'
        }),
        svgEl('path', {
          d: 'M8 2.2A5.8 5.8 0 0 1 13.8 8',
          stroke: 'currentColor',
          'stroke-width': '1.7',
          'stroke-linecap': 'round'
        })
      );
    } else if (status === 'in_progress') {
      shapes.push(
        ring,
        svgEl('circle', {
          cx: '8',
          cy: '8',
          r: '2.1',
          fill: 'currentColor'
        })
      );
    } else if (status === 'paused') {
      shapes.push(
        ring,
        svgEl('path', {
          d: 'M5.5 8H10.5',
          stroke: 'currentColor',
          'stroke-width': '1.65',
          'stroke-linecap': 'round'
        })
      );
    } else {
      shapes.push(
        ring,
        svgEl('path', {
          d: 'M6.5 6.4a1.65 1.65 0 1 1 2.35 1.48c-.55.28-.85.6-.85 1.12',
          stroke: 'currentColor',
          'stroke-width': '1.5',
          'stroke-linecap': 'round'
        }),
        svgEl('circle', { cx: '8', cy: '11.2', r: '0.85', fill: 'currentColor' })
      );
    }
    return svgEl('svg', {
      className: `ptmod-sp-svg${status === 'running' ? ' ptmod-sp-spin' : ''}`,
      width: String(size),
      height: String(size),
      viewBox: '0 0 16 16',
      fill: 'none',
      'aria-hidden': 'true'
    }, ...shapes);
  }

  // Native Lucide-matched git-branch / git-branch-off icons
  function buildGitIconSvg(iconKind) {
    const shapes = [
      svgEl('circle', { cx: '4.4', cy: '3.6', r: '1.5', stroke: 'currentColor', 'stroke-width': '1.45' }),
      svgEl('circle', { cx: '4.4', cy: '12.4', r: '1.5', stroke: 'currentColor', 'stroke-width': '1.45' }),
      svgEl('path', { d: 'M4.4 5.1V10.9', stroke: 'currentColor', 'stroke-width': '1.45', 'stroke-linecap': 'round' })
    ];
    if (iconKind === 'muted') {
      shapes.push(
        svgEl('circle', { cx: '11.6', cy: '5.5', r: '1.5', stroke: 'currentColor', 'stroke-width': '1.45' }),
        svgEl('path', { d: 'M2.2 13.8L13.8 2.2', stroke: 'currentColor', 'stroke-width': '1.45', 'stroke-linecap': 'round' })
      );
      return svgEl('svg', {
        className: 'ptmod-sp-svg',
        width: '13',
        height: '13',
        viewBox: '0 0 16 16',
        fill: 'none',
        opacity: '0.38',
        'aria-hidden': 'true'
      }, ...shapes);
    }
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
        svgEl('circle', { cx: '11.6', cy: '5.5', r: '2.05', fill: 'currentColor' }),
        svgEl('path', { d: 'M11.6 7.6C11.6 9.8 9.7 10.6 4.4 10.6', stroke: 'currentColor', 'stroke-width': '1.45', 'stroke-linecap': 'round' })
      );
    } else {
      // 'branch' and 'alert' both use clean git-branch geometry so alert displays a single '!' text beside it (never '!!')
      shapes.push(
        svgEl('circle', { cx: '11.6', cy: '5.5', r: '1.5', stroke: 'currentColor', 'stroke-width': '1.45' }),
        svgEl('path', { d: 'M11.6 7C11.6 9.6 9.7 10.6 4.4 10.6', stroke: 'currentColor', 'stroke-width': '1.45', 'stroke-linecap': 'round' })
      );
    }
    return svgEl('svg', {
      className: 'ptmod-sp-svg',
      width: '13',
      height: '13',
      viewBox: '0 0 16 16',
      fill: 'none',
      'aria-hidden': 'true'
    }, ...shapes);
  }

  function buildCheckIconSvg() {
    return svgEl('svg', {
      className: 'ptmod-sp-svg',
      width: '12',
      height: '12',
      viewBox: '0 0 16 16',
      fill: 'none',
      'aria-hidden': 'true'
    }, svgEl('path', {
      d: 'M3.2 8.4L6.5 11.6L12.8 4.8',
      stroke: 'currentColor',
      'stroke-width': '1.8',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round'
    }));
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
    svgEl('circle', { cx: '3.5', cy: '8', r: '1.15' }),
    svgEl('circle', { cx: '8', cy: '8', r: '1.15' }),
    svgEl('circle', { cx: '12.5', cy: '8', r: '1.15' }));
  }

  function buildChevronDownSvg() {
    return svgEl('svg', {
      className: 'ptmod-sp-svg ptmod-sp-unbound-chevron',
      width: '12',
      height: '12',
      viewBox: '0 0 16 16',
      fill: 'none',
      'aria-hidden': 'true'
    }, svgEl('path', {
      d: 'M4.2 6.2L8 10L11.8 6.2',
      stroke: 'currentColor',
      'stroke-width': '1.6',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round'
    }));
  }

  function buildInboxIconSvg() {
    return svgEl('svg', {
      className: 'ptmod-sp-svg',
      width: '14',
      height: '14',
      viewBox: '0 0 16 16',
      fill: 'none',
      'aria-hidden': 'true'
    },
    svgEl('path', {
      d: 'M2.4 9.2L3.8 3.6A1.1 1.1 0 0 1 4.86 2.8h6.28a1.1 1.1 0 0 1 1.06.8l1.4 5.6v3.1A1.1 1.1 0 0 1 12.5 13.4h-9a1.1 1.1 0 0 1-1.1-1.1V9.2Z',
      stroke: 'currentColor',
      'stroke-width': '1.45',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round'
    }),
    svgEl('path', {
      d: 'M2.5 9.2h3.1l1 1.6h2.8l1-1.6h3.1',
      stroke: 'currentColor',
      'stroke-width': '1.45',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round'
    }));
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

  function makeTrigger({ className = '', tone = 'muted', onEnter, onLeave, onClick }, ...children) {
    const cls = [
      'ptmod-sp-trigger',
      className,
      `ptmod-sp-tone-${tone || 'muted'}`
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

  function syncHiddenNativeNodes(hostEl, nextTargets) {
    const keep = new Set((nextTargets || []).filter(Boolean));
    for (const prev of hostEl.querySelectorAll('[data-ptmod-sp-native-icon]')) {
      if (!keep.has(prev)) prev.removeAttribute('data-ptmod-sp-native-icon');
    }
    for (const target of keep) {
      setAttrIfChanged(target, 'data-ptmod-sp-native-icon', 'hidden');
    }
  }

  function getProjectSurfaceEl(headerEl) {
    return headerEl.closest?.('[data-testid="project-header-container"]') || headerEl;
  }

  function isProjectHeaderExpanded(headerEl, surfaceEl = getProjectSurfaceEl(headerEl)) {
    return Boolean(
      headerEl?.getAttribute?.('aria-expanded') === 'true'
      || surfaceEl?.getAttribute?.('aria-expanded') === 'true'
      || headerEl?.getAttribute?.('data-state') === 'open'
      || surfaceEl?.getAttribute?.('data-state') === 'open'
    );
  }

  function getActiveConversationId() {
    const pathname = String(doc.location?.pathname || globalObj?.location?.pathname || '');
    const m = pathname.match(/^\/c\/([^/?#]+)/);
    if (!m) return '';
    try { return decodeURIComponent(m[1]); } catch { return m[1]; }
  }

  function isNestedInteractiveInsideHeader(target, headerEl) {
    if (!target || target === headerEl) return false;
    const nearest = target.closest?.('button, a, [role="button"], [role="menuitem"], input');
    return Boolean(nearest && nearest !== headerEl && headerEl.contains?.(nearest));
  }

  function isNodeEffectivelyVisible(node) {
    if (!node) return false;
    let cur = node;
    while (cur && cur !== doc) {
      if (hasAttr(cur, 'hidden') || hasAttr(cur, 'inert') || cur.getAttribute?.('aria-hidden') === 'true') {
        return false;
      }
      if (cur.style?.display === 'none' || cur.style?.visibility === 'hidden' || cur.style?.opacity === '0') {
        return false;
      }
      if (typeof globalObj?.getComputedStyle === 'function') {
        try {
          const cs = globalObj.getComputedStyle(cur);
          if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0')) {
            return false;
          }
        } catch {}
      }
      cur = cur.parentNode;
    }
    if (typeof node.getBoundingClientRect === 'function') {
      const rect = node.getBoundingClientRect();
      if (rect && Number.isFinite(rect.width) && Number.isFinite(rect.height) && rect.width === 0 && rect.height === 0) {
        return false;
      }
    }
    return true;
  }

  function hasBlockingOverlay() {
    if (activeFloat) return true;
    const overlays = doc.querySelectorAll?.('[role="menu"],[role="dialog"]') || [];
    for (const node of overlays) {
      if (!node || isOwnedNode(node)) continue;
      if (isNodeEffectivelyVisible(node)) return true;
    }
    return false;
  }

  function removeUnboundBox() {
    if (
      activeFloat
      && activeFloatTarget
      && (
        (activeFloatTarget.anchorEl && unboundBoxEl?.contains?.(activeFloatTarget.anchorEl))
        || (activeFloatTarget.kind === 'task' && activeFloatTarget.workspaceKey === UNBOUND_WORKSPACE_KEY)
      )
    ) {
      closeFloat();
    }
    if (unboundBoxEl) {
      unboundBoxEl.remove();
      unboundBoxEl = null;
    }
    unboundRowByCid.clear();
  }

  function renderUnboundBox(snapshot, { tintSidebarRows, replaceNativeIcons }) {
    const showBox = snapshot.settings?.showUnboundBox !== false;
    const unboundProj = snapshot.unboundProject;
    const tasks = Array.isArray(unboundProj?.tasks) ? unboundProj.tasks : [];
    if (!showBox || tasks.length === 0) {
      removeUnboundBox();
      return;
    }

    const sidebar = getSidebarRoot();
    if (!sidebar) {
      removeUnboundBox();
      return;
    }

    let mountParent = sidebar;
    let mountBefore = sidebar.firstChild || null;
    const convList = sidebar.querySelector?.('[data-testid="conversation-list-sidebar"]');
    if (convList && convList.parentElement) {
      // Climb single-child non-flex-col h-full wrappers (Antigravity 2.43+ wraps conversation-list-sidebar
      // inside two block h-full divs beneath its flex-col scroll region) so the pinned box shares flex height cleanly.
      let anchor = convList;
      while (anchor.parentElement && anchor.parentElement !== sidebar) {
        const parent = anchor.parentElement;
        const parentCls = readElClassString(parent);
        if (/\bflex-col\b/.test(parentCls)) break;
        const nonOwnedSiblings = [...(parent.children || [])].filter((ch) => ch && ch !== unboundBoxEl && !isOwnedNode(ch));
        if (nonOwnedSiblings.length > 1) break;
        anchor = parent;
      }
      mountParent = anchor.parentElement || sidebar;
      mountBefore = anchor;
    } else {
      const afterEl = sidebar.querySelector?.('[data-agy-powertools-root="sidebar-running-group"]')
        || sidebar.querySelector?.('[data-testid="sidebar-navigation-items"]');
      if (afterEl && afterEl.parentElement) {
        mountParent = afterEl.parentElement;
        mountBefore = afterEl.nextSibling || null;
      }
    }

    if (!unboundBoxEl) {
      const toggleBtn = el('button', {
        type: 'button',
        className: 'ptmod-sp-unbound-head',
        'data-ptmod-sp-role': 'unbound-toggle',
        'aria-expanded': unboundCollapsed ? 'false' : 'true',
        onClick: (ev) => {
          if (!isTrustedUserEvent(ev)) return;
          ev.stopPropagation?.();
          ev.preventDefault?.();
          unboundCollapsed = !unboundCollapsed;
          toggleBtn.setAttribute('aria-expanded', unboundCollapsed ? 'false' : 'true');
          if (unboundCollapsed) {
            setAttrIfChanged(unboundBoxEl, 'data-ptmod-sp-collapsed', 'true');
          } else {
            removeAttrIfPresent(unboundBoxEl, 'data-ptmod-sp-collapsed');
          }
        }
      },
      buildChevronDownSvg(),
      buildInboxIconSvg(),
      el('span', { className: 'ptmod-sp-unbound-label' }, unboundProj.displayName || '无目录会话'),
      el('span', { className: 'ptmod-sp-unbound-meta', 'data-ptmod-sp-role': 'unbound-meta' }));

      const listNode = el('div', {
        className: 'ptmod-sp-unbound-list',
        'data-ptmod-sp-role': 'unbound-list'
      });

      unboundBoxEl = el('section', {
        className: 'ptmod-sp-unbound-box',
        'data-agy-ext-root': EXT_ROOT_ID,
        'data-ptmod-sp-role': 'unbound-box'
      }, toggleBtn, listNode);
    }

    if (unboundCollapsed) {
      setAttrIfChanged(unboundBoxEl, 'data-ptmod-sp-collapsed', 'true');
    } else {
      removeAttrIfPresent(unboundBoxEl, 'data-ptmod-sp-collapsed');
    }

    // Re-anchor only if detached or displaced relative to mount target
    const alreadyInPlace = unboundBoxEl.parentNode === mountParent
      && (mountBefore ? unboundBoxEl.nextSibling === mountBefore : unboundBoxEl.nextSibling === null);
    if (!alreadyInPlace) {
      mountParent.insertBefore(unboundBoxEl, mountBefore);
    }

    // Update header toggle & compact counter
    const toggleBtn = unboundBoxEl.querySelector?.('[data-ptmod-sp-role="unbound-toggle"]');
    if (toggleBtn) {
      setAttrIfChanged(toggleBtn, 'aria-expanded', unboundCollapsed ? 'false' : 'true');
    }
    const metaEl = unboundBoxEl.querySelector?.('[data-ptmod-sp-role="unbound-meta"]');
    if (metaEl) {
      const compactProgress = unboundProj.compactProgress || deriveFallbackCompactProgress(unboundProj);
      const metaSig = compactProgress.visible ? `${compactProgress.tone}:${compactProgress.text}` : `muted:${tasks.length}`;
      if (metaEl.getAttribute?.('data-ptmod-sp-meta-sig') !== metaSig) {
        metaEl.setAttribute('data-ptmod-sp-meta-sig', metaSig);
        while (metaEl.firstChild) metaEl.removeChild(metaEl.firstChild);
        const tone = compactProgress.visible ? (compactProgress.tone || 'muted') : 'muted';
        metaEl.setAttribute('class', `ptmod-sp-unbound-meta ptmod-sp-tone-${tone}`);
        if (compactProgress.visible && compactProgress.text) {
          metaEl.appendChild(compactProgress.text === '✓' ? buildCheckIconSvg() : (typeof doc.createTextNode === 'function' ? doc.createTextNode(compactProgress.text) : el('span', null, compactProgress.text)));
        } else {
          metaEl.appendChild(typeof doc.createTextNode === 'function' ? doc.createTextNode(String(tasks.length)) : el('span', null, String(tasks.length)));
        }
      }
    }

    const listEl = unboundBoxEl.querySelector?.('[data-ptmod-sp-role="unbound-list"]');
    if (!listEl) return;

    const activeCid = getActiveConversationId();
    const desiredIds = new Set();
    const orderedRows = [];

    for (const task of tasks) {
      const cid = String(task.conversationId || task.taskKey || '').trim();
      if (!cid) continue;
      desiredIds.add(cid);

      let rowEl = unboundRowByCid.get(cid) || null;
      if (!rowEl) {
        const handleNavigate = (ev) => {
          if (!isTrustedUserEvent(ev)) return;
          if (ev.type === 'keydown' && ev.key !== 'Enter' && ev.key !== ' ') return;
          if (ev.target?.closest?.('.ptmod-sp-row-wrap')) return;
          ev.stopPropagation?.();
          ev.preventDefault?.();
          closeFloat();
          sendAction({
            type: 'navigate_conversation',
            conversationId: cid,
            expectedWorkspaceKey: UNBOUND_WORKSPACE_KEY
          });
        };
        rowEl = el('div', {
          className: 'ptmod-sp-unbound-row',
          role: 'button',
          tabindex: '0',
          'data-ptmod-sp-unbound-row': 'true',
          'data-ptmod-sp-conv-id': cid,
          onClick: handleNavigate,
          onKeydown: handleNavigate
        },
        el('span', { className: 'ptmod-sp-unbound-title', 'data-ptmod-sp-role': 'unbound-title' }, task.title || cid));
        unboundRowByCid.set(cid, rowEl);
      }

      latestRowContext.set(rowEl, { task });

      const status = task.effectiveStatus || 'unknown';
      const tone = task.badge?.tone || getToneForStatus(status);
      const compactStep = task.compactStep || deriveFallbackCompactStep(task);

      if (tintSidebarRows && status !== 'idle') {
        setAttrIfChanged(rowEl, 'data-ptmod-sp-task-status', status);
      } else {
        removeAttrIfPresent(rowEl, 'data-ptmod-sp-task-status');
      }

      if (activeCid && cid === activeCid) {
        setAttrIfChanged(rowEl, 'data-ptmod-sp-active', 'true');
        setAttrIfChanged(rowEl, 'aria-current', 'page');
      } else {
        removeAttrIfPresent(rowEl, 'data-ptmod-sp-active');
        removeAttrIfPresent(rowEl, 'aria-current');
      }

      const titleEl = rowEl.querySelector?.('[data-ptmod-sp-role="unbound-title"]');
      const nextTitle = task.title || cid;
      if (titleEl && titleEl.textContent !== nextTitle) {
        titleEl.textContent = nextTitle;
      }

      const onEnter = () => {
        if (activeFloat?.getAttribute('data-ptmod-sp-popover') === 'true') return;
        const ctx = latestRowContext.get(rowEl);
        if (!ctx) return;
        mountFloat(rowEl, buildTaskFloatContent(ctx.task, false), false);
      };
      const onLeave = () => {
        if (activeFloat?.getAttribute('data-ptmod-sp-popover') === 'true') return;
        hoverTimer = setTimeout(closeFloat, 150);
      };
      const onClickTrigger = () => {
        const ctx = latestRowContext.get(rowEl);
        if (!ctx) return;
        mountFloat(
          rowEl,
          buildTaskFloatContent(ctx.task, true),
          true,
          {
            kind: 'task',
            anchorEl: rowEl,
            conversationId: ctx.task.conversationId || ctx.task.taskKey,
            workspaceKey: UNBOUND_WORKSPACE_KEY
          }
        );
      };

      const iconSig = `${status}|${tone}`;
      const existingIcon = rowEl.querySelector?.('.ptmod-sp-task-icon');
      if (!existingIcon || existingIcon.parentNode !== rowEl || existingIcon.getAttribute('data-ptmod-sp-icon-sig') !== iconSig) {
        if (existingIcon) existingIcon.remove();
        const iconSlot = el('span', {
          className: `ptmod-sp-icon-slot ptmod-sp-task-icon ptmod-sp-tone-${tone}`,
          'data-ptmod-sp-role': 'task-icon',
          'data-ptmod-sp-icon-sig': iconSig,
          onMouseenter: onEnter,
          onMouseleave: onLeave
        }, buildTaskStatusSvg(status, 14));
        rowEl.insertBefore(iconSlot, rowEl.firstChild);
      }

      const wrapSig = [
        replaceNativeIcons ? '1' : '0',
        status,
        tone,
        compactStep.visible ? `${compactStep.tone || tone}:${compactStep.text}` : '-'
      ].join('|');
      const existingWrap = rowEl.querySelector?.('.ptmod-sp-row-wrap');
      if (!existingWrap || existingWrap.parentNode !== rowEl || existingWrap.getAttribute('data-ptmod-sp-wrap-sig') !== wrapSig) {
        if (existingWrap) existingWrap.remove();
        const wrap = el('span', {
          className: 'ptmod-sp-row-wrap',
          'data-ptmod-sp-role': 'task-badge',
          'data-ptmod-sp-wrap-sig': wrapSig
        });
        if (compactStep.visible && compactStep.text) {
          wrap.appendChild(makeTrigger(
            { className: 'ptmod-sp-step', tone: compactStep.tone || tone, onEnter, onLeave, onClick: onClickTrigger },
            compactStep.text
          ));
        } else {
          wrap.appendChild(makeTrigger(
            { className: 'ptmod-sp-row-action-dot', tone, onEnter, onLeave, onClick: onClickTrigger },
            buildMoreDotsSvg()
          ));
        }
        rowEl.appendChild(wrap);
      }

      orderedRows.push(rowEl);
    }

    for (const [oldCid, oldRow] of [...unboundRowByCid.entries()]) {
      if (!desiredIds.has(oldCid)) {
        oldRow.remove();
        unboundRowByCid.delete(oldCid);
        latestRowContext.delete(oldRow);
      }
    }

    // Reconcile DOM order in place without detaching already-ordered nodes (preserves open popover anchors)
    for (let i = 0; i < orderedRows.length; i++) {
      const targetRow = orderedRows[i];
      const currentAtIdx = listEl.children?.[i] || null;
      if (currentAtIdx !== targetRow) {
        listEl.insertBefore(targetRow, currentAtIdx);
      }
    }
  }

  function restoreProjectHeader(headerEl) {
    if (!headerEl) return;
    pendingManualGesture.delete(headerEl);
    clearContainer(headerEl);
    restoreNativeIcons(headerEl);
    const surfaceEl = getProjectSurfaceEl(headerEl);
    removeAttrIfPresent(surfaceEl, 'data-ptmod-sp-project-row');
    removeAttrIfPresent(surfaceEl, 'data-ptmod-sp-project-tone');
    removeAttrIfPresent(headerEl, 'data-ptmod-sp-project-row');
    removeAttrIfPresent(headerEl, 'data-ptmod-sp-project-tone');
    decoratedHeaders.delete(headerEl);
    decoratedSurfaces.delete(surfaceEl);
    decoratedSurfaces.delete(headerEl);
    latestHeaderContext.delete(headerEl);
  }

  function restoreConversationRow(rowEl) {
    if (!rowEl) return;
    clearContainer(rowEl);
    restoreNativeIcons(rowEl);
    removeAttrIfPresent(rowEl, 'data-ptmod-sp-task-status');
    decoratedRows.delete(rowEl);
    latestRowContext.delete(rowEl);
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
      if (hasAttr(rootNode, 'data-ptmod-sp-project-row')) {
        removeAttrIfPresent(rootNode, 'data-ptmod-sp-project-row');
        removeAttrIfPresent(rootNode, 'data-ptmod-sp-project-tone');
        decoratedSurfaces.delete(rootNode);
      }
      if (typeof rootNode.querySelectorAll === 'function') {
        for (const h of rootNode.querySelectorAll('[data-testid="project-header"]')) restoreProjectHeader(h);
        for (const r of rootNode.querySelectorAll('.agy-sidebar-row')) restoreConversationRow(r);
        for (const s of rootNode.querySelectorAll('[data-ptmod-sp-project-row]')) {
          removeAttrIfPresent(s, 'data-ptmod-sp-project-row');
          removeAttrIfPresent(s, 'data-ptmod-sp-project-tone');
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
    if (!proj || proj.ignored) {
      restoreProjectHeader(headerEl);
      return;
    }

    const compactProgress = proj.compactProgress || deriveFallbackCompactProgress(proj);
    const compactGit = proj.compactGit || deriveFallbackCompactGit(proj.git);
    const dotTone = compactProgress.dotTone || getToneForStatus(proj.headlineStatus);
    const showDot = Boolean(compactProgress.visible || (proj.headlineStatus && proj.headlineStatus !== 'idle'));
    const surfaceEl = getProjectSurfaceEl(headerEl);

    // Discard any pending manual toggle gesture if this DOM node was recycled/rebound to another project
    const pending = pendingManualGesture.get(headerEl);
    if (pending && (pending.hid !== hid || pending.workspaceKey !== proj.workspaceKey)) {
      pendingManualGesture.delete(headerEl);
    }

    // Always refresh live context for hover/popover handlers without recreating DOM nodes
    latestHeaderContext.set(headerEl, { hid, proj, mappingRevision, surfaceEl });
    decoratedHeaders.add(headerEl);

    if (tintSidebarRows) {
      setAttrIfChanged(surfaceEl, 'data-ptmod-sp-project-row', 'true');
      setAttrIfChanged(surfaceEl, 'data-ptmod-sp-project-tone', dotTone);
      decoratedSurfaces.add(surfaceEl);
    } else {
      removeAttrIfPresent(surfaceEl, 'data-ptmod-sp-project-row');
      removeAttrIfPresent(surfaceEl, 'data-ptmod-sp-project-tone');
      removeAttrIfPresent(headerEl, 'data-ptmod-sp-project-row');
      removeAttrIfPresent(headerEl, 'data-ptmod-sp-project-tone');
      decoratedSurfaces.delete(surfaceEl);
      decoratedSurfaces.delete(headerEl);
    }

    const folderSvg = replaceNativeIcons ? findProjectFolderIcon(headerEl) : null;
    syncHiddenNativeNodes(headerEl, replaceNativeIcons ? [folderSvg] : []);

    // Reconcile folder icon independently of trailing badges (reacting to open/closed expand state at Frame 0)
    const isExpanded = isProjectHeaderExpanded(headerEl, surfaceEl);
    const iconSig = replaceNativeIcons ? `${showDot ? dotTone : 'plain'}|${isExpanded ? 'open' : 'closed'}` : 'off';
    const existingSlot = headerEl.querySelector('.ptmod-sp-folder-slot');
    if (!replaceNativeIcons) {
      if (existingSlot) existingSlot.remove();
    } else if (!existingSlot || existingSlot.getAttribute('data-ptmod-sp-icon-sig') !== iconSig) {
      if (existingSlot) existingSlot.remove();
      const mount = resolveVisibleInsertionPoint(headerEl, folderSvg);
      const slot = el('span', {
        className: `ptmod-sp-icon-slot ptmod-sp-folder-slot${mount.replacedInPlace ? '' : ' ptmod-sp-icon-prepended'}`,
        'data-agy-ext-root': EXT_ROOT_ID,
        'data-ptmod-sp-role': 'project-icon',
        'data-ptmod-sp-icon-sig': iconSig,
        'aria-hidden': 'true'
      }, buildFolderIconSvg(dotTone, showDot, isExpanded));
      mount.parent.insertBefore(slot, mount.before);
    }

    // Reconcile trailing compact meta independently of folder icon
    const needsWrap = Boolean((compactProgress.visible && compactProgress.text) || compactGit.visible);
    const wrapSig = needsWrap
      ? [
          compactProgress.visible ? `${compactProgress.tone}:${compactProgress.text}` : '-',
          compactGit.visible ? `${compactGit.tone}:${compactGit.iconKind}:${compactGit.text}` : '-'
        ].join('|')
      : 'off';
    const existingWrap = headerEl.querySelector('.ptmod-sp-wrap');
    if (!needsWrap) {
      if (existingWrap) existingWrap.remove();
    } else if (!existingWrap || existingWrap.getAttribute('data-ptmod-sp-wrap-sig') !== wrapSig) {
      if (existingWrap) existingWrap.remove();
      const wrap = el('span', {
        className: 'ptmod-sp-wrap',
        'data-agy-ext-root': EXT_ROOT_ID,
        'data-ptmod-sp-role': 'project-badges',
        'data-ptmod-sp-wrap-sig': wrapSig
      });

      const onEnter = () => {
        if (activeFloat?.getAttribute('data-ptmod-sp-popover') === 'true') return;
        const ctx = latestHeaderContext.get(headerEl);
        if (!ctx) return;
        mountFloat(ctx.surfaceEl, buildProjectFloatContent(ctx.hid, ctx.proj, false, ctx.mappingRevision), false);
      };
      const onLeave = () => {
        if (activeFloat?.getAttribute('data-ptmod-sp-popover') === 'true') return;
        hoverTimer = setTimeout(closeFloat, 150);
      };
      const onClick = () => {
        const ctx = latestHeaderContext.get(headerEl);
        if (!ctx) return;
        mountFloat(
          ctx.surfaceEl,
          buildProjectFloatContent(ctx.hid, ctx.proj, true, ctx.mappingRevision),
          true,
          {
            kind: 'project',
            anchorEl: headerEl,
            hid: ctx.hid,
            workspaceKey: ctx.proj.workspaceKey,
            mappingRevision: Number.isInteger(ctx.mappingRevision) ? ctx.mappingRevision : 0
          }
        );
      };

      if (compactProgress.visible && compactProgress.text) {
        const progressChild = compactProgress.text === '✓' ? buildCheckIconSvg() : compactProgress.text;
        wrap.appendChild(makeTrigger(
          { className: 'ptmod-sp-meta-item', tone: compactProgress.tone, onEnter, onLeave, onClick },
          progressChild
        ));
      }

      if (compactGit.visible) {
        const gitKids = [buildGitIconSvg(compactGit.iconKind)];
        // Strip raw Unicode pencil dingbat ('✎') so dirty count pairs cleanly with the Lucide dirty-branch SVG
        const cleanGitText = compactGit.iconKind === 'dirty'
          ? String(compactGit.text || '').replace(/^✎\s*/, '')
          : String(compactGit.text || '');
        if (cleanGitText) gitKids.push(el('span', null, cleanGitText));
        wrap.appendChild(makeTrigger(
          { className: 'ptmod-sp-git-item', tone: compactGit.tone, onEnter, onLeave, onClick },
          ...gitKids
        ));
      }

      if (wrap.children.length > 0) {
        headerEl.appendChild(wrap);
      }
    }
  }

  function renderConversationRow(rowEl, task, { tintSidebarRows, replaceNativeIcons }) {
    if (!task || !task.effectiveStatus || task.effectiveStatus === 'idle') {
      restoreConversationRow(rowEl);
      return;
    }

    const status = task.effectiveStatus;
    const tone = task.badge?.tone || getToneForStatus(status);
    const compactStep = task.compactStep || deriveFallbackCompactStep(task);
    const linkEl = rowEl.querySelector('a[href^="/c/"]');

    latestRowContext.set(rowEl, { task });
    decoratedRows.add(rowEl);

    if (tintSidebarRows) {
      setAttrIfChanged(rowEl, 'data-ptmod-sp-task-status', status);
    } else {
      removeAttrIfPresent(rowEl, 'data-ptmod-sp-task-status');
    }

    // Reconcile native hide markers against current eligible targets so newly protected wrappers unhide immediately
    if (replaceNativeIcons) {
      const leadingLinkSvg = linkEl ? findLinkLeadingNativeIcon(linkEl, rowEl) : null;
      const nativeSpinners = findNativeSpinners(rowEl);
      syncHiddenNativeNodes(rowEl, [leadingLinkSvg, ...nativeSpinners]);
    } else {
      syncHiddenNativeNodes(rowEl, []);
    }

    const onEnter = () => {
      if (activeFloat?.getAttribute('data-ptmod-sp-popover') === 'true') return;
      const ctx = latestRowContext.get(rowEl);
      if (!ctx) return;
      mountFloat(rowEl, buildTaskFloatContent(ctx.task, false), false);
    };
    const onLeave = () => {
      if (activeFloat?.getAttribute('data-ptmod-sp-popover') === 'true') return;
      hoverTimer = setTimeout(closeFloat, 150);
    };
    const onClick = () => {
      const ctx = latestRowContext.get(rowEl);
      if (!ctx) return;
      mountFloat(
        rowEl,
        buildTaskFloatContent(ctx.task, true),
        true,
        {
          kind: 'task',
          anchorEl: rowEl,
          conversationId: ctx.task.conversationId || ctx.task.taskKey,
          workspaceKey: ctx.task.workspaceKey || ''
        }
      );
    };

    // Reconcile leading status icon independently of trailing step text so live 1/4 -> 2/4 updates never restart the running SVG animation
    const iconSig = replaceNativeIcons ? `${status}|${tone}` : 'off';
    const existingIcon = rowEl.querySelector('.ptmod-sp-task-icon');
    if (!replaceNativeIcons) {
      if (existingIcon) existingIcon.remove();
    } else if (!existingIcon || existingIcon.parentNode !== rowEl || existingIcon.getAttribute('data-ptmod-sp-icon-sig') !== iconSig) {
      if (existingIcon) existingIcon.remove();
      // Mount directly as leading flex child of rowEl (outside a[href^="/c/"] and any hidden wrapper)
      // so inner link layout / stretched-link overlays can never push the icon over the title text.
      const iconSlot = el('span', {
        className: `ptmod-sp-icon-slot ptmod-sp-task-icon ptmod-sp-tone-${tone}`,
        'data-agy-ext-root': EXT_ROOT_ID,
        'data-ptmod-sp-role': 'task-icon',
        'data-ptmod-sp-icon-sig': iconSig,
        onMouseenter: onEnter,
        onMouseleave: onLeave
      }, buildTaskStatusSvg(status, 14));

      rowEl.insertBefore(iconSlot, rowEl.firstChild);
    }

    // Reconcile trailing step/action trigger independently of leading icon
    const wrapSig = [
      replaceNativeIcons ? '1' : '0',
      status,
      tone,
      compactStep.visible ? `${compactStep.tone || tone}:${compactStep.text}` : '-'
    ].join('|');
    const existingWrap = rowEl.querySelector('.ptmod-sp-row-wrap');
    if (!existingWrap || existingWrap.parentNode !== rowEl || existingWrap.getAttribute('data-ptmod-sp-wrap-sig') !== wrapSig) {
      if (existingWrap) existingWrap.remove();
      const wrap = el('span', {
        className: 'ptmod-sp-row-wrap',
        'data-agy-ext-root': EXT_ROOT_ID,
        'data-ptmod-sp-role': 'task-badge',
        'data-ptmod-sp-wrap-sig': wrapSig
      });

      if (compactStep.visible && compactStep.text) {
        const kids = [];
        if (!replaceNativeIcons) kids.push(buildTaskStatusSvg(status, 12));
        kids.push(compactStep.text);
        wrap.appendChild(makeTrigger(
          { className: 'ptmod-sp-step', tone: compactStep.tone || tone, onEnter, onLeave, onClick },
          ...kids
        ));
      } else if (!replaceNativeIcons) {
        wrap.appendChild(makeTrigger(
          { className: 'ptmod-sp-step-icon-only', tone, onEnter, onLeave, onClick },
          buildTaskStatusSvg(status, 13)
        ));
      } else {
        wrap.appendChild(makeTrigger(
          { className: 'ptmod-sp-row-action-dot', tone, onEnter, onLeave, onClick },
          buildMoreDotsSvg()
        ));
      }

      if (wrap.children.length > 0) {
        rowEl.appendChild(wrap);
      }
    }
  }

  function validateActiveFloat(snapshot) {
    if (!activeFloat || !activeFloatTarget) return;
    const anchor = activeFloatTarget.anchorEl;
    if (anchor && doc.body && typeof doc.body.contains === 'function' && !doc.body.contains(anchor)) {
      closeFloat();
      return;
    }
    if (activeFloatTarget.kind === 'project') {
      if (anchor) {
        const liveHid = anchor.getAttribute?.('data-ptmod-sp-hid') || '';
        if (!anchor.matches?.('[data-testid="project-header"]') || liveHid !== activeFloatTarget.hid) {
          closeFloat();
          return;
        }
      }
      const current = snapshot?.headersByHid?.[activeFloatTarget.hid];
      if (!current || current.ignored || current.workspaceKey !== activeFloatTarget.workspaceKey) {
        closeFloat();
      } else if (Number.isInteger(snapshot?.mappingRevision)) {
        activeFloatTarget.mappingRevision = snapshot.mappingRevision;
      }
    } else if (activeFloatTarget.kind === 'task') {
      if (anchor) {
        const liveCid = extractConvIdFromRow(anchor);
        if (!liveCid || liveCid !== activeFloatTarget.conversationId) {
          closeFloat();
          return;
        }
      }
      const current = snapshot?.tasksByConversationId?.[activeFloatTarget.conversationId];
      if (!current || current.workspaceKey !== activeFloatTarget.workspaceKey) {
        closeFloat();
      }
    }
  }

  function settleGesturesAndAutoCollapse() {
    if (disposed || isRendering || !lastSnapshot) return;
    const snapshot = lastSnapshot;
    const headersByHid = snapshot.headersByHid || {};
    const nowMs = now();

    // 1. Confirm pending manual toggle gestures AFTER mutation delivery (guards against same-node recycling before HID refresh)
    for (const [headerEl, gesture] of [...pendingManualGesture.entries()]) {
      if ((nowMs - gesture.atMs) > 1000) {
        pendingManualGesture.delete(headerEl);
        continue;
      }
      if (doc.body && typeof doc.body.contains === 'function' && !doc.body.contains(headerEl)) {
        pendingManualGesture.delete(headerEl);
        continue;
      }
      if (!headerEl.matches?.('[data-testid="project-header"]')) {
        pendingManualGesture.delete(headerEl);
        continue;
      }
      const liveHid = headerEl.getAttribute?.('data-ptmod-sp-hid') || '';
      const liveProj = liveHid ? headersByHid[liveHid] : null;
      const ctx = latestHeaderContext.get(headerEl);
      if (
        liveHid !== gesture.hid
        || !liveProj
        || liveProj.ignored
        || liveProj.workspaceKey !== gesture.workspaceKey
        || liveProj.headlineStatus !== 'completed'
        || (ctx && (ctx.hid !== gesture.hid || ctx.proj?.workspaceKey !== gesture.workspaceKey))
      ) {
        pendingManualGesture.delete(headerEl);
        continue;
      }

      const nowExpanded = isProjectHeaderExpanded(headerEl, getProjectSurfaceEl(headerEl));
      if (nowExpanded !== gesture.prevExpanded) {
        if (nowExpanded) {
          userExpandedCompleted.add(gesture.workspaceKey);
        } else {
          userExpandedCompleted.delete(gesture.workspaceKey);
        }
        collapseAttemptsByKey.delete(gesture.workspaceKey);
        pendingManualGesture.delete(headerEl);
      }
    }

    // 2. Guarded auto-collapse for expanded completed project directories
    if (snapshot.settings?.autoCollapseCompletedProjects === false) return;
    if (hasBlockingOverlay()) return;

    const activeCid = getActiveConversationId();
    const activeWorkspaceKey = activeCid
      ? (snapshot.conversationWorkspaceById?.[activeCid] || snapshot.tasksByConversationId?.[activeCid]?.workspaceKey || '')
      : '';

    const headers = doc.querySelectorAll('[data-testid="project-header"]');
    for (const headerEl of headers) {
      const hid = headerEl.getAttribute?.('data-ptmod-sp-hid') || '';
      const proj = hid ? headersByHid[hid] : null;
      if (!proj || proj.ignored || proj.headlineStatus !== 'completed') continue;
      if (!isProjectHeaderExpanded(headerEl, getProjectSurfaceEl(headerEl))) continue;
      if (userExpandedCompleted.has(proj.workspaceKey)) continue;
      if (activeWorkspaceKey && proj.workspaceKey === activeWorkspaceKey) continue;
      const pending = pendingManualGesture.get(headerEl);
      if (pending && (nowMs - pending.atMs) <= 1000) continue;

      const att = collapseAttemptsByKey.get(proj.workspaceKey);
      if (att && (att.count >= 2 || (nowMs - att.lastAtMs) < 2000)) continue;

      collapseAttemptsByKey.set(proj.workspaceKey, {
        count: (att?.count || 0) + 1,
        lastAtMs: nowMs
      });

      isProgrammaticCollapse = true;
      try {
        if (typeof headerEl.click === 'function') {
          headerEl.click();
        }
      } finally {
        isProgrammaticCollapse = false;
      }
    }
  }

  function scheduleDeferredCollapseSettlement() {
    if (disposed || !lastSnapshot) return;
    if (settleTimer !== null) return;
    settleTimer = scheduleTimeout(() => {
      settleTimer = null;
      settleGesturesAndAutoCollapse();
    }, 0);
    settleTimer?.unref?.();
  }

  function renderDOM() {
    if (disposed || !lastSnapshot) return;
    isRendering = true;
    try {
      const snapshot = lastSnapshot;
      validateActiveFloat(snapshot);
      const mappingRevision = Number.isInteger(snapshot.mappingRevision) ? snapshot.mappingRevision : 0;
      const tintSidebarRows = snapshot.settings?.tintSidebarRows !== false;
      const replaceNativeIcons = snapshot.settings?.replaceNativeIcons !== false;
      const visualOpts = { tintSidebarRows, replaceNativeIcons };
      ensureStyle();

      // Track project completion transitions so leaving 'completed' clears manual-expand exemptions and retry caps
      const headersByHid = snapshot.headersByHid || {};
      for (const proj of Object.values(headersByHid)) {
        if (!proj?.workspaceKey) continue;
        if (proj.headlineStatus !== 'completed') {
          userExpandedCompleted.delete(proj.workspaceKey);
          collapseAttemptsByKey.delete(proj.workspaceKey);
        }
        prevProjectStatusByKey.set(proj.workspaceKey, proj.headlineStatus || 'idle');
      }

      // Mount / reconcile top pinned box for directoryless conversations above folder projects
      renderUnboundBox(snapshot, visualOpts);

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
          removeAttrIfPresent(surface, 'data-ptmod-sp-project-row');
          removeAttrIfPresent(surface, 'data-ptmod-sp-project-tone');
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

      // Prune & restore any tracked nodes that detached OR lost their host role selector (e.g. data-testid recycled to placeholder)
      if (doc.body && typeof doc.body.contains === 'function') {
        for (const h of [...decoratedHeaders]) {
          if (!doc.body.contains(h) || !h.matches?.('[data-testid="project-header"]')) {
            restoreProjectHeader(h);
          }
        }
        for (const s of [...decoratedSurfaces]) {
          if (!doc.body.contains(s)) {
            removeAttrIfPresent(s, 'data-ptmod-sp-project-row');
            removeAttrIfPresent(s, 'data-ptmod-sp-project-tone');
            decoratedSurfaces.delete(s);
          }
        }
        for (const r of [...decoratedRows]) {
          if (!doc.body.contains(r) || !r.matches?.('.agy-sidebar-row')) {
            restoreConversationRow(r);
          }
        }
      }
    } finally {
      isRendering = false;
    }
    scheduleDeferredCollapseSettlement();
  }

  function applySnapshot(snapshot) {
    if (disposed || !snapshot) return;
    // Renew watchdog strictly on Sidecar snapshot receipt (never on DOM repaints)
    heartbeat();
    lastSnapshot = snapshot;

    // Close open popover immediately if its bound target or anchor changed or disappeared
    validateActiveFloat(snapshot);

    renderDOM();
  }

  function isOwnedNode(node) {
    if (!node || typeof node !== 'object') return false;
    if (node.getAttribute?.('data-agy-ext-root') === EXT_ROOT_ID) return true;
    if (node.getAttribute?.('id') === STYLE_ID) return true;
    if (node.closest?.(`[data-agy-ext-root="${EXT_ROOT_ID}"]`)) return true;
    return false;
  }

  function getSidebarRoot() {
    const explicit = doc.querySelector?.(SIDEBAR_ROOT_SELECTOR);
    if (explicit) return explicit;
    const anchor = doc.querySelector?.(SIDEBAR_ANCHOR_SELECTOR);
    return anchor?.closest?.('[role="navigation"],nav,aside') || anchor?.parentElement || null;
  }

  function nodeMatchesOrContainsSidebar(n) {
    if (!n || typeof n !== 'object') return false;
    if (n.matches?.(SIDEBAR_ROOT_SELECTOR) || n.querySelector?.(SIDEBAR_ROOT_SELECTOR)) return true;
    if (n.matches?.(SIDEBAR_ANCHOR_SELECTOR) || n.querySelector?.(SIDEBAR_ANCHOR_SELECTOR)) return true;
    if (decoratedHeaders.has(n) || decoratedRows.has(n) || decoratedSurfaces.has(n)) return true;
    if (n.matches?.('[data-testid="project-header"], .agy-sidebar-row, [data-ptmod-sp-project-row]')) return true;
    if (n.querySelector?.('[data-testid="project-header"], .agy-sidebar-row, [data-ptmod-sp-project-row]')) return true;
    return false;
  }

  function isRelevantMutationRecord(r) {
    if (!r) return false;
    if (isOwnedNode(r.target)) return false;
    const added = Array.from(r.addedNodes || []);
    const removed = Array.from(r.removedNodes || []);
    const nonOwned = [...added, ...removed].filter((n) => !isOwnedNode(n));
    if (added.length > 0 || removed.length > 0) {
      if (nonOwned.length === 0) return false;
    }
    const sidebarRoot = getSidebarRoot();
    if (sidebarRoot) {
      const targetInSidebar = r.target === sidebarRoot || sidebarRoot.contains?.(r.target);
      if (!targetInSidebar) {
        const affectsSidebar = nonOwned.some((n) =>
          n === sidebarRoot
          || n.contains?.(sidebarRoot)
          || decoratedHeaders.has(n)
          || decoratedRows.has(n)
          || decoratedSurfaces.has(n)
        );
        if (!affectsSidebar) return false;
      }
      return true;
    }
    if (r.type === 'childList') {
      return nonOwned.some(nodeMatchesOrContainsSidebar);
    }
    return nodeMatchesOrContainsSidebar(r.target);
  }

  function onDocGestureCapture(ev) {
    if (disposed || isProgrammaticCollapse || !isTrustedUserEvent(ev)) return;
    if (ev.type === 'keydown' && ev.key !== 'Enter' && ev.key !== ' ') return;
    const target = ev?.target || null;
    if (!target || isInsideProtectedSubtree(target)) return;
    const headerEl = target.closest?.('[data-testid="project-header"]');
    if (!headerEl || isNestedInteractiveInsideHeader(target, headerEl)) return;
    const ctx = latestHeaderContext.get(headerEl);
    const liveHid = headerEl.getAttribute?.('data-ptmod-sp-hid') || '';
    if (!ctx || !liveHid || liveHid !== ctx.hid || ctx.proj?.headlineStatus !== 'completed' || ctx.proj?.ignored) return;

    const nowMs = now();
    const existing = pendingManualGesture.get(headerEl);
    if (
      ev.type === 'click'
      && existing
      && existing.fromKey
      && existing.hid === liveHid
      && existing.workspaceKey === ctx.proj.workspaceKey
      && (nowMs - existing.atMs) <= 150
    ) {
      scheduleDeferredCollapseSettlement();
      return;
    }
    pendingManualGesture.set(headerEl, {
      hid: liveHid,
      workspaceKey: ctx.proj.workspaceKey,
      prevExpanded: isProjectHeaderExpanded(headerEl, ctx.surfaceEl),
      atMs: nowMs,
      fromKey: ev.type === 'keydown'
    });
    scheduleDeferredCollapseSettlement();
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

  doc.addEventListener('click', onDocGestureCapture, true);
  doc.addEventListener('keydown', onDocGestureCapture, true);
  doc.addEventListener('click', onDocClick);

  if (typeof globalObj.MutationObserver === 'function' && doc.body) {
    observer = new globalObj.MutationObserver((records) => {
      if (disposed || isRendering || !lastSnapshot) return;
      const relevantRecs = Array.from(records || []).filter(isRelevantMutationRecord);
      if (relevantRecs.length === 0) return;
      for (const rec of relevantRecs) {
        for (const removed of Array.from(rec?.removedNodes || [])) {
          if (removed && !isOwnedNode(removed)) restoreSubtree(removed);
        }
      }
      // Reconcile synchronously in the MutationObserver microtask BEFORE browser paint
      // so scrolled-in, expanded, collapsed, and recycled virtualizer rows render at Frame 0 with zero flash.
      renderDOM();
    });
    try {
      observer.observe(doc.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['data-ptmod-sp-hid', 'data-testid', 'role', 'aria-label', 'data-agy-original-aria-label', 'aria-expanded', 'data-state', 'href']
      });
    } catch {}
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    closeFloat();
    if (settleTimer !== null) {
      cancelTimeout(settleTimer);
      settleTimer = null;
    }
    if (watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
    if (observer) {
      try { observer.disconnect(); } catch {}
      observer = null;
    }
    doc.removeEventListener('click', onDocGestureCapture, true);
    doc.removeEventListener('keydown', onDocGestureCapture, true);
    doc.removeEventListener('click', onDocClick);
    removeUnboundBox();
    userExpandedCompleted.clear();
    pendingManualGesture.clear();
    prevProjectStatusByKey.clear();
    collapseAttemptsByKey.clear();
    for (const h of [...decoratedHeaders]) {
      restoreProjectHeader(h);
      h.removeAttribute?.('data-ptmod-sp-hid');
    }
    for (const s of [...decoratedSurfaces]) {
      removeAttrIfPresent(s, 'data-ptmod-sp-project-row');
      removeAttrIfPresent(s, 'data-ptmod-sp-project-tone');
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
