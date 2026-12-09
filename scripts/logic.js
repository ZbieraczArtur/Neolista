export const CATEGORY_LABELS = { party: 'Partia polityczna', ideology: 'Ideologia', figure: 'Figura polityczna', user: 'Użytkownik' };
export const CATEGORY_PLURAL = { party: 'Partie polityczne', ideology: 'Ideologie', figure: 'Figury polityczne', user: 'Użytkownicy' };
const profileTagRecordCache = new WeakMap();

export function cleanText(value) {
  return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pl').trim();
}

function addStringTags(value, target, group = '') {
  if (value == null) return;
  if (Array.isArray(value)) { value.forEach(item => addStringTags(item, target, group)); return; }
  if (typeof value === 'object') { Object.entries(value).forEach(([name, item]) => addStringTags(item, target, name)); return; }
  const source = String(value).trim();
  if (!source) return;
  const raw = source
    .replace(/\[\[profile:[^\]]+\]\]/gi, '')
    .replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/gi, '$1')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return;
  const temporal = window.NeoTagCatalog?.parseTemporalTag?.(raw);
  target.push({ label: temporal?.label || raw, raw, temporal: !!temporal?.temporal, ranges: temporal?.ranges || [], group });
}

export function profileTagRecords(profile) {
  if (profile && typeof profile === 'object' && profileTagRecordCache.has(profile)) return profileTagRecordCache.get(profile);
  const tags = [];
  addStringTags(profile?.tags, tags);
  addStringTags(profile?.tagGroups, tags);
  const unique = new Map();
  for (const tag of tags) {
    const key = `${cleanText(tag.label)}|${tag.group}`;
    if (!unique.has(key)) unique.set(key, tag);
  }
  const records = [...unique.values()];
  if (profile && typeof profile === 'object') profileTagRecordCache.set(profile, records);
  return records;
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

export function availableTagFacets(profiles, types) {
  const allowedTypes = new Set(types || []);
  const configuredGroups = new Map();
  const tagGroupMap = new Map();
  for (const type of allowedTypes) {
    const groups = window.NeoTagCatalog?.groupsFor?.(type) || {};
    for (const group of Object.keys(groups)) {
      if (!configuredGroups.has(group)) configuredGroups.set(group, new Set());
      for (const tag of groups[group]) {
        configuredGroups.get(group).add(String(tag));
        const key = cleanText(tag);
        const names = tagGroupMap.get(`${type}|${key}`) || [];
        if (!names.includes(group)) names.push(group);
        tagGroupMap.set(`${type}|${key}`, names);
      }
    }
  }

  for (const profile of profiles) {
    if (!allowedTypes.has(profile.type)) continue;
    for (const record of profileTagRecords(profile)) {
      const mapped = tagGroupMap.get(`${profile.type}|${cleanText(record.label)}`) || [];
      const groupNames = [...new Set((mapped.length ? mapped : [record.group]).filter(Boolean))];
      if (!groupNames.length) groupNames.push('Pozostałe tagi');
      for (const group of groupNames) {
        if (!configuredGroups.has(group)) configuredGroups.set(group, new Set());
        configuredGroups.get(group).add(record.label);
      }
    }
  }

  return [...configuredGroups.entries()]
    .filter(([, tags]) => tags.size)
    .map(([name, tags]) => ({ name, tags: [...tags].sort((a, b) => a.localeCompare(b, 'pl')) }));
}

function matchesYear(profile, rawYear) {
  const value = String(rawYear || '').trim();
  if (!value) return true;
  if (!/^\d{1,4}(?:\s*[-–—]\s*\d{1,4})?$/.test(value)) return false;
  if (profile.type === 'figure' || profile.type === 'user') return window.NeoProfileLife?.matchesYear?.(profile, value) || false;
  const query = window.NeoTagCatalog?.parseYearQuery?.(value);
  const taggedYearMatch = profileTagRecords(profile).some(tag => tag.temporal && tag.ranges.some(([a, b]) => query && a <= query[1] && b >= query[0]));
  return taggedYearMatch || (profile.type === 'party' && (window.NeoTagCatalog?.matchesYear?.(profile, value) || false));
}

export function matchesFilter(profile, filter) {
  const categories = filter?.categories || [];
  if (categories.length && !categories.includes(profile.type)) return false;
  if (filter?.year && !matchesYear(profile, filter.year)) return false;
  const groups = (filter?.groups || []).filter(group => (group.tags || []).length);
  if (!groups.length) return true;
  const own = new Set(profileTagRecords(profile).map(tag => cleanText(tag.label)));
  if (filter.tagLogic === 'or' || filter.tagLogic === 'and') {
    const selectedTags = groups.flatMap(group => group.tags);
    const matches = selectedTags.map(tag => own.has(cleanText(tag)));
    return filter.tagLogic === 'and' ? matches.every(Boolean) : matches.some(Boolean);
  }
  const groupResults = groups.map(group => {
    const tests = group.tags.map(tag => own.has(cleanText(tag)));
    return group.logic === 'and' ? tests.every(Boolean) : tests.some(Boolean);
  });
  return filter.groupJoin === 'or' ? groupResults.some(Boolean) : groupResults.every(Boolean);
}

export function createFilter(categories = []) {
  return { categories: [...categories], year: '', groupJoin: 'and', tagLogic: 'or', groups: [] };
}

export function createFilterGroup(category = '', tags = []) {
  return { id: `facet-${cleanText(category).replace(/[^a-z0-9]+/g, '-') || 'tag'}-${Date.now().toString(36)}`, category, logic: 'or', tags: [...new Set(tags)] };
}

export function profileSearchText(profile) {
  return cleanText(`${profile.name} ${profile.description || ''} ${profile.key || ''} ${profile.tags.join(' ')}`);
}
