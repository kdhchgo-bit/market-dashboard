import test from 'node:test';
import assert from 'node:assert/strict';
import { formatQualityBadge, describeQualityHelp } from '../src/status-ui.js';

test('X08: 없음 배지는 라벨을 유지하고 도움말에 원인과 위치를 담는다', () => {
  const r = formatQualityBadge({ mode: 'unavailable', note: '체결 내역이 없습니다.' }, 'kr');
  assert.equal(r.items[0].label, '없음');
  assert.match(r.help, /봉\/체결 데이터가 없습니다/);
  const kr = describeQualityHelp({ mode: 'unavailable' }, 'kr');
  assert.match(kr, /키움/);
  assert.match(kr, /설정 > API 키/);
  assert.match(describeQualityHelp({ mode: 'unavailable' }, 'us'), /Databento/);
  assert.match(describeQualityHelp({ mode: 'unavailable', note: '401 인증' }, 'us'), /Alpaca/);
  assert.match(describeQualityHelp({ mode: 'delayed' }, 'kr'), /휴장/);
  assert.equal(describeQualityHelp({ mode: 'realtime' }, 'crypto'), '');
});
