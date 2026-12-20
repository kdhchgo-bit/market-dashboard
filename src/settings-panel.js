import { measureBrowserStorage } from './storage-quota.js';
import { formatUserError, stripErrorNoise } from './error-format.js';

function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

const SECRET_GROUPS = Object.freeze([
  {
    id: 'kiwoom',
    title: '키움 (Kiwoom)',
    description: '국내 주식(코스피·코스닥) 분봉 차트, 실시간 체결 및 10호가 조회에 사용합니다.',
    fields: [
      { key: 'kiwoomAppKey', label: '키움 App Key' },
      { key: 'kiwoomSecretKey', label: '키움 Secret Key' },
    ],
  },
  {
    id: 'alpaca',
    title: 'Alpaca',
    description: '미국 주식 분봉 차트와 실시간 체결 조회에 사용합니다. (IEX 무료 / SIP 유료)',
    fields: [
      { key: 'alpacaKeyId', label: 'Alpaca Key ID' },
      { key: 'alpacaSecretKey', label: 'Alpaca Secret Key' },
    ],
    hasFeed: true,
  },
  {
    id: 'databento',
    title: 'Databento',
    description: '미국 주식 Nasdaq TotalView 10호가(MBP-10) 실시간 구독에 사용합니다.',
    fields: [
      { key: 'databentoApiKey', label: 'Databento API Key' },
    ],
  },
]);

const SECRET_KEYS = Object.freeze(
  SECRET_GROUPS.flatMap(group => group.fields.map(field => field.key)),
);

const ALPACA_FEEDS = Object.freeze([
  { value: 'iex', label: 'IEX (무료)' },
  { value: 'sip', label: 'SIP (유료)' },
]);

const DESKTOP_OPTIONS = Object.freeze([
  { key: 'closeToTray', label: '창 닫을 때 트레이로 최소화' },
  { key: 'desktopNotifications', label: 'Windows 알림 표시' },
  { key: 'autoStart', label: 'Windows 시작 시 자동 실행' },
]);

const NAV_ITEMS = Object.freeze([
  { id: 'secrets', label: 'API 키' },
  { id: 'datadir', label: '데이터 폴더' },
  { id: 'appinfo', label: '앱 정보' },
  { id: 'desktop', label: '데스크톱' },
  { id: 'storage', label: '저장 용량' },
]);

const STYLE_ATTR = 'data-settings-panel-style';
const PANEL_CSS = `
.settings-overlay{position:fixed;inset:0;z-index:96;display:flex;justify-content:flex-end;background:rgba(8,11,17,.62);backdrop-filter:blur(2px)}
.settings-drawer{width:min(520px,100vw);max-width:100%;height:100%;max-height:100vh;overflow:hidden;display:flex;flex-direction:column;background:var(--panel,#141b25);color:var(--text,#e8edf5);border-left:1px solid var(--border,#2b3440);box-shadow:var(--ui-shadow-lg,-12px 0 32px rgba(0,0,0,.5));box-sizing:border-box}
.settings-head{flex:0 0 auto;position:sticky;top:0;z-index:var(--ui-z-sticky,2);display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;background:var(--panel,#141b25);border-bottom:1px solid var(--border,#2b3440)}
.settings-head h2{margin:0;font-size:15px;font-weight:600;color:var(--text,#e8edf5)}
.settings-nav{flex:0 0 auto;display:flex;align-items:center;gap:4px;padding:8px 16px;background:var(--panel,#141b25);border-bottom:1px solid var(--border,#2b3440);overflow-x:auto;scrollbar-width:none}
.settings-nav::-webkit-scrollbar{display:none}
.settings-drawer .settings-nav .settings-nav-btn{flex:0 0 auto;height:28px;padding:0 10px;border:1px solid transparent;border-radius:var(--ui-radius-md,6px);background:transparent;box-shadow:none;color:var(--muted,#aeb9c8);font-size:12px;font-weight:500;line-height:1;white-space:nowrap;cursor:pointer}
.settings-drawer .settings-nav .settings-nav-btn:hover{background:var(--ui-bg-hover,rgba(255,255,255,.045));color:var(--text,#e8edf5)}
.settings-drawer .settings-nav .settings-nav-btn[aria-current="true"]{background:var(--ui-bg-active,rgba(247,191,105,.12));border-color:var(--border,#2b3440);color:var(--text,#e8edf5);font-weight:600}
.settings-body{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;display:flex;flex-direction:column;align-items:stretch;gap:16px;padding:16px;box-sizing:border-box;scrollbar-width:thin;scrollbar-color:var(--sb-thumb,var(--border,#2b3440)) transparent}
.settings-drawer .settings-section{display:flex;flex-direction:column;align-items:stretch;gap:12px;width:100%;padding:16px;margin:0;border:1px solid var(--border,#2b3440);border-radius:var(--ui-radius-lg,8px);background:var(--surface,#171e28);box-sizing:border-box;scroll-margin-top:12px}
.settings-drawer .settings-section[aria-busy="true"]{opacity:.85}
.settings-drawer .settings-section[data-settings-section="secrets"]{padding:0;border:0;background:transparent;border-radius:0;gap:12px}
.settings-drawer .settings-section[data-settings-section="secrets"]>h3{padding:0 2px}
.settings-drawer .settings-section[data-settings-section="secrets"] .settings-group{padding:16px;background:var(--surface,#171e28);border-radius:var(--ui-radius-lg,8px);gap:12px}
.settings-drawer .settings-section[data-settings-section="secrets"] .settings-group-head{border-bottom:0;padding-bottom:0}
.settings-drawer .settings-section[data-settings-section="secrets"] .settings-secret-controls input,.settings-drawer .settings-section[data-settings-section="secrets"] .settings-secret-toggle{background:var(--panel,#141b25)}
.settings-drawer .settings-section h3{margin:0;font-size:14px;font-weight:600;color:var(--text,#e8edf5)}
.settings-drawer form,.settings-drawer .settings-checks{display:flex;flex-direction:column;align-items:stretch;gap:12px;width:100%;margin:0;box-sizing:border-box}
.settings-drawer .settings-group{display:flex;flex-direction:column;align-items:stretch;gap:10px;width:100%;padding:12px;margin:0;border:1px solid var(--border,#2b3440);border-radius:var(--ui-radius-md,6px);background:var(--panel,#141b25);box-sizing:border-box}
.settings-drawer .settings-group-head{display:flex;flex-direction:column;gap:4px;padding-bottom:8px;border-bottom:1px solid var(--line,#222b37)}
.settings-drawer .settings-group-title{font-size:13px;font-weight:600;color:var(--text,#e8edf5)}
.settings-drawer .settings-group-desc{margin:0;font-size:12px;line-height:1.45;color:var(--muted,#aeb9c8)}
.settings-drawer .settings-warning{padding:10px 12px;border-radius:var(--ui-radius-md,6px);border:1px solid var(--ui-bad-border,#b42345);background:var(--ui-bad-bg,#3a1a24);color:var(--ui-bad-text,#ff9db0);font-size:12.5px;line-height:1.5}
.settings-drawer .settings-secret-row{display:flex;flex-direction:column;align-items:stretch;gap:6px;width:100%}
.settings-drawer .settings-secret-meta{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;font-size:12px}
.settings-drawer .settings-secret-meta label{display:inline-flex;align-items:center;margin:0;font-size:12px;font-weight:500;color:var(--text,#e8edf5)}
.settings-drawer .settings-badge{display:inline-flex;align-items:center;padding:2px 8px;border-radius:10px;font-size:11px;font-weight:600;line-height:1.2;white-space:nowrap}
.settings-drawer .settings-badge[data-configured="true"]{color:var(--ui-ok-text,#5fd3c0);background:var(--ui-ok-bg,#12302d)}
.settings-drawer .settings-badge[data-configured="false"]{color:var(--muted,#aeb9c8);background:var(--ui-neutral-bg,#252f3c)}
.settings-drawer .settings-secret-controls{display:flex;align-items:center;gap:8px;flex-wrap:nowrap;width:100%}
.settings-drawer .settings-secret-controls input{flex:1 1 auto;min-width:0;width:100%;height:30px;padding:0 10px;border:1px solid var(--border,#2b3440);border-radius:var(--ui-radius-md,6px);background:var(--surface,#171e28);color:var(--text,#e8edf5);font-size:12.5px;box-sizing:border-box}
.settings-drawer .settings-secret-toggle{flex:0 0 auto;height:30px;padding:0 10px;border:1px solid var(--border,#2b3440);border-radius:var(--ui-radius-md,6px);background:var(--surface,#171e28);color:var(--muted,#aeb9c8);font-size:12px;white-space:nowrap;cursor:pointer}
.settings-drawer .settings-secret-toggle:hover:not(:disabled){color:var(--text,#e8edf5);border-color:var(--ui-border-hover,#62738b)}
.settings-drawer .settings-secret-toggle[aria-pressed="true"],.settings-drawer .settings-section[data-settings-section="secrets"] .settings-secret-toggle[aria-pressed="true"]{color:var(--accent-text,var(--text,#e8edf5));background:var(--accent-soft,var(--ui-bg-active,rgba(41,98,255,.16)));border-color:var(--accent-border,var(--border,#2b3440))}
.settings-drawer .settings-secret-delete{flex:0 0 auto;height:30px;padding:0 10px;white-space:nowrap}
.settings-drawer .settings-secret-delete[data-configured="false"]{display:none}
.settings-confirm-bar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:6px 8px;border-radius:var(--ui-radius-md,6px);background:var(--ui-bad-subtle-bg,#2a1b22);border:1px solid var(--ui-bad-subtle-border,#7f2d42);font-size:12px;color:var(--ui-bad-text,#ffd0da)}
.settings-confirm-bar span{margin-right:auto}
.settings-drawer .settings-confirm-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;width:100%;padding:8px 10px;border-radius:var(--ui-radius-md,6px);background:var(--ui-bad-subtle-bg,#2a1b22);border:1px solid var(--ui-bad-subtle-border,#7f2d42);font-size:12px;color:var(--ui-bad-text,#ffd0da);box-sizing:border-box}
.settings-drawer .settings-confirm-bar span{margin-right:auto}
.settings-drawer .settings-field-row{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;padding-top:4px;font-size:12.5px}
.settings-drawer .settings-field-row label{flex:0 0 auto;margin:0;color:var(--text,#e8edf5);font-size:12.5px;font-weight:500}
.settings-drawer .settings-field-row select{flex:0 1 180px;min-width:140px;height:30px;padding:0 8px;border:1px solid var(--border,#2b3440);border-radius:var(--ui-radius-md,6px);background:var(--surface,#171e28);color:var(--text,#e8edf5);font-size:12.5px;box-sizing:border-box}
.settings-drawer .settings-path-row{display:flex;align-items:center;gap:8px;width:100%;flex-wrap:nowrap}
.settings-drawer .settings-path{flex:1 1 auto;min-width:0;min-height:30px;padding:6px 10px;border:1px solid var(--border,#2b3440);border-radius:var(--ui-radius-md,6px);background:var(--ui-code-bg,#0c121a);color:var(--text,#e8edf5);font:12px/1.45 var(--ui-font-mono,'Cascadia Code',Consolas,monospace);overflow-wrap:anywhere;user-select:text;box-sizing:border-box}
.settings-drawer .settings-path-actions{display:flex;align-items:center;gap:8px;flex:0 0 auto}
.settings-drawer .settings-check-list{display:flex;flex-direction:column;align-items:stretch;gap:4px;width:100%}
.settings-drawer .settings-check{display:flex;align-items:center;justify-content:flex-start;gap:8px;width:100%;min-height:30px;padding:4px 8px;margin:0;border-radius:var(--ui-radius-md,6px);font-size:13px;color:var(--text,#e8edf5);cursor:pointer;box-sizing:border-box}
.settings-drawer .settings-check:hover:not([data-disabled="true"]){background:var(--ui-bg-hover,rgba(255,255,255,.045))}
.settings-drawer .settings-check input{flex:0 0 auto;width:auto;height:auto;margin:0;accent-color:var(--accent,#f7bf69)}
.settings-drawer .settings-check[data-disabled="true"]{opacity:.55;cursor:not-allowed}
.settings-drawer .settings-web-notice{padding:9px 12px;border-radius:var(--ui-radius-md,6px);border:1px solid var(--ui-warn-border,rgba(247,191,105,.45));background:var(--ui-warn-bg,rgba(247,191,105,.14));color:var(--text,#e8edf5);font-size:12px;line-height:1.5}
.settings-drawer .settings-form-footer{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;padding-top:4px}
.settings-drawer .settings-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex:0 0 auto;flex-wrap:wrap}
.settings-drawer button{height:30px;padding:0 12px;font-size:12.5px;line-height:1;white-space:nowrap;box-sizing:border-box}
.settings-drawer button[aria-expanded="true"]{background:var(--accent-soft,var(--ui-bg-active,rgba(41,98,255,.16)));border-color:var(--accent-border,var(--accent,#2962ff));color:var(--accent-text,var(--accent,#2962ff))}
.settings-drawer button:focus-visible,.settings-drawer input:focus-visible,.settings-drawer select:focus-visible,.settings-drawer code:focus-visible,.settings-drawer .settings-license-viewer:focus-visible{outline:2px solid var(--accent,#f7bf69);outline-offset:1px}
.settings-drawer .settings-status{flex:1 1 auto;min-width:0;margin:0;min-height:1.2em;font-size:12px;line-height:1.4;color:var(--muted,#aeb9c8)}
.settings-drawer .settings-status[data-kind="error"]{color:var(--ui-bad-text,#ff9db0)}
.settings-drawer .settings-status[data-kind="success"]{color:var(--ui-ok-text,#5fd3c0)}
.settings-drawer .settings-status[data-kind="loading"]{color:var(--accent-text,var(--accent,#f7bf69))}
.settings-drawer .settings-danger{border-color:var(--ui-bad-subtle-border,#7f2d42);color:var(--ui-bad-text,#ff9db0)}
.settings-drawer .settings-danger:hover:not(:disabled){border-color:var(--ui-bad-border,#b42345)}
.settings-drawer .settings-storage-summary{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12.5px;font-variant-numeric:tabular-nums;color:var(--text,#e8edf5)}
.settings-drawer .settings-storage-bar{height:8px;border-radius:4px;background:var(--ui-code-bg,#0c121a);border:1px solid var(--border,#2b3440);overflow:hidden}
.settings-drawer .settings-storage-fill{height:100%;width:0%;background:var(--accent,#f7bf69);transition:width .2s ease}
.settings-drawer .settings-storage-fill[data-over="true"]{background:var(--ui-bad-border,#b42345)}
.settings-drawer .settings-storage-warning{padding:9px 12px;border-radius:var(--ui-radius-md,6px);border:1px solid var(--ui-warn-border,rgba(247,191,105,.45));background:var(--ui-warn-bg,rgba(247,191,105,.14));color:var(--text,#e8edf5);font-size:12px;line-height:1.5}
.settings-drawer .settings-storage-warning[data-level="error"]{border-color:var(--ui-bad-border,#b42345);background:var(--ui-bad-bg,#3a1a24);color:var(--ui-bad-text,#ff9db0)}
.settings-drawer .settings-app-meta{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:13px}
.settings-drawer .settings-app-name{font-weight:700;color:var(--text,#e8edf5)}
.settings-drawer .settings-app-version{font-family:var(--ui-font-mono,'Cascadia Code',Consolas,monospace);font-size:12px;color:var(--accent-text,var(--accent,#f7bf69))}
.settings-drawer .settings-unsigned-notice{padding:10px 12px;border-radius:var(--ui-radius-md,6px);border:1px solid var(--ui-warn-border,rgba(247,191,105,.45));background:var(--ui-warn-bg,rgba(247,191,105,.12));color:var(--text,#e8edf5);font-size:12px;line-height:1.55}
.settings-drawer .settings-license-summary{margin:0;padding-left:16px;font-size:12px;line-height:1.55;color:var(--muted,#aeb9c8)}
.settings-drawer .settings-license-viewer{margin:0;padding:10px;max-height:240px;overflow:auto;border:1px solid var(--border,#2b3440);border-radius:var(--ui-radius-md,6px);background:var(--ui-code-bg,#0c121a);color:var(--text,#e8edf5);font:11.5px/1.45 var(--ui-font-mono,'Cascadia Code',Consolas,monospace);white-space:pre-wrap;word-break:break-word;scrollbar-width:thin;scrollbar-color:var(--sb-thumb,var(--border,#2b3440)) transparent}
.settings-drawer .settings-storage-list{display:flex;flex-direction:column;gap:0;border:1px solid var(--line,#222b37);border-radius:var(--ui-radius-md,6px);background:var(--panel,#141b25);overflow:hidden}
.settings-drawer .settings-storage-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:7px 10px;font-size:12px;color:var(--muted,#aeb9c8);border-top:1px solid var(--line,#222b37);font-variant-numeric:tabular-nums}
.settings-drawer .settings-storage-row:first-child{border-top:0}
.settings-drawer .settings-storage-row span:last-child{color:var(--text,#e8edf5);text-align:right;white-space:nowrap}
.settings-drawer .settings-storage-controls{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;flex-wrap:nowrap;font-size:12.5px}
.settings-drawer .settings-storage-controls label{flex:0 0 auto;margin:0;color:var(--text,#e8edf5);font-size:12.5px;white-space:nowrap}
.settings-drawer .settings-storage-control-group{display:flex;align-items:center;gap:8px;flex:0 0 auto}
.settings-drawer .settings-storage-controls input{width:80px;height:30px;padding:0 8px;border:1px solid var(--border,#2b3440);border-radius:var(--ui-radius-md,6px);background:var(--panel,#141b25);color:var(--text,#e8edf5);font-size:12.5px;font-variant-numeric:tabular-nums;box-sizing:border-box}
@media (max-width:540px){.settings-body{padding:12px;gap:12px}.settings-head{padding:10px 12px}.settings-nav{padding:6px 12px}.settings-drawer .settings-section{padding:12px}.settings-drawer .settings-path-row,.settings-drawer .settings-storage-controls{flex-wrap:wrap}}
`;

let instanceCounter = 0;

function noopHandle() {
  return {
    open() {},
    close() {},
    toggle() { return false; },
    isOpen() { return false; },
    refresh() { return Promise.resolve(null); },
    destroy() {},
  };
}

function makeEl(doc, tag, { className, text, attrs } = {}) {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = String(text);
  if (attrs) {
    for (const [name, value] of Object.entries(attrs)) {
      if (value !== undefined && value !== null) {
        el.setAttribute(name, String(value));
      }
    }
  }
  return el;
}

function ensureStyle(doc) {
  if (!doc?.head) return null;
  let styleEl = doc.head.querySelector?.(`style[${STYLE_ATTR}]`) || null;
  if (!styleEl) {
    styleEl = doc.createElement('style');
    styleEl.setAttribute(STYLE_ATTR, '0');
    styleEl.textContent = PANEL_CSS;
    doc.head.appendChild(styleEl);
  }
  const count = Number(styleEl.getAttribute(STYLE_ATTR) || '0') + 1;
  styleEl.setAttribute(STYLE_ATTR, String(count));
  return styleEl;
}

function releaseStyle(styleEl) {
  if (!styleEl) return;
  const count = Number(styleEl.getAttribute(STYLE_ATTR) || '1') - 1;
  if (count <= 0) {
    styleEl.remove?.();
  } else {
    styleEl.setAttribute(STYLE_ATTR, String(count));
  }
}

function normalizeFeed(value) {
  return value === 'sip' ? 'sip' : 'iex';
}

function isConfiguredEntry(entry) {
  return typeof entry === 'boolean' || (Boolean(entry) && typeof entry === 'object');
}

function readConfiguredFlag(source, key) {
  if (!source || typeof source !== 'object') return false;
  const entry = source[key];
  if (typeof entry === 'boolean') return entry;
  if (entry && typeof entry === 'object') {
    return Boolean(entry.saved ?? entry.configured ?? entry.set ?? entry.hasValue);
  }
  return false;
}

function resolveFieldConfigured(map, data, fieldKey, groupId) {
  const sources = data !== map ? [map, data] : [map];
  for (const key of [fieldKey, groupId]) {
    for (const source of sources) {
      if (source && typeof source === 'object' && Object.hasOwn(source, key) && isConfiguredEntry(source[key])) {
        return readConfiguredFlag(source, key);
      }
    }
  }
  return false;
}

function parseSecretsStatus(reply) {
  const data = reply && typeof reply === 'object' ? reply : {};
  const map = (data.configured && typeof data.configured === 'object' && data.configured)
    || (data.keys && typeof data.keys === 'object' && data.keys)
    || (data.status && typeof data.status === 'object' && data.status)
    || data;
  const configured = {};
  for (const group of SECRET_GROUPS) {
    for (const field of group.fields) {
      configured[field.key] = resolveFieldConfigured(map, data, field.key, group.id);
    }
  }
  const feedRaw = data.alpacaFeed ?? data.feed ?? map.alpacaFeed;
  return {
    encryptionAvailable: data.encryptionAvailable !== false,
    ...(typeof data.mode === 'string' && data.mode ? { mode: data.mode } : {}),
    configured,
    alpacaFeed: normalizeFeed(feedRaw),
  };
}

function parseSettingsReply(reply) {
  const data = reply && typeof reply === 'object' ? reply : {};
  const settings = data.settings && typeof data.settings === 'object' ? data.settings : data;
  const userDataDir = typeof data.userDataDir === 'string'
    ? data.userDataDir
    : (typeof settings.userDataDir === 'string' ? settings.userDataDir : '');
  const feedRaw = settings.alpacaFeed ?? data.alpacaFeed;
  return {
    userDataDir,
    closeToTray: Boolean(settings.closeToTray ?? data.closeToTray),
    desktopNotifications: Boolean(settings.desktopNotifications ?? data.desktopNotifications),
    autoStart: Boolean(settings.autoStart ?? data.autoStart),
    ...(feedRaw !== undefined ? { alpacaFeed: normalizeFeed(feedRaw) } : {}),
  };
}

function getFocusableElements(root) {
  if (!root?.querySelectorAll) return [];
  const candidates = [...root.querySelectorAll('button, input, select, textarea, a[href], [tabindex]')];
  return candidates.filter(el => {
    if (el.disabled) return false;
    const tabIndex = el.getAttribute?.('tabindex');
    if (tabIndex === '-1') return false;
    let cur = el;
    while (cur && cur !== root) {
      if (cur.hidden) return false;
      cur = cur.parentNode;
    }
    return true;
  });
}

export function mountSettingsPanel(container, { callApp, callEngine, onAccessChanged, onToast, onClose } = {}) {
  const doc = container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!container || !doc) return noopHandle();

  const panelId = `settings-panel-${++instanceCounter}`;
  const titleId = `${panelId}-title`;
  const manageContainerHidden = container !== doc.body && Boolean(container.hidden);
  const styleEl = ensureStyle(doc);

  const state = {
    opened: false,
    destroyed: false,
    refreshSeq: 0,
    previouslyFocused: null,
    encryptionAvailable: true,
    mode: '',
    configured: Object.fromEntries(SECRET_KEYS.map(key => [key, false])),
    loadedFeed: 'iex',
    pendingDeleteKey: null,
    activeNav: 'secrets',
    busySecrets: false,
    busySettings: false,
    busyOpenDir: false,
    busyStorage: false,
    storageStatus: null,
  };

  // Root overlay & dialog
  const overlay = makeEl(doc, 'div', {
    className: 'settings-overlay',
    attrs: { hidden: '' },
  });
  const dialog = makeEl(doc, 'div', {
    className: 'settings-drawer',
    attrs: {
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': titleId,
      tabindex: '-1',
    },
  });

  // Header
  const head = makeEl(doc, 'div', { className: 'settings-head' });
  const heading = makeEl(doc, 'h2', { text: '설정', attrs: { id: titleId } });
  const closeBtn = makeEl(doc, 'button', {
    text: '닫기',
    attrs: { type: 'button', 'data-settings-close': '', 'aria-label': '설정 닫기' },
  });
  head.append(heading, closeBtn);

  // Sticky section navigation (TOC)
  const nav = makeEl(doc, 'nav', {
    className: 'settings-nav',
    attrs: { 'aria-label': '설정 섹션 목차', 'data-settings-nav': '' },
  });
  const navButtons = new Map();
  for (const item of NAV_ITEMS) {
    const btn = makeEl(doc, 'button', {
      className: 'settings-nav-btn',
      text: item.label,
      attrs: {
        type: 'button',
        'data-settings-tab': item.id,
        'aria-current': item.id === state.activeNav ? 'true' : 'false',
      },
    });
    nav.append(btn);
    navButtons.set(item.id, btn);
  }

  // Scrollable body
  const body = makeEl(doc, 'div', { className: 'settings-body' });

  // Section 1: API 키 (암호화 저장)
  const secretsSection = makeEl(doc, 'section', {
    className: 'settings-section',
    attrs: { 'aria-labelledby': `${panelId}-secrets-title`, 'data-settings-section': 'secrets' },
  });
  const secretsHeading = makeEl(doc, 'h3', {
    text: 'API 키 (암호화 저장)',
    attrs: { id: `${panelId}-secrets-title` },
  });
  const encryptionWarning = makeEl(doc, 'div', {
    className: 'settings-warning',
    text: 'OS 암호화 저장소(safeStorage)를 사용할 수 없습니다. 이 환경에서는 API 키를 암호화 저장할 수 없습니다.',
    attrs: { role: 'alert', hidden: '', 'data-encryption-warning': '' },
  });

  const secretsForm = makeEl(doc, 'form', { className: 'settings-checks' });
  const secretControls = new Map();
  let alpacaFeedSelect = null;

  for (const group of SECRET_GROUPS) {
    const groupEl = makeEl(doc, 'div', {
      className: 'settings-group',
      attrs: { 'data-provider-card': group.id },
    });
    const groupHead = makeEl(doc, 'div', { className: 'settings-group-head' });
    const groupTitle = makeEl(doc, 'div', { className: 'settings-group-title', text: group.title });
    const groupDesc = makeEl(doc, 'p', {
      className: 'settings-group-desc',
      text: group.description,
      attrs: { 'data-provider-desc': group.id },
    });
    groupHead.append(groupTitle, groupDesc);
    groupEl.append(groupHead);

    for (const field of group.fields) {
      const inputId = `${panelId}-${field.key}`;
      const row = makeEl(doc, 'div', { className: 'settings-secret-row' });

      const meta = makeEl(doc, 'div', { className: 'settings-secret-meta' });
      const label = makeEl(doc, 'label', { text: field.label, attrs: { for: inputId } });
      const badge = makeEl(doc, 'span', {
        className: 'settings-badge',
        text: '미설정',
        attrs: { 'data-secret-badge': field.key, 'data-configured': 'false' },
      });
      meta.append(label, badge);

      const controls = makeEl(doc, 'div', { className: 'settings-secret-controls' });
      const input = makeEl(doc, 'input', {
        attrs: {
          id: inputId,
          type: 'password',
          autocomplete: 'off',
          spellcheck: 'false',
          placeholder: '비어 있으면 기존 값 유지',
          'data-secret-input': field.key,
        },
      });
      const toggleBtn = makeEl(doc, 'button', {
        className: 'settings-secret-toggle',
        text: '보기',
        attrs: {
          type: 'button',
          'data-secret-toggle': field.key,
          'aria-pressed': 'false',
          'aria-label': `${field.label} 입력값 보기`,
        },
      });
      const deleteBtn = makeEl(doc, 'button', {
        className: 'settings-danger settings-secret-delete',
        text: '삭제',
        attrs: {
          type: 'button',
          'data-secret-delete': field.key,
          'data-configured': 'false',
          'aria-label': `${field.label} 삭제`,
          disabled: '',
        },
      });
      controls.append(input, toggleBtn, deleteBtn);

      const confirmBar = makeEl(doc, 'div', {
        className: 'settings-confirm-bar',
        attrs: { hidden: '', 'data-secret-confirm': field.key },
      });
      const confirmMsg = makeEl(doc, 'span', {
        text: `저장된 ${field.label} 값을 삭제할까요?`,
      });
      const confirmYesBtn = makeEl(doc, 'button', {
        className: 'settings-danger',
        text: '삭제 확인',
        attrs: { type: 'button', 'data-secret-delete-confirm': field.key },
      });
      const confirmNoBtn = makeEl(doc, 'button', {
        text: '취소',
        attrs: { type: 'button', 'data-secret-delete-cancel': field.key },
      });
      confirmBar.append(confirmMsg, confirmYesBtn, confirmNoBtn);

      row.append(meta, controls, confirmBar);
      groupEl.append(row);

      secretControls.set(field.key, {
        label: field.label,
        badge,
        input,
        toggleBtn,
        deleteBtn,
        confirmBar,
        confirmYesBtn,
        confirmNoBtn,
        revealed: false,
      });
    }

    if (group.hasFeed) {
      const feedId = `${panelId}-alpacaFeed`;
      const feedRow = makeEl(doc, 'div', { className: 'settings-field-row' });
      const feedLabel = makeEl(doc, 'label', { text: 'Alpaca 피드', attrs: { for: feedId } });
      alpacaFeedSelect = makeEl(doc, 'select', {
        attrs: { id: feedId, 'data-alpaca-feed': '' },
      });
      for (const opt of ALPACA_FEEDS) {
        const optionEl = makeEl(doc, 'option', { text: opt.label, attrs: { value: opt.value } });
        alpacaFeedSelect.append(optionEl);
      }
      alpacaFeedSelect.value = 'iex';
      feedRow.append(feedLabel, alpacaFeedSelect);
      groupEl.append(feedRow);
    }

    secretsForm.append(groupEl);
  }

  const secretsStatus = makeEl(doc, 'output', {
    className: 'settings-status',
    attrs: { role: 'status', 'aria-live': 'polite', 'data-secrets-status': '' },
  });
  const secretsActions = makeEl(doc, 'div', { className: 'settings-actions' });
  const saveSecretsBtn = makeEl(doc, 'button', {
    className: 'primary',
    text: '암호화 저장',
    attrs: { type: 'submit', 'data-secrets-save': '' },
  });
  secretsActions.append(saveSecretsBtn);
  const secretsFooter = makeEl(doc, 'div', { className: 'settings-form-footer' });
  secretsFooter.append(secretsStatus, secretsActions);
  secretsForm.append(secretsFooter);
  secretsSection.append(secretsHeading, encryptionWarning, secretsForm);

  // Section 2: 데이터 폴더
  const dataDirSection = makeEl(doc, 'section', {
    className: 'settings-section',
    attrs: { 'aria-labelledby': `${panelId}-datadir-title`, 'data-settings-section': 'datadir' },
  });
  const dataDirHeading = makeEl(doc, 'h3', {
    text: '데이터 폴더',
    attrs: { id: `${panelId}-datadir-title` },
  });
  const dataDirRow = makeEl(doc, 'div', { className: 'settings-path-row' });
  const dataDirText = makeEl(doc, 'code', {
    className: 'settings-path',
    text: '불러오는 중...',
    attrs: { 'data-user-data-dir': '', tabindex: '0', 'aria-label': '데이터 폴더 경로' },
  });
  const dataDirActions = makeEl(doc, 'div', { className: 'settings-path-actions' });
  const copyDataDirBtn = makeEl(doc, 'button', {
    text: '경로 복사',
    attrs: { type: 'button', 'data-copy-data-dir': '' },
  });
  const openDataDirBtn = makeEl(doc, 'button', {
    text: '폴더 열기',
    attrs: { type: 'button', 'data-open-data-dir': '' },
  });
  dataDirActions.append(copyDataDirBtn, openDataDirBtn);
  dataDirRow.append(dataDirText, dataDirActions);
  dataDirSection.append(dataDirHeading, dataDirRow);

  // Section 3: 데스크톱 동작
  const desktopSection = makeEl(doc, 'section', {
    className: 'settings-section',
    attrs: { 'aria-labelledby': `${panelId}-desktop-title`, 'data-settings-section': 'desktop' },
  });
  const desktopHeading = makeEl(doc, 'h3', {
    text: '데스크톱 동작',
    attrs: { id: `${panelId}-desktop-title` },
  });
  const desktopForm = makeEl(doc, 'form', { className: 'settings-checks' });
  const desktopCheckList = makeEl(doc, 'div', { className: 'settings-check-list' });
  const desktopCheckboxes = new Map();

  for (const opt of DESKTOP_OPTIONS) {
    const checkLabel = makeEl(doc, 'label', { className: 'settings-check' });
    const checkbox = makeEl(doc, 'input', {
      attrs: { type: 'checkbox', 'data-setting': opt.key },
    });
    const textSpan = makeEl(doc, 'span', { text: opt.label });
    checkLabel.append(checkbox, textSpan);
    desktopCheckList.append(checkLabel);
    desktopCheckboxes.set(opt.key, checkbox);
  }
  desktopForm.append(desktopCheckList);

  const settingsStatus = makeEl(doc, 'output', {
    className: 'settings-status',
    attrs: { role: 'status', 'aria-live': 'polite', 'data-settings-status': '' },
  });
  const desktopActions = makeEl(doc, 'div', { className: 'settings-actions' });
  const saveSettingsBtn = makeEl(doc, 'button', {
    className: 'primary',
    text: '설정 저장',
    attrs: { type: 'submit', 'data-settings-save': '' },
  });
  desktopActions.append(saveSettingsBtn);
  const desktopFooter = makeEl(doc, 'div', { className: 'settings-form-footer' });
  desktopFooter.append(settingsStatus, desktopActions);
  desktopForm.append(desktopFooter);
  const desktopWebNotice = makeEl(doc, 'div', {
    className: 'settings-web-notice',
    text: '웹 서비스 모드에서는 트레이 최소화, Windows 알림, 자동 실행 및 데이터 폴더 열기가 적용되지 않습니다. 데스크톱(Electron) 앱에서 사용할 수 있습니다.',
    attrs: { role: 'note', 'data-role': 'desktop-web-notice' },
  });
  desktopWebNotice.hidden = true;
  desktopSection.append(desktopHeading, desktopWebNotice, desktopForm);

  // Section 4: 저장 용량 관리 (U16)
  const storageSection = makeEl(doc, 'section', {
    className: 'settings-section',
    attrs: {
      'aria-labelledby': `${panelId}-storage-title`,
      'data-storage-section': '',
      'data-settings-section': 'storage',
    },
  });
  const storageHeading = makeEl(doc, 'h3', {
    text: '저장 용량 관리',
    attrs: { id: `${panelId}-storage-title` },
  });
  const storageSummary = makeEl(doc, 'div', {
    className: 'settings-storage-summary',
    text: '사용량 조회 대기 중...',
    attrs: { 'data-storage-summary': '' },
  });
  const storageBar = makeEl(doc, 'div', { className: 'settings-storage-bar' });
  const storageFill = makeEl(doc, 'div', {
    className: 'settings-storage-fill',
    attrs: { 'data-storage-fill': '', 'data-over': 'false' },
  });
  storageBar.append(storageFill);
  const storageWarning = makeEl(doc, 'div', {
    className: 'settings-storage-warning',
    attrs: { role: 'status', 'aria-live': 'polite', 'data-storage-warning': '', hidden: '' },
  });
  const storageBreakdown = makeEl(doc, 'div', {
    className: 'settings-storage-list',
    attrs: { 'data-storage-breakdown': '' },
  });
  const storageForm = makeEl(doc, 'form', { className: 'settings-checks' });
  const storageControls = makeEl(doc, 'div', { className: 'settings-storage-controls' });
  const storageCapLabel = makeEl(doc, 'label', {
    text: '캐시 상한 (GB)',
    attrs: { for: `${panelId}-storage-max-gb` },
  });
  const storageControlGroup = makeEl(doc, 'div', { className: 'settings-storage-control-group' });
  const storageCapInput = makeEl(doc, 'input', {
    attrs: {
      id: `${panelId}-storage-max-gb`,
      type: 'number',
      min: '0.1',
      max: '100',
      step: '0.5',
      value: '5',
      'data-storage-max-gb': '',
    },
  });
  const saveStorageBtn = makeEl(doc, 'button', {
    className: 'primary',
    text: '상한 저장',
    attrs: { type: 'submit', 'data-storage-save': '' },
  });
  const cleanupStorageBtn = makeEl(doc, 'button', {
    text: '오래된 캐시 정리',
    attrs: { type: 'button', 'data-storage-cleanup': '' },
  });
  storageControlGroup.append(storageCapInput, saveStorageBtn, cleanupStorageBtn);
  storageControls.append(storageCapLabel, storageControlGroup);
  const storageStatusOut = makeEl(doc, 'output', {
    className: 'settings-status',
    attrs: { role: 'status', 'aria-live': 'polite', 'data-storage-status': '' },
  });
  storageForm.append(storageControls, storageStatusOut);
  storageSection.append(storageHeading, storageSummary, storageBar, storageWarning, storageBreakdown, storageForm);

  // Section: 앱 정보 · 서명 안내 · 오픈소스 라이선스 (placed before desktopSection to preserve focus-trap order)
  const appInfoSection = makeEl(doc, 'section', {
    className: 'settings-section',
    attrs: {
      'aria-labelledby': `${panelId}-appinfo-title`,
      'data-app-info-section': '',
      'data-settings-section': 'appinfo',
    },
  });
  const appInfoHeading = makeEl(doc, 'h3', {
    text: '앱 정보 및 라이선스',
    attrs: { id: `${panelId}-appinfo-title` },
  });
  const appMetaRow = makeEl(doc, 'div', { className: 'settings-app-meta' });
  const appProductEl = makeEl(doc, 'span', {
    className: 'settings-app-name',
    text: 'Market Desk',
    attrs: { 'data-app-product-name': '' },
  });
  const appVersionEl = makeEl(doc, 'span', {
    className: 'settings-app-version',
    text: 'v1.0.0',
    attrs: { 'data-app-version': '' },
  });
  appMetaRow.append(appProductEl, appVersionEl);

  const unsignedNotice = makeEl(doc, 'div', {
    className: 'settings-unsigned-notice',
    text: '코드 서명이 없는 배포본입니다. Windows 설치 또는 첫 실행 시 SmartScreen("Windows의 PC 보호") 경고가 나타나면 "추가 정보" → "실행"을 선택해 진행하세요.',
    attrs: { role: 'note', 'data-unsigned-notice': '' },
  });

  const licenseSummary = makeEl(doc, 'ul', {
    className: 'settings-license-summary',
    attrs: { 'data-license-summary': '' },
  });
  for (const item of [
    'OpenAlgo Charts (Apache-2.0) · FlowMap-GL (Apache-2.0)',
    'PineTS (AGPL-3.0-only) · Electron & Chromium (MIT)',
    'OakScriptJS · lwc-indicators · open-dom-heatmap · fflate · ws (MIT)',
  ]) {
    licenseSummary.append(makeEl(doc, 'li', { text: item }));
  }

  const licenseActions = makeEl(doc, 'div', { className: 'settings-actions' });
  const toggleLicenseBtn = makeEl(doc, 'button', {
    text: '오픈소스 라이선스 전문 보기',
    attrs: { type: 'button', 'data-license-toggle': '', 'aria-expanded': 'false' },
  });
  licenseActions.append(toggleLicenseBtn);

  const licenseViewer = makeEl(doc, 'pre', {
    className: 'settings-license-viewer',
    text: '',
    attrs: { hidden: '', 'data-license-viewer': '' },
  });

  appInfoSection.append(appInfoHeading, appMetaRow, unsignedNotice, licenseSummary, licenseActions, licenseViewer);

  const sectionMap = new Map([
    ['secrets', secretsSection],
    ['datadir', dataDirSection],
    ['appinfo', appInfoSection],
    ['desktop', desktopSection],
    ['storage', storageSection],
  ]);

  function setActiveNav(id) {
    if (!navButtons.has(id)) return;
    state.activeNav = id;
    for (const [key, btn] of navButtons.entries()) {
      btn.setAttribute('aria-current', key === id ? 'true' : 'false');
    }
  }

  let navScrollLockUntil = 0;

  function handleBodyScroll() {
    if (state.destroyed || typeof body.getBoundingClientRect !== 'function') return;
    if (Date.now() < navScrollLockUntil) return;
    if (body.scrollHeight > body.clientHeight + 4 && body.scrollTop + body.clientHeight >= body.scrollHeight - 4) {
      if (state.activeNav !== 'storage') setActiveNav('storage');
      return;
    }
    const bodyTop = body.getBoundingClientRect().top;
    let bestId = 'secrets';
    let bestDist = Infinity;
    for (const [id, sec] of sectionMap.entries()) {
      if (typeof sec.getBoundingClientRect !== 'function') continue;
      const top = sec.getBoundingClientRect().top - bodyTop;
      const dist = Math.abs(top - 12);
      if (top <= 48 && dist <= bestDist) {
        bestDist = dist;
        bestId = id;
      }
    }
    if (bestId !== state.activeNav) setActiveNav(bestId);
  }

  let licenseLoaded = false;

  async function handleToggleLicense() {
    if (state.destroyed) return;
    const willShow = licenseViewer.hidden;
    licenseViewer.hidden = !willShow;
    toggleLicenseBtn.setAttribute('aria-expanded', willShow ? 'true' : 'false');
    toggleLicenseBtn.textContent = willShow ? '라이선스 전문 닫기' : '오픈소스 라이선스 전문 보기';
    if (willShow && !licenseLoaded) {
      licenseViewer.textContent = '라이선스 고지를 불러오는 중...';
      try {
        const reply = await callApp('app.licenses', {});
        const text = reply?.text;
        if (!text) throw new Error('empty');
        if (!state.destroyed) {
          licenseViewer.textContent = text;
          licenseLoaded = true;
        }
      } catch {
        if (!state.destroyed) {
          licenseViewer.textContent = '설치 폴더의 THIRD_PARTY_LICENSES.txt 파일에서 오픈소스 라이선스 전문을 확인할 수 있습니다.';
        }
      }
    }
  }

  body.append(secretsSection, dataDirSection, appInfoSection, desktopSection, storageSection);
  dialog.append(head, nav, body);
  overlay.append(dialog);
  container.appendChild(overlay);

  function setStatus(target, message, kind = 'info') {
    target.textContent = message ? String(message) : '';
    target.setAttribute('data-kind', kind);
  }

  function notifyToast(message, kind = 'info') {
    try {
      onToast?.(message, kind);
    } catch {
      // Ignore toast callback failure.
    }
  }

  function setSecretReveal(ctrl, revealed) {
    ctrl.revealed = Boolean(revealed);
    const nextType = ctrl.revealed ? 'text' : 'password';
    ctrl.input.type = nextType;
    ctrl.input.setAttribute('type', nextType);
    ctrl.toggleBtn.textContent = ctrl.revealed ? '가리기' : '보기';
    ctrl.toggleBtn.setAttribute('aria-pressed', ctrl.revealed ? 'true' : 'false');
    ctrl.toggleBtn.setAttribute('aria-label', `${ctrl.label} 입력값 ${ctrl.revealed ? '가리기' : '보기'}`);
  }

  function clearSecretInputs() {
    for (const ctrl of secretControls.values()) {
      ctrl.input.value = '';
      setSecretReveal(ctrl, false);
    }
  }

  function syncSecretControls() {
    secretsSection.setAttribute('aria-busy', String(state.busySecrets));
    encryptionWarning.hidden = state.encryptionAvailable;
    encryptionWarning.textContent = state.mode === 'web'
      ? '웹 모드에서는 OS 암호화 저장소(safeStorage)를 사용할 수 없습니다. API 키는 프로젝트 루트의 .env 파일에서 설정하세요.'
      : 'OS 암호화 저장소(safeStorage)를 사용할 수 없습니다. 이 환경에서는 API 키를 암호화 저장할 수 없습니다.';
    saveSecretsBtn.disabled = state.busySecrets || !state.encryptionAvailable;
    if (!state.encryptionAvailable) {
      saveSecretsBtn.setAttribute('title', state.mode === 'web'
        ? '웹 모드에서는 UI에서 API 키를 암호화 저장할 수 없습니다. .env 파일에서 설정하세요.'
        : 'OS 암호화 저장소를 사용할 수 없어 저장할 수 없습니다.');
    } else {
      saveSecretsBtn.removeAttribute?.('title');
    }
    if (alpacaFeedSelect) {
      alpacaFeedSelect.disabled = state.busySecrets;
    }

    for (const [key, ctrl] of secretControls.entries()) {
      const configured = Boolean(state.configured[key]);
      const confirming = state.pendingDeleteKey === key;
      ctrl.badge.textContent = configured ? '저장됨' : '미설정';
      ctrl.badge.setAttribute('data-configured', configured ? 'true' : 'false');
      ctrl.input.disabled = state.busySecrets;
      ctrl.toggleBtn.disabled = state.busySecrets;
      ctrl.deleteBtn.hidden = confirming;
      ctrl.deleteBtn.disabled = state.busySecrets || !configured;
      ctrl.deleteBtn.setAttribute('data-configured', configured ? 'true' : 'false');
      ctrl.confirmBar.hidden = !confirming;
      ctrl.confirmYesBtn.disabled = state.busySecrets;
      ctrl.confirmNoBtn.disabled = state.busySecrets;
    }
  }

  function syncSettingsControls() {
    const isWebMode = state.mode === 'web';
    desktopSection.setAttribute('aria-busy', String(state.busySettings));
    desktopWebNotice.hidden = !isWebMode;
    for (const checkbox of desktopCheckboxes.values()) {
      checkbox.disabled = state.busySettings || isWebMode;
      checkbox.parentNode?.setAttribute?.('data-disabled', isWebMode ? 'true' : 'false');
      if (isWebMode) {
        checkbox.parentNode?.setAttribute?.('title', '데스크톱(Electron) 앱에서만 사용할 수 있습니다.');
      } else {
        checkbox.parentNode?.removeAttribute?.('title');
      }
    }
    saveSettingsBtn.disabled = state.busySettings;
    openDataDirBtn.disabled = state.busyOpenDir || isWebMode;
    if (isWebMode) {
      openDataDirBtn.setAttribute('title', '웹 모드에서는 데이터 폴더 열기를 지원하지 않습니다.');
    } else {
      openDataDirBtn.removeAttribute?.('title');
    }
  }

  function applySecretsStatus(reply) {
    const parsed = parseSecretsStatus(reply);
    state.encryptionAvailable = parsed.encryptionAvailable;
    state.mode = typeof parsed.mode === 'string' ? parsed.mode : '';
    state.configured = parsed.configured;
    state.loadedFeed = parsed.alpacaFeed;
    if (alpacaFeedSelect) alpacaFeedSelect.value = parsed.alpacaFeed;
    if (state.pendingDeleteKey && !state.configured[state.pendingDeleteKey]) {
      state.pendingDeleteKey = null;
    }
    syncSecretControls();
    syncSettingsControls();
    return parsed;
  }

  function applySettingsReply(reply) {
    const parsed = parseSettingsReply(reply);
    dataDirText.textContent = parsed.userDataDir || '(경로 정보 없음)';
    for (const [key, checkbox] of desktopCheckboxes.entries()) {
      checkbox.checked = Boolean(parsed[key]);
    }
    if (parsed.alpacaFeed && alpacaFeedSelect) {
      state.loadedFeed = parsed.alpacaFeed;
      alpacaFeedSelect.value = parsed.alpacaFeed;
    }
    const info = reply && typeof reply === 'object' && reply.appInfo && typeof reply.appInfo === 'object'
      ? reply.appInfo
      : null;
    if (info) {
      if (typeof info.productName === 'string' && info.productName.trim()) {
        appProductEl.textContent = info.productName.trim();
      }
      if (typeof info.version === 'string' && info.version.trim()) {
        const ver = info.version.trim().replace(/^v/i, '');
        const rt = info.runtime === 'electron' ? ' · 데스크톱' : info.runtime === 'web' ? ' · 웹' : '';
        appVersionEl.textContent = `v${ver}${rt}`;
      }
    }
    return parsed;
  }

  function syncStorageControls() {
    const hasEngine = typeof callEngine === 'function';
    storageSection.setAttribute('aria-busy', String(state.busyStorage));
    storageCapInput.disabled = state.busyStorage || !hasEngine;
    saveStorageBtn.disabled = state.busyStorage || !hasEngine;
    cleanupStorageBtn.disabled = state.busyStorage || !hasEngine;
    for (const el of [storageCapInput, saveStorageBtn, cleanupStorageBtn]) {
      if (!hasEngine) {
        el.setAttribute('title', '시세 엔진 연결 후 사용할 수 있습니다.');
      } else {
        el.removeAttribute?.('title');
      }
    }
  }

  function applyStorageStatus(status, browserStats = null) {
    state.storageStatus = status || null;
    if (!status || typeof status !== 'object') {
      storageSummary.textContent = typeof callEngine === 'function'
        ? '저장 용량 정보를 불러오지 못했습니다.'
        : '엔진 연결 후 저장 용량이 표시됩니다.';
      storageFill.style.width = '0%';
      storageFill.setAttribute('data-over', 'false');
      storageWarning.textContent = '';
      storageWarning.hidden = true;
      storageWarning.removeAttribute?.('data-level');
      syncStorageControls();
      return;
    }
    const cacheBytes = Number(status.cacheBytes) || 0;
    const maxBytes = Number(status.globalMaxBytes) || 0;
    const rawPct = maxBytes > 0 ? (cacheBytes / maxBytes) * 100 : 0;
    const fillPct = Math.min(100, rawPct);
    const over = Boolean(status.overQuota || (maxBytes > 0 && cacheBytes > maxBytes));
    const diskFullEvents = Number(status.diskFullEvents) || 0;
    const diskLow = Boolean(status.diskLow);
    const diskFreeBytes = Number.isFinite(Number(status.diskFreeBytes)) ? Number(status.diskFreeBytes) : null;
    storageSummary.textContent = `캐시 ${formatBytes(cacheBytes)} / 상한 ${formatBytes(maxBytes)} (${rawPct.toFixed(1)}%)`;
    storageFill.style.width = `${fillPct.toFixed(1)}%`;
    storageFill.setAttribute('data-over', (over || diskLow || diskFullEvents > 0) ? 'true' : 'false');

    if (diskFullEvents > 0 || diskLow) {
      const freeLabel = diskFreeBytes !== null ? ` (남은 공간 ${formatBytes(diskFreeBytes)})` : '';
      storageWarning.textContent = `디스크 여유 공간이 부족합니다${freeLabel}. 아래 "오래된 캐시 정리"를 누르거나 불필요한 파일을 삭제해 공간을 확보하세요.`;
      storageWarning.setAttribute('data-level', 'error');
      storageWarning.hidden = false;
    } else if (over) {
      storageWarning.textContent = '캐시 사용량이 설정 상한을 초과했습니다. 아래 "오래된 캐시 정리"를 눌러 캐시를 비우거나 상한을 늘리세요.';
      storageWarning.setAttribute('data-level', 'warn');
      storageWarning.hidden = false;
    } else if (rawPct >= 85) {
      storageWarning.textContent = `캐시 사용량이 상한의 ${rawPct.toFixed(0)}%에 도달했습니다. 필요 시 "오래된 캐시 정리"를 실행하세요.`;
      storageWarning.setAttribute('data-level', 'warn');
      storageWarning.hidden = false;
    } else {
      storageWarning.textContent = '';
      storageWarning.removeAttribute?.('data-level');
      storageWarning.hidden = true;
    }

    if (maxBytes > 0) {
      const gb = maxBytes / (1024 * 1024 * 1024);
      storageCapInput.value = Number(gb.toFixed(2)).toString();
    }
    storageBreakdown.textContent = '';
    const cats = status.categories || {};
    const order = ['ticks', 'tradeCache', 'orderHistory', 'summaries', 'logs', 'userData'];
    for (const key of order) {
      const c = cats[key];
      if (!c) continue;
      const row = makeEl(doc, 'div', { className: 'settings-storage-row' });
      const left = makeEl(doc, 'span', { text: c.label || key });
      const rightText = c.evictable === false
        ? `${formatBytes(c.bytes)} (삭제 안 함)`
        : `${formatBytes(c.bytes)} / ${formatBytes(c.maxBytes)} (${c.keepDays}일)`;
      const right = makeEl(doc, 'span', { text: rightText });
      row.append(left, right);
      storageBreakdown.append(row);
    }
    if (diskFreeBytes !== null) {
      const row = makeEl(doc, 'div', { className: 'settings-storage-row' });
      const left = makeEl(doc, 'span', { text: '디스크 여유 공간' });
      const right = makeEl(doc, 'span', {
        text: diskLow ? `${formatBytes(diskFreeBytes)} (부족)` : formatBytes(diskFreeBytes),
      });
      row.append(left, right);
      storageBreakdown.append(row);
    }
    if (browserStats) {
      const row = makeEl(doc, 'div', { className: 'settings-storage-row' });
      const left = makeEl(doc, 'span', { text: '브라우저 저장소' });
      const idbText = browserStats.indexedDB?.usage != null
        ? ` · IndexedDB ${formatBytes(browserStats.indexedDB.usage)}`
        : '';
      const right = makeEl(doc, 'span', {
        text: `웹 저장소 ${formatBytes(browserStats.totalWebStorageBytes)}${idbText}`,
      });
      row.append(left, right);
      storageBreakdown.append(row);
    }
    syncStorageControls();
  }

  async function refreshStorage() {
    if (state.destroyed) return null;
    const browserStats = await measureBrowserStorage().catch(() => null);
    if (typeof callEngine !== 'function') {
      applyStorageStatus(null, browserStats);
      return null;
    }
    try {
      const status = await callEngine('storage.status', {});
      if (!state.destroyed) applyStorageStatus(status, browserStats);
      return status;
    } catch (err) {
      if (!state.destroyed) {
        applyStorageStatus(null, browserStats);
        setStatus(storageStatusOut, formatUserError(err, '저장 용량 조회에 실패했습니다.'), 'error');
      }
      return null;
    }
  }

  async function handleStorageSubmit(event) {
    event.preventDefault();
    if (state.destroyed || state.busyStorage || typeof callEngine !== 'function') return;
    const gb = Number(storageCapInput.value);
    if (!Number.isFinite(gb) || gb < 0.1 || gb > 100) {
      setStatus(storageStatusOut, '상한은 0.1 ~ 100 GB 사이로 입력하세요.', 'error');
      return;
    }
    state.busyStorage = true;
    syncStorageControls();
    setStatus(storageStatusOut, '저장 용량 상한 적용 중...', 'loading');
    try {
      const globalMaxBytes = Math.round(gb * 1024 * 1024 * 1024);
      const status = await callEngine('storage.setConfig', { globalMaxBytes });
      if (!state.destroyed) {
        const browserStats = await measureBrowserStorage().catch(() => null);
        applyStorageStatus(status, browserStats);
        const msg = `저장 용량 상한을 ${gb} GB로 저장했습니다.`;
        setStatus(storageStatusOut, msg, 'success');
        notifyToast(msg, 'success');
      }
    } catch (err) {
      if (!state.destroyed) {
        const msg = formatUserError(err, '저장 용량 상한 저장에 실패했습니다.');
        setStatus(storageStatusOut, msg, 'error');
        notifyToast(msg, 'error');
      }
    } finally {
      if (!state.destroyed) {
        state.busyStorage = false;
        syncStorageControls();
      }
    }
  }

  async function handleStorageCleanup() {
    if (state.destroyed || state.busyStorage || typeof callEngine !== 'function') return;
    state.busyStorage = true;
    syncStorageControls();
    setStatus(storageStatusOut, '오래된 캐시 정리 중...', 'loading');
    try {
      const res = await callEngine('storage.cleanup', { emergency: true });
      if (!state.destroyed) {
        const browserStats = await measureBrowserStorage().catch(() => null);
        if (res?.status) applyStorageStatus(res.status, browserStats);
        const msg = `캐시 정리 완료: ${res?.deletedFiles ?? 0}개 삭제 (${formatBytes(res?.freedBytes ?? 0)} 확보)`;
        setStatus(storageStatusOut, msg, 'success');
        notifyToast(msg, 'success');
      }
    } catch (err) {
      if (!state.destroyed) {
        const msg = formatUserError(err, '캐시 정리에 실패했습니다.');
        setStatus(storageStatusOut, msg, 'error');
        notifyToast(msg, 'error');
      }
    } finally {
      if (!state.destroyed) {
        state.busyStorage = false;
        syncStorageControls();
      }
    }
  }

  async function invokeApp(action, params) {
    if (typeof callApp !== 'function') {
      throw new Error('앱 연결 기능이 준비되지 않았습니다. 앱을 다시 실행한 뒤 시도하세요.');
    }
    return callApp(action, params);
  }

  async function refresh() {
    if (state.destroyed) return null;
    const seq = ++state.refreshSeq;
    setStatus(secretsStatus, '');
    setStatus(settingsStatus, '');

    if (typeof callApp !== 'function') {
      dataDirText.textContent = '(경로 정보 없음)';
      setStatus(secretsStatus, '앱 연결 기능이 준비되지 않았습니다. 앱을 다시 실행한 뒤 시도하세요.', 'error');
      setStatus(settingsStatus, '앱 연결 기능이 준비되지 않았습니다. 앱을 다시 실행한 뒤 시도하세요.', 'error');
      return null;
    }

    secretsSection.setAttribute('aria-busy', 'true');
    desktopSection.setAttribute('aria-busy', 'true');
    const [settingsRes, secretsRes] = await Promise.allSettled([
      invokeApp('settings.get'),
      invokeApp('secrets.status'),
    ]);

    if (state.destroyed || seq !== state.refreshSeq) return null;
    secretsSection.setAttribute('aria-busy', String(state.busySecrets));
    desktopSection.setAttribute('aria-busy', String(state.busySettings));

    let settingsData = null;
    let secretsData = null;

    if (settingsRes.status === 'fulfilled') {
      settingsData = applySettingsReply(settingsRes.value);
    } else {
      dataDirText.textContent = '(경로 조회 실패)';
      setStatus(settingsStatus, stripErrorNoise(settingsRes.reason?.message) || '설정을 불러오지 못했습니다.', 'error');
    }

    if (secretsRes.status === 'fulfilled') {
      secretsData = applySecretsStatus(secretsRes.value);
    } else {
      setStatus(secretsStatus, stripErrorNoise(secretsRes.reason?.message) || 'API 키 상태를 불러오지 못했습니다.', 'error');
    }

    const storageData = typeof callEngine === 'function' ? await refreshStorage() : null;
    if (typeof callEngine !== 'function') syncStorageControls();
    return { settings: settingsData, secrets: secretsData, ...(storageData ? { storage: storageData } : {}) };
  }

  async function handleSecretsSubmit(event) {
    event.preventDefault();
    if (state.destroyed || state.busySecrets) return;

    if (!state.encryptionAvailable) {
      const msg = '암호화 저장소를 사용할 수 없어 저장할 수 없습니다.';
      setStatus(secretsStatus, msg, 'error');
      notifyToast(msg, 'error');
      return;
    }

    const patch = {};
    for (const [key, ctrl] of secretControls.entries()) {
      const value = ctrl.input.value.trim();
      if (value !== '') patch[key] = value;
    }
    const nextFeed = normalizeFeed(alpacaFeedSelect?.value);
    if (nextFeed !== state.loadedFeed) {
      patch.alpacaFeed = nextFeed;
    }

    if (Object.keys(patch).length === 0) {
      const msg = '입력한 키나 변경된 피드 설정이 없습니다.';
      setStatus(secretsStatus, msg, 'info');
      notifyToast(msg, 'info');
      return;
    }

    state.busySecrets = true;
    state.pendingDeleteKey = null;
    syncSecretControls();
    setStatus(secretsStatus, '암호화 저장 중...', 'loading');

    try {
      const saveReply = await invokeApp('secrets.save', patch);
      if (state.destroyed) return;
      clearSecretInputs();

      let statusData = null;
      try {
        const latest = await invokeApp('secrets.status');
        if (!state.destroyed) statusData = applySecretsStatus(latest);
      } catch {
        if (!state.destroyed && saveReply && typeof saveReply === 'object') {
          statusData = applySecretsStatus(saveReply);
        }
      }

      if (state.destroyed) return;
      try {
        await onAccessChanged?.(statusData ?? { configured: { ...state.configured }, alpacaFeed: state.loadedFeed });
      } catch {
        // Ignore access refresh listener error.
      }
      const msg = 'API 키 설정을 암호화하여 저장했습니다.';
      setStatus(secretsStatus, msg, 'success');
      notifyToast(msg, 'success');
    } catch (error) {
      if (state.destroyed) return;
      const msg = stripErrorNoise(error?.message) || 'API 키 저장에 실패했습니다.';
      setStatus(secretsStatus, msg, 'error');
      notifyToast(msg, 'error');
    } finally {
      if (!state.destroyed) {
        state.busySecrets = false;
        syncSecretControls();
      }
    }
  }

  async function handleConfirmDelete(key) {
    if (state.destroyed || state.busySecrets) return;
    const ctrl = secretControls.get(key);
    if (!ctrl) return;

    state.busySecrets = true;
    syncSecretControls();
    setStatus(secretsStatus, `${ctrl.label} 삭제 중...`, 'loading');

    try {
      const saveReply = await invokeApp('secrets.save', { [key]: '' });
      if (state.destroyed) return;
      ctrl.input.value = '';
      setSecretReveal(ctrl, false);
      state.pendingDeleteKey = null;

      let statusData = null;
      try {
        const latest = await invokeApp('secrets.status');
        if (!state.destroyed) statusData = applySecretsStatus(latest);
      } catch {
        if (!state.destroyed) {
          state.configured[key] = false;
          if (saveReply && typeof saveReply === 'object' && ('configured' in saveReply || 'encryptionAvailable' in saveReply)) {
            statusData = applySecretsStatus(saveReply);
          } else {
            syncSecretControls();
          }
        }
      }

      if (state.destroyed) return;
      try {
        await onAccessChanged?.(statusData ?? { configured: { ...state.configured }, alpacaFeed: state.loadedFeed });
      } catch {
        // Ignore access refresh listener error.
      }
      const msg = `${ctrl.label} 값을 삭제했습니다.`;
      setStatus(secretsStatus, msg, 'success');
      notifyToast(msg, 'success');
      ctrl.input.focus?.();
    } catch (error) {
      if (state.destroyed) return;
      const msg = stripErrorNoise(error?.message) || `${ctrl.label} 삭제에 실패했습니다.`;
      setStatus(secretsStatus, msg, 'error');
      notifyToast(msg, 'error');
    } finally {
      if (!state.destroyed) {
        state.busySecrets = false;
        syncSecretControls();
      }
    }
  }

  async function handleCopyDataDir() {
    if (state.destroyed) return;
    const text = String(dataDirText.textContent || '').trim();
    if (!text || text.startsWith('(') || text === '불러오는 중...') {
      const msg = '복사할 데이터 폴더 경로가 없습니다.';
      setStatus(settingsStatus, msg, 'error');
      notifyToast(msg, 'error');
      return;
    }
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        const msg = '데이터 폴더 경로를 복사했습니다.';
        setStatus(settingsStatus, msg, 'success');
        notifyToast(msg, 'success');
      } else {
        const msg = '이 환경에서는 클립보드 복사를 지원하지 않습니다.';
        setStatus(settingsStatus, msg, 'info');
      }
    } catch {
      const msg = '데이터 폴더 경로를 복사하지 못했습니다.';
      setStatus(settingsStatus, msg, 'error');
      notifyToast(msg, 'error');
    }
  }

  async function handleOpenDataDir() {
    if (state.destroyed || state.busyOpenDir || state.mode === 'web') return;
    state.busyOpenDir = true;
    syncSettingsControls();
    try {
      await invokeApp('app.openDataDir');
    } catch (error) {
      if (!state.destroyed) {
        const msg = stripErrorNoise(error?.message) || '데이터 폴더를 열지 못했습니다.';
        setStatus(settingsStatus, msg, 'error');
        notifyToast(msg, 'error');
      }
    } finally {
      if (!state.destroyed) {
        state.busyOpenDir = false;
        syncSettingsControls();
      }
    }
  }

  async function handleSettingsSubmit(event) {
    event.preventDefault();
    if (state.destroyed || state.busySettings) return;

    const isWebMode = state.mode === 'web';
    const prevFeed = state.loadedFeed;
    const patch = {};
    for (const [key, checkbox] of desktopCheckboxes.entries()) {
      patch[key] = Boolean(checkbox.checked);
    }
    if (isWebMode && alpacaFeedSelect) {
      patch.alpacaFeed = normalizeFeed(alpacaFeedSelect.value);
    }

    state.busySettings = true;
    syncSettingsControls();
    setStatus(settingsStatus, '설정 저장 중...', 'loading');

    try {
      const reply = await invokeApp('settings.save', patch);
      if (state.destroyed) return;
      if (reply && typeof reply === 'object' && ('closeToTray' in reply || 'desktopNotifications' in reply || 'autoStart' in reply || 'settings' in reply)) {
        applySettingsReply(reply);
      }
      if (isWebMode && patch.alpacaFeed) {
        state.loadedFeed = patch.alpacaFeed;
        if (patch.alpacaFeed !== prevFeed) {
          try {
            await onAccessChanged?.({ configured: { ...state.configured }, alpacaFeed: state.loadedFeed });
          } catch {
            // Ignore access refresh listener error.
          }
        }
      }
      const msg = isWebMode ? '설정을 저장했습니다.' : '데스크톱 설정을 저장했습니다.';
      setStatus(settingsStatus, msg, 'success');
      notifyToast(msg, 'success');
    } catch (error) {
      if (state.destroyed) return;
      const msg = stripErrorNoise(error?.message) || (isWebMode ? '설정 저장에 실패했습니다.' : '데스크톱 설정 저장에 실패했습니다.');
      setStatus(settingsStatus, msg, 'error');
      notifyToast(msg, 'error');
    } finally {
      if (!state.destroyed) {
        state.busySettings = false;
        syncSettingsControls();
      }
    }
  }

  function handleDocKeyDown(event) {
    if (!state.opened || state.destroyed) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation?.();
      if (state.pendingDeleteKey) {
        const key = state.pendingDeleteKey;
        state.pendingDeleteKey = null;
        syncSecretControls();
        secretControls.get(key)?.deleteBtn?.focus?.();
        return;
      }
      close();
      return;
    }

    if (event.key === 'Tab') {
      const focusables = getFocusableElements(dialog);
      if (focusables.length === 0) {
        event.preventDefault();
        dialog.focus?.();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = doc.activeElement;
      if (event.shiftKey) {
        if (active === first || !dialog.contains?.(active)) {
          event.preventDefault();
          last.focus?.();
        }
      } else if (active === last || !dialog.contains?.(active)) {
        event.preventDefault();
        first.focus?.();
      }
    }
  }

  function handleOverlayClick(event) {
    if (event.target === overlay) {
      close();
    }
  }

  function handleCloseClick() {
    close();
  }

  // Wire listeners
  const cleanups = [];
  const listen = (target, type, handler) => {
    target.addEventListener(type, handler);
    cleanups.push(() => target.removeEventListener(type, handler));
  };

  listen(closeBtn, 'click', handleCloseClick);
  listen(overlay, 'click', handleOverlayClick);
  listen(body, 'scroll', handleBodyScroll);
  listen(secretsForm, 'submit', handleSecretsSubmit);
  listen(desktopForm, 'submit', handleSettingsSubmit);
  listen(storageForm, 'submit', handleStorageSubmit);
  listen(cleanupStorageBtn, 'click', handleStorageCleanup);
  syncStorageControls();
  listen(copyDataDirBtn, 'click', handleCopyDataDir);
  listen(openDataDirBtn, 'click', handleOpenDataDir);
  listen(toggleLicenseBtn, 'click', handleToggleLicense);

  for (const [id, btn] of navButtons.entries()) {
    listen(btn, 'click', () => {
      if (state.destroyed) return;
      navScrollLockUntil = Date.now() + 450;
      setActiveNav(id);
      const sec = sectionMap.get(id);
      sec?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    });
  }

  for (const [key, ctrl] of secretControls.entries()) {
    listen(ctrl.toggleBtn, 'click', () => {
      if (state.destroyed || state.busySecrets) return;
      setSecretReveal(ctrl, !ctrl.revealed);
    });
    listen(ctrl.deleteBtn, 'click', () => {
      if (state.destroyed || state.busySecrets || !state.configured[key]) return;
      state.pendingDeleteKey = key;
      syncSecretControls();
      ctrl.confirmNoBtn.focus?.();
    });
    listen(ctrl.confirmYesBtn, 'click', () => {
      void handleConfirmDelete(key);
    });
    listen(ctrl.confirmNoBtn, 'click', () => {
      state.pendingDeleteKey = null;
      syncSecretControls();
      ctrl.deleteBtn.focus?.();
    });
  }

  function open(sectionId) {
    if (state.destroyed) return Promise.resolve(null);
    const targetSection = typeof sectionId === 'string' && sectionMap.has(sectionId) ? sectionId : 'secrets';
    if (!state.opened) {
      state.opened = true;
      state.previouslyFocused = doc.activeElement ?? null;
      if (manageContainerHidden) container.hidden = false;
      overlay.hidden = false;
      doc.addEventListener?.('keydown', handleDocKeyDown, true);
      clearSecretInputs();
      state.pendingDeleteKey = null;
      setActiveNav(targetSection);
      syncSecretControls();
      syncSettingsControls();
      closeBtn.focus?.();
    } else if (typeof sectionId === 'string' && sectionMap.has(sectionId)) {
      setActiveNav(targetSection);
    }
    const res = refresh();
    if (targetSection !== 'secrets') {
      navScrollLockUntil = Date.now() + 450;
      sectionMap.get(targetSection)?.scrollIntoView?.({ behavior: 'auto', block: 'start' });
    }
    return res;
  }

  function close() {
    if (state.destroyed || !state.opened) return;
    state.opened = false;
    state.pendingDeleteKey = null;
    clearSecretInputs();
    syncSecretControls();
    overlay.hidden = true;
    if (manageContainerHidden) container.hidden = true;
    doc.removeEventListener?.('keydown', handleDocKeyDown, true);
    const prev = state.previouslyFocused;
    state.previouslyFocused = null;
    let target = prev && typeof prev.focus === 'function' && prev.isConnected !== false ? prev : null;
    if (target && (target.hidden || target.closest?.('[hidden]'))) {
      const moreBtn = typeof doc.getElementById === 'function' ? doc.getElementById('desk-bar-more') : null;
      target = moreBtn && !moreBtn.hidden && !moreBtn.closest?.('[hidden]') ? moreBtn : null;
    }
    if (target) target.focus();
    try {
      onClose?.();
    } catch {
      // Ignore close callback error.
    }
  }

  function toggle(force) {
    const next = typeof force === 'boolean' ? force : !state.opened;
    if (next) open();
    else close();
    return isOpen();
  }

  function isOpen() {
    return Boolean(state.opened && !state.destroyed);
  }

  function destroy() {
    if (state.destroyed) return;
    state.destroyed = true;
    state.opened = false;
    state.refreshSeq += 1;
    state.pendingDeleteKey = null;
    clearSecretInputs();
    doc.removeEventListener?.('keydown', handleDocKeyDown, true);
    while (cleanups.length) {
      const off = cleanups.pop();
      try { off(); } catch {}
    }
    overlay.remove?.();
    releaseStyle(styleEl);
    state.previouslyFocused = null;
  }

  syncSecretControls();
  syncSettingsControls();

  return {
    open,
    close,
    toggle,
    isOpen,
    refresh,
    destroy,
  };
}
