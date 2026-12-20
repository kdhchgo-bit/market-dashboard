import { getIndicator, registerIndicator } from 'openalgo-charts';
import 'openalgo-charts/indicators';

function fixedPivots(bars, periods) {
  const { upFractal, downFractal } = getIndicator('williams-fractals').calc(bars, { periods });
  const pivots = [];
  for (let i = 0; i < bars.length; i++) {
    const high = Number.isFinite(upFractal[i]);
    // An outside bar may contain both extremes, without telling us their order.
    if (high === Number.isFinite(downFractal[i])) continue;
    const point = { index: i, high, price: high ? upFractal[i] : downFractal[i] };
    const previous = pivots.at(-1);
    if (!previous) { pivots.push(point); continue; }
    if (high ? point.price <= previous.price : point.price >= previous.price) continue;
    if (high === previous.high) pivots[pivots.length - 1] = point;
    else pivots.push(point);
  }
  // A same-side fractal can still replace the last extreme until the opposite side appears.
  pivots.pop();
  return pivots;
}

function latestCount(pivots) {
  for (let start = pivots.length - 6; start >= 0; start--) {
    const points = pivots.slice(start, start + 9);
    const direction = points[0].high ? -1 : 1;
    const [origin, one, two, three, four, five, a, b, c] = points.map(p => p.price * direction);
    if (two <= origin || three <= one || four <= one || five <= three) continue;
    if (three - two < Math.min(one - origin, five - four)) continue;
    const corrected = points.length === 9 && b < five && c < a;
    return corrected ? points : points.slice(0, 6);
  }
  return [];
}

const labels = ['0', '1', '2', '3', '4', '5', 'A', 'B', 'C'];
registerIndicator({
  id: 'elliott-auto', name: '자동 엘리어트 파동 후보 · Elliott Wave Count', category: 'Trend', placement: 'onchart',
  inputs: [{
    key: 'periods', type: 'number', label: '변곡점 좌우 봉 수', default: 3, min: 2, max: 50, step: 1,
    tooltip: '작게 설정하면 짧은 파동을 찾습니다. 양쪽 봉과 반대쪽 변곡점이 확인된 최근 충격파 후보를 표시합니다.',
  }],
  plots: [],
  calc(bars, settings, _store, context) {
    if (!Array.isArray(bars) || !bars.length) return { count: [] };
    const periods = Math.max(2, Math.min(50, Math.floor(Number(settings?.periods) || 3)));
    const closed = context?.barState?.isConfirmed ? bars : bars.slice(0, -1);
    const points = closed.length >= periods * 2 + 1 ? latestCount(fixedPivots(closed, periods)) : [];
    const count = new Array(bars.length).fill(null);
    for (const point of points) count[point.index] = point.price;
    return { count };
  },
  draws({ bars, values } = {}) {
    if (!Array.isArray(bars) || !Array.isArray(values?.count)) return [];
    const points = [];
    values.count.forEach((price, i) => {
      if (price !== null && Number.isFinite(price) && bars[i]) points.push({ time: bars[i].time, price });
    });
    if (points.length < 6) return [];
    const rising = points[1].price > points[0].price;
    const impulseColor = rising ? '#43c7ae' : '#f48290';
    const correctionColor = '#e6b060';
    const line = (points, color) => ({ kind: 'polyline', overlay: true, points, color, lineWidth: 2 });
    const drawings = [line(points.slice(0, 6), impulseColor)];
    if (points.length === 9) drawings.push(line(points.slice(5), correctionColor));
    for (const [i, at] of points.entries()) {
      const high = (i % 2 === 1) === rising;
      drawings.push({
        kind: 'label', overlay: true, at, text: labels[i], verticalAlign: high ? 'bottom' : 'top',
        color: i < 6 ? impulseColor : correctionColor, textColor: '#101820', bold: true,
      });
    }
    return drawings;
  },
});
