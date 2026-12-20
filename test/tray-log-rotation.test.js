import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import {
  createRotatingLogger,
  createTrayIconPng,
  createTrayManager,
  redactSecrets,
} from '../electron/tray-log.mjs';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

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

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function parsePngAndVerifyCrc(buffer) {
  assert.ok(Buffer.isBuffer(buffer), 'PNG output must be a Buffer');
  assert.ok(buffer.length >= 8, 'PNG output must include 8-byte signature');
  assert.equal(buffer.subarray(0, 8).equals(PNG_SIGNATURE), true, 'PNG signature mismatch');

  const chunks = [];
  let offset = 8;
  while (offset < buffer.length) {
    assert.ok(offset + 12 <= buffer.length, 'truncated PNG chunk header');
    const length = buffer.readUInt32BE(offset);
    const typeBytes = buffer.subarray(offset + 4, offset + 8);
    const type = typeBytes.toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    assert.ok(dataEnd + 4 <= buffer.length, `truncated PNG chunk data for ${type}`);

    const data = buffer.subarray(dataStart, dataEnd);
    const actualCrc = buffer.readUInt32BE(dataEnd);
    const expectedCrc = crc32(Buffer.concat([typeBytes, data]));
    assert.equal(actualCrc, expectedCrc, `CRC32 mismatch on chunk ${type}`);

    chunks.push({ type, data, crc: actualCrc });
    offset = dataEnd + 4;
  }

  assert.equal(offset, buffer.length, 'PNG must end cleanly at chunk boundary');
  return chunks;
}

function parseJsonl(content) {
  return content
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line));
}

test('createRotatingLogger rotates at maxBytes, retains max 1 backup (.1), and loses zero lines across rotation boundary', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-rot-boundary-'));
  try {
    // Measure one serialized line so we can place maxBytes cleanly across a known boundary.
    const sampleLogger = createRotatingLogger({ logDir: dir, fileName: 'probe.log', maxBytes: 1024 * 1024 });
    const sampleEntry = sampleLogger.log('info', 'rot', 'seq=000 payload=0123456789abcdef');
    const lineBytes = Buffer.byteLength(`${JSON.stringify(sampleEntry)}\n`, 'utf8');
    rmSync(join(dir, 'probe.log'), { force: true });

    // Trigger rotation on every 2nd line (2 lines > maxBytes, 1 line < maxBytes).
    const maxBytes = Math.floor(lineBytes * 1.5);
    const logger = createRotatingLogger({
      logDir: dir,
      fileName: 'desk.log',
      maxBytes,
      maxEntries: 50,
    });

    const activePath = logger.getLogFilePath();
    const backupPath = `${activePath}.1`;

    // Write 3 lines: lines 0 & 1 rotate to .1; line 2 stays in active file.
    logger.log('info', 'rot', 'seq=000 payload=0123456789abcdef');
    assert.equal(existsSync(backupPath), false, 'must not rotate before reaching maxBytes');
    assert.ok(statSync(activePath).size < maxBytes);

    logger.log('info', 'rot', 'seq=001 payload=0123456789abcdef');
    assert.equal(existsSync(backupPath), true, 'must rotate to .1 once file size >= maxBytes');
    assert.equal(readFileSync(activePath, 'utf8'), '', 'active log must be truncated after rotation');

    logger.log('info', 'rot', 'seq=002 payload=0123456789abcdef');

    if (typeof logger.flush === 'function') await logger.flush();
    if (typeof logger.close === 'function') await logger.close();

    const rotatedRecords = parseJsonl(readFileSync(backupPath, 'utf8'));
    const activeRecords = parseJsonl(readFileSync(activePath, 'utf8'));
    const combinedMessages = [...rotatedRecords, ...activeRecords].map(r => r.message);

    assert.equal(rotatedRecords.length, 2, 'first 2 lines must be preserved in .1');
    assert.equal(activeRecords.length, 1, '3rd line must be preserved in active log');
    assert.deepEqual(combinedMessages, [
      'seq=000 payload=0123456789abcdef',
      'seq=001 payload=0123456789abcdef',
      'seq=002 payload=0123456789abcdef',
    ]);

    // Write 3 more lines to trigger two further rotations and verify max retained files = 1 backup + 1 active.
    logger.log('info', 'rot', 'seq=003 payload=0123456789abcdef');
    logger.log('info', 'rot', 'seq=004 payload=0123456789abcdef');
    logger.log('info', 'rot', 'seq=005 payload=0123456789abcdef');

    const files = readdirSync(dir).sort();
    assert.deepEqual(files, ['desk.log', 'desk.log.1'], 'must retain only active log and single .1 backup');

    const rotatedAfterMultiple = parseJsonl(readFileSync(backupPath, 'utf8'));
    const activeAfterMultiple = parseJsonl(readFileSync(activePath, 'utf8'));
    assert.deepEqual(
      [...rotatedAfterMultiple, ...activeAfterMultiple].map(r => r.message),
      [
        'seq=004 payload=0123456789abcdef',
        'seq=005 payload=0123456789abcdef',
      ],
      'second and third rotations must retain the latest rotated generation + active line without extra backups',
    );
    assert.equal(logger.getRecentLogs(10).length, 6, 'in-memory ring buffer must retain all 6 lines');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createRotatingLogger handles explicit flush/close API or synchronous durability without error', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-rot-flush-'));
  try {
    const logger = createRotatingLogger({
      logDir: dir,
      fileName: 'flush.log',
      maxBytes: 4096,
      maxEntries: 10,
    });

    logger.log('info', 'lifecycle', 'before-flush-1');
    logger.log('warn', 'lifecycle', 'before-flush-2');

    if (typeof logger.flush === 'function') {
      await logger.flush();
    }
    if (typeof logger.close === 'function') {
      await logger.close();
    }

    const diskLines = parseJsonl(readFileSync(logger.getLogFilePath(), 'utf8'));
    assert.deepEqual(
      diskLines.map(entry => entry.message),
      ['before-flush-1', 'before-flush-2'],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('redactSecrets and logger disk persistence filter appKey, Bearer token, and JSON key/secret tokens', () => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-redact-supported-'));
  try {
    const logger = createRotatingLogger({
      logDir: dir,
      fileName: 'redact.log',
      maxBytes: 64 * 1024,
    });

    const cases = [
      { raw: 'appKey=PLAIN_APP_KEY_101&symbol=005930', secret: 'PLAIN_APP_KEY_101', keep: 'symbol=005930' },
      { raw: 'Authorization: Bearer SECRET_BEARER_TOKEN_202', secret: 'SECRET_BEARER_TOKEN_202', keep: 'Authorization:' },
      { raw: '{"kiwoomAppKey":"JSON_KW_KEY_303","kiwoomSecretKey":"JSON_KW_SEC_404"}', secret: 'JSON_KW_KEY_303', keep: 'kiwoomAppKey' },
      { raw: '{"appKey":"JSON_APP_KEY_505","secretKey":"JSON_SEC_KEY_606"}', secret: 'JSON_SEC_KEY_606', keep: 'secretKey' },
      { raw: '{"alpacaKeyId":"ALP_ID_707","alpacaSecretKey":"ALP_SEC_808"}', secret: 'ALP_SEC_808', keep: 'alpacaSecretKey' },
    ];

    for (const { raw, secret, keep } of cases) {
      const redacted = redactSecrets(raw);
      assert.equal(redacted.includes(secret), false, `redactSecrets leaked ${secret}`);
      assert.equal(redacted.includes('[REDACTED]'), true, `expected [REDACTED] for ${raw}`);
      if (keep) assert.equal(redacted.includes(keep), true);

      logger.log('info', 'auth', raw);
    }

    const onDisk = readFileSync(logger.getLogFilePath(), 'utf8');
    for (const secret of [
      'PLAIN_APP_KEY_101',
      'SECRET_BEARER_TOKEN_202',
      'JSON_KW_KEY_303',
      'JSON_KW_SEC_404',
      'JSON_APP_KEY_505',
      'JSON_SEC_KEY_606',
      'ALP_ID_707',
      'ALP_SEC_808',
    ]) {
      assert.equal(onDisk.includes(secret), false, `plaintext secret ${secret} hit disk`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('redactSecrets and logger disk persistence filter appSecret=... and secret=...', () => {
  const dir = mkdtempSync(join(tmpdir(), 'market-desk-redact-generic-'));
  try {
    const logger = createRotatingLogger({
      logDir: dir,
      fileName: 'redact-generic.log',
      maxBytes: 64 * 1024,
    });

    const appSecretLine = 'appSecret=PLAIN_APP_SECRET_901';
    const secretLine = 'secret=PLAIN_GENERIC_SECRET_902';

    assert.equal(redactSecrets(appSecretLine).includes('PLAIN_APP_SECRET_901'), false, 'appSecret= must be redacted');
    assert.equal(redactSecrets(secretLine).includes('PLAIN_GENERIC_SECRET_902'), false, 'secret= must be redacted');

    logger.log('info', 'auth', `${appSecretLine} ${secretLine}`);
    const onDisk = readFileSync(logger.getLogFilePath(), 'utf8');
    assert.equal(onDisk.includes('PLAIN_APP_SECRET_901'), false, 'appSecret plaintext must not hit disk');
    assert.equal(onDisk.includes('PLAIN_GENERIC_SECRET_902'), false, 'secret plaintext must not hit disk');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createTrayIconPng generates valid PNG signature, IHDR dimensions (16/24/32), and CRC32 chunks across tray states', () => {
  for (const size of [16, 24, 32]) {
    const png = createTrayIconPng(size);
    const chunks = parsePngAndVerifyCrc(png);

    assert.deepEqual(
      chunks.map(chunk => chunk.type),
      ['IHDR', 'IDAT', 'IEND'],
      `unexpected PNG chunk order for ${size}x${size}`,
    );

    const ihdr = chunks[0].data;
    assert.equal(ihdr.length, 13);
    assert.equal(ihdr.readUInt32BE(0), size, `IHDR width must be ${size}`);
    assert.equal(ihdr.readUInt32BE(4), size, `IHDR height must be ${size}`);
    assert.equal(ihdr[8], 8, 'IHDR bit depth must be 8');
    assert.equal(ihdr[9], 6, 'IHDR color type must be 6 (RGBA)');
    assert.equal(ihdr[10], 0, 'IHDR compression method must be 0');
    assert.equal(ihdr[11], 0, 'IHDR filter method must be 0');
    assert.equal(ihdr[12], 0, 'IHDR interlace method must be 0');

    const rawScanlines = inflateSync(chunks[1].data);
    assert.equal(rawScanlines.length, size * (1 + size * 4), `IDAT raw byte length mismatch for ${size}x${size}`);
    assert.equal(chunks[2].data.length, 0, 'IEND payload must be empty');

    // Verify tray manager initialization, first-hide notification state, and destroy state with this icon size.
    const capturedBuffers = [];
    let destroyedCount = 0;
    let firstHideCount = 0;

    class MockTray {
      setToolTip() {}
      setContextMenu() {}
      on() {}
      destroy() {
        destroyedCount += 1;
      }
    }

    const manager = createTrayManager({
      Tray: MockTray,
      Menu: { buildFromTemplate: template => ({ template }) },
      nativeImage: {
        createFromBuffer(buf) {
          capturedBuffers.push(buf);
          return { buf };
        },
      },
      iconSize: size,
      onFirstHide: () => {
        firstHideCount += 1;
      },
    });

    assert.equal(capturedBuffers.length, 1);
    const managerChunks = parsePngAndVerifyCrc(capturedBuffers[0]);
    assert.equal(managerChunks[0].data.readUInt32BE(0), size);
    assert.equal(managerChunks[0].data.readUInt32BE(4), size);

    assert.equal(manager.notifyHiddenOnce(), true);
    assert.equal(manager.notifyHiddenOnce(), false);
    assert.equal(firstHideCount, 1);

    manager.destroy();
    manager.destroy();
    assert.equal(destroyedCount, 1);
  }
});
