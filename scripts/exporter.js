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

async function preloadImages(profiles, concurrency = 10) {
  const urls = [...new Set(profiles.map(profile => profile.logo).filter(Boolean))];
  const images = new Map();
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, urls.length) }, async () => {
    while (cursor < urls.length) {
      const url = urls[cursor++];
      images.set(url, await loadImage(url));
    }
  });
  await Promise.all(workers);
  return images;
}

function fitGaussianLayout(state, cardsByTier, width, maxHeight, names, px) {
  const plotWidth = width - px(30);
  const tierWidth = plotWidth / state.tiers.length;
  const horizontalPadding = Math.max(3, px(6));
  const gap = Math.max(1, px(4));
  const labelHeight = names ? Math.max(5, px(10)) : 0;
  const labelGap = names ? Math.max(1, px(2)) : gap;
  const maxSize = Math.max(4, Math.min(px(22), Math.floor((tierWidth - horizontalPadding * 2) / 3)));
  for (let size = maxSize; size >= 4; size--) {
    const columns = Array.from({ length: state.tiers.length }, () => Math.max(1, Math.floor((tierWidth - horizontalPadding * 2 + gap) / (size + gap))));
    const rows = cardsByTier.map((items, index) => Math.ceil(items.length / columns[index]));
    const cellHeight = size + labelHeight + labelGap;
    const maxRows = Math.max(1, ...rows);
    const height = px(147) + maxRows * cellHeight + px(12);
    if (height <= maxHeight) return { height, avatarSize: size, columns, horizontalPadding, gap, labelHeight, labelGap, cellHeight };
  }
  const size = 4;
  const columns = Array.from({ length: state.tiers.length }, () => Math.max(1, Math.floor((tierWidth - horizontalPadding * 2 + gap) / (size + gap))));
  const rows = cardsByTier.map((items, index) => Math.ceil(items.length / columns[index]));
  const cellHeight = size + labelHeight + labelGap;
  return { height: px(147) + Math.max(1, ...rows) * cellHeight + px(12), avatarSize: size, columns, horizontalPadding, gap, labelHeight, labelGap, cellHeight };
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
  const cardsByTier = state.tiers.map(tier => (state.assignments[tier.id] || []).map(id => profilesById.get(id)).filter(Boolean));
  const total = cardsByTier.reduce((sum, items) => sum + items.length, 0);
  const topStart = padding + titleHeight;
  const gaussianSpace = Math.max(0, height - topStart - footerHeight - padding - gap);
  const gaussianLayout = gaussianIncluded ? fitGaussianLayout(state, cardsByTier, width - padding * 2, gaussianSpace, names, px) : null;
  const gaussianHeight = gaussianLayout?.height || 0;
  const availableHeight = gaussianIncluded ? 0 : height - titleHeight - footerHeight - padding - gap * (state.tiers.length - 1);
  let plan = null;
  if (!gaussianIncluded) {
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
  }
  const imageMap = await preloadImages(cardsByTier.flat());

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
  context.textAlign = 'right';
  context.fillStyle = '#9ca7b7';
  context.font = `600 ${px(14)}px Segoe UI, sans-serif`;
  context.fillText(`${total} ocenionych profili`, width - padding, padding + px(14));
  context.textAlign = 'left';

  let top = padding + titleHeight;
  if (gaussianIncluded) {
    drawGaussian(context, state, cardsByTier, padding, top, width - padding * 2, gaussianLayout, px, imageMap, names);
    top += gaussianHeight + gap;
  }
  if (!gaussianIncluded) for (let tierIndex = 0; tierIndex < state.tiers.length; tierIndex++) {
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
      const image = imageMap.get(profile.logo) || null;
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

function drawGaussian(context, state, cardsByTier, x, y, width, layout, px, imageMap, names) {
  const { height, avatarSize, columns, horizontalPadding, gap, labelHeight, cellHeight } = layout;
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
  const counts = cardsByTier.map(items => items.length);
  const capacities = calculateCapacities(total, state.tiers.length, counts, state.gaussianSpread);
  state.tiers.forEach((tier, index) => {
    const color = /^#[0-9a-f]{6}$/i.test(tier.color) ? tier.color : '#9da8b8';
    context.fillStyle = color; context.globalAlpha = .075;
    context.fillRect(plotLeft + index * step, y + px(108), step, height - px(116));
    context.globalAlpha = 1;
    context.strokeStyle = color; context.globalAlpha = .3; context.lineWidth = Math.max(1, px(1));
    context.beginPath(); context.moveTo(plotLeft + index * step, plotTop + px(8)); context.lineTo(plotLeft + index * step, y + height - px(8)); context.stroke();
    context.globalAlpha = 1;
  });
  context.beginPath(); context.moveTo(plotRight, plotTop + px(8)); context.lineTo(plotRight, y + height - px(8)); context.strokeStyle = '#536071'; context.globalAlpha = .45; context.stroke(); context.globalAlpha = 1;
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

  for (const [index, tier] of state.tiers.entries()) {
    const binLeft = plotLeft + index * step;
    const center = binLeft + step / 2;
    const count = counts[index];
    const color = /^#[0-9a-f]{6}$/i.test(tier.color) ? tier.color : '#9da8b8';
    const labelY = y + px(112);
    context.textAlign = 'center'; context.textBaseline = 'middle';
    context.fillStyle = color; context.font = `800 ${px(13)}px Manrope, Segoe UI, sans-serif`;
    context.fillText(String(tier.name), center, labelY);
    context.fillStyle = '#9eacbf'; context.font = `600 ${px(10)}px Segoe UI, sans-serif`;
    context.fillText(`${count} / ${capacities[index]}`, center, y + px(130));
    const items = cardsByTier[index];
    if (!items.length) {
      context.fillStyle = '#7b8798'; context.font = `500 ${Math.max(6, px(9))}px Segoe UI, sans-serif`;
      context.fillText('Puste', center, y + px(160));
    }
    items.forEach((profile, itemIndex) => {
      const column = itemIndex % columns[index];
      const row = Math.floor(itemIndex / columns[index]);
      const avatarX = binLeft + horizontalPadding + column * (avatarSize + gap);
      const avatarY = y + px(147) + row * cellHeight;
      context.fillStyle = '#252d3b'; roundedRect(context, avatarX, avatarY, avatarSize, avatarSize, Math.max(1, px(4))); context.fill();
      const image = imageMap.get(profile.logo);
      if (image) drawCrop(context, image, avatarX, avatarY, avatarSize, Math.max(1, px(4)));
      else {
        context.fillStyle = '#a4f0cf'; context.font = `800 ${Math.max(3, Math.round(avatarSize * .34))}px Segoe UI, sans-serif`;
        context.fillText(initials(profile.name), avatarX + avatarSize / 2, avatarY + avatarSize / 2);
      }
      if (names) {
        const label = String(profile.name || '').length > 15 ? `${profile.name.slice(0, 13)}…` : String(profile.name || '');
        context.fillStyle = '#c9d2dd'; context.textAlign = 'left'; context.textBaseline = 'top';
        context.font = `500 ${Math.max(4, px(8))}px Segoe UI, sans-serif`;
        context.fillText(label, avatarX, avatarY + avatarSize + Math.max(1, px(1)), Math.max(avatarSize, step / columns[index] - gap));
      }
    });
  }
  context.textAlign = 'left'; context.globalAlpha = 1;
}

export function canvasBlob(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Nie udało się utworzyć obrazu PNG.')), 'image/png'));
}
