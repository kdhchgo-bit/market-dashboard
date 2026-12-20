import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HTML_PAGES = ['index.html', 'detached.html'];
const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

function readProjectFile(relPath) {
  return readFileSync(join(ROOT_DIR, relPath), 'utf8');
}

function stripHtmlComments(html) {
  return html.replace(/<!--[\s\S]*?-->/g, '');
}

function parseAttributes(attrText) {
  const attrs = Object.create(null);
  const attrList = [];
  const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = attrRe.exec(attrText)) !== null) {
    const rawName = match[1];
    const name = rawName.toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[name] = value;
    attrList.push({ rawName, name, value });
  }
  return { attrs, attrList };
}

/**
 * Lightweight structural HTML scanner that respects quoted attributes and
 * tracks element hierarchy for static accessibility & CSP auditing.
 */
function parseHtmlElements(html) {
  const clean = stripHtmlComments(html);
  const elements = [];
  const stack = [];
  let i = 0;

  while (i < clean.length) {
    const lt = clean.indexOf('<', i);
    if (lt === -1) break;

    if (clean.startsWith('<!', lt) || clean.startsWith('<?', lt)) {
      const end = clean.indexOf('>', lt + 2);
      i = end === -1 ? clean.length : end + 1;
      continue;
    }

    if (clean[lt + 1] === '/') {
      const end = clean.indexOf('>', lt + 2);
      if (end === -1) break;
      const closeTag = clean.slice(lt + 2, end).trim().toLowerCase();
      for (let s = stack.length - 1; s >= 0; s--) {
        if (stack[s].tag === closeTag) {
          stack.length = s;
          break;
        }
      }
      i = end + 1;
      continue;
    }

    const tagMatch = clean.slice(lt + 1).match(/^([a-zA-Z][a-zA-Z\d-]*)/);
    if (!tagMatch) {
      i = lt + 1;
      continue;
    }

    const tag = tagMatch[1].toLowerCase();
    let cursor = lt + 1 + tagMatch[1].length;
    let quote = null;
    while (cursor < clean.length) {
      const ch = clean[cursor];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      cursor++;
    }
    if (cursor >= clean.length) break;

    const rawInside = clean.slice(lt + 1 + tagMatch[1].length, cursor);
    const selfClosing = rawInside.trimEnd().endsWith('/') || VOID_TAGS.has(tag);
    const attrSlice = rawInside.trimEnd().endsWith('/') ? rawInside.trimEnd().slice(0, -1) : rawInside;
    const { attrs, attrList } = parseAttributes(attrSlice);

    let textContent = '';
    let nextPos = cursor + 1;
    if ((tag === 'script' || tag === 'style') && !selfClosing) {
      const closeRe = new RegExp(`</${tag}\\s*>`, 'i');
      const rest = clean.slice(nextPos);
      const closeMatch = closeRe.exec(rest);
      assert.ok(closeMatch, `Unclosed <${tag}> tag at offset ${lt}`);
      textContent = rest.slice(0, closeMatch.index);
      nextPos += closeMatch.index + closeMatch[0].length;
    }

    const node = {
      tag,
      attrs,
      attrList,
      textContent,
      parent: stack.length ? stack[stack.length - 1] : null,
      children: [],
    };
    if (node.parent) node.parent.children.push(node);
    elements.push(node);

    if (!selfClosing && tag !== 'script' && tag !== 'style') {
      stack.push(node);
    }
    i = nextPos;
  }

  return elements;
}

function hasAncestor(node, predicate) {
  let cur = node.parent;
  while (cur) {
    if (predicate(cur)) return true;
    cur = cur.parent;
  }
  return false;
}

function findImportMap(html, pageName) {
  const elements = parseHtmlElements(html);
  const importMaps = elements.filter(
    (el) => el.tag === 'script' && (el.attrs.type ?? '').toLowerCase() === 'importmap'
  );
  assert.equal(importMaps.length, 1, `${pageName} must contain exactly one <script type="importmap">`);
  const parsed = JSON.parse(importMaps[0].textContent);
  assert.ok(parsed && typeof parsed === 'object' && parsed.imports && typeof parsed.imports === 'object', `${pageName} importmap must define an "imports" object`);
  return parsed.imports;
}

/**
 * Mirrors electron/main.mjs locate() mapping for /vendor/* paths and verifies
 * that electron/main.mjs still defines the expected route rules.
 */
function createMainLocateMapper() {
  const mainSource = readProjectFile('electron/main.mjs');
  const locateMatch = mainSource.match(/function locate\(path\)\s*\{[\s\S]*?\n\}/);
  assert.ok(locateMatch, 'electron/main.mjs must define locate(path)');
  const locateBody = locateMatch[0];
  assert.match(
    locateBody,
    /path === '\/vendor\/pinets\.mjs'.*node_modules\/pinets\/dist\/pinets\.min\.browser\.es\.js/s,
    'electron/main.mjs locate() must map /vendor/pinets.mjs'
  );
  assert.match(
    locateBody,
    /\\\/vendor\\\/openalgo\\\/.*node_modules\/openalgo-charts\/dist/s,
    'electron/main.mjs locate() must map /vendor/openalgo/*'
  );
  assert.match(
    locateBody,
    /\\\/vendor\\\/open-dom-heatmap\\\/.*vendor\/open-dom-heatmap/s,
    'electron/main.mjs locate() must map /vendor/open-dom-heatmap/*'
  );

  return function locate(urlPath) {
    if (urlPath === '/') return join(ROOT_DIR, 'index.html');
    if (urlPath === '/detached' || urlPath === '/detached.html') return join(ROOT_DIR, 'detached.html');
    if (/^\/src\/[a-z][a-z\d-]*\.(js|css)$/.test(urlPath)) return join(ROOT_DIR, urlPath);
    if (urlPath === '/vendor/pinets.mjs') return join(ROOT_DIR, 'node_modules/pinets/dist/pinets.min.browser.es.js');
    const chart = urlPath.match(/^\/vendor\/openalgo\/([\w.-]+\.mjs)$/);
    if (chart) return join(ROOT_DIR, 'node_modules/openalgo-charts/dist', chart[1]);
    const dom = urlPath.match(/^\/vendor\/open-dom-heatmap\/([a-z]+\.js)$/);
    if (dom) return join(ROOT_DIR, 'vendor/open-dom-heatmap', dom[1]);
    return undefined;
  };
}

test('CSP & security hygiene: index.html and detached.html have no inline script/style, on*= handlers, external script/link URLs, or /api/ references', () => {
  for (const page of HTML_PAGES) {
    const html = readProjectFile(page);
    const cleanHtml = stripHtmlComments(html);
    const elements = parseHtmlElements(html);

    const openScriptCount = (cleanHtml.match(/<script\b/gi) ?? []).length;
    const closeScriptCount = (cleanHtml.match(/<\/script>/gi) ?? []).length;
    assert.equal(openScriptCount, closeScriptCount, `${page}: balanced <script> tags expected`);

    const scripts = elements.filter((el) => el.tag === 'script');
    assert.ok(scripts.length > 0, `${page}: expected at least one <script> tag`);

    for (const scriptEl of scripts) {
      const scriptType = (scriptEl.attrs.type ?? '').toLowerCase();
      if (scriptType === 'importmap') {
        assert.equal(Object.hasOwn(scriptEl.attrs, 'src'), false, `${page}: importmap script must not have src`);
        assert.doesNotThrow(() => JSON.parse(scriptEl.textContent), `${page}: importmap must contain valid JSON`);
      } else {
        assert.ok(
          typeof scriptEl.attrs.src === 'string' && scriptEl.attrs.src.trim().length > 0,
          `${page}: non-importmap <script> must be external (src=...) with no inline code`
        );
        assert.equal(
          scriptEl.textContent.trim(),
          '',
          `${page}: external <script src="${scriptEl.attrs.src}"> must not contain inline body`
        );
        assert.doesNotMatch(
          scriptEl.attrs.src.trim(),
          /^(?:https?:)?\/\//i,
          `${page}: <script src="${scriptEl.attrs.src}"> must not reference external http(s) URL`
        );
      }
    }

    const styleTags = elements.filter((el) => el.tag === 'style');
    assert.equal(styleTags.length, 0, `${page}: must have zero inline <style> tags`);

    const links = elements.filter((el) => el.tag === 'link');
    for (const linkEl of links) {
      const href = (linkEl.attrs.href ?? '').trim();
      if (href) {
        assert.doesNotMatch(
          href,
          /^(?:https?:)?\/\//i,
          `${page}: <link href="${href}"> must not reference external http(s) URL`
        );
      }
    }

    for (const el of elements) {
      for (const attr of el.attrList) {
        assert.doesNotMatch(
          attr.name,
          /^on[a-z]+$/i,
          `${page}: <${el.tag}> must not have inline event handler "${attr.rawName}"`
        );
      }
    }

    assert.equal(
      /\/api\//i.test(cleanHtml),
      false,
      `${page}: must have zero /api/ references`
    );
  }
});

test('index.html a11y: dock tablist/tab/tabpanel cross-references, resizer separator attributes, and #status-engine live region', async (t) => {
  const html = readProjectFile('index.html');
  const elements = parseHtmlElements(html);

  const byId = new Map();
  for (const el of elements) {
    const id = el.attrs.id;
    if (id !== undefined) {
      assert.ok(id.length > 0, 'id attribute must not be empty');
      assert.equal(byId.has(id), false, `Duplicate id="${id}" found in index.html`);
      byId.set(id, el);
    }
  }

  await t.test('dock role="tablist" / role="tab" / role="tabpanel" IDs and aria-labelledby/aria-controls match 100%', () => {
    const tablists = elements.filter((el) => el.attrs.role === 'tablist');
    const tabs = elements.filter((el) => el.attrs.role === 'tab');
    const tabpanels = elements.filter((el) => el.attrs.role === 'tabpanel');

    assert.ok(tablists.length >= 2, 'index.html must define dock role="tablist" containers');
    assert.ok(tabs.length > 0, 'index.html must define role="tab" elements');
    assert.equal(tabs.length, tabpanels.length, 'Every role="tab" must have a matching role="tabpanel"');

    const seenTabIds = new Set();
    const seenPanelIds = new Set();

    for (const tab of tabs) {
      assert.ok(
        hasAncestor(tab, (ancestor) => ancestor.attrs.role === 'tablist'),
        `role="tab" (id="${tab.attrs.id}") must be inside a role="tablist"`
      );
      assert.ok(tab.attrs.id, 'Every role="tab" must have an id');
      assert.ok(tab.attrs['aria-controls'], `Tab "${tab.attrs.id}" must define aria-controls`);
      assert.ok(
        tab.attrs['aria-selected'] === 'true' || tab.attrs['aria-selected'] === 'false',
        `Tab "${tab.attrs.id}" must have aria-selected="true" or "false"`
      );

      const panel = byId.get(tab.attrs['aria-controls']);
      assert.ok(panel, `Tab "${tab.attrs.id}" aria-controls="${tab.attrs['aria-controls']}" target must exist`);
      assert.equal(
        panel.attrs.role,
        'tabpanel',
        `Element "${panel.attrs.id}" controlled by tab "${tab.attrs.id}" must have role="tabpanel"`
      );
      assert.equal(
        panel.attrs['aria-labelledby'],
        tab.attrs.id,
        `Tabpanel "${panel.attrs.id}" aria-labelledby must match tab id "${tab.attrs.id}"`
      );
      if (tab.attrs['data-tab'] || panel.attrs['data-panel']) {
        assert.equal(
          panel.attrs['data-panel'],
          tab.attrs['data-tab'],
          `Tab "${tab.attrs.id}" data-tab and panel "${panel.attrs.id}" data-panel must match`
        );
      }

      assert.equal(seenPanelIds.has(panel.attrs.id), false, `Tabpanel "${panel.attrs.id}" referenced by multiple tabs`);
      seenPanelIds.add(panel.attrs.id);
      seenTabIds.add(tab.attrs.id);
    }

    for (const panel of tabpanels) {
      assert.ok(panel.attrs.id, 'Every role="tabpanel" must have an id');
      const labelledBy = panel.attrs['aria-labelledby'];
      assert.ok(labelledBy, `Tabpanel "${panel.attrs.id}" must define aria-labelledby`);
      const tab = byId.get(labelledBy);
      assert.ok(tab, `Tabpanel "${panel.attrs.id}" aria-labelledby="${labelledBy}" target must exist`);
      assert.equal(tab.attrs.role, 'tab', `Element "${labelledBy}" labelling panel "${panel.attrs.id}" must have role="tab"`);
      assert.equal(
        tab.attrs['aria-controls'],
        panel.attrs.id,
        `Tab "${tab.attrs.id}" aria-controls must match tabpanel id "${panel.attrs.id}"`
      );
      assert.equal(seenTabIds.has(tab.attrs.id), true);
    }
  });

  for (const resizerId of ['bottom-resizer', 'right-resizer']) {
    await t.test(`#${resizerId} has role="separator", tabindex="0", aria-valuemin, aria-valuemax, aria-valuenow`, () => {
      const resizer = byId.get(resizerId);
      assert.ok(resizer, `#${resizerId} must exist in index.html`);
      assert.equal(resizer.attrs.role, 'separator', `#${resizerId} must have role="separator"`);
      assert.equal(resizer.attrs.tabindex, '0', `#${resizerId} must have tabindex="0"`);
      for (const attr of ['aria-valuemin', 'aria-valuemax', 'aria-valuenow']) {
        assert.ok(
          Object.hasOwn(resizer.attrs, attr) && resizer.attrs[attr].trim() !== '',
          `#${resizerId} must have non-empty ${attr}`
        );
        assert.ok(
          Number.isFinite(Number(resizer.attrs[attr])),
          `#${resizerId} ${attr}="${resizer.attrs[attr]}" must be numeric`
        );
      }
      const minVal = Number(resizer.attrs['aria-valuemin']);
      const maxVal = Number(resizer.attrs['aria-valuemax']);
      const nowVal = Number(resizer.attrs['aria-valuenow']);
      assert.ok(minVal <= nowVal && nowVal <= maxVal, `#${resizerId} aria-valuenow (${nowVal}) must be within [${minVal}, ${maxVal}]`);
    });
  }

  await t.test('#status-engine has role="status" and aria-live="polite"', () => {
    const statusEngine = byId.get('status-engine');
    assert.ok(statusEngine, '#status-engine must exist in index.html');
    assert.equal(statusEngine.attrs.role, 'status', '#status-engine must have role="status"');
    assert.equal(statusEngine.attrs['aria-live'], 'polite', '#status-engine must have aria-live="polite"');
  });
});

test('importmap entries in index.html and detached.html resolve via electron/main.mjs locate() and match dist/', () => {
  const locate = createMainLocateMapper();

  for (const page of HTML_PAGES) {
    const sourceHtml = readProjectFile(page);
    const sourceImports = findImportMap(sourceHtml, page);
    const entries = Object.entries(sourceImports);
    assert.ok(entries.length > 0, `${page}: importmap must declare at least one entry`);

    for (const [specifier, mappedUrl] of entries) {
      const resolvedFile = locate(mappedUrl);
      assert.ok(resolvedFile, `${page}: locate("${mappedUrl}") for "${specifier}" returned undefined`);

      const relFromRoot = relative(ROOT_DIR, resolvedFile);
      const topDir = relFromRoot.split(sep)[0];
      assert.ok(
        topDir === 'node_modules' || topDir === 'vendor',
        `${page}: "${specifier}" -> "${mappedUrl}" must resolve under node_modules/ or vendor/, got "${relFromRoot}"`
      );
      assert.equal(existsSync(resolvedFile), true, `${page}: mapped file missing for "${specifier}": ${relFromRoot}`);
      assert.equal(statSync(resolvedFile).isFile(), true, `${page}: mapped target is not a file: ${relFromRoot}`);
    }

    const distPage = `dist/${page}`;
    assert.equal(existsSync(join(ROOT_DIR, distPage)), true, `${distPage} must exist`);
    const distHtml = readProjectFile(distPage);
    const distImports = findImportMap(distHtml, distPage);

    assert.deepEqual(
      distImports,
      sourceImports,
      `${distPage} importmap entries must match ${page}`
    );

    for (const [specifier, mappedUrl] of Object.entries(distImports)) {
      const distAsset = join(ROOT_DIR, 'dist', mappedUrl.replace(/^\//, ''));
      assert.equal(
        existsSync(distAsset),
        true,
        `${distPage}: bundled asset missing for "${specifier}": ${relative(ROOT_DIR, distAsset)}`
      );
    }
  }
});
