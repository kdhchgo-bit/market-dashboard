import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';

// Databento Live JSON protocol. One symbol per connection keeps venue depth unambiguous.
export function readNasdaqBook(socket, symbol, key, onBook, onFailure, { signal, onAuthenticated } = {}) {
  const lines = createInterface({ input: socket, crlfDelay: Infinity });
  const abort = () => {
    lines.close();
    if (!socket.destroyed) socket.destroy();
  };
  if (signal) {
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener('abort', abort, { once: true });
    socket.once('close', () => signal.removeEventListener('abort', abort));
  }
  lines.on('error', () => socket.destroy());
  lines.on('line', line => {
    if (signal?.aborted) return;
    if (line.startsWith('cram=')) {
      const hash = createHash('sha256').update(line.slice(5) + '|' + key).digest('hex');
      socket.write('auth=' + hash + '-' + key.slice(-5) + '|dataset=XNAS.ITCH|encoding=json|pretty_px=1|heartbeat_interval_s=15\n');
    } else if (line.startsWith('success=1')) {
      onAuthenticated?.();
      socket.write('schema=mbp-10|stype_in=raw_symbol|symbols=' + symbol + '\nstart_session=0\n');
    } else if (line.startsWith('success=0')) {
      const errorMatch = line.match(/(?:^|\|)error=([^|]+)/i);
      const detail = errorMatch ? errorMatch[1].trim() : '';
      if (/429|rate.?limit|too.?many|quota|concurrent|max.*connection|connection.*limit/i.test(detail)) {
        onFailure('Databento 호출·연결 제한 · ' + detail);
      } else if (/license|entitle|permission|dataset|plan|subscription|expired/i.test(detail)) {
        onFailure('Databento 권한·만료 오류 · ' + detail);
      } else {
        onFailure(detail
          ? 'Databento 인증 실패 · ' + detail + ' (API 키와 XNAS.ITCH 권한을 확인하세요.)'
          : 'Databento 인증 실패 · API 키와 XNAS.ITCH 권한을 확인하세요.');
      }
    } else if (line.startsWith('{')) {
      let record;
      try { record = JSON.parse(line); } catch { return; }
      if (record.err) return onFailure('Databento · ' + record.err);
      if (!Array.isArray(record.levels)) return;
      const levels = side => record.levels.flatMap(level => {
        if (!level || typeof level !== 'object') return [];
        const price = Number(level[side + '_px']);
        const size = Number(level[side + '_sz']);
        return Number.isFinite(price) && price > 0 && Number.isFinite(size) && size > 0 ? [[price, size]] : [];
      });
      onBook({ bids: levels('bid'), asks: levels('ask') });
    }
  });
}
