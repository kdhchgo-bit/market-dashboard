import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function runBench(relativePath) {
  const scriptPath = resolve(ROOT_DIR, relativePath);
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [scriptPath], {
      cwd: ROOT_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdoutChunks = [];
    const stderrChunks = [];

    child.stdout.on('data', chunk => stdoutChunks.push(chunk));
    child.stderr.on('data', chunk => stderrChunks.push(chunk));
    child.on('error', rejectPromise);
    child.on('close', (code, signal) => {
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      resolvePromise({ code, signal, stdout, stderr });
    });
  });
}

function parseJsonReport(result, label) {
  assert.equal(result.signal, null, `${label} terminated by signal ${result.signal}: ${result.stderr}`);
  assert.equal(result.code, 0, `${label} exited with code ${result.code}: ${result.stderr}`);
  return JSON.parse(result.stdout);
}

for (const relativePath of ['bench/replay-bench.mjs', 'bench/fast-scan-driver.mjs']) {
  test(`${relativePath} exits 0 with zero network requests and deterministic overallChecksum`, async () => {
    const first = parseJsonReport(await runBench(relativePath), `${relativePath} (run 1)`);
    const second = parseJsonReport(await runBench(relativePath), `${relativePath} (run 2)`);

    assert.equal(first.networkRequests, 0);
    assert.equal(second.networkRequests, 0);
    assert.equal(typeof first.overallChecksum, 'string');
    assert.ok(first.overallChecksum.length > 0);
    assert.equal(first.overallChecksum, second.overallChecksum);
  });
}

test('bench/engine-microbench.mjs exits 0 with WAL truncated, SQLite lock released, and zero residual timeouts', async () => {
  const report = parseJsonReport(await runBench('bench/engine-microbench.mjs'), 'bench/engine-microbench.mjs');

  assert.equal(report.shutdown?.walTruncated, true);
  assert.equal(report.shutdown?.sqliteLockReleased, true);
  assert.equal(report.shutdown?.residualTimeouts, 0);
});
