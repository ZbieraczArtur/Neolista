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
