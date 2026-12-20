import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('R11-b15: obsolete round instructions/reports are removed while required docs remain', () => {
  const removed = [
    'docs/AGY_오케스트레이터_지시.md',
    'docs/EXE_GUI_개선계획.html',
    'docs/EXE_GUI_결과보고.html',
  ];
  for (const relPath of removed) {
    assert.equal(existsSync(join(ROOT_DIR, relPath)), false, `${relPath} must be removed`);
  }

  const required = [
    'README.md',
    'THIRD_PARTY_LICENSES.txt',
    'docs/인수인계_20261205.md',
    'docs/ENGINE_CONTRACT.md',
    'docs/AI_5분루틴.md',
    'docs/REPO_STRUCTURE.md',
    'electron/PACKAGING_GUIDE.md',
  ];
  for (const relPath of required) {
    assert.equal(existsSync(join(ROOT_DIR, relPath)), true, `${relPath} must be preserved`);
  }
});
