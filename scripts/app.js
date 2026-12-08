import { loadProfiles } from './data.js';
import { calculateCapacities, canPlaceInTier, gaussianWeights } from './gaussian.js';
import { CATEGORY_LABELS, CATEGORY_PLURAL, cleanText, createFilter, createFilterGroup, makeTagIndex, matchesFilter, profileSearchText, profileTags } from './logic.js';
import { calculateStatistics } from './statistics.js';
import { makeInitialState, makeTier, normalizeState, readCurrent, readSaved, writeCurrent, writeSaved } from './storage.js';
import { canvasBlob, renderExport } from './exporter.js';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const TYPE_ICONS = { party: '▦', ideology: '◈', figure: '♙', user: '◎' };
const DEFAULT_CATEGORIES = ['party', 'ideology', 'figure', 'user'];
const profilesById = new Map();
let profiles = [];
let tagIndex = [];
let state = null;
let setupFilter = createFilter();
let selectedProfileId = null;
let pendingTierDeleteId = null;
let toastTimer = 0;
let exportRevision = 0;
let suppressCardClickUntil = 0;
let drag = null;

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
}

function clone(value) { return structuredClone(value); }
function assignedEntries() { return state ? Object.entries(state.assignments).flatMap(([tierId, ids]) => ids.map(id => ({ id, tierId }))) : []; }
function assignedIds() { return new Set(assignedEntries().map(row => row.id)); }
function activeParticipantIds() { return (state?.participantIds || []).filter(id => !state.removedIds.includes(id) && !state.trashIds.includes(id)); }
function activeCount() { return activeParticipantIds().length; }
function tierCounts() { return state.tiers.map(tier => (state.assignments[tier.id] || []).length); }
function getTier(id) { return state?.tiers.find(tier => tier.id === id); }
function getCapacityList() { return state.mode === 'gaussian' ? calculateCapacities(activeCount(), state.tiers.length, tierCounts()) : state.tiers.map(() => Infinity); }
function persist() { if (state) { try { writeCurrent(state); } catch { showToast('Nie udało się zapisać rankingu w pamięci przeglądarki.', true); } } }

function showToast(message, error = false) {
  const toast = $('#toast');
  if (!toast) return;
  toast.textContent = message;
  toast.classList.toggle('error', error);
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2800);
}

function initials(name) { return String(name || '?').trim().split(/\s+/).slice(0, 2).map(part => part[0] || '').join('').toLocaleUpperCase('pl'); }

function makeAvatar(profile, className = 'profile-avatar') {
  if (profile.logo) {
    const image = document.createElement('img');
    image.className = className;
    image.src = profile.logo.replace(/^\.\//, '');
    image.alt = '';
    image.loading = 'lazy';
    image.draggable = false;
    image.addEventListener('error', () => {
      const fallback = document.createElement('span');
      fallback.className = 'profile-initials';
      fallback.textContent = initials(profile.name);
      fallback.setAttribute('aria-label', `Brak zdjęcia: ${profile.name}`);
      image.replaceWith(fallback);
    }, { once: true });
    return image;
  }
  const fallback = document.createElement('span');
  fallback.className = 'profile-initials';
  fallback.textContent = initials(profile.name);
  return fallback;
}

function makeProfileCard(profile, { tierId = '', trash = false } = {}) {
  const card = document.createElement('div');
  card.className = 'profile-card';
  card.tabIndex = 0;
  card.setAttribute('role', 'button');
  card.setAttribute('aria-label', `${profile.name}, ${CATEGORY_LABELS[profile.type] || 'profil'}`);
  card.title = profile.name;
  card.dataset.profileId = profile.id;
  card.dataset.type = profile.type;
  if (tierId) { card.dataset.tierId = tierId; card.dataset.dropTarget = `tier:${tierId}`; }
  if (selectedProfileId === profile.id) card.classList.add('selected');
  const image = makeAvatar(profile);
  card.append(image);
  const dot = document.createElement('span');
  dot.className = 'profile-type-dot';
  dot.setAttribute('aria-hidden', 'true');
  card.append(dot);
  const name = document.createElement('span');
  name.className = 'profile-card-name';
  name.textContent = profile.name;
  card.append(name);
  const info = document.createElement('button');
  info.type = 'button'; info.className = 'card-info'; info.textContent = 'i'; info.title = 'Informacje o profilu'; info.setAttribute('aria-label', `Informacje o profilu: ${profile.name}`);
  card.append(info);
  if (trash) {
    const actions = document.createElement('span'); actions.className = 'card-trash-actions';
    const restore = document.createElement('button'); restore.type = 'button'; restore.className = 'card-action'; restore.dataset.action = 'restore'; restore.dataset.profileId = profile.id; restore.textContent = '↶'; restore.title = 'Przywróć'; restore.setAttribute('aria-label', `Przywróć ${profile.name}`);
    const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'card-action remove'; remove.dataset.action = 'remove'; remove.dataset.profileId = profile.id; remove.textContent = '×'; remove.title = 'Usuń z rankingu'; remove.setAttribute('aria-label', `Usuń ${profile.name} z rankingu`);
    actions.append(restore, remove); card.append(actions);
  }
  return card;
}

function selectedCategories(container) { return $$('input[type="checkbox"]', container).filter(input => input.checked).map(input => input.value); }

function updateSetupCount() {
  const count = profiles.filter(profile => matchesFilter(profile, setupFilter)).length;
  $('#setup-count').textContent = String(count);
  $('#start-ranking').disabled = count === 0 || !setupFilter.categories.length;
  const yearValid = !setupFilter.year || /^\d{1,4}(?:\s*[-–—]\s*\d{1,4})?$/.test(setupFilter.year.trim());
  $('#setup-year-hint').textContent = yearValid ? 'Daty życia figur i historyczne okresy aktywności partii.' : 'Wpisz rok, np. 1950, albo zakres, np. 1900–1950.';
  $('#setup-year-hint').classList.toggle('invalid-hint', !yearValid);
  $('#setup-error').textContent = !setupFilter.categories.length ? 'Wybierz przynajmniej jedną kategorię.' : !yearValid ? 'Format roku jest nieprawidłowy.' : '';
}

function renderFilterBuilder(container, filter, onChange) {
  container.replaceChildren();
  filter.groups.forEach((group, index) => {
    const card = document.createElement('section'); card.className = 'filter-group';
    const heading = document.createElement('div'); heading.className = 'filter-group-heading';
    const label = document.createElement('strong'); label.textContent = `Grupa ${index + 1}`;
    const logic = document.createElement('select'); logic.className = 'select-input'; logic.setAttribute('aria-label', `Operator w grupie ${index + 1}`);
    logic.innerHTML = '<option value="or">OR — dowolny tag</option><option value="and">AND — wszystkie tagi</option>';
    logic.value = group.logic === 'and' ? 'and' : 'or';
    logic.addEventListener('change', () => { group.logic = logic.value; onChange(); });
    const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '×'; remove.title = 'Usuń grupę'; remove.setAttribute('aria-label', `Usuń grupę ${index + 1}`);
    remove.addEventListener('click', () => { filter.groups = filter.groups.filter(item => item.id !== group.id); renderFilterBuilder(container, filter, onChange); onChange(); });
    heading.append(label, logic, remove); card.append(heading);
    const searchWrap = document.createElement('div'); searchWrap.className = 'tag-search-wrap';
    const search = document.createElement('input'); search.className = 'text-input'; search.type = 'search'; search.placeholder = 'Wpisz nazwę tagu…'; search.setAttribute('aria-label', `Szukaj tagów dla grupy ${index + 1}`);
    const suggestions = document.createElement('div'); suggestions.className = 'tag-suggestions'; suggestions.hidden = true;
    searchWrap.append(search, suggestions); card.append(searchWrap);
    const chips = document.createElement('div'); chips.className = 'filter-chips';
    if (!group.tags.length) { const hint = document.createElement('span'); hint.className = 'empty-chip-hint'; hint.textContent = 'Nie wybrano tagów.'; chips.append(hint); }
    group.tags.forEach(tag => {
      const chip = document.createElement('span'); chip.className = 'filter-chip';
      const label = document.createElement('span'); label.textContent = tag;
      const removeTag = document.createElement('button'); removeTag.type = 'button'; removeTag.textContent = '×'; removeTag.setAttribute('aria-label', `Usuń tag ${tag}`);
      removeTag.addEventListener('click', () => { group.tags = group.tags.filter(item => cleanText(item) !== cleanText(tag)); renderFilterBuilder(container, filter, onChange); onChange(); });
      chip.append(label, removeTag); chips.append(chip);
    });
    card.append(chips);

    const refreshSuggestions = () => {
      const query = cleanText(search.value);
      if (!query) { suggestions.hidden = true; suggestions.replaceChildren(); return; }
      const used = new Set(group.tags.map(cleanText));
      const matches = tagIndex.filter(item => cleanText(item.label).includes(query) && !used.has(cleanText(item.label))).slice(0, 12);
      suggestions.replaceChildren();
      if (!matches.length) { suggestions.hidden = true; return; }
      suggestions.hidden = false;
      matches.forEach(item => {
        const option = document.createElement('button'); option.type = 'button'; option.className = 'tag-suggestion';
        const name = document.createElement('span'); name.textContent = item.label;
        const origin = document.createElement('small'); origin.textContent = item.groups[0] || CATEGORY_PLURAL[item.types[0]] || 'Tag';
        option.append(name, origin);
        option.addEventListener('pointerdown', event => event.preventDefault());
        option.addEventListener('click', () => {
          group.tags.push(item.label);
          renderFilterBuilder(container, filter, onChange);
          onChange();
        });
        suggestions.append(option);
      });
    };
    search.addEventListener('input', refreshSuggestions);
    search.addEventListener('focus', refreshSuggestions);
    search.addEventListener('blur', () => setTimeout(() => { suggestions.hidden = true; }, 120));
    container.append(card);
  });
}

function syncSetupFilterFromControls() {
  setupFilter.categories = selectedCategories($('#setup-view .category-grid'));
  setupFilter.year = $('#setup-year').value.trim();
  setupFilter.groupJoin = $('#setup-group-join').value;
  updateSetupCount();
}

function startNewRanking() {
  syncSetupFilterFromControls();
  if (!setupFilter.categories.length) { $('#setup-error').textContent = 'Wybierz przynajmniej jedną kategorię.'; return; }
  if (setupFilter.year && !/^\d{1,4}(?:\s*[-–—]\s*\d{1,4})?$/.test(setupFilter.year)) { $('#setup-error').textContent = 'Wpisz rok lub zakres, np. 1900–1950.'; return; }
  const matching = profiles.filter(profile => matchesFilter(profile, setupFilter));
  if (!matching.length) { $('#setup-error').textContent = 'Te kryteria nie pasują do żadnego profilu. Zmień filtry albo wybierz inne kategorie.'; return; }
  if (state && assignedIds().size && !window.confirm('Utworzenie nowego rankingu zastąpi bieżący ranking na tym urządzeniu. Zapisz go wcześniej, jeśli chcesz do niego wrócić. Kontynuować?')) return;
  const mode = $('input[name="setup-mode"]:checked')?.value || 'standard';
  state = makeInitialState(matching.map(profile => profile.id), { title: $('#setup-title').value.trim() || 'Moja NeoLista', mode, filter: clone(setupFilter) });
  selectedProfileId = null;
  persist();
  showEditor();
  renderAll();
}

function showEditor() {
  $('#setup-view').hidden = true;
  $('#editor-view').hidden = false;
}

function showSetup() {
  $('#editor-view').hidden = true;
  $('#setup-view').hidden = false;
  if (state) {
    setupFilter = clone(state.initialFilters || createFilter());
    $$('#setup-view .category-grid input').forEach(input => { input.checked = setupFilter.categories.includes(input.value); });
    $('#setup-year').value = setupFilter.year || '';
    $('#setup-group-join').value = setupFilter.groupJoin || 'and';
    $('#setup-title').value = state.title || 'Moja NeoLista';
    const mode = $('input[name="setup-mode"][value="gaussian"]');
    if (mode) mode.checked = state.mode === 'gaussian';
    renderFilterBuilder($('#setup-groups'), setupFilter, updateSetupCount);
    syncSetupFilterFromControls();
  }
}

function getVisiblePoolProfiles() {
  const assigned = assignedIds();
  const search = cleanText(state.poolSearch);
  return (state.participantIds || []).filter(id => !state.removedIds.includes(id) && !state.trashIds.includes(id) && !assigned.has(id))
    .map(id => profilesById.get(id)).filter(Boolean)
    .filter(profile => matchesFilter(profile, state.poolFilters))
    .filter(profile => state.poolCategory === 'all' || profile.type === state.poolCategory)
    .filter(profile => !search || profileSearchText(profile).includes(search))
    .sort((a, b) => a.name.localeCompare(b.name, 'pl'));
}

function renderPool() {
  const grid = $('#pool-grid');
  const visible = getVisiblePoolProfiles();
  const unassignedCount = (state.participantIds || []).filter(id => !state.removedIds.includes(id) && !state.trashIds.includes(id) && !assignedIds().has(id)).length;
  $('#pool-count').textContent = visible.length === unassignedCount ? String(visible.length) : `${visible.length}/${unassignedCount}`;
  grid.replaceChildren(...visible.map(profile => makeProfileCard(profile)));
  $('#pool-empty').hidden = visible.length > 0;
  $('#board-empty').hidden = state.participantIds.length > 0;
  const action = $('#selected-profile-action');
  const selected = profilesById.get(selectedProfileId);
  const selectedAssignment = selected ? assignedEntries().find(item => item.id === selected.id) : null;
  action.hidden = !selected || (!visible.some(profile => profile.id === selected.id) && !selectedAssignment);
  if (!action.hidden) {
    $('#selected-profile-name').textContent = selectedAssignment ? `Przenieś: ${selected.name}` : selected.name;
    const tierSelect = $('#selected-tier');
    tierSelect.replaceChildren();
    if (selectedAssignment) {
      tierSelect.append(new Option('Pula', 'pool'), new Option('Kosz', 'trash'));
      tierSelect.append(new Option('────────', '', true, true));
    }
    state.tiers.forEach(tier => tierSelect.append(new Option(`Poziom ${tier.name}`, tier.id)));
    $('#assign-selected').textContent = selectedAssignment ? 'Przenieś' : 'Przypisz';
  } else selectedProfileId = null;
}

function renderTierList() {
  const root = $('#tiers-list'); root.replaceChildren();
  const capacities = getCapacityList();
  state.tiers.forEach((tier, index) => {
    const row = document.createElement('article'); row.className = 'tier-row'; row.style.setProperty('--tier-color', tier.color); row.dataset.tierId = tier.id;
    const label = document.createElement('div'); label.className = 'tier-label';
    const name = document.createElement('strong'); name.textContent = tier.name;
    const count = document.createElement('small'); count.textContent = `${(state.assignments[tier.id] || []).length} profili`;
    const limit = document.createElement('em'); limit.textContent = state.mode === 'gaussian' ? `max ${capacities[index]}` : 'bez limitu';
    label.append(name, count, limit);
    const zone = document.createElement('div'); zone.className = 'tier-dropzone'; zone.dataset.dropTarget = `tier:${tier.id}`; zone.setAttribute('aria-label', `Poziom ${tier.name}`);
    (state.assignments[tier.id] || []).forEach(id => {
      const profile = profilesById.get(id);
      if (profile) zone.append(makeProfileCard(profile, { tierId: tier.id }));
    });
    row.append(label, zone); root.append(row);
  });
  const totalRanked = assignedEntries().length;
  $('#ranked-count').textContent = `${totalRanked} ocenionych`;
}

function renderGaussian() {
  const panel = $('#gaussian-panel');
  panel.hidden = state.mode !== 'gaussian';
  if (panel.hidden) return;
  const count = activeCount();
  const capacities = calculateCapacities(count, state.tiers.length, tierCounts());
  $('#gaussian-total').textContent = `${count} uczestników`;
  const chart = $('#gaussian-chart');
  const width = 900, height = 152, left = 26, right = 26, top = 12, base = 112;
  const plotWidth = width - left - right;
  const step = plotWidth / state.tiers.length;
  const weights = gaussianWeights(state.tiers.length);
  const maxWeight = Math.max(...weights, 1);
  let markup = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Krzywa Gaussa wraz z liczbą profili na poziomach">`;
  state.tiers.forEach((tier, index) => {
    const x = left + index * step;
    markup += `<rect x="${x}" y="${top}" width="${step}" height="${base - top}" fill="${escapeHtml(tier.color)}" opacity=".1"/>`;
    markup += `<line x1="${x}" y1="${top}" x2="${x}" y2="${base}" stroke="${escapeHtml(tier.color)}" opacity=".34" stroke-dasharray="3 5"/>`;
    const barHeight = count ? Math.min(20, (tierCounts()[index] / count) * 55) : 0;
    markup += `<rect x="${x + step * .38}" y="${base - barHeight}" width="${step * .24}" height="${barHeight}" rx="4" fill="${escapeHtml(tier.color)}" opacity=".8"/>`;
  });
  let points = [];
  const sampleCount = 100;
  for (let sample = 0; sample <= sampleCount; sample++) {
    const normalized = sample / sampleCount;
    const scaled = normalized * Math.max(0, state.tiers.length - 1);
    const low = Math.floor(scaled), high = Math.min(state.tiers.length - 1, low + 1), fraction = scaled - low;
    const weight = weights[low] * (1 - fraction) + weights[high] * fraction;
    const x = left + normalized * plotWidth;
    const y = base - (weight / maxWeight) * (base - top - 4);
    points.push(`${sample === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`);
  }
  const curve = `${points.join(' ')} L${left + plotWidth} ${base} L${left} ${base} Z`;
  markup += `<path d="${curve}" fill="#9ce7c7" opacity=".13"/><path d="${points.join(' ')}" fill="none" stroke="#9ce7c7" stroke-width="3" stroke-linecap="round"/>`;
  state.tiers.forEach((tier, index) => {
    const x = left + (index + .5) * step;
    const y = base - (weights[index] / maxWeight) * (base - top - 4);
    markup += `<circle cx="${x}" cy="${y}" r="4" fill="${escapeHtml(tier.color)}" stroke="#141923" stroke-width="2"/>`;
  });
  markup += '</svg>';
  chart.innerHTML = markup;
  const legend = $('#capacity-legend'); legend.replaceChildren(...state.tiers.map((tier, index) => {
    const item = document.createElement('div'); item.className = 'capacity-item';
    const heading = document.createElement('div'); heading.className = 'capacity-item-top';
    const dot = document.createElement('i'); dot.className = 'tier-dot'; dot.style.backgroundColor = tier.color;
    const name = document.createElement('span'); name.textContent = `${tier.name} · ${(state.assignments[tier.id] || []).length}/${capacities[index]}`;
    const text = document.createElement('small'); text.textContent = capacities[index] ? `${Math.round(capacities[index] / Math.max(1, count) * 100)}% miejsc` : '0 miejsc';
    heading.append(dot, name); item.append(heading, text); return item;
  }));
}

function renderStats() {
  const result = calculateStatistics(profilesById, state.tiers, state.assignments);
  $('#stats-summary').innerHTML = `<div class="stat-tile"><strong>${result.evaluated.length}</strong><small>ocenionych profili</small></div><div class="stat-tile"><strong>${result.tags.length}</strong><small>tagów w analizie</small></div>`;
  const renderList = (container, rows) => {
    container.replaceChildren();
    if (!rows.length) { const empty = document.createElement('p'); empty.className = 'stats-empty'; empty.textContent = result.evaluated.length ? 'Brak tagów w ocenionych profilach.' : 'Oceń kilka profili, aby zobaczyć wyniki.'; container.append(empty); return; }
    const max = Math.max(...rows.map(item => item.average), 1);
    rows.slice(0, 5).forEach(item => {
      const row = document.createElement('div'); row.className = 'tag-rank-row';
      const label = document.createElement('span'); label.textContent = item.tag; label.title = item.tag;
      const average = document.createElement('b'); average.textContent = `${item.average.toFixed(2)} / ${state.tiers.length}`;
      const details = document.createElement('small'); details.textContent = `${item.count} profili · średnia ważona po pozycji poziomu`;
      const bar = document.createElement('span'); bar.className = 'mini-bar'; const fill = document.createElement('i'); fill.style.width = `${Math.max(3, item.average / max * 100)}%`; bar.append(fill);
      row.append(label, average, details, bar); container.append(row);
    });
  };
  renderList($('#top-tags'), result.rankedTop);
  renderList($('#bottom-tags'), result.rankedBottom);
  const table = $('#tag-levels'); table.replaceChildren();
  if (!result.tags.length) table.textContent = 'Brak danych do pokazania.';
  else {
    const chosen = [...result.tags].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'pl')).slice(0, 40);
    const html = document.createElement('table');
    const head = document.createElement('thead'); const heading = document.createElement('tr');
    const tagHead = document.createElement('th'); tagHead.textContent = 'Tag'; heading.append(tagHead);
    state.tiers.forEach(tier => { const th = document.createElement('th'); th.textContent = tier.name; heading.append(th); });
    const nHead = document.createElement('th'); nHead.textContent = 'N'; heading.append(nHead); head.append(heading); html.append(head);
    const body = document.createElement('tbody');
    chosen.forEach(tag => { const row = document.createElement('tr'); const name = document.createElement('td'); name.textContent = tag.tag; name.title = tag.tag; row.append(name); tag.levels.forEach(value => { const cell = document.createElement('td'); cell.textContent = value ? String(value) : '·'; row.append(cell); }); const n = document.createElement('td'); n.textContent = String(tag.count); row.append(n); body.append(row); });
    html.append(body); table.append(html);
  }
  const insight = $('#stats-insight');
  if (!result.evaluated.length) insight.textContent = 'Wnioski pojawią się po umieszczeniu profili na poziomach.';
  else if (!result.highest || !result.lowest) insight.textContent = 'Do ostrożniejszego podsumowania potrzeba tagów występujących przy co najmniej dwóch ocenionych profilach. Kategorie mogą się nakładać.';
  else insight.textContent = `W ocenionych profilach najwyższą średnią ma „${result.highest.tag}” (${result.highest.average.toFixed(2)}, n=${result.highest.count}), a najniższą „${result.lowest.tag}” (${result.lowest.average.toFixed(2)}, n=${result.lowest.count}). Jeden profil może wpływać na kilka tagów.`;
}

function renderTrash() {
  const trashProfiles = state.trashIds.map(id => profilesById.get(id)).filter(Boolean);
  $('#trash-count').textContent = String(trashProfiles.length);
  $('#trash-grid').replaceChildren(...trashProfiles.map(profile => makeProfileCard(profile, { trash: true })));
  $('#restore-all').disabled = !trashProfiles.length;
}

function renderAll() {
  if (!state) return;
  $('#ranking-title').value = state.title;
  $('#mode-switch').value = state.mode;
  $('#pool-search').value = state.poolSearch || '';
  $('#pool-category').value = state.poolCategory || 'all';
  renderTierList(); renderGaussian(); renderPool(); renderTrash(); renderStats();
  persist();
}

function openProfileDetails(profile) {
  const root = $('#profile-details'); root.replaceChildren();
  const head = document.createElement('div'); head.className = 'profile-detail-head';
  head.append(makeAvatar(profile));
  const title = document.createElement('div');
  const type = document.createElement('span'); type.className = 'profile-detail-type'; type.textContent = CATEGORY_LABELS[profile.type] || 'Profil';
  const name = document.createElement('h2'); name.textContent = profile.name;
  title.append(type, name); head.append(title); root.append(head);
  if (profile.description) { const description = document.createElement('p'); description.className = 'profile-detail-description'; description.textContent = profile.description; root.append(description); }
  const tags = profileTags(profile);
  if (tags.length) { const tagWrap = document.createElement('div'); tagWrap.className = 'detail-tags'; tags.slice(0, 60).forEach(tag => { const chip = document.createElement('span'); chip.textContent = tag; tagWrap.append(chip); }); root.append(tagWrap); }
  const metaPairs = [];
  for (const key of ['country', 'founded', 'asOfDate']) if (profile[key]) metaPairs.push([key === 'country' ? 'Kraj' : key === 'founded' ? 'Założenie' : 'Stan danych', profile[key]]);
  if (profile.infobox && typeof profile.infobox === 'object') {
    for (const [key, value] of Object.entries(profile.infobox).slice(0, 8)) if (typeof value === 'string' && value.trim() && !metaPairs.some(row => row[1] === value)) metaPairs.push([key, value]);
  }
  if (metaPairs.length) { const meta = document.createElement('div'); meta.className = 'profile-meta'; metaPairs.slice(0, 8).forEach(([key, value]) => { const item = document.createElement('div'); const label = document.createElement('small'); label.textContent = key; const text = document.createElement('span'); text.textContent = String(value); item.append(label, text); meta.append(item); }); root.append(meta); }
  $('#details-dialog').showModal();
}

function updateCategoryFilters(container, filter, renderer) {
  const categories = selectedCategories(container);
  if (!categories.length) {
    const first = $('input[type="checkbox"]', container);
    if (first) first.checked = true;
  }
  filter.categories = selectedCategories(container);
  renderer();
}

function syncEditorFilterFromControls() {
  if (!state) return;
  state.poolFilters.categories = selectedCategories($('.filter-category-grid'));
  state.poolFilters.year = $('#editor-year').value.trim();
  state.poolFilters.groupJoin = $('#editor-group-join').value;
  renderPool(); persist();
  const valid = !state.poolFilters.year || /^\d{1,4}(?:\s*[-–—]\s*\d{1,4})?$/.test(state.poolFilters.year);
  $('#editor-year-hint').textContent = valid ? 'Daty życia figur i historyczne okresy aktywności partii.' : 'Wpisz rok lub zakres, np. 1900–1950.';
  $('#editor-year-hint').classList.toggle('invalid-hint', !valid);
  updateEditorAddMatches();
}

function updateEditorAddMatches() {
  const button = $('#editor-add-matches');
  if (!button || !state) return;
  const existing = new Set(state.participantIds);
  const removed = new Set(state.removedIds);
  const count = profiles.filter(profile => !existing.has(profile.id) && !removed.has(profile.id) && matchesFilter(profile, state.poolFilters)).length;
  button.textContent = `Dołącz ${count} nowych profili`;
  button.disabled = count === 0;
}

function addMatchingProfiles() {
  const existing = new Set(state.participantIds);
  const removed = new Set(state.removedIds);
  const matches = profiles.filter(profile => !existing.has(profile.id) && !removed.has(profile.id) && matchesFilter(profile, state.poolFilters));
  if (!matches.length) return;
  state.participantIds.push(...matches.map(profile => profile.id));
  renderAll();
  updateEditorAddMatches();
  showToast(`Dodano ${matches.length} profili do rankingu. Limity Gaussa zostały przeliczone.`);
}

function openFilterDialog() {
  const filter = state.poolFilters;
  $$('.filter-category-grid input').forEach(input => { input.checked = filter.categories.includes(input.value); });
  $('#editor-year').value = filter.year || '';
  $('#editor-group-join').value = filter.groupJoin || 'and';
  renderFilterBuilder($('#editor-groups'), filter, syncEditorFilterFromControls);
  updateEditorAddMatches();
  $('#filters-dialog').showModal();
}

function renderTierSettings() {
  const root = $('#tier-settings-list'); root.replaceChildren();
  state.tiers.forEach((tier, index) => {
    const row = document.createElement('div'); row.className = 'tier-setting-row';
    const color = document.createElement('input'); color.type = 'color'; color.className = 'tier-setting-color'; color.value = tier.color; color.title = `Kolor poziomu ${tier.name}`; color.setAttribute('aria-label', `Kolor poziomu ${tier.name}`);
    color.addEventListener('input', () => { tier.color = color.value; renderAll(); });
    const name = document.createElement('input'); name.type = 'text'; name.maxLength = 12; name.value = tier.name; name.setAttribute('aria-label', `Nazwa poziomu ${index + 1}`);
    name.addEventListener('input', () => { tier.name = name.value.trim() || '—'; renderAll(); });
    const preview = document.createElement('span'); preview.className = 'tier-letter-preview'; preview.textContent = String(index + 1);
    const up = document.createElement('button'); up.type = 'button'; up.textContent = '↑'; up.title = 'Przesuń wyżej'; up.disabled = index === 0; up.addEventListener('click', () => moveTier(index, -1));
    const down = document.createElement('button'); down.type = 'button'; down.textContent = '↓'; down.title = 'Przesuń niżej'; down.disabled = index === state.tiers.length - 1; down.addEventListener('click', () => moveTier(index, 1));
    const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '×'; remove.title = 'Usuń poziom'; remove.disabled = state.tiers.length <= 3; remove.addEventListener('click', () => requestTierDelete(tier.id));
    row.append(color, name, preview, up, down, remove); root.append(row);
  });
  $('#add-tier').disabled = state.tiers.length >= 12;
}

function moveTier(index, delta) {
  const next = index + delta;
  if (next < 0 || next >= state.tiers.length) return;
  [state.tiers[index], state.tiers[next]] = [state.tiers[next], state.tiers[index]];
  renderTierSettings(); renderAll();
}

function requestTierDelete(tierId) {
  if (state.tiers.length <= 3) { showToast('Tier Lista musi mieć co najmniej 3 poziomy.', true); return; }
  const tier = getTier(tierId); if (!tier) return;
  const ids = state.assignments[tierId] || [];
  if (!ids.length) { delete state.assignments[tierId]; state.tiers = state.tiers.filter(item => item.id !== tierId); renderTierSettings(); renderAll(); return; }
  pendingTierDeleteId = tierId;
  $('#delete-tier-copy').textContent = `Poziom ${tier.name} zawiera ${ids.length} profili. Wskaż, dokąd je przenieść.`;
  const destination = $('#delete-tier-destination'); destination.replaceChildren();
  const poolOption = document.createElement('option'); poolOption.value = 'pool'; poolOption.textContent = 'Pula dostępnych profili'; destination.append(poolOption);
  state.tiers.filter(item => item.id !== tierId).forEach(item => { const option = document.createElement('option'); option.value = item.id; option.textContent = `Poziom ${item.name}`; destination.append(option); });
  $('#delete-tier-dialog').showModal();
}

function confirmTierDelete() {
  if (!pendingTierDeleteId) return;
  const tierId = pendingTierDeleteId;
  const destination = $('#delete-tier-destination').value;
  const contents = state.assignments[tierId] || [];
  delete state.assignments[tierId];
  state.tiers = state.tiers.filter(tier => tier.id !== tierId);
  if (destination !== 'pool' && state.assignments[destination]) state.assignments[destination].push(...contents);
  pendingTierDeleteId = null;
  renderTierSettings(); renderAll();
}

function addTier() {
  if (state.tiers.length >= 12) return;
  const colors = ['#7bd9b5', '#7cb5ed', '#c19ae9', '#f0a471', '#e9c866'];
  const tier = makeTier(`T${state.tiers.length + 1}`, colors[state.tiers.length % colors.length], state.tiers.length);
  state.tiers.push(tier); state.assignments[tier.id] = [];
  renderTierSettings(); renderAll();
}

function updateMode(mode) {
  state.mode = mode === 'gaussian' ? 'gaussian' : 'standard';
  renderAll();
  showToast(state.mode === 'gaussian' ? 'Tryb Gaussa włączony. Limity zostały przeliczone.' : 'Tryb standardowy: bez limitów poziomów.');
}

function selectProfile(profileId) {
  selectedProfileId = profileId;
  renderPool();
  renderTierList();
}

function assignProfile(profileId, tierId) {
  const profile = profilesById.get(profileId);
  const destination = getTier(tierId);
  if (!profile || !destination) return false;
  const current = assignedEntries().find(item => item.id === profileId);
  if (current?.tierId === tierId) return true;
  const capacities = getCapacityList();
  const targetIndex = state.tiers.findIndex(tier => tier.id === tierId);
  const targetCount = (state.assignments[tierId] || []).length;
  if (state.mode === 'gaussian' && !canPlaceInTier(targetCount, capacities[targetIndex])) {
    showToast(`Poziom ${destination.name} osiągnął limit ${capacities[targetIndex]}.`, true);
    return false;
  }
  if (current) state.assignments[current.tierId] = state.assignments[current.tierId].filter(id => id !== profileId);
  state.assignments[tierId].push(profileId);
  selectedProfileId = null;
  renderAll();
  return true;
}

function unassignProfile(profileId) {
  const current = assignedEntries().find(item => item.id === profileId);
  if (!current) return;
  state.assignments[current.tierId] = state.assignments[current.tierId].filter(id => id !== profileId);
  renderAll();
}

function trashProfile(profileId) {
  if (!state.participantIds.includes(profileId)) return;
  for (const tier of state.tiers) state.assignments[tier.id] = state.assignments[tier.id].filter(id => id !== profileId);
  if (!state.trashIds.includes(profileId)) state.trashIds.push(profileId);
  selectedProfileId = null;
  renderAll();
  showToast('Profil przeniesiono do kosza. Limity Gaussa zostały przeliczone.');
}

function restoreProfile(profileId) {
  state.trashIds = state.trashIds.filter(id => id !== profileId);
  renderAll(); showToast('Profil przywrócono do puli.');
}

function permanentlyRemove(profileId) {
  for (const tier of state.tiers) state.assignments[tier.id] = state.assignments[tier.id].filter(id => id !== profileId);
  state.trashIds = state.trashIds.filter(id => id !== profileId);
  state.participantIds = state.participantIds.filter(id => id !== profileId);
  if (!state.removedIds.includes(profileId)) state.removedIds.push(profileId);
  renderAll(); showToast('Profil usunięto z bieżącego rankingu.');
}

function reorderProfile(profileId, targetId, tierId, before = true) {
  const ids = state.assignments[tierId] || [];
  if (profileId === targetId) return;
  const from = ids.indexOf(profileId), to = ids.indexOf(targetId);
  if (from < 0 || to < 0) return;
  ids.splice(from, 1);
  const targetIndex = ids.indexOf(targetId);
  ids.splice(targetIndex + (before ? 0 : 1), 0, profileId);
  renderAll();
}

function applyDrop(profileId, dropTarget, targetCard, x) {
  if (!dropTarget) return;
  const originTier = assignedEntries().find(item => item.id === profileId)?.tierId || null;
  if (dropTarget === 'trash') { trashProfile(profileId); return; }
  if (dropTarget === 'pool') { unassignProfile(profileId); return; }
  if (!dropTarget.startsWith('tier:')) return;
  const targetTier = dropTarget.slice(5);
  if (originTier && originTier === targetTier && targetCard?.dataset.profileId) {
    const bounds = targetCard.getBoundingClientRect();
    reorderProfile(profileId, targetCard.dataset.profileId, targetTier, x < bounds.left + bounds.width / 2);
    return;
  }
  if (originTier === targetTier && !targetCard) return;
  assignProfile(profileId, targetTier);
}

function clearDragVisuals() {
  $$('.drop-hover,.is-drop-target').forEach(element => element.classList.remove('drop-hover', 'is-drop-target'));
  $('.drag-ghost')?.remove();
}

function beginPointerDrag(event) {
  const card = event.target.closest('.profile-card');
  if (!card || event.target.closest('.card-info,.card-action') || !state) return;
  if (event.button !== undefined && event.button !== 0) return;
  drag = { card, profileId: card.dataset.profileId, startX: event.clientX, startY: event.clientY, moved: false, pointerId: event.pointerId };
  if (event.pointerType === 'touch') event.preventDefault();
  try { card.setPointerCapture(event.pointerId); } catch {}
}

function movePointerDrag(event) {
  if (!drag || drag.pointerId !== event.pointerId) return;
  const distance = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
  if (!drag.moved && distance < 7) return;
  if (!drag.moved) {
    drag.moved = true;
    drag.card.classList.add('drag-source');
    const profile = profilesById.get(drag.profileId);
    if (profile) {
      const ghost = document.createElement('div'); ghost.className = 'drag-ghost'; ghost.append(makeAvatar(profile));
      const label = document.createElement('span'); label.textContent = profile.name; ghost.append(label); document.body.append(ghost);
    }
  }
  event.preventDefault();
  const ghost = $('.drag-ghost');
  if (ghost) { ghost.style.left = `${event.clientX}px`; ghost.style.top = `${event.clientY}px`; }
  $$('.drop-hover,.is-drop-target').forEach(element => element.classList.remove('drop-hover', 'is-drop-target'));
  const under = document.elementFromPoint(event.clientX, event.clientY);
  const drop = under?.closest('[data-drop-target]');
  if (drop) {
    if (drop.classList.contains('tier-dropzone')) drop.classList.add('is-drop-target');
    else drop.classList.add('drop-hover');
    const card = under?.closest('.profile-card');
    if (card && card !== drag.card) card.classList.add('drop-hover');
  }
}

function endPointerDrag(event) {
  if (!drag || drag.pointerId !== event.pointerId) return;
  const current = drag;
  drag = null;
  if (current.moved) {
    const under = document.elementFromPoint(event.clientX, event.clientY);
    const drop = under?.closest('[data-drop-target]');
    const target = drop?.dataset.dropTarget || '';
    const card = under?.closest('.profile-card');
    applyDrop(current.profileId, target, card, event.clientX);
    suppressCardClickUntil = Date.now() + 350;
  } else if (event.pointerType === 'touch') {
    selectProfile(current.profileId);
    suppressCardClickUntil = Date.now() + 350;
  }
  current.card.classList.remove('drag-source');
  clearDragVisuals();
}

function saveSnapshot() {
  const rows = readSaved();
  const id = `saved-${Date.now().toString(36)}`;
  const snapshot = { ...clone(state), savedId: id, savedAt: new Date().toISOString(), _assignedIds: undefined };
  rows.unshift(snapshot);
  writeSaved(rows);
  populateSavedList();
  $('#save-status').textContent = 'Zapisano nową wersję rankingu.';
}

function populateSavedList() {
  const select = $('#saved-rankings');
  const keep = select.value;
  const rows = readSaved();
  select.replaceChildren(new Option('Wybierz zapis…', ''));
  rows.forEach(row => {
    const date = row.savedAt ? new Date(row.savedAt).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short' }) : '';
    select.append(new Option(`${row.title || 'NeoLista'} · ${date}`, row.savedId || row.rankingId));
  });
  if ([...select.options].some(option => option.value === keep)) select.value = keep;
}

function downloadFile(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a'); link.href = url; link.download = filename; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1200);
}

async function refreshExportPreview() {
  const revision = ++exportRevision;
  const [width, height] = $('#export-size').value.split('x').map(Number);
  const canvas = $('#export-canvas');
  $('#export-status').textContent = 'Przygotowuję podgląd…';
  try {
    const summary = await renderExport(canvas, state, profilesById, { width, height, names: $('#export-names').checked, date: $('#export-date').checked });
    if (revision === exportRevision) $('#export-status').textContent = `Podgląd ${summary.width} × ${summary.height} · ${summary.profileCount} profili.`;
  } catch (error) {
    if (revision === exportRevision) $('#export-status').textContent = error.message || 'Nie udało się przygotować podglądu.';
  }
}

function exportJsonCopy() {
  const data = { format: 'NeoLista', version: 1, exportedAt: new Date().toISOString(), ranking: state };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  downloadFile(blob, `${(state.title || 'neolista').replace(/[^\p{L}\p{N}-]+/gu, '-').replace(/^-|-$/g, '') || 'neolista'}.json`);
  $('#save-status').textContent = 'Pobrano plik kopii rankingu.';
}

function downloadPng() {
  canvasBlob($('#export-canvas')).then(blob => {
    const slug = (state.title || 'neolista').replace(/[^\p{L}\p{N}-]+/gu, '-').replace(/^-|-$/g, '') || 'neolista';
    downloadFile(blob, `${slug}.png`);
    $('#export-status').textContent = 'Plik PNG został pobrany.';
  }).catch(error => { $('#export-status').textContent = error.message; });
}

async function copyPng() {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    $('#export-status').textContent = 'Ta przeglądarka nie udostępnia kopiowania obrazu. Możesz pobrać PNG.';
    return;
  }
  try {
    const blob = await canvasBlob($('#export-canvas'));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    $('#export-status').textContent = 'Obraz skopiowano do schowka.';
  } catch {
    $('#export-status').textContent = 'Nie udało się skopiować obrazu. Sprawdź uprawnienia schowka albo pobierz PNG.';
  }
}

function sanitizeImportedState(raw) {
  const imported = normalizeState(raw?.ranking || raw);
  const valid = new Set(profilesById.keys());
  imported.participantIds = imported.participantIds.filter(id => valid.has(id));
  imported.trashIds = imported.trashIds.filter(id => valid.has(id) && imported.participantIds.includes(id));
  imported.removedIds = imported.removedIds.filter(id => valid.has(id));
  for (const tier of imported.tiers) imported.assignments[tier.id] = [...new Set((imported.assignments[tier.id] || []).filter(id => valid.has(id) && imported.participantIds.includes(id) && !imported.trashIds.includes(id)))];
  const seen = new Set();
  for (const tier of imported.tiers) imported.assignments[tier.id] = imported.assignments[tier.id].filter(id => !seen.has(id) && (seen.add(id), true));
  return imported;
}

function bindEvents() {
  $('#theme-toggle').addEventListener('click', () => {
    document.documentElement.classList.toggle('light');
    localStorage.setItem('neolista.theme', document.documentElement.classList.contains('light') ? 'light' : 'dark');
    $('#theme-toggle').textContent = document.documentElement.classList.contains('light') ? '☾' : '☼';
  });
  $('#setup-view .category-grid').addEventListener('change', syncSetupFilterFromControls);
  $('#setup-year').addEventListener('input', syncSetupFilterFromControls);
  $('#setup-group-join').addEventListener('change', syncSetupFilterFromControls);
  $('#setup-add-group').addEventListener('click', () => { setupFilter.groups.push(createFilterGroup()); renderFilterBuilder($('#setup-groups'), setupFilter, updateSetupCount); updateSetupCount(); });
  $('#setup-clear-filters').addEventListener('click', () => {
    setupFilter.year = ''; setupFilter.groups = [];
    $('#setup-year').value = '';
    renderFilterBuilder($('#setup-groups'), setupFilter, updateSetupCount); updateSetupCount();
  });
  $('#start-ranking').addEventListener('click', startNewRanking);
  $('#back-to-setup').addEventListener('click', showSetup);
  $('#ranking-title').addEventListener('input', () => { state.title = $('#ranking-title').value; persist(); });
  $('#mode-switch').addEventListener('change', () => updateMode($('#mode-switch').value));
  $('#pool-search').addEventListener('input', () => { state.poolSearch = $('#pool-search').value; renderPool(); persist(); });
  $('#pool-category').addEventListener('change', () => { state.poolCategory = $('#pool-category').value; renderPool(); persist(); });
  $('#pool-filter-reset').addEventListener('click', () => { state.poolSearch = ''; state.poolCategory = 'all'; $('#pool-search').value = ''; $('#pool-category').value = 'all'; renderPool(); persist(); });
  $('#pool-grid').addEventListener('click', event => {
    if (Date.now() < suppressCardClickUntil) return;
    const card = event.target.closest('.profile-card'); if (!card) return;
    const profile = profilesById.get(card.dataset.profileId); if (!profile) return;
    if (event.target.closest('.card-info')) { openProfileDetails(profile); return; }
    selectProfile(profile.id);
  });
  $('#pool-grid').addEventListener('keydown', event => {
    const card = event.target.closest('.profile-card');
    if (card && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); selectProfile(card.dataset.profileId); }
  });
  $('#assign-selected').addEventListener('click', () => {
    if (!selectedProfileId) return;
    const destination = $('#selected-tier').value;
    if (destination === 'pool') unassignProfile(selectedProfileId);
    else if (destination === 'trash') trashProfile(selectedProfileId);
    else assignProfile(selectedProfileId, destination);
  });
  $('#tiers-list').addEventListener('click', event => {
    const card = event.target.closest('.profile-card'); if (!card) return;
    const profile = profilesById.get(card.dataset.profileId); if (!profile) return;
    if (event.target.closest('.card-info')) { openProfileDetails(profile); return; }
    selectProfile(profile.id);
    if (matchMedia('(max-width: 900px)').matches) $('#pool-panel').scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  $('#trash-grid').addEventListener('click', event => {
    const action = event.target.closest('[data-action]');
    if (action) { action.dataset.action === 'restore' ? restoreProfile(action.dataset.profileId) : permanentlyRemove(action.dataset.profileId); return; }
    const card = event.target.closest('.profile-card'); const profile = profilesById.get(card?.dataset.profileId); if (profile) openProfileDetails(profile);
  });
  $('#restore-all').addEventListener('click', () => { state.trashIds = []; renderAll(); showToast('Wszystkie profile wróciły do puli.'); });
  $('#open-filters').addEventListener('click', openFilterDialog);
  $('.filter-category-grid').addEventListener('change', () => updateCategoryFilters($('.filter-category-grid'), state.poolFilters, syncEditorFilterFromControls));
  $('#editor-year').addEventListener('input', syncEditorFilterFromControls);
  $('#editor-group-join').addEventListener('change', syncEditorFilterFromControls);
  $('#editor-add-group').addEventListener('click', () => { state.poolFilters.groups.push(createFilterGroup()); renderFilterBuilder($('#editor-groups'), state.poolFilters, syncEditorFilterFromControls); syncEditorFilterFromControls(); });
  $('#editor-clear-filters').addEventListener('click', () => { state.poolFilters.year = ''; state.poolFilters.groups = []; $('#editor-year').value = ''; renderFilterBuilder($('#editor-groups'), state.poolFilters, syncEditorFilterFromControls); syncEditorFilterFromControls(); });
  $('#editor-add-matches').addEventListener('click', addMatchingProfiles);
  $('#open-settings').addEventListener('click', () => { renderTierSettings(); $('#settings-dialog').showModal(); });
  $('#add-tier').addEventListener('click', addTier);
  $('#confirm-delete-tier').addEventListener('click', confirmTierDelete);
  $('#settings-dialog').addEventListener('close', () => { renderAll(); });
  $('#delete-tier-dialog').addEventListener('close', () => { pendingTierDeleteId = null; });
  $('#open-export').addEventListener('click', () => { $('#export-dialog').showModal(); refreshExportPreview(); });
  ['export-size', 'export-names', 'export-date'].forEach(id => $(`#${id}`).addEventListener('change', refreshExportPreview));
  $('#download-export').addEventListener('click', downloadPng);
  $('#copy-export').addEventListener('click', copyPng);
  $('#open-save').addEventListener('click', () => { populateSavedList(); $('#save-status').textContent = ''; $('#save-dialog').showModal(); });
  $('#save-copy').addEventListener('click', saveSnapshot);
  $('#load-saved').addEventListener('click', () => {
    const id = $('#saved-rankings').value;
    const row = readSaved().find(item => (item.savedId || item.rankingId) === id);
    if (!row) { $('#save-status').textContent = 'Wybierz zapisany ranking.'; return; }
    try { state = sanitizeImportedState(row); persist(); showEditor(); renderAll(); $('#save-dialog').close(); showToast('Wczytano zapisany ranking.'); }
    catch (error) { $('#save-status').textContent = error.message; }
  });
  $('#delete-saved').addEventListener('click', () => {
    const id = $('#saved-rankings').value;
    if (!id) { $('#save-status').textContent = 'Wybierz zapis do usunięcia.'; return; }
    writeSaved(readSaved().filter(item => (item.savedId || item.rankingId) !== id)); populateSavedList(); $('#save-status').textContent = 'Usunięto zapis.';
  });
  $('#export-state').addEventListener('click', exportJsonCopy);
  $('#import-state').addEventListener('change', async event => {
    const file = event.target.files?.[0]; if (!file) return;
    try { const imported = sanitizeImportedState(JSON.parse(await file.text())); state = imported; persist(); showEditor(); renderAll(); $('#save-dialog').close(); showToast('Wczytano ranking z pliku.'); }
    catch (error) { $('#save-status').textContent = error.message || 'Nie udało się odczytać tego pliku.'; }
    event.target.value = '';
  });
  $('#reset-ranking').addEventListener('click', () => {
    if (!window.confirm('Wyczyścić bieżący ranking i wrócić do pustych poziomów?')) return;
    const filter = clone(state.initialFilters || createFilter());
    state = makeInitialState(state.participantIds.filter(id => !state.removedIds.includes(id)), { title: state.title, mode: state.mode, filter });
    persist(); renderAll(); $('#save-status').textContent = 'Ranking został wyczyszczony.';
  });
  document.addEventListener('pointerdown', beginPointerDrag);
  document.addEventListener('pointermove', movePointerDrag, { passive: false });
  document.addEventListener('pointerup', endPointerDrag);
  document.addEventListener('pointercancel', endPointerDrag);
  window.addEventListener('beforeunload', persist);
}

async function boot() {
  const storedTheme = localStorage.getItem('neolista.theme');
  if (storedTheme === 'light') document.documentElement.classList.add('light');
  $('#theme-toggle').textContent = storedTheme === 'light' ? '☾' : '☼';
  try {
    const loaded = await loadProfiles();
    profiles = loaded.profiles;
    profiles.forEach(profile => profilesById.set(profile.id, profile));
    tagIndex = makeTagIndex(profiles);
    $('#data-status').textContent = `${profiles.length} profili w bazie`;
    state = readCurrent();
    if (state) {
      state = sanitizeImportedState(state);
      if (!state.participantIds.length) state = null;
    }
    setupFilter = state ? clone(state.initialFilters || createFilter()) : createFilter();
    renderFilterBuilder($('#setup-groups'), setupFilter, updateSetupCount);
    if (state) { showEditor(); renderAll(); } else updateSetupCount();
    bindEvents();
  } catch (error) {
    $('#data-status').textContent = 'Nie udało się wczytać bazy profili';
    $('#setup-count').textContent = '0';
    $('#start-ranking').disabled = true;
    $('#setup-error').textContent = `${error.message} Uruchom aplikację przez lokalny serwer HTTP zgodnie z README.`;
    console.error(error);
  }
}

boot();
