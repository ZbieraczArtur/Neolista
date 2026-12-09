import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateCapacities, canPlaceInTier, gaussianWeights } from '../scripts/gaussian.js';

globalThis.window = {
  NeoTagCatalog: {
    parseTemporalTag(value) {
      const match = String(value).match(/^(.*?)\s*\((\d{1,4})\s*[-–—]\s*(\d{1,4})\)$/);
      return match ? { label: match[1].trim(), temporal: true, ranges: [[Number(match[2]), Number(match[3])]] } : { label: String(value), temporal: false, ranges: [] };
    },
    parseYearQuery(value) {
      const match = String(value).match(/^(\d{1,4})(?:\s*[-–—]\s*(\d{1,4}))?$/);
      return match ? [Math.min(+match[1], +(match[2] || match[1])), Math.max(+match[1], +(match[2] || match[1]))] : null;
    },
    matchesYear(profile, value) {
      const query = this.parseYearQuery(value);
      return !!query && (profile.tags || []).some(tag => {
        const row = this.parseTemporalTag(tag);
        return row.temporal && row.ranges.some(([a, b]) => a <= query[1] && b >= query[0]);
      });
    },
    catalogByType: {}
  },
  NeoProfileLife: {
    matchesYear(profile, value) {
      const query = window.NeoTagCatalog.parseYearQuery(value);
      const [birth, death] = profile.life || [];
      return !!query && !!birth && birth <= query[1] && (death || Infinity) >= query[0];
    }
  }
};

const { availableTagFacets, matchesFilter, profileTags } = await import('../scripts/logic.js');
const { calculateStatistics } = await import('../scripts/statistics.js');

test('Gaussian weights are symmetric and largest in the middle', () => {
  for (let levels = 3; levels <= 12; levels++) {
    const weights = gaussianWeights(levels);
    assert.equal(weights.length, levels);
    assert.ok(weights.every((weight, index) => Math.abs(weight - weights[levels - index - 1]) < 1e-12));
    assert.ok(weights[Math.floor((levels - 1) / 2)] >= Math.min(...weights));
    assert.ok(Math.max(...weights) >= weights[0]);
  }
});

test('Gaussian spread presets narrow or flatten the curve symmetrically', () => {
  const narrow = gaussianWeights(7, 0.65);
  const balanced = gaussianWeights(7, 1);
  const wide = gaussianWeights(7, 1.5);
  assert.ok(narrow[0] < balanced[0]);
  assert.ok(wide[0] > balanced[0]);
  for (const weights of [narrow, balanced, wide]) {
    assert.ok(Math.abs(weights[0] - weights[6]) < 1e-12);
    assert.equal(Math.max(...weights), weights[3]);
  }
});

test('integer Gaussian capacities sum exactly for small and large inputs', () => {
  for (let levels = 3; levels <= 12; levels++) {
    for (let total = 0; total <= 437; total++) {
      const capacities = calculateCapacities(total, levels);
      assert.equal(capacities.length, levels);
      assert.equal(capacities.reduce((sum, value) => sum + value, 0), total, `N=${total}, levels=${levels}`);
      assert.ok(capacities.every(value => Number.isInteger(value) && value >= 0));
    }
  }
});

test('occupied Gaussian tiers stay within their capacities after a participant is trashed', () => {
  const examples = [
    { total: 1, levels: 7, occupied: [0, 0, 1, 0, 0, 0, 0] },
    { total: 17, levels: 7, occupied: [2, 0, 1, 2, 1, 0, 0] },
    { total: 80, levels: 12, occupied: [7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
    { total: 300, levels: 5, occupied: [0, 20, 50, 30, 0] }
  ];
  for (const example of examples) {
    const capacities = calculateCapacities(example.total, example.levels, example.occupied);
    assert.equal(capacities.reduce((sum, value) => sum + value, 0), example.total);
    example.occupied.forEach((value, index) => assert.ok(capacities[index] >= value));
  }
});

test('capacity recalculation for every spread preset preserves occupied slots and total capacity', () => {
  for (let levels = 3; levels <= 12; levels++) {
    for (const spread of [0.65, 1, 1.5]) {
      for (let total = 0; total <= 160; total += 8) {
        let remaining = total;
        const occupied = Array.from({ length: levels }, (_, index) => {
          const value = Math.min(remaining, (index * 5 + levels) % 7);
          remaining -= value;
          return value;
        });
        const capacities = calculateCapacities(total, levels, occupied, spread);
        assert.equal(capacities.reduce((sum, value) => sum + value, 0), total);
        occupied.forEach((value, index) => assert.ok(capacities[index] >= value));
      }
    }
  }
});

test('a Gaussian tier cannot accept a profile after reaching its limit', () => {
  assert.equal(canPlaceInTier(0, 0), false);
  assert.equal(canPlaceInTier(3, 3), false);
  assert.equal(canPlaceInTier(2, 3), true);
});

test('filter groups support OR, AND, and an independent category requirement', () => {
  const profile = { type: 'figure', tags: ['Europa', 'Liberalizm', 'Prezydent'] };
  const groups = [{ id: 'one', logic: 'or', tags: ['Europa', 'Azja'] }, { id: 'two', logic: 'and', tags: ['Liberalizm', 'Prezydent'] }];
  assert.equal(matchesFilter(profile, { categories: ['figure'], groups, groupJoin: 'and' }), true);
  assert.equal(matchesFilter({ type: 'party', tags: ['Europa', 'Liberalizm', 'Prezydent'] }, { categories: ['figure', 'party'], groups, groupJoin: 'and' }), true);
  assert.equal(matchesFilter(profile, { categories: ['party'], groups, groupJoin: 'and' }), false);
  assert.equal(matchesFilter({ ...profile, tags: ['Europa', 'Liberalizm'] }, { categories: ['figure'], groups, groupJoin: 'and' }), false);
  assert.equal(matchesFilter({ ...profile, tags: ['Europa'] }, { categories: ['figure'], groups, groupJoin: 'or' }), true);
});

test('facet filters use OR within a category and AND between categories', () => {
  const filter = {
    categories: ['figure'], groupJoin: 'and', groups: [
      { category: 'Rola / urząd', logic: 'or', tags: ['Prezydent', 'Premier'] },
      { category: 'Narodowość', logic: 'or', tags: ['Amerykańska', 'Polska'] }
    ]
  };
  assert.equal(matchesFilter({ type: 'figure', tags: ['Prezydent', 'Amerykańska'] }, filter), true);
  assert.equal(matchesFilter({ type: 'figure', tags: ['Premier'] }, filter), false);
  assert.equal(matchesFilter({ type: 'party', tags: ['Prezydent', 'Amerykańska'] }, filter), false);
});

test('selected-tag OR/AND mode applies across tags and categories, while empty filters match all', () => {
  const groups = [
    { category: 'Region', tags: ['Europa', 'Azja'] },
    { category: 'Nurt', tags: ['Liberalizm', 'Socjalizm'] }
  ];
  const europeLiberal = { type: 'figure', tags: ['Europa', 'Liberalizm'] };
  const allChosen = { type: 'figure', tags: ['Europa', 'Azja', 'Liberalizm', 'Socjalizm'] };
  assert.equal(matchesFilter(europeLiberal, { categories: ['figure'], groups, tagLogic: 'or' }), true);
  assert.equal(matchesFilter(europeLiberal, { categories: ['figure'], groups, tagLogic: 'and' }), false);
  assert.equal(matchesFilter(allChosen, { categories: ['figure'], groups, tagLogic: 'and' }), true);
  assert.equal(matchesFilter(europeLiberal, { categories: ['figure'], groups: [{ category: 'Region', tags: [] }], tagLogic: 'and' }), true);
  assert.equal(matchesFilter(europeLiberal, { categories: ['figure'], groups: [], tagLogic: 'and' }), true);
});

test('profile-link markup is excluded from tags and facets follow selected profile types', () => {
  const originalGroupsFor = window.NeoTagCatalog.groupsFor;
  window.NeoTagCatalog.groupsFor = type => type === 'party'
    ? { 'Status organizacyjny': ['Aktywna', 'Rozwiązana'] }
    : type === 'figure' ? { 'Rola / urząd': ['Prezydent'] } : {};
  const party = { type: 'party', tags: ['Aktywna', '[[profile:ideology:chrzescijanska_demokracja|Chrześcijańska demokracja]]', '[[profile:ideology:libertarianizm|Libertarianizm]]'] };
  const figure = { type: 'figure', tags: ['Prezydent'] };
  const labels = profileTags(party);
  assert.deepEqual(labels, ['Aktywna']);
  const partyFacets = availableTagFacets([party, figure], ['party']);
  assert.deepEqual(partyFacets.map(item => item.name), ['Status organizacyjny']);
  assert.deepEqual(partyFacets[0].tags, ['Aktywna', 'Rozwiązana']);
  assert.deepEqual(availableTagFacets([party, figure], ['figure']).map(item => item.name), ['Rola / urząd']);
  window.NeoTagCatalog.groupsFor = originalGroupsFor;
});

test('optional year filter matches figure life dates and party activity tags', () => {
  assert.equal(matchesFilter({ type: 'figure', life: [1900, 1970], tags: [] }, { categories: ['figure'], year: '1950', groups: [] }), true);
  assert.equal(matchesFilter({ type: 'figure', life: [1900, 1970], tags: [] }, { categories: ['figure'], year: '1980', groups: [] }), false);
  assert.equal(matchesFilter({ type: 'party', tags: ['Aktywna (2001–2026)'] }, { categories: ['party'], year: '2025', groups: [] }), true);
  assert.equal(matchesFilter({ type: 'party', tags: [], tagGroups: { 'Status organizacyjny': ['Aktywna (2001–2026)'] } }, { categories: ['party'], year: '2025', groups: [] }), true);
  assert.equal(matchesFilter({ type: 'party', tags: ['Historyczna (1930–1940)'] }, { categories: ['party'], year: '2025', groups: [] }), false);
});

test('tag statistics include overlapping profiles at each level', () => {
  const tiers = [{ id: 's', name: 'S' }, { id: 'f', name: 'F' }];
  const profiles = new Map([
    ['a', { id: 'a', tags: ['Liberalizm', 'Europa'] }],
    ['b', { id: 'b', tags: ['Liberalizm'] }],
    ['c', { id: 'c', tags: ['Europa'] }]
  ]);
  const result = calculateStatistics(profiles, tiers, { s: ['a', 'b'], f: ['c'] });
  const liberalism = result.tags.find(row => row.tag === 'Liberalizm');
  const europe = result.tags.find(row => row.tag === 'Europa');
  assert.equal(liberalism.count, 2);
  assert.equal(liberalism.average, 2);
  assert.equal(europe.count, 2);
  assert.equal(europe.average, 1.5);
  assert.equal(profileTags(profiles.get('a')).length, 2);
});
