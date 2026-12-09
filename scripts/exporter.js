import { calculateCapacities, gaussianWeights } from './gaussian.js';

const imageCache = new Map();

function loadImage(url) {
  if (!url) return Promise.resolve(null);
  if (imageCache.has(url)) return imageCache.get(url);
  const task = new Promise(resolve => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = new URL(`../${url.replace(/^\.\//, '')}`, import.meta.url).href;
  });
  imageCache.set(url, task);
  return task;
}

function roundedRect(ctx, x, y, width, height, radius) {
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, radius);
}

function drawCrop(ctx, image, x, y, size, radius) {
  ctx.save();
  roundedRect(ctx, x, y, size, size, radius);
  ctx.clip();
  const scale = Math.max(size / image.naturalWidth, size / image.naturalHeight);
  const width = image.naturalWidth * scale;
  const height = image.naturalHeight * scale;
  ctx.drawImage(image, x + (size - width) / 2, y + (size - height) / 2, width, height);
  ctx.restore();
}

function initials(name) { return String(name || '?').trim().split(/\s+/).slice(0, 2).map(part => part[0] || '').join('').toLocaleUpperCase('pl'); }

export async function renderExport(canvas, state, profilesById, { width, height, names = true, date = true, showGaussian = false }) {
  const context = canvas.getContext('2d');
  canvas.width = width;
  canvas.height = height;
  const scale = width / 1920;
  const px = value => Math.round(value * scale);
  const padding = px(54);
  const titleHeight = px(112);
  const footerHeight = date ? px(54) : px(25);
  const tierLabelWidth = Math.max(px(92), Math.round(width * 0.095));
  const gap = Math.max(2, px(10));
  const availableWidth = width - padding * 2 - tierLabelWidth - gap * 2;
  const gaussianIncluded = showGaussian && state.mode === 'gaussian';
  const gaussianHeight = gaussianIncluded ? px(194) : 0;
  const availableHeight = height - titleHeight - footerHeight - padding - gaussianHeight - (gaussianIncluded ? gap : 0) - gap * (state.tiers.length - 1);
  const cardsByTier = state.tiers.map(tier => (state.assignments[tier.id] || []).map(id => profilesById.get(id)).filter(Boolean));
  let plan = null;
  for (let size = Math.min(px(112), 128); size >= Math.max(17, px(23)); size -= 1) {
    const labelHeight = names ? Math.max(11, Math.round(size * .32)) : 0;
    const cellWidth = size + Math.max(4, Math.round(size * .16));
    const cellHeight = size + labelHeight + Math.max(5, Math.round(size * .18));
    const columns = Math.max(1, Math.floor(availableWidth / cellWidth));
    const rowsByTier = cardsByTier.map(items => Math.max(1, Math.ceil(items.length / columns)));
    const tierHeights = rowsByTier.map(rows => Math.max(px(58), rows * cellHeight + gap));
    const neededHeight = tierHeights.reduce((sum, item) => sum + item, 0);
    if (neededHeight <= availableHeight) { plan = { size, labelHeight, cellWidth, cellHeight, columns, rowsByTier, tierHeights }; break; }
  }
  if (!plan) {
    const size = Math.max(17, px(20));
    const labelHeight = names ? Math.max(9, Math.round(size * .3)) : 0;
    const cellWidth = size + 4;
    const cellHeight = size + labelHeight + 4;
    const columns = Math.max(1, Math.floor(availableWidth / cellWidth));
    const rowsByTier = cardsByTier.map(items => Math.max(1, Math.ceil(items.length / columns)));
    plan = { size, labelHeight, cellWidth, cellHeight, columns, rowsByTier, tierHeights: rowsByTier.map(rows => Math.max(px(48), rows * cellHeight + 3)) };
  }

  context.fillStyle = '#11151e';
  context.fillRect(0, 0, width, height);
  const background = context.createLinearGradient(0, 0, width, height);
  background.addColorStop(0, '#151b27'); background.addColorStop(1, '#10131a');
  context.fillStyle = background;
  context.fillRect(0, 0, width, height);
  context.fillStyle = '#8ee2be';
  context.fillRect(padding, padding, px(5), px(47));
  context.fillStyle = '#f3f5f8';
  context.font = `800 ${px(34)}px Manrope, Segoe UI, sans-serif`;
  context.textBaseline = 'top';
  context.fillText('NeoLista', padding + px(18), padding + px(2));
  context.fillStyle = '#b2bdca';
  context.font = `600 ${px(20)}px Segoe UI, sans-serif`;
  context.fillText(String(state.title || 'Mój ranking').slice(0, 80), padding + px(18), padding + px(45));
  const total = cardsByTier.reduce((sum, items) => sum + items.length, 0);
  context.textAlign = 'right';
  context.fillStyle = '#9ca7b7';
  context.font = `600 ${px(14)}px Segoe UI, sans-serif`;
  context.fillText(`${total} ocenionych profili`, width - padding, padding + px(14));
  context.textAlign = 'left';

  let top = padding + titleHeight;
  if (gaussianIncluded) {
    await drawGaussian(context, state, profilesById, padding, top, width - padding * 2, gaussianHeight, px, loadImage);
    top += gaussianHeight + gap;
  }
  for (let tierIndex = 0; tierIndex < state.tiers.length; tierIndex++) {
    const tier = state.tiers[tierIndex];
    const items = cardsByTier[tierIndex];
    const tierHeight = plan.tierHeights[tierIndex];
    const left = padding;
    const color = /^#[0-9a-f]{6}$/i.test(tier.color) ? tier.color : '#9da8b8';
    context.fillStyle = '#1b2230';
    roundedRect(context, left, top, width - padding * 2, tierHeight, px(11)); context.fill();
    context.fillStyle = color;
    roundedRect(context, left, top, tierLabelWidth, tierHeight, px(11)); context.fill();
    context.fillRect(left + tierLabelWidth - px(10), top, px(10), tierHeight);
    context.fillStyle = '#10141b';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.font = `800 ${Math.max(px(17), Math.round(tierLabelWidth * .28))}px Manrope, Segoe UI, sans-serif`;
    context.fillText(tier.name, left + tierLabelWidth / 2, top + tierHeight / 2 - px(5));
    context.fillStyle = '#25303a';
    context.font = `700 ${px(11)}px Segoe UI, sans-serif`;
    context.fillText(String(items.length), left + tierLabelWidth / 2, top + tierHeight / 2 + px(19));
    context.textAlign = 'left';

    const cardsX = left + tierLabelWidth + gap;
    for (let index = 0; index < items.length; index++) {
      const profile = items[index];
      const image = await loadImage(profile.logo);
      const column = index % plan.columns;
      const row = Math.floor(index / plan.columns);
      const x = cardsX + column * plan.cellWidth;
      const y = top + gap / 2 + row * plan.cellHeight;
      context.fillStyle = '#252d3b';
      roundedRect(context, x, y, plan.size, plan.size, Math.max(2, px(5))); context.fill();
      if (image) drawCrop(context, image, x, y, plan.size, Math.max(2, px(5)));
      else {
        context.fillStyle = '#a4f0cf';
        context.font = `800 ${Math.max(9, Math.round(plan.size * .37))}px Segoe UI, sans-serif`;
        context.textAlign = 'center'; context.textBaseline = 'middle';
        context.fillText(initials(profile.name), x + plan.size / 2, y + plan.size / 2);
        context.textAlign = 'left';
      }
      if (names) {
        context.fillStyle = '#d1d6df';
        context.font = `500 ${Math.max(6, Math.round(plan.size * .12))}px Segoe UI, sans-serif`;
        context.textBaseline = 'top';
        const label = String(profile.name || '').length > 19 ? `${profile.name.slice(0, 17)}…` : profile.name;
        context.fillText(label, x, y + plan.size + Math.max(2, px(2)), plan.size + px(8));
      }
    }
    top += tierHeight + gap;
  }

  context.fillStyle = '#737e90';
  context.textBaseline = 'middle';
  context.font = `500 ${px(11)}px Segoe UI, sans-serif`;
  context.fillText('Ułożone w NeoLiście', padding, height - padding / 2);
  if (date) {
    context.textAlign = 'right';
    context.fillText(new Date().toLocaleDateString('pl-PL'), width - padding, height - padding / 2);
    context.textAlign = 'left';
  }
  return { width, height, profileCount: total, gaussianIncluded };
}

async function drawGaussian(context, state, profilesById, x, y, width, height, px, imageLoader) {
  context.fillStyle = '#171e2a';
  roundedRect(context, x, y, width, height, px(13)); context.fill();
  context.strokeStyle = '#303a4a'; context.lineWidth = Math.max(1, px(1));
  roundedRect(context, x, y, width, height, px(13)); context.stroke();
  context.fillStyle = '#d9e3ed'; context.textAlign = 'left'; context.textBaseline = 'top';
  context.font = `800 ${px(15)}px Manrope, Segoe UI, sans-serif`;
  context.fillText('ROZKŁAD GAUSSA', x + px(17), y + px(12));
  const total = state.participantIds?.filter(id => !state.trashIds?.includes(id) && !state.removedIds?.includes(id)).length ?? state.tiers.reduce((sum, tier) => sum + (state.assignments[tier.id] || []).length, 0);
  context.textAlign = 'right'; context.fillStyle = '#98a7bb'; context.font = `600 ${px(12)}px Segoe UI, sans-serif`;
  context.fillText(`${total} uczestników`, x + width - px(16), y + px(14));
  context.textAlign = 'left';

  const plotLeft = x + px(15), plotRight = x + width - px(15), plotTop = y + px(43), plotBase = y + px(103);
  const plotWidth = plotRight - plotLeft, step = plotWidth / state.tiers.length;
  const weights = gaussianWeights(state.tiers.length, state.gaussianSpread), maxWeight = Math.max(...weights, 1);
  const counts = state.tiers.map(tier => (state.assignments[tier.id] || []).length);
  const capacities = calculateCapacities(total, state.tiers.length, counts, state.gaussianSpread);
  state.tiers.forEach((tier, index) => {
    const color = /^#[0-9a-f]{6}$/i.test(tier.color) ? tier.color : '#9da8b8';
    context.fillStyle = color; context.globalAlpha = .12;
    context.fillRect(plotLeft + index * step, plotTop, step, plotBase - plotTop);
    context.globalAlpha = 1;
    context.strokeStyle = color; context.globalAlpha = .3; context.lineWidth = Math.max(1, px(1));
    context.beginPath(); context.moveTo(plotLeft + index * step, plotTop); context.lineTo(plotLeft + index * step, plotBase); context.stroke();
    context.globalAlpha = 1;
  });
  context.beginPath();
  for (let sample = 0; sample <= 80; sample++) {
    const position = sample / 80;
    const scaled = position * (state.tiers.length - 1);
    const low = Math.floor(scaled), high = Math.min(state.tiers.length - 1, low + 1), fraction = scaled - low;
    const weight = weights[low] * (1 - fraction) + weights[high] * fraction;
    const pointX = plotLeft + position * plotWidth;
    const pointY = plotBase - weight / maxWeight * (plotBase - plotTop - px(5));
    if (sample === 0) context.moveTo(pointX, pointY); else context.lineTo(pointX, pointY);
  }
  context.strokeStyle = '#a4edcf'; context.lineWidth = Math.max(2, px(3)); context.lineCap = 'round'; context.stroke();

  const avatarSize = Math.max(px(17), px(22));
  const avatarTop = y + px(147);
  for (const [index, tier] of state.tiers.entries()) {
    const center = plotLeft + (index + .5) * step;
    const count = counts[index];
    const color = /^#[0-9a-f]{6}$/i.test(tier.color) ? tier.color : '#9da8b8';
    const labelY = y + px(112);
    context.textAlign = 'center'; context.textBaseline = 'middle';
    context.fillStyle = color; context.font = `800 ${px(13)}px Manrope, Segoe UI, sans-serif`;
    context.fillText(String(tier.name), center, labelY);
    context.fillStyle = '#9eacbf'; context.font = `600 ${px(10)}px Segoe UI, sans-serif`;
    context.fillText(`${count} / ${capacities[index]}`, center, y + px(130));
    const ids = state.assignments[tier.id] || [];
    const maxVisible = Math.max(1, Math.floor((step - px(14)) / (avatarSize + px(4))));
    const shown = ids.slice(0, maxVisible);
    const more = Math.max(0, ids.length - shown.length);
    const rowWidth = shown.length * avatarSize + Math.max(0, shown.length - 1) * px(4) + (more ? px(25) : 0);
    let avatarX = center - rowWidth / 2;
    for (const id of shown) {
      const profile = profilesById.get(id); if (!profile) continue;
      context.fillStyle = '#252d3b'; roundedRect(context, avatarX, avatarTop, avatarSize, avatarSize, px(4)); context.fill();
      const image = await imageLoader(profile.logo);
      if (image) drawCrop(context, image, avatarX, avatarTop, avatarSize, px(4));
      else {
        context.fillStyle = '#a4f0cf'; context.font = `800 ${Math.max(7, Math.round(avatarSize * .34))}px Segoe UI, sans-serif`;
        context.fillText(initials(profile.name), avatarX + avatarSize / 2, avatarTop + avatarSize / 2);
      }
      avatarX += avatarSize + px(4);
    }
    if (more) {
      context.fillStyle = '#303b4b'; roundedRect(context, avatarX, avatarTop, px(25), avatarSize, px(5)); context.fill();
      context.fillStyle = '#d3dce8'; context.font = `700 ${px(8)}px Segoe UI, sans-serif`;
      context.fillText(`+${more}`, avatarX + px(12), avatarTop + avatarSize / 2);
    }
  }
  context.textAlign = 'left'; context.globalAlpha = 1;
}

export function canvasBlob(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Nie udało się utworzyć obrazu PNG.')), 'image/png'));
}
