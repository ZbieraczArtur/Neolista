export function gaussianWeights(levelCount, spread = 1) {
  const center = (levelCount - 1) / 2;
  const safeSpread = Math.min(1.5, Math.max(0.65, Number(spread) || 1));
  const sigma = Math.max(0.5, Math.max(0.85, levelCount / 3.35) * safeSpread);
  return Array.from({ length: levelCount }, (_, index) => {
    const z = (index - center) / sigma;
    return Math.exp(-0.5 * z * z);
  });
}

export function canPlaceInTier(occupiedCount, capacity) {
  return Math.max(0, Math.floor(Number(occupiedCount) || 0)) < Math.max(0, Math.floor(Number(capacity) || 0));
}

function largestRemainder(total, weights) {
  if (!weights.length) return [];
  if (total <= 0) return weights.map(() => 0);
  const sum = weights.reduce((acc, weight) => acc + weight, 0);
  const exact = weights.map(weight => (total * weight) / sum);
  const result = exact.map(Math.floor);
  let remainder = total - result.reduce((acc, value) => acc + value, 0);
  const center = (weights.length - 1) / 2;
  const order = exact.map((value, index) => ({ index, fraction: value - Math.floor(value), centerDistance: Math.abs(index - center) }))
    .sort((a, b) => b.fraction - a.fraction || a.centerDistance - b.centerDistance || a.index - b.index);
  for (let cursor = 0; cursor < remainder; cursor++) result[order[cursor].index]++;
  return result;
}

/** Integer capacities sum exactly to total. Occupied slots are protected if a
 * profile is trashed after ranking; excess is taken from the least central,
 * least occupied levels first. */
export function calculateCapacities(total, levelCount, occupied = [], spread = 1) {
  const safeTotal = Math.max(0, Math.floor(Number(total) || 0));
  if (!levelCount) return [];
  const quotas = largestRemainder(safeTotal, gaussianWeights(levelCount, spread));
  const minimums = Array.from({ length: levelCount }, (_, index) => Math.max(0, Math.floor(Number(occupied[index]) || 0)));
  const protectedQuotas = quotas.map((quota, index) => Math.max(quota, minimums[index]));
  let over = protectedQuotas.reduce((sum, value) => sum + value, 0) - safeTotal;
  const center = (levelCount - 1) / 2;
  while (over > 0) {
    const candidates = protectedQuotas.map((value, index) => ({ index, spare: value - minimums[index], distance: Math.abs(index - center), deviation: value - quotas[index] }))
      .filter(item => item.spare > 0)
      .sort((a, b) => b.deviation - a.deviation || b.distance - a.distance || b.spare - a.spare);
    if (!candidates.length) break;
    protectedQuotas[candidates[0].index]--;
    over--;
  }
  return protectedQuotas;
}
