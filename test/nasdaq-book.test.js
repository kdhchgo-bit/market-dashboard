import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Duplex } from 'node:stream';
import test from 'node:test';
import { readNasdaqBook } from '../feeds/nasdaq-book.mjs';

test('dummy challenge example, subscription and MBP-10 levels use the same stream', async () => {
  const sent = [], books = [], errors = [];
  const socket = new Duplex({ read() {}, write(chunk, encoding, done) { sent.push(chunk.toString()); done(); } });
  readNasdaqBook(socket, 'AAPL', 'db-TESTKEYTESTKEYTESTKEYTESTKEYDUMY', book => books.push(book), error => errors.push(error));
  socket.push('cram=j5pwMHz6vwXruJM4cOwQrQeQE0bImIzT\nsuccess=1|session_id=123\n');
  const levels = Array.from({ length: 10 }, (_, i) => ({ bid_px: (100 - i * 0.01).toFixed(2), ask_px: (101 + i * 0.01).toFixed(2), bid_sz: 10 + i, ask_sz: 20 + i }));
  socket.push(JSON.stringify({ levels }) + '\n' + JSON.stringify({ err: 'invalid subscription' }) + '\n');
  socket.push(null);
  await once(socket, 'end');
  assert.match(sent[0], /^auth=4a4aec0275e8f35cb899e70fd0c71b97a9c76f936fdc9c855c26563b5e1c3001-YDUMY\|dataset=XNAS\.ITCH\|/);
  assert.match(sent[1], /symbols=AAPL\nstart_session=0\n/);
  assert.equal(books[0].bids.length, 10);
  assert.deepEqual(books[0].asks.at(-1), [101.09, 29]);
  assert.match(errors[0], /invalid subscription/);
});
