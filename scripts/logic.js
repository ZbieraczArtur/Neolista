export const CATEGORY_LABELS = { party: 'Partia polityczna', ideology: 'Ideologia', figure: 'Figura polityczna', user: 'Użytkownik' };
export const CATEGORY_PLURAL = { party: 'Partie polityczne', ideology: 'Ideologie', figure: 'Figury polityczne', user: 'Użytkownicy' };

export function cleanText(value) {
  return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pl').trim();
}

function addStringTags(value, target, group = '') {
  if (value == null) return;
  if (Array.isArray(value)) { value.forEach(item => addStringTags(item, target, group)); return; }
  if (typeof value === 'object') { Object.entries(value).forEach(([name, item]) => addStringTags(item, target, name)); return; }
  const raw = String(value).trim();
  if (!raw) return;
  const temporal = window.NeoTagCatalog?.parseTemporalTag?.(raw);
  target.push({ label: temporal?.label || raw, raw, temporal: !!temporal?.temporal, ranges: temporal?.ranges || [], group });
}

export function profileTagRecords(profile) {
  const tags = [];
  addStringTags(profile?.tags, tags);
  addStringTags(profile?.tagGroups, tags);
  const unique = new Map();
  for (const tag of tags) {
    const key = `${cleanText(tag.label)}|${tag.group}`;
    if (!unique.has(key)) unique.set(key, tag);
  }
  return [...unique.values()];
}

export function profileTags(profile) {
  return [...new Set(profileTagRecords(profile).map(tag => tag.label).filter(Boolean))];
}

export function makeTagIndex(profiles) {
  const found = new Map();
  for (const profile of profiles) {
    for (const record of profileTagRecords(profile)) {
      const key = cleanText(record.label);
      if (!key) continue;
      const current = found.get(key) || { label: record.label, types: new Set(), groups: new Set() };
      current.types.add(profile.type);
      if (record.group) current.groups.add(record.group);
      found.set(key, current);
    }
  }
  for (const [type, categories] of Object.entries(window.NeoTagCatalog?.catalogByType || {})) {
    for (const [group, labels] of Object.entries(categories)) {
      for (const label of labels) {
        const key = cleanText(label);
        const current = found.get(key);
        if (current) current.groups.add(group);
      }
    }
  }
  return [...found.values()].map(item => ({ ...item, types: [...item.types], groups: [...item.groups] })).sort((a, b) => a.label.localeCompare(b.label, 'pl'));
}

function matchesYear(profile, rawYear) {
  const value = String(rawYear || '').trim();
  if (!value) return true;
  if (!/^\d{1,4}(?:\s*[-–—]\s*\d{1,4})?$/.test(value)) return false;
  if (profile.type === 'figure' || profile.type === 'user') return window.NeoProfileLife?.matchesYear?.(profile, value) || false;
  if (profile.type === 'party') return window.NeoTagCatalog?.matchesYear?.(profile, value) || false;
  const query = window.NeoTagCatalog?.parseYearQuery?.(value);
  return profileTagRecords(profile).some(tag => tag.temporal && tag.ranges.some(([a, b]) => query && a <= query[1] && b >= query[0]));
}

export function matchesFilter(profile, filter) {
  const categories = filter?.categories || [];
  if (categories.length && !categories.includes(profile.type)) return false;
  if (filter?.year && !matchesYear(profile, filter.year)) return false;
  const groups = (filter?.groups || []).filter(group => (group.tags || []).length);
  if (!groups.length) return true;
  const own = new Set(profileTagRecords(profile).map(tag => cleanText(tag.label)));
  const groupResults = groups.map(group => {
    const tests = group.tags.map(tag => own.has(cleanText(tag)));
    return group.logic === 'and' ? tests.every(Boolean) : tests.some(Boolean);
  });
  return filter.groupJoin === 'or' ? groupResults.some(Boolean) : groupResults.every(Boolean);
}

export function createFilter(categories = ['party', 'ideology', 'figure', 'user']) {
  return { categories: [...categories], year: '', groupJoin: 'and', groups: [] };
}

export function createFilterGroup() {
  return { id: `g-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`, logic: 'or', tags: [] };
}

export function profileSearchText(profile) {
  return cleanText(`${profile.name} ${profile.description || ''} ${profile.key || ''} ${profile.tags.join(' ')}`);
}
