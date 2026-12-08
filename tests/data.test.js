import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataRoot = path.join(appRoot, 'data', 'political_profiles');

test('bundled profile data retains all source profiles and image paths', async () => {
  const manifest = JSON.parse(await readFile(path.join(dataRoot, 'manifest.json'), 'utf8'));
  const profiles = [];
  for (const [collection, entries] of Object.entries(manifest.files)) {
    for (const filename of Array.isArray(entries) ? entries : [entries]) {
      const value = JSON.parse(await readFile(path.join(dataRoot, filename), 'utf8'));
      const rows = Array.isArray(value) ? value : [value];
      for (const row of rows) profiles.push({ ...row, _collection: collection });
    }
  }
  assert.equal(profiles.length, 437);
  assert.deepEqual(profiles.reduce((counts, row) => { counts[row.type] = (counts[row.type] || 0) + 1; return counts; }, {}), { figure: 289, ideology: 120, party: 27, user: 1 });
  assert.equal(new Set(profiles.map(row => row.id)).size, profiles.length);
  for (const profile of profiles) {
    assert.ok(profile.name && profile.type && (Array.isArray(profile.tags) || (profile.tagGroups && typeof profile.tagGroups === 'object')));
    assert.ok(profile.logo, `missing logo field: ${profile.name}`);
    await access(path.join(appRoot, profile.logo.replaceAll('/', path.sep)));
  }
});
