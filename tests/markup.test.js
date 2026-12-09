import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const app = await readFile(new URL('../scripts/app.js', import.meta.url), 'utf8');

test('static app selectors point to unique elements in the page', () => {
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
  assert.deepEqual(duplicates, []);
  const references = [...app.matchAll(/\$\(\s*['"]#([^'"]+)/g)].map(match => match[1].match(/^([\w-]+)/)?.[1]).filter(Boolean);
  const missing = [...new Set(references.filter(id => !ids.includes(id)))];
  assert.deepEqual(missing, []);
});

test('setup starts with no categories selected and uses facet filters', async () => {
  const categoryInputs = [...html.matchAll(/class="category-option"[^>]*>\s*<input([^>]*)>/g)].map(match => match[1]);
  assert.equal(categoryInputs.length, 4);
  assert.ok(categoryInputs.every(attributes => !/\bchecked\b/.test(attributes)));
  assert.match(html, /id="setup-tag-categories"/);
  assert.match(html, /id="setup-tag-options"/);
  assert.match(html, /id="setup-tag-logic"/);
  assert.match(html, /id="setup-clear-empty"/);
  assert.match(html, /id="pool-tag-group"/);
  assert.match(html, /id="pool-tag-logic"/);
  assert.match(html, /id="pool-empty-reset"/);
  assert.match(html, /id="gaussian-spread"/);
  assert.match(html, /id="export-gaussian"[^>]*>/);
  assert.doesNotMatch(html, /Dodaj grupę tagów|id="setup-add-group"|id="editor-add-group"/);
  const css = await readFile(new URL('../styles.css', import.meta.url), 'utf8');
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important/);
  assert.match(css, /\.gaussian-bin-profiles\s*\{[^}]*display:grid/);
  assert.doesNotMatch(css, /gaussian-bin-avatars/);
});
