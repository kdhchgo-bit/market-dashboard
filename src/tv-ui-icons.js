/**
 * Minimal crisp 16x16 SVG icons for TradingView-style Market Desk chrome.
 *
 * Source & License:
 *   Lucide Icons (https://github.com/lucide-icons/lucide, https://lucide.dev)
 *   ISC License — Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022
 *   as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors.
 *
 * Zero TradingView logos, trademarks, or proprietary assets are included.
 */

export const TV_ICONS = Object.freeze({
  save: '<path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7"/><path d="M7 3v4a1 1 0 0 0 1 1h7"/>',
  layers: '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
  flame: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
  sliders: '<line x1="21" x2="14" y1="4" y2="4"/><line x1="10" x2="3" y1="4" y2="4"/><line x1="21" x2="12" y1="12" y2="12"/><line x1="8" x2="3" y1="12" y2="12"/><line x1="21" x2="16" y1="20" y2="20"/><line x1="12" x2="3" y1="20" y2="20"/><line x1="14" x2="14" y1="2" y2="6"/><line x1="8" x2="8" y1="10" y2="14"/><line x1="16" x2="16" y1="18" y2="22"/>',
  history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
  panelRight: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/>',
  panelBottom: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 15h18"/>',
  settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  keyboard: '<path d="M10 8h.01"/><path d="M12 12h.01"/><path d="M14 8h.01"/><path d="M16 12h.01"/><path d="M18 8h.01"/><path d="M6 8h.01"/><path d="M7 16h10"/><path d="M8 12h.01"/><rect width="20" height="16" x="2" y="4" rx="2"/>',
  barChart: '<line x1="12" x2="12" y1="20" y2="10"/><line x1="18" x2="18" y1="20" y2="4"/><line x1="6" x2="6" y1="20" y2="16"/>',
  externalLink: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  chevronUp: '<path d="m18 15-6-6-6 6"/>',
});

export const DESK_BAR_ICON_MAP = Object.freeze({
  'workspace-save': 'save',
  'footprint': 'barChart',
  'tpo': 'layers',
  'heatmap-overlay': 'flame',
  'heatmap-settings': 'sliders',
  'footprint-options': 'sliders',
  'tpo-options': 'sliders',
  'bar-replay-open': 'history',
  'right-dock-toggle': 'panelRight',
  'bottom-dock-toggle': 'panelBottom',
  'settings-open': 'settings',
});

/**
 * Create a lightweight aria-hidden span containing a Lucide SVG icon.
 * Works in both real DOM and minimal test DOM environments.
 * @param {string} name
 * @param {{ doc?: Document }} [options]
 * @returns {HTMLElement|null}
 */
export function createTvIcon(name, { doc = typeof document !== 'undefined' ? document : null } = {}) {
  const paths = TV_ICONS[name];
  if (!paths || !doc || typeof doc.createElement !== 'function') return null;
  const span = doc.createElement('span');
  span.className = 'tv-icon';
  span.setAttribute('aria-hidden', 'true');
  span.setAttribute('data-tv-icon', name);
  span.innerHTML = `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">${paths}</svg>`;
  return span;
}

/**
 * Inject crisp Lucide icons into Market Desk toolbar & dock action buttons idempotently.
 * Preserves all existing button textContent/labels and event listeners.
 * @param {Document} [doc]
 * @returns {number} count of newly injected icons
 */
export function injectDeskBarIcons(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc || typeof doc.getElementById !== 'function') return 0;
  let injected = 0;

  for (const [id, iconName] of Object.entries(DESK_BAR_ICON_MAP)) {
    const el = doc.getElementById(id);
    if (!el || el.querySelector?.('.tv-icon')) continue;
    const icon = createTvIcon(iconName, { doc });
    if (!icon) continue;
    if (typeof el.prepend === 'function') {
      el.prepend(icon);
    } else if (typeof el.insertBefore === 'function') {
      el.insertBefore(icon, el.firstChild || null);
    }
    injected += 1;
  }

  if (typeof doc.querySelectorAll === 'function') {
    for (const btn of doc.querySelectorAll('.dock-detach')) {
      if (btn.querySelector?.('.tv-icon')) continue;
      const icon = createTvIcon('externalLink', { doc });
      if (icon && typeof btn.prepend === 'function') {
        btn.prepend(icon);
        injected += 1;
      }
    }
    for (const btn of doc.querySelectorAll('.dock-close')) {
      if (btn.querySelector?.('.tv-icon')) continue;
      const icon = createTvIcon('x', { doc });
      if (icon && typeof btn.prepend === 'function') {
        btn.prepend(icon);
        injected += 1;
      }
    }
  }

  return injected;
}
