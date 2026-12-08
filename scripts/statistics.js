import { profileTags } from './logic.js';

export function calculateStatistics(profilesById, tiers, assignments) {
  const evaluated = tiers.flatMap((tier, tierIndex) => (assignments[tier.id] || []).map(id => ({
    profile: profilesById.get(id), tier, tierIndex, value: tiers.length - tierIndex
  })).filter(item => item.profile));
  const records = new Map();
  for (const item of evaluated) {
    for (const tag of profileTags(item.profile)) {
      const key = tag.toLocaleLowerCase('pl');
      const record = records.get(key) || { tag, count: 0, total: 0, levels: Array(tiers.length).fill(0) };
      record.count++;
      record.total += item.value;
      record.levels[item.tierIndex]++;
      records.set(key, record);
    }
  }
  const tags = [...records.values()].map(record => ({ ...record, average: record.total / record.count }));
  const rankedTop = [...tags].sort((a, b) => b.average - a.average || b.count - a.count || a.tag.localeCompare(b.tag, 'pl'));
  const rankedBottom = [...tags].sort((a, b) => a.average - b.average || b.count - a.count || a.tag.localeCompare(b.tag, 'pl'));
  const reliable = tags.filter(tag => tag.count >= 2);
  const highest = [...reliable].sort((a, b) => b.average - a.average || b.count - a.count)[0] || null;
  const lowest = [...reliable].sort((a, b) => a.average - b.average || b.count - a.count)[0] || null;
  return { evaluated, tags, rankedTop, rankedBottom, highest, lowest, tierCounts: tiers.map(tier => (assignments[tier.id] || []).length) };
}
