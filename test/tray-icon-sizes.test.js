import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import {
  createRotatingLogger,
  createTrayIconPng,
  createTrayManager,
} from '../electron/tray-log.mjs';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function computeCrc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function parseAndVerifyPng(buffer) {
  assert.ok(Buffer.isBuffer(buffer), 'PNG output must be a Buffer');
  assert.ok(buffer.length >= 8, 'PNG must include 8-byte header');
  assert.equal(buffer.subarray(0, 8).equals(PNG_MAGIC), true, 'PNG header signature mismatch');

  const chunks = [];
  let offset = 8;
  while (offset < buffer.length) {
    assert.ok(offset + 12 <= buffer.length, 'truncated PNG chunk');
    const length = buffer.readUInt32BE(offset);
    const typeBytes = buffer.subarray(offset + 4, offset + 8);
    const type = typeBytes.toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    assert.ok(dataEnd + 4 <= buffer.length, `truncated PNG chunk payload for ${type}`);

    const data = buffer.subarray(dataStart, dataEnd);
    const actualCrc = buffer.readUInt32BE(dataEnd);
    const expectedCrc = computeCrc32(Buffer.concat([typeBytes, data]));
    assert.equal(actualCrc, expectedCrc, `CRC32 mismatch on chunk ${type}`);

    chunks.push({ type, data, crc: actualCrc });
    offset = dataEnd + 4;
  }

  assert.equal(offset, buffer.length, 'PNG must end cleanly at last chunk');
  return chunks;
}

test('createTrayIconPng produces valid PNG header, exact IHDR dimensions, and CRC32-verified chunks for 16, 32, and 48px', () => {
  for (const size of [16, 32, 48]) {
    const png = createTrayIconPng(size);
    const chunks = parseAndVerifyPng(png);

    assert.deepEqual(
      chunks.map(c => c.type),
      ['IHDR', 'IDAT', 'IEND'],
      `unexpected chunk sequence for ${size}px`
    );

    const ihdr = chunks[0].data;
    assert.equal(ihdr.length, 13, `IHDR must be 13 bytes for ${size}px`);
    assert.equal(ihdr.readUInt32BE(0), size, `IHDR width mismatch for ${size}px`);
    assert.equal(ihdr.readUInt32BE(4), size, `IHDR height mismatch for ${size}px`);
    assert.equal(ihdr[8], 8, 'IHDR bit depth must be 8');
    assert.equal(ihdr[9], 6, 'IHDR color type must be 6 (RGBA)');
    assert.equal(ihdr[10], 0, 'IHDR compression must be 0');
    assert.equal(ihdr[11], 0, 'IHDR filter must be 0');
    assert.equal(ihdr[12], 0, 'IHDR interlace must be 0');

    const rawPixels = inflateSync(chunks[1].data);
    assert.equal(
      rawPixels.length,
      size * (1 + size * 4),
      `IDAT decompressed pixel buffer length mismatch for ${size}px`
    );
    assert.equal(chunks[2].data.length, 0, 'IEND chunk must have empty payload');
  }
});

test('createTrayManager handles click/double-click onOpen, once-only notifyHiddenOnce, and safe destroy()', () => {
  const listeners = new Map();
  let destroyCalls = 0;
  let tooltipText = '';
  let builtTemplate = null;
  let assignedMenu = null;
  let capturedImageBuffer = null;

  class MockTray {
    constructor(image) {
      this.image = image;
    }
    setToolTip(text) {
      tooltipText = text;
    }
    setContextMenu(menu) {
      assignedMenu = menu;
    }
    on(event, handler) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(handler);
    }
    destroy() {
      destroyCalls += 1;
    }
  }

  const MockMenu = {
    buildFromTemplate(template) {
      builtTemplate = template;
      return { template };
    },
  };

  const mockNativeImage = {
    createFromBuffer(buf) {
      capturedImageBuffer = buf;
      return { buf };
    },
  };

  let openCalls = 0;
  let dataDirCalls = 0;
  let quitCalls = 0;
  let firstHideCalls = 0;

  const manager = createTrayManager({
    Tray: MockTray,
    Menu: MockMenu,
    nativeImage: mockNativeImage,
    iconSize: 48,
    tooltip: 'Market Desk Test',
    onOpen: () => { openCalls += 1; },
    onOpenDataDir: () => { dataDirCalls += 1; },
    onQuit: () => { quitCalls += 1; },
    onFirstHide: () => { firstHideCalls += 1; },
  });

  assert.ok(manager.tray instanceof MockTray);
  assert.equal(tooltipText, 'Market Desk Test');
  assert.ok(assignedMenu && Array.isArray(builtTemplate));

  const chunks = parseAndVerifyPng(capturedImageBuffer);
  assert.equal(chunks[0].data.readUInt32BE(0), 48);
  assert.equal(chunks[0].data.readUInt32BE(4), 48);

  for (const fn of listeners.get('click') || []) fn();
  assert.equal(openCalls, 1);

  for (const fn of listeners.get('double-click') || []) fn();
  assert.equal(openCalls, 2);

  builtTemplate.find(item => item.label === 'Market Desk 열기')?.click();
  builtTemplate.find(item => item.label === '데이터 폴더 열기')?.click();
  builtTemplate.find(item => item.label === '종료')?.click();
  assert.equal(openCalls, 3);
  assert.equal(dataDirCalls, 1);
  assert.equal(quitCalls, 1);

  assert.equal(manager.notifyHiddenOnce(), true);
  assert.equal(manager.notifyHiddenOnce(), false);
  assert.equal(manager.notifyHiddenOnce(), false);
  assert.equal(firstHideCalls, 1);

  manager.destroy();
  manager.destroy();
  assert.equal(destroyCalls, 1);

  let fallbackFirstHide = 0;
  const fallbackManager = createTrayManager({
    onFirstHide: () => { fallbackFirstHide += 1; },
  });
  assert.equal(fallbackManager.tray, null);
  assert.equal(fallbackManager.notifyHiddenOnce(), true);
  assert.equal(fallbackManager.notifyHiddenOnce(), false);
  assert.equal(fallbackFirstHide, 1);
  assert.doesNotThrow(() => fallbackManager.destroy());
});

test('createRotatingLogger performs consecutive rotations (.log.1 overwrite), invokes onEntry, enforces getRecentLogs(limit), and masks secrets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-tray-rot-'));
  try {
    const streamedEntries = [];
    const logger = createRotatingLogger({
      logDir: dir,
      fileName: 'tray-rot.log',
      maxBytes: 180,
      maxEntries: 10,
      onEntry: (entry) => streamedEntries.push(entry),
    });

    const activePath = logger.getLogFilePath();
    const backupPath = `${activePath}.1`;

    // Generation 1: two entries exceed 180 bytes and trigger rotation #1
    logger.log('info', 'auth', 'GEN1_A kiwoomAppKey=KW_SECRET_111');
    logger.log('info', 'auth', 'GEN1_B kiwoomSecretKey="KW_SECRET_222"');

    assert.equal(existsSync(backupPath), true, '.log.1 must exist after first rotation');
    const backupAfterRot1 = readFileSync(backupPath, 'utf8');
    assert.equal(backupAfterRot1.includes('GEN1_A'), true);
    assert.equal(backupAfterRot1.includes('GEN1_B'), true);
    assert.equal(backupAfterRot1.includes('KW_SECRET_111'), false);
    assert.equal(backupAfterRot1.includes('KW_SECRET_222'), false);
    assert.equal(backupAfterRot1.includes('[REDACTED]'), true);
    assert.equal(readFileSync(activePath, 'utf8'), '', 'active log must be reset after rotation #1');

    // Generation 2: two more entries exceed 180 bytes and overwrite .log.1 on rotation #2
    logger.log('warn', 'feed', 'GEN2_A Bearer TOK_ABC_999');
    logger.log('warn', 'feed', 'GEN2_B alpacaSecretKey=ALP_SEC_333');

    const backupAfterRot2 = readFileSync(backupPath, 'utf8');
    assert.equal(backupAfterRot2.includes('GEN2_A'), true, '.log.1 must be overwritten by rotation #2');
    assert.equal(backupAfterRot2.includes('GEN2_B'), true);
    assert.equal(backupAfterRot2.includes('GEN1_A'), false, 'rotation #2 must replace generation 1 in .log.1');
    assert.equal(backupAfterRot2.includes('TOK_ABC_999'), false);
    assert.equal(backupAfterRot2.includes('ALP_SEC_333'), false);
    assert.equal(backupAfterRot2.includes('[REDACTED]'), true);
    assert.equal(readFileSync(activePath, 'utf8'), '', 'active log must be reset after rotation #2');

    // Generation 3: stays in active log file (< 180 bytes)
    logger.log('error', 'data', 'GEN3_A databentoApiKey=DB_KEY_444 APCA-API-SECRET-KEY=APCA_SEC_555');
    const activeAfterGen3 = readFileSync(activePath, 'utf8');
    assert.equal(activeAfterGen3.includes('GEN3_A'), true);
    assert.equal(activeAfterGen3.includes('DB_KEY_444'), false);
    assert.equal(activeAfterGen3.includes('APCA_SEC_555'), false);
    assert.equal(activeAfterGen3.includes('[REDACTED]'), true);

    assert.equal(streamedEntries.length, 5, 'onEntry must fire for every logged entry');
    const allStreamed = JSON.stringify(streamedEntries);
    for (const rawSecret of ['KW_SECRET_111', 'KW_SECRET_222', 'TOK_ABC_999', 'ALP_SEC_333', 'DB_KEY_444', 'APCA_SEC_555']) {
      assert.equal(allStreamed.includes(rawSecret), false, `onEntry leaked secret ${rawSecret}`);
    }

    assert.deepEqual(logger.getRecentLogs(0), []);
    const lastTwo = logger.getRecentLogs(2);
    assert.equal(lastTwo.length, 2);
    assert.equal(lastTwo[0].message.includes('GEN2_B'), true);
    assert.equal(lastTwo[1].message.includes('GEN3_A'), true);

    lastTwo[1].message = 'MUTATED_LOCALLY';
    const recentAfterMutation = logger.getRecentLogs(1);
    assert.equal(recentAfterMutation[0].message.includes('GEN3_A'), true, 'getRecentLogs must return cloned entries');
    assert.equal(logger.getRecentLogs(10).length, 5);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
