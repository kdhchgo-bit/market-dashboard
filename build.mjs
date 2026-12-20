import { copyFile, cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// Cargo and npm may invoke this script from different directories.
process.chdir(fileURLToPath(new URL('.', import.meta.url)));

const chartSource = 'node_modules/openalgo-charts/dist';
const chartTarget = 'dist/vendor/openalgo';

function extractImportMap(filePath, html) {
  const [, importMap] = html.match(/<script\b[^>]*type=["']importmap["'][^>]*>([\s\S]*?)<\/script>/i) ?? [];
  if (!importMap) throw new Error(`${filePath} is missing the chart import map`);
  return JSON.parse(importMap).imports ?? {};
}

const pages = new Map();
const modules = new Set();
for (const page of ['index.html', 'detached.html']) {
  const html = await readFile(page, 'utf8');
  pages.set(page, html);
  for (const path of Object.values(extractImportMap(page, html))) {
    const filename = path.match(/^\/vendor\/openalgo\/([\w.-]+\.mjs)$/)?.[1];
    if (filename) modules.add(filename);
  }
}
if (!modules.size) throw new Error('No OpenAlgo entry point in the chart import map');

await rm('dist', { recursive: true, force: true });
await mkdir(chartTarget, { recursive: true });
await mkdir('dist/data', { recursive: true });
for (const [page, html] of pages) {
  await writeFile(`dist/${page}`, html);
}
await cp('src', 'dist/src', { recursive: true });
await cp('vendor', 'dist/vendor', { recursive: true });
await copyFile('node_modules/pinets/dist/pinets.min.browser.es.js', 'dist/vendor/pinets.mjs');
await copyFile('node_modules/pinets/LICENSE', 'dist/vendor/PineTS-LICENSE');
await copyFile('THIRD_PARTY_LICENSES.txt', 'dist/THIRD_PARTY_LICENSES.txt');
await copyFile('data/market-cap.json', 'dist/data/market-cap.json');

// The published chart modules use relative literal imports, including for lazy widget panels.
for (const filename of modules) {
  const source = await readFile(`${chartSource}/${filename}`, 'utf8');
  for (const [, dependency] of source.matchAll(/["']\.\/([\w.-]+\.mjs)["']/g)) {
    modules.add(dependency);
  }
  await writeFile(`${chartTarget}/${filename}`, source);
}
for (const file of await readdir(chartTarget)) {
  if (file.endsWith('.mjs') && !modules.has(file)) await rm(`${chartTarget}/${file}`);
}
for (const name of ['LICENSE', 'NOTICE']) {
  await copyFile(`node_modules/openalgo-charts/${name}`, `${chartTarget}/${name}`);
}

// Verify every local /src/ stylesheet and module script referenced by HTML pages exists in dist/.
const { access } = await import('node:fs/promises');
for (const [page, html] of pages) {
  for (const [, assetPath] of html.matchAll(/(?:href|src)=["'](\/src\/[^"'?]+)["']/g)) {
    const distAsset = `dist${assetPath}`;
    try {
      await access(distAsset);
    } catch {
      throw new Error(`${page} references missing asset: ${assetPath}`);
    }
  }
}
