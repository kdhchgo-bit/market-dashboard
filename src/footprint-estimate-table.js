// 추정(틱) 봉의 하단 집계 값. 화면 표시용 사본만 만들며 실체결 통계·CVD·알림에는 넣지 않는다.

/** 좁은 칸에서 라이브러리가 글자를 통째로 생략하지 않도록 자릿수를 줄인다(+3.69K → +3.7K, -12.4% → -12%). */
export function compactStatText(text) {
  const match = /^([+-]?)(\d+(?:\.\d+)?)([KMB%]?)$/.exec(text);
  if (!match || text.length <= 4) return text;
  const [, sign, digits, unit] = match;
  const value = Number(digits);
  return sign + (value >= 10 ? value.toFixed(0) : value.toFixed(1)) + unit;
}

const dayFormats = new Map();
function dayKey(time, timeZone) {
  let format = dayFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    dayFormats.set(timeZone, format);
  }
  return format.format(time * 1000);
}

function valueArea(cells, percent) {
  const volumes = cells.map(c => c.bidVol + c.askVol);
  const total = volumes.reduce((a, b) => a + b, 0);
  let poc = 0;
  for (let i = 1; i < volumes.length; i++) if (volumes[i] > volumes[poc]) poc = i;
  let upper = poc;
  let lower = poc;
  let sum = volumes[poc] ?? 0;
  while (sum < total * percent && (upper > 0 || lower < volumes.length - 1)) {
    const up = upper > 0 ? volumes[upper - 1] : -1;
    const down = lower < volumes.length - 1 ? volumes[lower + 1] : -1;
    sum += up >= down ? volumes[--upper] : volumes[++lower];
  }
  return { poc: cells[poc]?.price ?? 0, vah: cells[upper]?.price ?? 0, val: cells[lower]?.price ?? 0 };
}

/**
 * 실체결 통계와 추정 봉을 시간순으로 이어, 하단 표에 보일 통계를 돌려준다.
 * real 은 실체결 열의 누적값에 앞선 추정분을 더한 사본, estimated 는 추정 열의 통계다.
 */
export function mergeEstimateStats(realStats = [], estimates = [], { cvdOffset = 0, cvdReset = 'none', timezone = 'UTC', valueAreaPercent = 0.7 } = {}) {
  const timeline = [
    ...realStats.map((stat, index) => ({ time: stat.time, stat, index })),
    ...estimates.map(bar => ({ time: bar.time, bar })),
  ].sort((a, b) => a.time - b.time);
  const real = realStats.slice();
  const estimated = [];
  let base = { cvd: cvdOffset, cumVolume: 0 };
  let addDelta = 0;
  let addVolume = 0;
  let day;
  for (const entry of timeline) {
    if (cvdReset === 'session') {
      const next = dayKey(entry.time, timezone);
      if (day !== undefined && next !== day) {
        base = { cvd: 0, cumVolume: 0 };
        addDelta = addVolume = 0;
      }
      day = next;
    }
    if (entry.stat) {
      base = { cvd: entry.stat.cvd, cumVolume: entry.stat.cumVolume };
      if (addDelta || addVolume) {
        const cvd = base.cvd + addDelta;
        const cumVolume = base.cumVolume + addVolume;
        real[entry.index] = { ...entry.stat, cvd, cumVolume, cvdRatio: cumVolume > 0 ? cvd / cumVolume : 0 };
      }
      continue;
    }
    const bar = entry.bar;
    addDelta += bar.delta;
    addVolume += bar.volume;
    const cvd = base.cvd + addDelta;
    const cumVolume = base.cumVolume + addVolume;
    estimated.push({
      time: bar.time,
      volume: bar.volume,
      bidVolume: bar.sellVolume,
      askVolume: bar.buyVolume,
      delta: bar.delta,
      minDelta: null,
      maxDelta: null,
      deltaPct: bar.volume > 0 ? (bar.delta / bar.volume) * 100 : 0,
      cvd,
      cumVolume,
      cvdRatio: cumVolume > 0 ? cvd / cumVolume : 0,
      session: '-',
      trades: null,
      ...valueArea(bar.cells, valueAreaPercent),
    });
  }
  return { real, estimated };
}
