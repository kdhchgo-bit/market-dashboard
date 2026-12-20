const STYLE_ATTR = 'data-pine-inputs-style';
const DEFAULT_SOURCE_OPTIONS = [
  { value: 'open', label: '시가 (open)' },
  { value: 'high', label: '고가 (high)' },
  { value: 'low', label: '저가 (low)' },
  { value: 'close', label: '종가 (close)' },
  { value: 'hl2', label: '고저평균 (hl2)' },
  { value: 'hlc3', label: '고저종평균 (hlc3)' },
  { value: 'hlcc4', label: '가중종가 (hlcc4)' },
  { value: 'ohlc4', label: '시고저종평균 (ohlc4)' },
];
const DEFAULT_TIMEFRAME_OPTIONS = [
  { value: '', label: '차트 동일' },
  { value: '1', label: '1분' },
  { value: '3', label: '3분' },
  { value: '5', label: '5분' },
  { value: '15', label: '15분' },
  { value: '30', label: '30분' },
  { value: '60', label: '1시간' },
  { value: '240', label: '4시간' },
  { value: 'D', label: '1일' },
  { value: 'W', label: '1주' },
  { value: 'M', label: '1개월' },
];

const SELECT_CAPABLE_TYPES = new Set([
  'string',
  'source',
  'timeframe',
  'enum',
  'int',
  'float',
  'price',
  'session',
]);

const PINE_INPUTS_CSS = `
.pine-inputs-form {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  padding: 8px;
  max-width: 100%;
  max-height: 156px;
  overflow-y: auto;
  box-sizing: border-box;
  scrollbar-width: thin;
  background: var(--surface, #171e28);
  border: 1px solid var(--border, #2b3440);
  border-radius: 6px;
  color: var(--text, #e8edf5);
  font-size: 12px;
}

.pine-inputs-field {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  max-width: 100%;
}

.pine-inputs-field[data-pine-input-inactive="true"] .pine-inputs-label {
  opacity: 0.65;
  cursor: help;
}

.pine-inputs-label {
  color: var(--muted, #aeb9c8);
  font-size: 11.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 140px;
  user-select: none;
}

.pine-inputs-control {
  min-height: 28px;
  max-width: 100%;
  box-sizing: border-box;
  background: var(--panel, #141b25);
  color: var(--text, #e8edf5);
  border: 1px solid var(--border, #2b3440);
  border-radius: 4px;
  padding: 4px 8px;
  font-size: 12px;
  line-height: 1.3;
}

.pine-inputs-control:focus {
  outline: none;
  border-color: var(--accent, #2962ff);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent, #2962ff) 25%, transparent);
}

.pine-inputs-control:focus-visible,
.pine-inputs-checkbox:focus-visible {
  outline: 2px solid var(--accent, #2962ff);
  outline-offset: 1px;
}

.pine-inputs-control:disabled,
.pine-inputs-checkbox:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.pine-inputs-control[type="number"] {
  width: 80px;
  font-variant-numeric: tabular-nums;
}

.pine-inputs-control[type="text"] {
  width: 120px;
}

.pine-inputs-control[type="datetime-local"] {
  width: 176px;
}

.pine-inputs-control[type="color"] {
  width: 34px;
  height: 28px;
  padding: 2px;
  cursor: pointer;
}

.pine-inputs-textarea {
  min-width: 160px;
  min-height: 52px;
  resize: vertical;
  font-family: inherit;
}

.pine-inputs-checkbox,
.pine-inputs-form input[type="checkbox"] {
  width: 16px;
  height: 16px;
  padding: 0;
  accent-color: var(--accent, #2962ff);
  cursor: pointer;
  margin: 0;
}

.pine-inputs-warnings {
  flex: 1 0 100%;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px;
  background: rgba(245, 158, 11, 0.12);
  border: 1px solid rgba(245, 158, 11, 0.45);
  border-radius: 4px;
  color: var(--warn, #fde68a);
  font-size: 11.5px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

:root[data-tv-theme="light"] .pine-inputs-warnings {
  background: rgba(217, 119, 6, 0.1);
  border-color: rgba(154, 87, 0, 0.35);
  color: var(--warn, #9a5700);
}
`;

function resolveDocument(container) {
  if (container?.ownerDocument) return container.ownerDocument;
  if (typeof document !== 'undefined') return document;
  return null;
}

function ensureStyleInjected(doc, container) {
  if (!doc || typeof doc.createElement !== 'function') return null;

  if (typeof doc.querySelector === 'function') {
    const existing = doc.querySelector(`style[${STYLE_ATTR}]`);
    if (existing) return existing;
  } else if (doc.head?.children) {
    const found = Array.from(doc.head.children).find(
      (el) => el?.tagName === 'STYLE' && el?.getAttribute?.(STYLE_ATTR) !== null
    );
    if (found) return found;
  }

  const styleEl = doc.createElement('style');
  styleEl.setAttribute?.(STYLE_ATTR, '');
  styleEl.textContent = PINE_INPUTS_CSS;
  const target = doc.head || doc.documentElement || container;
  if (target && typeof target.appendChild === 'function') {
    target.appendChild(styleEl);
  }
  return styleEl;
}

const NAMED_COLORS = {
  aqua: '#00bcd4',
  black: '#363a45',
  blue: '#2962ff',
  fuchsia: '#e040fb',
  gray: '#787b86',
  grey: '#787b86',
  green: '#4caf50',
  lime: '#00e676',
  maroon: '#880e4f',
  navy: '#311b92',
  olive: '#808000',
  orange: '#ff9800',
  purple: '#9c27b0',
  red: '#ff5252',
  silver: '#b2b5be',
  teal: '#00897b',
  white: '#ffffff',
  yellow: '#ffeb3b',
};

const MAX_STRING_INPUT_LEN = 10000;

function normalizeHexColor(value) {
  if (typeof value !== 'string') return '#000000';
  const trimmed = value.trim();
  const named = NAMED_COLORS[trimmed.toLowerCase()];
  if (named) return named;
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase();
  if (/^#[0-9a-fA-F]{8}$/.test(trimmed)) return trimmed.slice(0, 7).toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  const rgbMatch = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*[\d.]+)?\s*\)$/i.exec(trimmed);
  if (rgbMatch) {
    const toHex = (n) => Math.max(0, Math.min(255, Math.round(Number(n)))).toString(16).padStart(2, '0');
    return `#${toHex(rgbMatch[1])}${toHex(rgbMatch[2])}${toHex(rgbMatch[3])}`;
  }
  return '#000000';
}

function formatEpochToDatetimeLocal(ms) {
  const num = Number(ms);
  if (!Number.isFinite(num)) return '';
  const d = new Date(num);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function parseDatetimeLocalToEpoch(raw, fallback) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const str = String(raw ?? '').trim();
  if (!str) return fallback;
  if (/^-?\d+$/.test(str)) {
    const n = Number(str);
    return Number.isFinite(n) ? n : fallback;
  }
  const parsed = Date.parse(str.endsWith('Z') ? str : `${str}Z`);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function resolveInputKey(meta, index) {
  if (meta?.title) return String(meta.title);
  if (meta?.name) return String(meta.name);
  if (meta?.id) return String(meta.id);
  return `input_${index}`;
}

function resolveInitialValue(meta, key, currentValues) {
  if (currentValues && typeof currentValues === 'object') {
    if (Object.prototype.hasOwnProperty.call(currentValues, key)) {
      return currentValues[key];
    }
    if (meta?.name && Object.prototype.hasOwnProperty.call(currentValues, meta.name)) {
      return currentValues[meta.name];
    }
    if (meta?.id && Object.prototype.hasOwnProperty.call(currentValues, meta.id)) {
      return currentValues[meta.id];
    }
  }
  return meta?.defval;
}

function clampNumber(value, minVal, maxVal) {
  let out = value;
  if (Number.isFinite(Number(minVal)) && minVal !== null && minVal !== '') {
    out = Math.max(Number(minVal), out);
  }
  if (Number.isFinite(Number(maxVal)) && maxVal !== null && maxVal !== '') {
    out = Math.min(Number(maxVal), out);
  }
  return out;
}

function coerceValue(type, rawValue, fallback, meta) {
  switch (type) {
    case 'int': {
      const num = Number(rawValue);
      if (!Number.isFinite(num)) return fallback;
      const clamped = clampNumber(Math.trunc(num), meta?.minval ?? meta?.min, meta?.maxval ?? meta?.max);
      return Math.trunc(clamped);
    }
    case 'float':
    case 'price': {
      const num = Number(rawValue);
      if (!Number.isFinite(num)) return fallback;
      return clampNumber(num, meta?.minval ?? meta?.min, meta?.maxval ?? meta?.max);
    }
    case 'time':
      return parseDatetimeLocalToEpoch(rawValue, Number.isFinite(Number(fallback)) ? Number(fallback) : 0);
    case 'bool':
      return Boolean(rawValue);
    case 'color':
      return normalizeHexColor(String(rawValue ?? fallback ?? '#000000'));
    default: {
      if (rawValue == null) return '';
      const str = String(rawValue);
      return str.length > MAX_STRING_INPUT_LEN ? str.slice(0, MAX_STRING_INPUT_LEN) : str;
    }
  }
}

function clearElementChildren(el) {
  if (!el) return;
  if (typeof el.replaceChildren === 'function') {
    el.replaceChildren();
    return;
  }
  if (Array.isArray(el.children)) {
    while (el.children.length > 0) {
      const child = el.children[el.children.length - 1];
      if (typeof el.removeChild === 'function') {
        el.removeChild(child);
      } else {
        el.children.pop();
      }
    }
  }
  el.textContent = '';
}

let controlSeq = 0;

/**
 * Creates a PineTS indicator inputs UI controller mounted into `container`.
 * @param {{ container: HTMLElement, onChange?: (values: Record<string, any>) => void }} options
 */
export function createPineInputsController({ container, onChange } = {}) {
  const doc = resolveDocument(container);
  ensureStyleInjected(doc, container);

  let destroyed = false;
  let values = {};
  let warningsEl = null;
  const cleanups = [];

  function removeListeners() {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      try {
        fn();
      } catch {}
    }
  }

  function clear() {
    removeListeners();
    values = {};
    warningsEl = null;
    clearElementChildren(container);
  }

  function getValues() {
    return { ...values };
  }

  function emitChange() {
    if (destroyed || typeof onChange !== 'function') return;
    onChange(getValues());
  }

  function attachControlListener(el, eventName, handler) {
    if (!el || typeof el.addEventListener !== 'function') return;
    el.addEventListener(eventName, handler);
    cleanups.push(() => {
      if (typeof el.removeEventListener === 'function') {
        el.removeEventListener(eventName, handler);
      }
    });
  }

  function applyDisabledIfInactive(el, meta) {
    if (meta?.active === false) {
      el.disabled = true;
      el.setAttribute?.('disabled', '');
      el.setAttribute?.('aria-disabled', 'true');
    }
  }

  function createControlElement(meta, key, initialValue, inputId, labelText) {
    const type = String(meta?.type || 'string').toLowerCase();

    if (type === 'bool') {
      const input = doc.createElement('input');
      input.id = inputId;
      input.type = 'checkbox';
      input.className = 'pine-inputs-checkbox';
      input.setAttribute?.('data-pine-input-key', key);
      input.setAttribute?.('aria-label', labelText);
      applyDisabledIfInactive(input, meta);
      const checked = coerceValue('bool', initialValue, false, meta);
      input.checked = checked;
      values[key] = checked;

      const handleChange = () => {
        const next = Boolean(input.checked);
        if (values[key] === next) return;
        values[key] = next;
        emitChange();
      };
      attachControlListener(input, 'change', handleChange);
      return input;
    }

    let selectOptions = null;
    if (Array.isArray(meta?.options) && meta.options.length > 0 && SELECT_CAPABLE_TYPES.has(type)) {
      selectOptions = meta.options;
    } else if (type === 'source') {
      selectOptions = DEFAULT_SOURCE_OPTIONS;
    } else if (type === 'timeframe') {
      selectOptions = DEFAULT_TIMEFRAME_OPTIONS;
    }

    if (selectOptions) {
      const select = doc.createElement('select');
      select.id = inputId;
      select.className = 'pine-inputs-control';
      select.setAttribute?.('data-pine-input-key', key);
      select.setAttribute?.('aria-label', labelText);
      applyDisabledIfInactive(select, meta);

      const firstDefault = typeof selectOptions[0] === 'object' && selectOptions[0] !== null
        ? selectOptions[0].value
        : selectOptions[0];
      const coerced = coerceValue(type, initialValue, firstDefault ?? '', meta);
      const coercedStr = String(coerced);

      let matchedOption = false;
      for (const opt of selectOptions) {
        const optValue = typeof opt === 'object' && opt !== null ? String(opt.value ?? '') : String(opt);
        const optLabel = typeof opt === 'object' && opt !== null ? String(opt.label ?? optValue) : optValue;
        if (optValue === coercedStr) matchedOption = true;
        const optionEl = doc.createElement('option');
        optionEl.value = optValue;
        optionEl.textContent = optLabel;
        select.appendChild(optionEl);
      }

      if (!matchedOption && initialValue != null && coercedStr !== '') {
        const customOpt = doc.createElement('option');
        customOpt.value = coercedStr;
        customOpt.textContent = coercedStr;
        select.appendChild(customOpt);
      }

      select.value = coercedStr;
      values[key] = coerced;

      const handleChange = () => {
        const next = coerceValue(type, select.value, values[key], meta);
        if (values[key] === next) return;
        values[key] = next;
        emitChange();
      };
      attachControlListener(select, 'change', handleChange);
      return select;
    }

    if (type === 'int' || type === 'float' || type === 'price') {
      const input = doc.createElement('input');
      input.id = inputId;
      input.type = 'number';
      input.className = 'pine-inputs-control';
      input.setAttribute?.('data-pine-input-key', key);
      input.setAttribute?.('aria-label', labelText);
      applyDisabledIfInactive(input, meta);

      const minVal = meta?.minval ?? meta?.min;
      const maxVal = meta?.maxval ?? meta?.max;
      const stepVal = meta?.step ?? (type === 'int' ? 1 : 'any');

      if (minVal !== undefined && minVal !== null) {
        input.min = String(minVal);
        input.setAttribute?.('min', String(minVal));
      }
      if (maxVal !== undefined && maxVal !== null) {
        input.max = String(maxVal);
        input.setAttribute?.('max', String(maxVal));
      }
      if (stepVal !== undefined && stepVal !== null) {
        input.step = String(stepVal);
        input.setAttribute?.('step', String(stepVal));
      }

      const coerced = coerceValue(type, initialValue, 0, meta);
      input.value = coerced === undefined ? '' : String(coerced);
      values[key] = coerced;

      const handleUpdate = (syncInput = false) => {
        if (input.value === '' || input.value == null) return;
        const next = coerceValue(type, input.value, values[key], meta);
        if (syncInput && String(next) !== String(input.value)) {
          input.value = String(next);
        }
        if (values[key] === next) return;
        values[key] = next;
        emitChange();
      };
      attachControlListener(input, 'input', () => handleUpdate(false));
      attachControlListener(input, 'change', () => handleUpdate(true));
      return input;
    }

    if (type === 'color') {
      const input = doc.createElement('input');
      input.id = inputId;
      input.type = 'color';
      input.className = 'pine-inputs-control';
      input.setAttribute?.('data-pine-input-key', key);
      input.setAttribute?.('aria-label', labelText);
      applyDisabledIfInactive(input, meta);

      const coerced = coerceValue('color', initialValue, '#000000', meta);
      input.value = coerced;
      values[key] = coerced;

      const handleUpdate = () => {
        const next = normalizeHexColor(input.value);
        if (values[key] === next) return;
        values[key] = next;
        emitChange();
      };
      attachControlListener(input, 'input', handleUpdate);
      attachControlListener(input, 'change', handleUpdate);
      return input;
    }

    if (type === 'time') {
      const input = doc.createElement('input');
      input.id = inputId;
      input.type = 'datetime-local';
      input.className = 'pine-inputs-control';
      input.setAttribute?.('data-pine-input-key', key);
      input.setAttribute?.('aria-label', labelText);
      applyDisabledIfInactive(input, meta);

      const coerced = coerceValue('time', initialValue, 0, meta);
      input.value = formatEpochToDatetimeLocal(coerced);
      values[key] = coerced;

      const handleUpdate = () => {
        const next = coerceValue('time', input.value, values[key], meta);
        if (values[key] === next) return;
        values[key] = next;
        emitChange();
      };
      attachControlListener(input, 'change', handleUpdate);
      return input;
    }

    if (type === 'text_area') {
      const textarea = doc.createElement('textarea');
      textarea.id = inputId;
      textarea.rows = 2;
      textarea.className = 'pine-inputs-control pine-inputs-textarea';
      textarea.setAttribute?.('data-pine-input-key', key);
      textarea.setAttribute?.('aria-label', labelText);
      applyDisabledIfInactive(textarea, meta);

      const coerced = coerceValue('string', initialValue, '', meta);
      textarea.value = coerced;
      values[key] = coerced;

      const handleUpdate = () => {
        const raw = String(textarea.value ?? '');
        const next = raw.length > MAX_STRING_INPUT_LEN ? raw.slice(0, MAX_STRING_INPUT_LEN) : raw;
        if (values[key] === next) return;
        values[key] = next;
        emitChange();
      };
      attachControlListener(textarea, 'input', handleUpdate);
      attachControlListener(textarea, 'change', handleUpdate);
      return textarea;
    }

    const input = doc.createElement('input');
    input.id = inputId;
    input.type = 'text';
    input.className = 'pine-inputs-control';
    input.setAttribute?.('data-pine-input-key', key);
    input.setAttribute?.('aria-label', labelText);
    applyDisabledIfInactive(input, meta);

    const coerced = coerceValue('string', initialValue, '', meta);
    input.value = coerced;
    values[key] = coerced;

    const handleUpdate = () => {
      const raw = String(input.value ?? '');
      const next = raw.length > MAX_STRING_INPUT_LEN ? raw.slice(0, MAX_STRING_INPUT_LEN) : raw;
      if (values[key] === next) return;
      values[key] = next;
      emitChange();
    };
    attachControlListener(input, 'input', handleUpdate);
    attachControlListener(input, 'change', handleUpdate);
    return input;
  }

  function setWarnings(warnings) {
    if (destroyed || !container || !doc) return;
    if (warningsEl && warningsEl.parentNode) {
      warningsEl.parentNode.removeChild(warningsEl);
      warningsEl = null;
    }
    if (!Array.isArray(warnings) || warnings.length === 0) return;

    const box = doc.createElement('div');
    box.className = 'pine-inputs-warnings';
    box.setAttribute?.('role', 'status');
    for (const w of warnings) {
      const line = doc.createElement('div');
      const prefix = w?.line ? `[L${w.line}] ` : '';
      line.textContent = `⚠ ${prefix}${w?.message || String(w)}`;
      box.appendChild(line);
    }
    const form = container.children
      ? Array.from(container.children).find(el => el?.className === 'pine-inputs-form')
      : null;
    if (form) {
      form.appendChild(box);
    } else {
      container.appendChild(box);
    }
    warningsEl = box;
  }

  function setInputsMeta(inputsMeta, currentValues) {
    if (destroyed) return;
    clear();

    if (!container || !doc || !Array.isArray(inputsMeta) || inputsMeta.length === 0) {
      return;
    }

    const form = doc.createElement('div');
    form.className = 'pine-inputs-form';

    for (let i = 0; i < inputsMeta.length; i += 1) {
      const meta = inputsMeta[i];
      if (!meta || typeof meta !== 'object') continue;

      const key = resolveInputKey(meta, i);
      const initialValue = resolveInitialValue(meta, key, currentValues);
      controlSeq += 1;
      const inputId = `pine-input-${controlSeq}`;
      const labelText = meta.title || meta.name || key;

      const field = doc.createElement('div');
      field.className = 'pine-inputs-field';
      if (meta.group) {
        field.setAttribute?.('data-pine-input-group', String(meta.group));
      }

      const label = doc.createElement('label');
      label.className = 'pine-inputs-label';
      label.htmlFor = inputId;
      label.setAttribute?.('for', inputId);
      label.textContent = labelText;

      const control = createControlElement(meta, key, initialValue, inputId, labelText);
      const inactiveReason = meta.active === false
        ? (meta.disabledReason ? String(meta.disabledReason) : '현재 스크립트 설정에서는 이 입력을 변경할 수 없습니다.')
        : '';
      if (meta.active === false) {
        field.setAttribute?.('data-pine-input-inactive', 'true');
      }
      const tooltipText = meta.tooltip
        ? (inactiveReason ? `${meta.tooltip} (비활성: ${inactiveReason})` : String(meta.tooltip))
        : (inactiveReason ? `비활성: ${inactiveReason}` : '');
      if (tooltipText) {
        label.title = tooltipText;
        control.title = tooltipText;
      }

      field.appendChild(label);
      field.appendChild(control);
      form.appendChild(field);
    }

    container.appendChild(form);
  }

  function destroy() {
    if (destroyed) return;
    clear();
    destroyed = true;
  }

  return {
    setInputsMeta,
    setWarnings,
    getValues,
    clear,
    destroy,
  };
}
