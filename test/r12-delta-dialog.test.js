import test from 'node:test';
import assert from 'node:assert/strict';
import { createDeltaAlertManager, openDeltaAlertDialog } from '../src/footprint-delta-alert.js';

const base = { exchange: 'crypto', symbol: 'BTCUSDT', interval: '1m' };

function fakeDoc() {
  const nodes = [];
  const doc = { activeElement: null };
  const element = tag => {
    const handlers = {};
    const el = {
      tag, id: '', attrs: {}, children: [], textContent: '', value: '', hidden: false, isConnected: true,
      setAttribute(k, v) { this.attrs[k] = v; },
      appendChild(c) { this.children.push(c); return c; },
      append(...c) { this.children.push(...c); },
      after(c) { this.next = c; },
      addEventListener(type, fn) { handlers[type] = fn; },
      removeEventListener(type, fn) { if (handlers[type] === fn) delete handlers[type]; },
      fire(type, event = {}) { handlers[type]?.(event); },
      has: type => Boolean(handlers[type]),
      focus() { doc.activeElement = this; },
      remove() { this.isConnected = false; },
    };
    nodes.push(el);
    return el;
  };
  Object.assign(doc, {
    createElement: element,
    getElementById: id => nodes.find(n => n.id === id && n.isConnected) ?? null,
    body: element('body'),
    defaultView: element('window'),
  });
  const opener = element('button');
  opener.id = 'alerts-delta-create';
  const q = name => nodes.findLast(n => n.attrs['data-fpd'] === name);
  return { doc, nodes, opener, q };
}

const key = (name, extra = {}) => {
  const e = { key: name, stopped: false, prevented: false, ...extra };
  e.stopPropagation = () => { e.stopped = true; };
  e.preventDefault = () => { e.prevented = true; };
  return e;
};

function open() {
  const env = fakeDoc();
  const manager = createDeltaAlertManager({ doc: env.doc });
  env.opener.focus();
  const root = openDeltaAlertDialog({ doc: env.doc, manager, getScope: () => base });
  return { ...env, manager, root };
}

test('열면 포커스가 창 안으로 가고, Esc 는 이 창만 닫은 뒤 포커스를 돌려준다', () => {
  const { doc, opener, q, root } = open();
  assert.equal(doc.activeElement, q('condition'));
  const e = key('Escape');
  doc.defaultView.fire('keydown', e);
  assert.deepEqual([e.stopped, e.prevented, root.isConnected], [true, true, false]);
  assert.equal(doc.activeElement, opener);
  assert.equal(doc.defaultView.has('keydown'), false);
});

test('IME 조합 중 Esc 는 닫지 않고 뒤로도 전달하지 않는다', () => {
  const { doc, root } = open();
  for (const extra of [{ isComposing: true }, { keyCode: 229 }]) {
    const e = key('Escape', extra);
    doc.defaultView.fire('keydown', e);
    assert.deepEqual([e.stopped, e.prevented, root.isConnected], [true, false, true]);
  }
});

test('닫기 버튼도 포커스를 돌려주고 키 감시를 해제한다. 머리·본문·바닥 구조', () => {
  const { doc, nodes, opener, q, root } = open();
  const box = root.children.find(n => n.className === 'fpd-box' || n.attrs.class === 'fpd-box');
  assert.deepEqual(box.children.map(n => n.attrs.class), ['fpd-head', 'fpd-body', 'fpd-foot']);
  q('close').fire('click');
  assert.equal(doc.activeElement, opener);
  assert.equal(doc.defaultView.has('keydown'), false);
  const css = nodes.find(n => n.tag === 'style').textContent;
  assert.doesNotMatch(css, /--panel-bg/);
});

test('알림 탭 버튼 옆에 규칙 수를 표시하고 0건이면 숨긴다', () => {
  const { opener, manager } = open();
  const count = opener.next;
  assert.equal(count.hidden, true);
  const rule = manager.add({ ...base, condition: 'gte', trigger: 'close', threshold: 30 });
  assert.equal(count.hidden, false);
  assert.match(count.textContent, /풋프린트 델타 % 규칙 1건/);
  manager.remove(rule.id);
  assert.equal(count.hidden, true);
});
