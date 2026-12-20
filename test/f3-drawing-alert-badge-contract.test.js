import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getDrawingAlertBadgeMap,
  getDrawingAlertBadgeStats,
} from '../src/drawing-alerts.js';

test('F3: getDrawingAlertBadgeMap preserves { count, activeCount } contract while getDrawingAlertBadgeStats exposes triggeredCount', () => {
  const rules = [
    { key: 'r1', alert: { state: 'armed', source: { kind: 'drawing', drawingId: 'd1' } } },
    { key: 'r2', alert: { state: 'triggered', source: { kind: 'drawing', drawingId: 'd1' } } },
    { key: 'r3', alert: { state: 'disabled', source: { kind: 'drawing', drawingId: 'd1' } } },
    { key: 'r4', alert: { state: 'triggered', source: { kind: 'drawing', drawingId: 'd2' } } },
  ];

  const badgeMap = getDrawingAlertBadgeMap(rules);
  assert.deepEqual(badgeMap.get('d1'), { count: 3, activeCount: 1 });
  assert.deepEqual(badgeMap.get('d2'), { count: 1, activeCount: 0 });
  assert.deepEqual(Object.keys(badgeMap.get('d1')), ['count', 'activeCount']);
  assert.equal(JSON.stringify(badgeMap.get('d2')), '{"count":1,"activeCount":0}');
  assert.equal(badgeMap.get('d2').triggeredCount, 1);

  const statsMap = getDrawingAlertBadgeStats(rules);
  assert.deepEqual(statsMap.get('d1'), { count: 3, activeCount: 1, triggeredCount: 1 });
  assert.deepEqual(statsMap.get('d2'), { count: 1, activeCount: 0, triggeredCount: 1 });
  assert.deepEqual(Object.keys(statsMap.get('d1')), ['count', 'activeCount', 'triggeredCount']);
  assert.equal(getDrawingAlertBadgeStats(null).size, 0);
});
