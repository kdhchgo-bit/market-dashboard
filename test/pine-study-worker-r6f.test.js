import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const pinetsBrowserUrl = pathToFileURL(
  path.resolve(repoRoot, 'node_modules/pinets/dist/pinets.min.browser.es.js')
).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '/vendor/pinets.mjs') {
      return { shortCircuit: true, url: pinetsBrowserUrl };
    }
    return nextResolve(specifier, context);
  },
});

const WORKER_APIS = [
  'fetch',
  'WebSocket',
  'EventSource',
  'XMLHttpRequest',
  'importScripts',
];

const originalProto = Object.getPrototypeOf(globalThis);
class WorkerGlobalScope {}
Object.setPrototypeOf(WorkerGlobalScope.prototype, originalProto);

for (const name of WORKER_APIS) {
  const stub = function stubApi() {};
  Object.defineProperty(WorkerGlobalScope.prototype, name, {
    value: stub,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(globalThis, name, {
    value: stub,
    writable: true,
    configurable: true,
  });
}

Object.defineProperty(WorkerGlobalScope.prototype, 'postMessage', {
  value: function protoPostMessage() {},
  writable: true,
  configurable: true,
});
Object.defineProperty(WorkerGlobalScope.prototype, 'onmessage', {
  value: null,
  writable: true,
  configurable: true,
});

Object.setPrototypeOf(globalThis, WorkerGlobalScope.prototype);
globalThis.WorkerGlobalScope = WorkerGlobalScope;

const postedReplies = [];
globalThis.self = globalThis;
Object.defineProperty(globalThis.self, 'postMessage', {
  value: (message) => {
    postedReplies.push(message);
  },
  writable: true,
  configurable: true,
});

await import('../src/study-worker.js');

async function dispatchWorkerMessage(data) {
  const index = postedReplies.length;
  await self.onmessage({ data });
  assert.equal(postedReplies.length, index + 1, 'expected exactly one reply per worker message');
  return postedReplies[index];
}

const baseStart = Date.UTC(2026, 9, 1) / 1000;
const sampleBars = Array.from({ length: 40 }, (_, i) => {
  const wave = Math.sin(i / 2) * 10;
  const close = Number((100 + wave + (i % 2 === 0 ? 3 : -3)).toFixed(4));
  const open = Number((100 + Math.sin((i - 1) / 2) * 10).toFixed(4));
  const high = Number((Math.max(open, close) + 2).toFixed(4));
  const low = Number((Math.min(open, close) - 2).toFixed(4));
  return {
    time: baseStart + i * 3600,
    open,
    high,
    low,
    close,
    volume: 1000 + i * 25,
  };
});

test('1. indicatorMeta, overlay=false, hline, dynamic color, and offset are preserved in richPlots', async () => {
  const reply = await dispatchWorkerMessage({
    language: 'pine',
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
    bars: sampleBars,
    code: `//@version=5
indicator("RSI Panel", shorttitle="RSIP", overlay=false, format=format.price, precision=2, scale=scale.left)
r = ta.rsi(close, 5)
plot(r, "RSI", color=r > 50 ? color.green : color.red, linewidth=2, offset=1)
hline(70, "OB", color=color.red, linestyle=hline.style_dashed)
hline(30, "OS", color=color.green, linestyle=hline.style_dotted)`,
  });

  assert.equal(reply.error, undefined);
  assert.deepEqual(reply.indicatorMeta, {
    title: 'RSI Panel',
    shorttitle: 'RSIP',
    overlay: false,
    format: 'price',
    precision: 2,
    scale: 'left',
  });

  const rsi = reply.richPlots.find(p => p.name === 'RSI');
  assert.ok(rsi);
  assert.equal(rsi.title, 'RSI');
  assert.equal(rsi.options.overlay, false);
  assert.equal(rsi.options.linewidth, 2);
  assert.equal(rsi.options.offset, 1);

  const dynamicColors = new Set(rsi.points.map(pt => pt.color).filter(Boolean));
  assert.ok(dynamicColors.size >= 2, `expected >= 2 dynamic colors, got ${[...dynamicColors]}`);

  const ob = reply.richPlots.find(p => p.name === 'OB');
  assert.ok(ob);
  assert.equal(ob.options.style, 'hline');
  assert.equal(ob.options.linestyle, 'dashed');
  assert.ok(ob.points.some(pt => pt.value === 70));

  // Backward-compatible legacy plots still have no options property.
  assert.ok(reply.plots.every(p => !('options' in p)));
});

test('2. fill (solid and gradient) is preserved in richPlots despite null point values', async () => {
  const reply = await dispatchWorkerMessage({
    language: 'pine',
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
    bars: sampleBars,
    code: `//@version=5
indicator("Fill Test", overlay=false)
r = ta.rsi(close, 5)
p1 = plot(r, "RSI")
p2 = plot(50, "Mid")
h1 = hline(70, "OB")
h2 = hline(30, "OS")
fill(h1, h2, color=color.new(color.blue, 90))
fill(p1, p2, top_value=70, bottom_value=30, top_color=color.red, bottom_color=color.green)`,
  });

  assert.equal(reply.error, undefined);
  const fills = reply.richPlots.filter(p => p.options.style === 'fill');
  assert.equal(fills.length, 2, 'expected both solid and gradient fills');

  const solidFill = fills.find(f => !f.options.gradient);
  assert.ok(solidFill);
  assert.equal(solidFill.options.plot1, 'OB');
  assert.equal(solidFill.options.plot2, 'OS');
  assert.ok(solidFill.points.some(pt => pt.options?.color));

  const gradFill = fills.find(f => f.options.gradient === true);
  assert.ok(gradFill);
  assert.equal(gradFill.options.plot1, 'RSI');
  assert.equal(gradFill.options.plot2, 'Mid');
  assert.ok(
    gradFill.points.some(pt => pt.options?.top_value === 70 && pt.options?.bottom_value === 30 && pt.options?.top_color && pt.options?.bottom_color),
    'gradient fill should preserve per-point top/bottom options'
  );
});

test('3. plotshape, plotchar, plotarrow, bgcolor, and barcolor are preserved in richPlots', async () => {
  const reply = await dispatchWorkerMessage({
    language: 'pine',
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
    bars: sampleBars,
    code: `//@version=5
indicator("Markers & Colors", overlay=true)
r = ta.rsi(close, 5)
plotshape(r > 55, "High", style=shape.triangleup, location=location.belowbar, color=color.green, text="HI", textcolor=color.white, size=size.small)
plotchar(r < 45, "Low", char="L", location=location.abovebar, color=color.red, text="LO")
plotarrow(r - 50, "Arrow", colorup=color.green, colordown=color.red)
bgcolor(r > 55 ? color.new(color.green, 80) : na, title="BG")
barcolor(r < 45 ? color.yellow : na, title="BC")`,
  });

  assert.equal(reply.error, undefined);

  const shape = reply.richPlots.find(p => p.name === 'High');
  assert.ok(shape);
  assert.equal(shape.options.style, 'shape');
  assert.equal(shape.options.shape, 'shape_triangle_up');
  assert.ok(
    shape.points.some(pt => pt.value === true && pt.options?.text === 'HI' && pt.options?.location === 'BelowBar'),
    'plotshape should preserve boolean true value and per-point options'
  );

  const pchar = reply.richPlots.find(p => p.name === 'Low');
  assert.ok(pchar);
  assert.equal(pchar.options.style, 'char');
  assert.equal(pchar.options.char, 'L');
  assert.ok(
    pchar.points.some(pt => pt.value === true && pt.options?.char === 'L'),
    'plotchar should preserve boolean true value and char option'
  );

  const arrow = reply.richPlots.find(p => p.name === 'Arrow');
  assert.ok(arrow);
  assert.ok(arrow.options.colorup);
  assert.ok(arrow.options.colordown);
  assert.ok(
    arrow.points.some(pt => Number.isFinite(pt.value) && pt.options?.color),
    'plotarrow should preserve finite values and per-point color'
  );

  const bg = reply.richPlots.find(p => p.name === 'BG');
  assert.ok(bg);
  assert.equal(bg.options.style, 'background');
  assert.ok(
    bg.points.some(pt => pt.value === true && typeof pt.options?.color === 'string'),
    'bgcolor should preserve truthy value and per-point color'
  );

  const bc = reply.richPlots.find(p => p.name === 'BC');
  assert.ok(bc);
  assert.equal(bc.options.style, 'barcolor');
  assert.ok(
    bc.points.some(pt => pt.value === true && typeof pt.options?.color === 'string'),
    'barcolor should preserve truthy value and per-point color'
  );
});

test('4. inputsMeta and inputs override work via Indicator(code, inputs)', async () => {
  const code = `//@version=5
indicator("Input Override", overlay=true)
len = input.int(14, "Length")
mult = input.float(2.0, "Multiplier")
plot(ta.sma(close, len) * mult, "ScaledSMA")`;

  const defaultReply = await dispatchWorkerMessage({
    language: 'pine',
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
    bars: sampleBars,
    code,
  });
  assert.equal(defaultReply.error, undefined);
  assert.equal(defaultReply.inputsMeta.length, 2);
  assert.equal(defaultReply.inputsMeta[0].title, 'Length');
  assert.equal(defaultReply.inputsMeta[0].defval, 14);
  assert.equal(defaultReply.inputsMeta[1].title, 'Multiplier');
  assert.equal(defaultReply.inputsMeta[1].defval, 2);

  const overrideReply = await dispatchWorkerMessage({
    language: 'pine',
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
    bars: sampleBars,
    code,
    inputs: { Length: 3, Multiplier: 1.0 },
  });
  assert.equal(overrideReply.error, undefined);

  const defLast = defaultReply.richPlots[0].points.at(-1).value;
  const ovLast = overrideReply.richPlots[0].points.at(-1).value;
  assert.notEqual(defLast, ovLast, 'input override should change computed plot values');

  const expectedSma3 = (sampleBars[37].close + sampleBars[38].close + sampleBars[39].close) / 3;
  assert.ok(Math.abs(ovLast - expectedSma3) < 1e-6);
});

test('5. richPlots supports more than 12 plots (up to 32)', async () => {
  const lines = ['//@version=5', 'indicator("ManyPlots", overlay=true)'];
  for (let i = 1; i <= 16; i += 1) {
    lines.push(`plot(close + ${i}, "P${i}")`);
  }
  const reply = await dispatchWorkerMessage({
    language: 'pine',
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
    bars: sampleBars,
    code: lines.join('\n'),
  });

  assert.equal(reply.error, undefined);
  assert.equal(reply.plots.length, 12, 'legacy plots remains capped at 12');
  assert.equal(reply.richPlots.length, 16, 'richPlots preserves > 12 plots up to 32');
});

test('6. error reporting includes line/column for compile errors and method for PineRuntimeError', async () => {
  const compileReply = await dispatchWorkerMessage({
    language: 'pine',
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
    bars: sampleBars,
    code: `//@version=5
indicator("SyntaxErr")
x = 1 + * 2
plot(x)`,
  });

  assert.ok(compileReply.error);
  assert.equal(compileReply.line, 3);
  assert.equal(compileReply.column, 10);

  const runtimeReply = await dispatchWorkerMessage({
    language: 'pine',
    symbol: 'BTCUSDT',
    interval: '1h',
    market: 'crypto',
    bars: sampleBars,
    code: `//@version=5
indicator("RuntimeErr")
a = array.new_float(0)
x = array.get(a, 5)
plot(x)`,
  });

  assert.ok(runtimeReply.error);
  assert.equal(runtimeReply.method, 'array.get');
});
