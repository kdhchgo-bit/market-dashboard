import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOrderHistory } from '../feeds/order-history.mjs';

const us = { market: 'us', symbol: 'AAPL' };
const time = 1800000000;
const book = { bids:[[99,3]], asks:[[101,4]], source:'test' };
const settled = () => new Promise(resolve => setImmediate(resolve));

test('archiving is opt-in, reopens active instruments and keeps exact duplicate multiplicity across restart', async t => {
  const dir = mkdtempSync(join(tmpdir(),'market-desk-archive-')), file = join(dir,'history.sqlite');
  let now = time, rows = [], polls = 0;
  const options = { file, now:()=>now*1000, fetchBook:async()=>book, periodMs:3600000, fetchTrades:async()=>{polls++;return rows;} };
  let history = createOrderHistory(options);
  t.after(()=>{history.close();rmSync(dir,{recursive:true,force:true});});
  const read = () => history.read({...us,from:time-60,to:time+120,minute:time});
  assert.equal(read().bars.length,0);
  assert.equal(existsSync(file),false);
  assert.equal(polls,0);
  rows = [
    {time,price:100,qty:2},
    {time,price:101,qty:1},{time,price:101,qty:1},
    {time,price:100,qty:3},
  ];
  history.setRecording({...us,enabled:true});
  await settled();
  const first = read();
  assert.equal(first.books.length,1);
  assert.deepEqual({...first.bars[0]}, {time,buy:2,sell:3,unknown:2,fills:4});
  assert.equal(first.levels.length,2);
  history.close();
  now+=1;
  rows.push({time,price:100,qty:3});
  history=createOrderHistory(options);
  await settled();
  assert.equal(read().enabled,true);
  assert.equal(read().books.length,2);
  assert.deepEqual({...read().bars[0]}, {time,buy:2,sell:6,unknown:2,fills:5});
  history.setRecording({...us,enabled:false});
  history.close();history=createOrderHistory(options);await settled();
  assert.equal(read().enabled,false); assert.equal(polls,2);
});

test('stopping a recording discards an in-flight sample and invalid input does not create a file', async t => {
  const dir=mkdtempSync(join(tmpdir(),'market-desk-archive-')), file=join(dir,'history.sqlite');
  let release;
  const history=createOrderHistory({file,now:()=>time*1000,fetchBook:async()=>book,
    fetchTrades:()=>new Promise(resolve=>{release=resolve;})});
  t.after(()=>{history.close();rmSync(dir,{recursive:true,force:true});});
  assert.throws(()=>history.setRecording({market:'us',symbol:'../../bad',enabled:true}));
  assert.throws(()=>history.read({...us,from:0,to:7201}));
  assert.equal(existsSync(file),false);
  history.setRecording({...us,enabled:true});
  history.setRecording({...us,enabled:false});release([{time,price:1,qty:1}]);await settled();
  const data=history.read({...us,from:time-60,to:time+60});
  assert.equal(data.books.length,0);assert.equal(data.bars.length,0);
});
