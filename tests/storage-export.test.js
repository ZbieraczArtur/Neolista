import test from 'node:test';
import assert from 'node:assert/strict';

const values = new Map();
globalThis.localStorage = {
  getItem(key) { return values.get(key) ?? null; },
  setItem(key, value) { values.set(key, String(value)); },
  removeItem(key) { values.delete(key); }
};

const storage = await import('../scripts/storage.js');
const { renderExport } = await import('../scripts/exporter.js');

test('current and named rankings can be saved and restored from browser storage', () => {
  const state = storage.makeInitialState(['party:one', 'ideology:two'], { title: 'Test', mode: 'gaussian', gaussianSpread: 1.35 });
  const tierId = state.tiers[2].id;
  state.assignments[tierId].push('party:one');
  storage.writeCurrent(state);
  const restored = storage.readCurrent();
  assert.equal(restored.title, 'Test');
  assert.equal(restored.mode, 'gaussian');
  assert.equal(restored.gaussianSpread, 1.35);
  assert.deepEqual(restored.assignments[tierId], ['party:one']);
  storage.writeSaved([{ ...state, savedId: 'snapshot-1' }]);
  assert.equal(storage.readSaved()[0].savedId, 'snapshot-1');
});

test('PNG composition uses the requested independent canvas dimensions and all ranked profiles', async () => {
  const calls = [];
  const context = {
    beginPath() {}, roundRect() {}, fill() {}, fillRect() {}, fillText(...args) { calls.push(args); },
    createLinearGradient() { return { addColorStop() {} }; }
  };
  const canvas = { width: 0, height: 0, getContext() { return context; } };
  const state = { title: 'Test export', tiers: [{ id: 's', name: 'S', color: '#ff7487' }, { id: 'f', name: 'F', color: '#a995ed' }], assignments: { s: ['a'], f: ['b', 'c'] } };
  const profiles = new Map([['a', { name: 'Profil A', logo: '' }], ['b', { name: 'Profil B', logo: '' }], ['c', { name: 'Profil C', logo: '' }]]);
  const result = await renderExport(canvas, state, profiles, { width: 1080, height: 1350, names: true, date: false });
  assert.deepEqual([canvas.width, canvas.height], [1080, 1350]);
  assert.deepEqual([result.width, result.height, result.profileCount], [1080, 1350, 3]);
  assert.ok(calls.length >= 5);
});

test('Gaussian PNG export includes the live tier distribution and profile avatars', async () => {
  const calls = [];
  const context = {
    beginPath() {}, roundRect() {}, fill() {}, stroke() {}, moveTo() {}, lineTo() {}, fillRect() {},
    fillText(...args) { calls.push(args); },
    createLinearGradient() { return { addColorStop() {} }; }
  };
  const canvas = { width: 0, height: 0, getContext() { return context; } };
  const tiers = [{ id: 's', name: 'S', color: '#ff7487' }, { id: 'c', name: 'C', color: '#a8dd8b' }, { id: 'f', name: 'F', color: '#a995ed' }];
  const state = { mode: 'gaussian', gaussianSpread: 1.35, title: 'Gauss', tiers, participantIds: ['a', 'b', 'c'], trashIds: [], removedIds: [], assignments: { s: ['a'], c: ['b'], f: ['c'] } };
  const profiles = new Map([['a', { name: 'Profil A', logo: '' }], ['b', { name: 'Profil B', logo: '' }], ['c', { name: 'Profil C', logo: '' }]]);
  const result = await renderExport(canvas, state, profiles, { width: 1080, height: 1350, names: true, date: false, showGaussian: true });
  assert.equal(result.gaussianIncluded, true);
  assert.ok(calls.some(([text]) => text === 'ROZKŁAD GAUSSA'));
  state.mode = 'standard';
  const standard = await renderExport(canvas, state, profiles, { width: 1080, height: 1350, names: true, date: false, showGaussian: true });
  assert.equal(standard.gaussianIncluded, false);
});
