import { loadProfiles } from './data.js';
import { calculateCapacities, canPlaceInTier, gaussianWeights } from './gaussian.js';
import { CATEGORY_LABELS, cleanText, createFilter, createFilterGroup, availableTagFacets, matchesFilter, profileSearchText, profileTags } from './logic.js';
import { calculateStatistics } from './statistics.js';
import { makeInitialState, makeTier, normalizeState, readCurrent, readSaved, writeCurrent, writeSaved } from './storage.js';
import { canvasBlob, renderExport } from './exporter.js';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const profilesById = new Map();
const profileSearchCache = new WeakMap();
const polishCollator = new Intl.Collator('pl', { sensitivity: 'base' });
let profiles = [];
let state = null;
let setupFilter = createFilter();
let activeSetupFacet = '';
let activePoolFacet = '';
let selectedProfileId = null;
let pendingTierDeleteId = null;
let toastTimer = 0;
let exportRevision = 0;
let suppressCardClickUntil = 0;
let dragAutoScrollFrame = 0;
let drag = null;
let lastStatsSignature = '';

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
function getCapacityList() { return state.mode === 'gaussian' ? calculateCapacities(activeCount(), state.tiers.length, tierCounts(), state.gaussianSpread) : state.tiers.map(() => Infinity); }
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

function reconcileProfileCards(root, items, { tierId = '', trash = false } = {}) {
  const existing = new Map([...root.children].filter(card => card.matches('.profile-card')).map(card => [card.dataset.profileId, card]));
  const desired = [];
  for (const profile of items) {
    let card = existing.get(profile.id);
    if (!card) card = makeProfileCard(profile, { tierId, trash });
    existing.delete(profile.id);
    card.classList.toggle('selected', selectedProfileId === profile.id);
    if (tierId) { card.dataset.tierId = tierId; card.dataset.dropTarget = `tier:${tierId}`; }
    else { delete card.dataset.tierId; delete card.dataset.dropTarget; }
    desired.push(card);
  }
  existing.forEach(card => card.remove());
  desired.forEach((card, index) => {
    const current = root.children[index];
    if (current !== card) root.insertBefore(card, current || null);
  });
}

function selectedCategories(container) { return $$('input[type="checkbox"]', container).filter(input => input.checked).map(input => input.value); }

function facetTags(filter, category) {
  return filter.groups.find(group => group.category === category)?.tags || [];
}

function setFacetTags(filter, category, tags) {
  const cleanTags = [...new Set(tags)];
  const existing = filter.groups.find(group => group.category === category);
  if (!cleanTags.length) {
    filter.groups = filter.groups.filter(group => group.category !== category);
  } else if (existing) {
    existing.tags = cleanTags;
    existing.logic = 'or';
  } else {
    filter.groups.push(createFilterGroup(category, cleanTags));
  }
  filter.groupJoin = 'and';
}

function updateTagLogicHint(value, hintId) {
  const hint = $(hintId);
  if (!hint) return;
  hint.textContent = value === 'and'
    ? 'AND: profil musi mieć wszystkie wybrane tagi, w jednej i wielu kategoriach.'
    : value === 'legacy'
      ? 'Poprzedni zapis: OR w kategorii, AND między kategoriami.'
      : 'OR: pasuje profil z dowolnym wybranym tagiem, także z innej kategorii.';
}

function syncTagLogicControl(selectId, hintId, filter) {
  const select = $(selectId);
  const legacy = !(filter?.tagLogic === 'or' || filter?.tagLogic === 'and') && (filter?.groups || []).some(group => (group.tags || []).length);
  let legacyOption = $('option[value="legacy"]', select);
  if (legacy && !legacyOption) {
    legacyOption = new Option('Zapisany tryb · OR w kategorii, AND między kategoriami', 'legacy');
    select.add(legacyOption);
  } else if (!legacy && legacyOption) legacyOption.remove();
  const value = legacy ? 'legacy' : (filter?.tagLogic === 'and' ? 'and' : 'or');
  select.value = value;
  updateTagLogicHint(value, hintId);
  return value;
}

function migrateLegacyFilterGroups(filter, types) {
  if (!filter || !(filter.groups || []).some(group => !group.category)) return;
  const facets = availableTagFacets(profiles, types);
  const categoryForTag = new Map();
  facets.forEach(facet => facet.tags.forEach(tag => {
    if (!categoryForTag.has(cleanText(tag))) categoryForTag.set(cleanText(tag), facet.name);
  }));
  const migrated = (filter.groups || []).filter(group => group.category);
  for (const oldGroup of (filter.groups || []).filter(group => !group.category)) {
    for (const tag of oldGroup.tags || []) {
      const category = categoryForTag.get(cleanText(tag)) || 'Pozostałe tagi';
      let group = migrated.find(item => item.category === category);
      if (!group) { group = createFilterGroup(category); migrated.push(group); }
      if (!group.tags.some(item => cleanText(item) === cleanText(tag))) group.tags.push(tag);
      group.logic = oldGroup.logic === 'and' ? 'and' : 'or';
    }
  }
  filter.groups = migrated;
  filter.groupJoin = 'and';
}

function renderSetupExplorer() {
  const explorer = $('#setup-filter-explorer');
  const welcome = $('#setup-welcome');
  const facets = availableTagFacets(profiles, setupFilter.categories);
  const names = new Set(facets.map(item => item.name));
  setupFilter.groups = (setupFilter.groups || []).filter(group => group.category && names.has(group.category));
  welcome.hidden = setupFilter.categories.length > 0;
  explorer.hidden = !setupFilter.categories.length;
  const facet = facets.find(item => item.name === activeSetupFacet);
  if (!facet) activeSetupFacet = '';
  $('#setup-facet-list').hidden = !!activeSetupFacet;
  $('#setup-facet-tags').hidden = !activeSetupFacet;
  const list = $('#setup-tag-categories');
  list.replaceChildren();
  facets.forEach(item => {
    const selected = facetTags(setupFilter, item.name);
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'setup-tag-category';
    button.setAttribute('aria-label', `${item.name}, ${selected.length} wybranych tagów z ${item.tags.length}`);
    const name = document.createElement('strong'); name.textContent = item.name;
    const count = document.createElement('span'); count.textContent = selected.length ? `${selected.length} / ${item.tags.length}` : `${item.tags.length} tagów`;
    const arrow = document.createElement('span'); arrow.className = 'facet-arrow'; arrow.textContent = '→';
    button.append(name, count, arrow);
    button.addEventListener('click', () => { activeSetupFacet = item.name; $('#setup-tag-search').value = ''; renderSetupExplorer(); });
    list.append(button);
  });
  if (activeSetupFacet) renderSetupFacetTags();
}

function renderSetupFacetTags() {
  const facet = availableTagFacets(profiles, setupFilter.categories).find(item => item.name === activeSetupFacet);
  const root = $('#setup-tag-options');
  root.replaceChildren();
  if (!facet) return;
  $('#setup-facet-title').textContent = facet.name;
  const query = cleanText($('#setup-tag-search').value);
  const selected = new Set(facetTags(setupFilter, facet.name).map(cleanText));
  const visible = facet.tags.filter(tag => !query || cleanText(tag).includes(query));
  if (!visible.length) { root.textContent = 'Brak pasujących tagów.'; return; }
  visible.forEach(tag => {
    const label = document.createElement('label'); label.className = 'facet-tag-option';
    const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.value = tag; checkbox.checked = selected.has(cleanText(tag));
    const text = document.createElement('span'); text.textContent = tag;
    label.append(checkbox, text); root.append(label);
  });
}

function handleSetupCategoriesChange() {
  setupFilter.categories = selectedCategories($('#setup-view .category-grid'));
  migrateLegacyFilterGroups(setupFilter, setupFilter.categories);
  renderSetupExplorer();
  updateSetupCount();
}

function clearSetupFilters() {
  setupFilter.groups = [];
  setupFilter.year = '';
  $('#setup-year').value = '';
  $('#setup-tag-search').value = '';
  renderSetupExplorer();
  updateSetupCount();
}

function updateSetupCount() {
  const count = setupFilter.categories.length ? profiles.filter(profile => matchesFilter(profile, setupFilter)).length : 0;
  $('#setup-count').textContent = String(count);
  $('#start-ranking').disabled = count === 0 || !setupFilter.categories.length;
  const yearValid = !setupFilter.year || /^\d{1,4}(?:\s*[-–—]\s*\d{1,4})?$/.test(setupFilter.year.trim());
  $('#setup-year-hint').textContent = yearValid ? 'Daty życia figur i historyczne okresy aktywności partii.' : 'Wpisz rok, np. 1950, albo zakres, np. 1900–1950.';
  $('#setup-year-hint').classList.toggle('invalid-hint', !yearValid);
  $('#setup-error').textContent = !setupFilter.categories.length ? 'Wybierz przynajmniej jedną kategorię.' : !yearValid ? 'Format roku jest nieprawidłowy.' : '';
  const hasCriteria = !!setupFilter.year || (setupFilter.groups || []).some(group => (group.tags || []).length);
  $('#setup-no-matches').hidden = !(setupFilter.categories.length && yearValid && hasCriteria && count === 0);
}

function syncSetupFilterFromControls() {
  setupFilter.categories = selectedCategories($('#setup-view .category-grid'));
  setupFilter.year = $('#setup-year').value.trim();
  setupFilter.tagLogic = $('#setup-tag-logic').value;
  setupFilter.groupJoin = 'and';
  updateTagLogicHint(setupFilter.tagLogic, '#setup-tag-logic-help');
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
    syncTagLogicControl('#setup-tag-logic', '#setup-tag-logic-help', setupFilter);
    $('#setup-title').value = state.title || 'Moja NeoLista';
    const mode = $('input[name="setup-mode"][value="gaussian"]');
    if (mode) mode.checked = state.mode === 'gaussian';
    activeSetupFacet = '';
    migrateLegacyFilterGroups(setupFilter, setupFilter.categories);
    renderSetupExplorer();
    syncSetupFilterFromControls();
  }
}

function getVisiblePoolProfiles(assigned = assignedIds(), removed = new Set(state.removedIds), trashed = new Set(state.trashIds)) {
  const search = cleanText(state.poolSearch);
  return (state.participantIds || []).filter(id => !removed.has(id) && !trashed.has(id) && !assigned.has(id))
    .map(id => profilesById.get(id)).filter(Boolean)
    .filter(profile => matchesFilter(profile, state.poolFilters))
    .filter(profile => {
      if (!search) return true;
      let text = profileSearchCache.get(profile);
      if (!text) { text = profileSearchText(profile); profileSearchCache.set(profile, text); }
      return text.includes(search);
    })
    .sort((a, b) => polishCollator.compare(a.name, b.name));
}

function renderPoolTagOptions() {
  const root = $('#pool-tag-options');
  const facets = availableTagFacets(profiles, state.initialFilters?.categories || state.poolFilters.categories || []);
  const facet = facets.find(item => item.name === activePoolFacet);
  $('#pool-tag-search-wrap').hidden = !facet;
  root.replaceChildren();
  root.hidden = !facet;
  if (!facet) return;
  const query = cleanText($('#pool-tag-search').value);
  const selected = new Set(facetTags(state.poolFilters, facet.name).map(cleanText));
  const visible = facet.tags.filter(tag => !query || cleanText(tag).includes(query));
  if (!visible.length) { root.textContent = 'Brak pasujących tagów.'; return; }
  visible.forEach(tag => {
    const label = document.createElement('label'); label.className = 'facet-tag-option pool-facet-tag-option';
    const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.value = tag; checkbox.checked = selected.has(cleanText(tag));
    const text = document.createElement('span'); text.textContent = tag;
    label.append(checkbox, text); root.append(label);
  });
}

function renderPoolTagFilter() {
  const types = state.initialFilters?.categories || state.poolFilters.categories || [];
  state.poolFilters.categories = [...types];
  migrateLegacyFilterGroups(state.poolFilters, types);
  const facets = availableTagFacets(profiles, types);
  const select = $('#pool-tag-group');
  const current = activePoolFacet;
  select.replaceChildren(new Option('Wybierz kategorię tagów…', ''));
  facets.forEach(facet => select.append(new Option(`${facet.name} · ${facet.tags.length}`, facet.name)));
  activePoolFacet = facets.some(item => item.name === current) ? current : '';
  select.value = activePoolFacet;
  state.poolFilters.tagLogic = syncTagLogicControl('#pool-tag-logic', '#pool-tag-logic-help', state.poolFilters);
  $('#pool-tag-search-wrap').hidden = !activePoolFacet;
  const chips = $('#pool-selected-tags');
  chips.replaceChildren();
  state.poolFilters.groups.forEach(group => group.tags.forEach(tag => {
    const chip = document.createElement('span'); chip.className = 'filter-chip';
    const text = document.createElement('span'); text.textContent = `${group.category}: ${tag}`;
    const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '×'; remove.setAttribute('aria-label', `Usuń filtr ${tag}`);
    remove.addEventListener('click', () => {
      setFacetTags(state.poolFilters, group.category, group.tags.filter(item => cleanText(item) !== cleanText(tag)));
      renderAll(); updateEditorAddMatches();
    });
    chip.append(text, remove); chips.append(chip);
  }));
  $('#pool-year').value = state.poolFilters.year || '';
  const valid = !state.poolFilters.year || /^\d{1,4}(?:\s*[-–—]\s*\d{1,4})?$/.test(state.poolFilters.year.trim());
  $('#pool-year-hint').textContent = valid ? 'Dopasuj daty życia lub aktywności.' : 'Wpisz rok, np. 1950, albo zakres 1900–1950.';
  $('#pool-year-hint').classList.toggle('invalid-hint', !valid);
  renderPoolTagOptions();
}

function renderPool() {
  const grid = $('#pool-grid');
  const assigned = assignedIds();
  const removed = new Set(state.removedIds);
  const trashed = new Set(state.trashIds);
  const visible = getVisiblePoolProfiles(assigned, removed, trashed);
  const unassignedCount = (state.participantIds || []).filter(id => !removed.has(id) && !trashed.has(id) && !assigned.has(id)).length;
  $('#pool-count').textContent = visible.length === unassignedCount ? String(visible.length) : `${visible.length}/${unassignedCount}`;
  reconcileProfileCards(grid, visible);
  $('#pool-empty').hidden = visible.length > 0;
  const hasPoolCriteria = !!state.poolSearch || !!state.poolFilters.year || (state.poolFilters.groups || []).some(group => (group.tags || []).length);
  $('#pool-empty-message').textContent = unassignedCount ? 'Brak profili spełniających filtry.' : 'Wszystkie profile są już przypisane lub przeniesione do kosza.';
  $('#pool-empty-reset').hidden = !(unassignedCount && hasPoolCriteria);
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
  const root = $('#tiers-list');
  const capacities = getCapacityList();
  const existingRows = new Map($$('.tier-row', root).map(row => [row.dataset.tierId, row]));
  const orderedRows = [];
  state.tiers.forEach((tier, index) => {
    let row = existingRows.get(tier.id);
    if (!row) {
      row = document.createElement('article'); row.className = 'tier-row';
      const label = document.createElement('div'); label.className = 'tier-label';
      const name = document.createElement('strong');
      const count = document.createElement('small');
      const limit = document.createElement('em');
      label.append(name, count, limit);
      const zone = document.createElement('div'); zone.className = 'tier-dropzone';
      row.append(label, zone);
    }
    existingRows.delete(tier.id);
    row.style.setProperty('--tier-color', tier.color); row.dataset.tierId = tier.id;
    $('.tier-label strong', row).textContent = tier.name;
    $('.tier-label small', row).textContent = `${(state.assignments[tier.id] || []).length} profili`;
    $('.tier-label em', row).textContent = state.mode === 'gaussian' ? `max ${capacities[index]}` : 'bez limitu';
    const zone = $('.tier-dropzone', row);
    zone.dataset.dropTarget = `tier:${tier.id}`; zone.setAttribute('aria-label', `Poziom ${tier.name}`);
    const tierProfiles = (state.assignments[tier.id] || []).map(id => profilesById.get(id)).filter(Boolean);
    reconcileProfileCards(zone, tierProfiles, { tierId: tier.id });
    orderedRows.push(row);
  });
  existingRows.forEach(row => row.remove());
  orderedRows.forEach((row, index) => { if (root.children[index] !== row) root.insertBefore(row, root.children[index] || null); });
  const totalRanked = assignedEntries().length;
  $('#ranked-count').textContent = `${totalRanked} ocenionych`;
}

function clearPoolFilters() {
  state.poolSearch = ''; state.poolFilters.groups = []; state.poolFilters.year = '';
  activePoolFacet = ''; $('#pool-search').value = ''; $('#pool-tag-search').value = '';
  renderAll(); persist();
}

function makeGaussianBin(tier) {
  const bin = document.createElement('section'); bin.className = 'gaussian-bin';
  bin.dataset.tierId = tier.id; bin.dataset.dropTarget = `tier:${tier.id}`;
  const heading = document.createElement('div'); heading.className = 'gaussian-bin-heading';
  const name = document.createElement('strong'); name.className = 'gaussian-bin-name';
  const number = document.createElement('span'); number.className = 'gaussian-bin-count';
  heading.append(name, number);
  const meter = document.createElement('span'); meter.className = 'gaussian-bin-meter';
  const fill = document.createElement('i'); meter.append(fill);
  const profilesGrid = document.createElement('div'); profilesGrid.className = 'gaussian-bin-profiles';
  bin.append(heading, meter, profilesGrid);
  return bin;
}

function updateGaussianProfileGrid(root, ids, tier) {
  const existing = new Map($$('.gaussian-avatar', root).map(button => [button.dataset.profileId, button]));
  const desired = [];
  for (const id of ids) {
    const profile = profilesById.get(id);
    if (!profile) continue;
    let button = existing.get(id);
    if (!button) {
      button = document.createElement('button'); button.type = 'button'; button.className = 'gaussian-avatar';
      button.dataset.profileId = id; button.dataset.dropTarget = `tier:${tier.id}`;
      button.append(makeAvatar(profile, 'gaussian-avatar-image'));
    }
    button.title = profile.name;
    button.setAttribute('aria-label', `${profile.name}, poziom ${tier.name}`);
    desired.push(button);
    existing.delete(id);
  }
  existing.forEach(button => button.remove());
  const placeholder = $('.gaussian-bin-empty', root);
  if (!desired.length) {
    if (!placeholder) { const empty = document.createElement('span'); empty.className = 'gaussian-bin-empty'; empty.textContent = 'Puste'; root.append(empty); }
    return;
  }
  placeholder?.remove();
  desired.forEach((button, index) => {
    const current = root.children[index];
    if (current !== button) root.insertBefore(button, current || null);
  });
}

function renderGaussian() {
  const panel = $('#gaussian-panel');
  panel.hidden = state.mode !== 'gaussian';
  if (panel.hidden) return;
  const count = activeCount();
  const counts = tierCounts();
  const capacities = calculateCapacities(count, state.tiers.length, counts, state.gaussianSpread);
  $('#gaussian-total').textContent = `${count} uczestników`;
  $('#gaussian-spread').value = String(state.gaussianSpread || 1);

  const chart = $('#gaussian-chart');
  let svg = $('svg.gaussian-curve', chart);
  let bins = $('.gaussian-bins', chart);
  let legend = $('.gaussian-chart-legend', chart);
  if (!svg || !bins || !legend) {
    svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.classList.add('gaussian-curve'); svg.setAttribute('viewBox', '0 0 900 142'); svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Krzywa Gaussa, limity i aktualne rozmieszczenie profili');
    bins = document.createElement('div'); bins.className = 'gaussian-bins';
    legend = document.createElement('div'); legend.className = 'gaussian-chart-legend';
    legend.innerHTML = '<span><i class="gaussian-legend-capacity"></i>Pojemność Gaussa</span><span><i class="gaussian-legend-assigned"></i>Profile przypisane</span>';
    chart.replaceChildren(svg, bins, legend);
  }

  const width = 900, height = 142, left = 18, right = 18, top = 16, base = 110;
  const plotWidth = width - left - right, step = plotWidth / state.tiers.length;
  const weights = gaussianWeights(state.tiers.length, state.gaussianSpread);
  const maxWeight = Math.max(...weights, 1);
  const maxAssigned = Math.max(...counts, 1);
  let markup = '';
  state.tiers.forEach((tier, index) => {
    const x = left + index * step;
    const color = /^#[0-9a-f]{6}$/i.test(tier.color) ? tier.color : '#9da8b8';
    markup += `<rect x="${x}" y="${top}" width="${step}" height="${base - top}" fill="${color}" opacity=".075"/>`;
    markup += `<line x1="${x}" y1="${top + 8}" x2="${x}" y2="${base}" stroke="${color}" opacity=".24"/>`;
  });
  const expectedPoints = [];
  for (let sample = 0; sample <= 100; sample++) {
    const normalized = sample / 100;
    const scaled = normalized * (state.tiers.length - 1);
    const low = Math.floor(scaled), high = Math.min(state.tiers.length - 1, low + 1), fraction = scaled - low;
    const weight = weights[low] * (1 - fraction) + weights[high] * fraction;
    const x = left + normalized * plotWidth;
    const y = base - weight / maxWeight * (base - top - 10);
    expectedPoints.push(`${sample === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`);
  }
  const expectedArea = `${expectedPoints.join(' ')} L${left + plotWidth} ${base} L${left} ${base} Z`;
  markup += `<path d="${expectedArea}" fill="#9ce7c7" opacity=".12"/><path d="${expectedPoints.join(' ')}" fill="none" stroke="#9ce7c7" stroke-width="3" stroke-linecap="round"/>`;
  const assignedPoints = state.tiers.map((tier, index) => {
    const x = left + (index + .5) * step;
    const y = base - counts[index] / maxAssigned * (base - top - 10);
    return `${index ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
  });
  markup += `<path d="${assignedPoints.join(' ')}" fill="none" stroke="#f5c46b" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>`;
  state.tiers.forEach((tier, index) => {
    const x = left + (index + .5) * step;
    const y = base - weights[index] / maxWeight * (base - top - 10);
    const color = /^#[0-9a-f]{6}$/i.test(tier.color) ? tier.color : '#9da8b8';
    markup += `<circle cx="${x}" cy="${y}" r="4.5" fill="${color}" stroke="#141923" stroke-width="2"/>`;
  });
  svg.innerHTML = markup;

  bins.style.setProperty('--tier-count', state.tiers.length);
  const existing = new Map($$('.gaussian-bin', bins).map(bin => [bin.dataset.tierId, bin]));
  const orderedBins = [];
  state.tiers.forEach((tier, index) => {
    const ids = state.assignments[tier.id] || [];
    let bin = existing.get(tier.id);
    if (!bin) bin = makeGaussianBin(tier);
    existing.delete(tier.id);
    bin.style.setProperty('--tier-color', tier.color);
    bin.dataset.dropTarget = `tier:${tier.id}`;
    bin.setAttribute('aria-label', `${tier.name}: ${ids.length} z ${capacities[index]} miejsc`);
    $('.gaussian-bin-name', bin).textContent = tier.name;
    $('.gaussian-bin-count', bin).textContent = `${ids.length} / ${capacities[index]}`;
    $('.gaussian-bin-meter i', bin).style.width = `${capacities[index] ? Math.min(100, ids.length / capacities[index] * 100) : 0}%`;
    updateGaussianProfileGrid($('.gaussian-bin-profiles', bin), ids, tier);
    orderedBins.push(bin);
  });
  existing.forEach(bin => bin.remove());
  orderedBins.forEach((bin, index) => {
    const current = bins.children[index];
    if (current !== bin) bins.insertBefore(bin, current || null);
  });
}

function renderStats() {
  const signature = JSON.stringify(state.tiers.map(tier => [tier.id, tier.name, state.assignments[tier.id] || []]));
  if (signature === lastStatsSignature) return;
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
  lastStatsSignature = signature;
}

function renderTrash() {
  const trashProfiles = state.trashIds.map(id => profilesById.get(id)).filter(Boolean);
  $('#trash-count').textContent = String(trashProfiles.length);
  reconcileProfileCards($('#trash-grid'), trashProfiles, { trash: true });
  $('#restore-all').disabled = !trashProfiles.length;
}

function renderAll() {
  if (!state) return;
  $('#ranking-title').value = state.title;
  $('#mode-switch').value = state.mode;
  $('#pool-search').value = state.poolSearch || '';
  renderTierList(); renderGaussian(); renderPoolTagFilter(); renderPool(); renderTrash(); renderStats(); updateEditorAddMatches();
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

function updateEditorAddMatches() {
  const button = $('#pool-add-matches');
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

function updateGaussianSpread(value) {
  const next = Math.min(1.5, Math.max(0.65, Number(value) || 1));
  if (!state || next === state.gaussianSpread) return;
  state.gaussianSpread = next;
  renderTierList();
  renderGaussian();
  persist();
  showToast('Zmieniono kształt krzywej. Przypisane profile pozostały na swoich poziomach.');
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

function refreshDragTarget(x, y) {
  $$('.drop-hover,.is-drop-target').forEach(element => element.classList.remove('drop-hover', 'is-drop-target'));
  const under = document.elementFromPoint(x, y);
  const drop = under?.closest('[data-drop-target]');
  if (drop) {
    if (drop.classList.contains('tier-dropzone')) drop.classList.add('is-drop-target');
    else drop.classList.add('drop-hover');
    const card = under?.closest('.profile-card');
    if (card && card !== drag?.card) card.classList.add('drop-hover');
  }
}

function canScrollVertically(element, direction) {
  if (element === window) {
    const root = document.documentElement;
    return direction < 0 ? window.scrollY > 0 : window.scrollY + window.innerHeight < root.scrollHeight - 1;
  }
  return direction < 0 ? element.scrollTop > 0 : element.scrollTop + element.clientHeight < element.scrollHeight - 1;
}

function findScrollTarget(x, y, direction) {
  let node = document.elementFromPoint(x, y);
  while (node && node !== document.body && node !== document.documentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if ((overflow === 'auto' || overflow === 'scroll') && node.scrollHeight > node.clientHeight + 1 && canScrollVertically(node, direction)) return node;
    node = node.parentElement;
  }
  return canScrollVertically(window, direction) ? window : null;
}

function stopDragAutoScroll() {
  if (dragAutoScrollFrame) cancelAnimationFrame(dragAutoScrollFrame);
  dragAutoScrollFrame = 0;
}

function scheduleDragAutoScroll() {
  if (dragAutoScrollFrame) cancelAnimationFrame(dragAutoScrollFrame);
  dragAutoScrollFrame = 0;
  if (!drag?.moved || drag.pointerType !== 'touch') return;
  const { lastX: x, lastY: y } = drag;
  const probe = document.elementFromPoint(x, y);
  const scrollNode = probe?.closest('.profile-grid');
  const innerCanScroll = scrollNode && scrollNode.scrollHeight > scrollNode.clientHeight + 1;
  const rect = innerCanScroll
    ? scrollNode.getBoundingClientRect()
    : { top: 0, bottom: window.innerHeight };
  const edgeSize = Math.min(76, Math.max(48, window.innerHeight * 0.1));
  const innerDirection = innerCanScroll ? (y < rect.top + edgeSize ? -1 : y > rect.bottom - edgeSize ? 1 : 0) : 0;
  const viewportDirection = y < edgeSize ? -1 : y > window.innerHeight - edgeSize ? 1 : 0;
  const direction = innerDirection || viewportDirection;
  if (!direction) return;
  const target = innerDirection ? findScrollTarget(x, y, direction)
    : canScrollVertically(window, direction) ? window : findScrollTarget(x, y, direction);
  if (!target) return;
  const activeEdge = innerDirection ? rect : { top: 0, bottom: window.innerHeight };
  dragAutoScrollFrame = requestAnimationFrame(() => {
    dragAutoScrollFrame = 0;
    if (!drag?.moved || drag.pointerType !== 'touch') return;
    const distance = direction < 0 ? activeEdge.top + edgeSize - y : y - (activeEdge.bottom - edgeSize);
    const step = Math.min(4, Math.max(1, Math.round(distance / 14)));
    if (target === window) (document.scrollingElement || document.documentElement).scrollTop += direction * step;
    else target.scrollTop += direction * step;
    refreshDragTarget(x, y);
    if (canScrollVertically(target, direction)) scheduleDragAutoScroll();
  });
}

function beginPointerDrag(event) {
  const card = event.target.closest('.profile-card');
  if (!card || event.target.closest('.card-info,.card-action') || !state) return;
  if (event.button !== undefined && event.button !== 0) return;
  drag = { card, profileId: card.dataset.profileId, startX: event.clientX, startY: event.clientY, lastX: event.clientX, lastY: event.clientY, moved: false, pointerId: event.pointerId, pointerType: event.pointerType };
  if (event.pointerType === 'touch') event.preventDefault();
  try { card.setPointerCapture(event.pointerId); } catch {}
}

function movePointerDrag(event) {
  if (!drag || drag.pointerId !== event.pointerId) return;
  drag.lastX = event.clientX; drag.lastY = event.clientY;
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
  refreshDragTarget(event.clientX, event.clientY);
  scheduleDragAutoScroll();
}

function endPointerDrag(event) {
  if (!drag || drag.pointerId !== event.pointerId) return;
  stopDragAutoScroll();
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
  const gaussianOption = $('#export-gaussian');
  gaussianOption.disabled = state.mode !== 'gaussian';
  if (gaussianOption.disabled) gaussianOption.checked = false;
  const [width, height] = $('#export-size').value.split('x').map(Number);
  const canvas = $('#export-canvas');
  $('#export-status').textContent = 'Przygotowuję podgląd…';
  try {
    const summary = await renderExport(canvas, state, profilesById, { width, height, names: $('#export-names').checked, date: $('#export-date').checked, showGaussian: gaussianOption.checked });
    if (revision === exportRevision) $('#export-status').textContent = `Podgląd ${summary.width} × ${summary.height} · ${summary.profileCount} profili${summary.gaussianIncluded ? ' · wykres Gaussa' : ''}.`;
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
  $('#setup-view .category-grid').addEventListener('change', handleSetupCategoriesChange);
  $('#setup-year').addEventListener('input', syncSetupFilterFromControls);
  $('#setup-facet-back').addEventListener('click', () => { activeSetupFacet = ''; renderSetupExplorer(); });
  $('#setup-tag-search').addEventListener('input', renderSetupFacetTags);
  $('#setup-tag-logic').addEventListener('change', () => {
    setupFilter.tagLogic = $('#setup-tag-logic').value;
    updateTagLogicHint(setupFilter.tagLogic, '#setup-tag-logic-help');
    updateSetupCount();
  });
  $('#setup-clear-empty').addEventListener('click', clearSetupFilters);
  $('#setup-tag-options').addEventListener('change', event => {
    if (!event.target.matches('input[type="checkbox"]')) return;
    const category = activeSetupFacet;
    const chosen = new Map(facetTags(setupFilter, category).map(tag => [cleanText(tag), tag]));
    $$('#setup-tag-options input[type="checkbox"]').forEach(input => {
      if (input.checked) chosen.set(cleanText(input.value), input.value);
      else chosen.delete(cleanText(input.value));
    });
    setFacetTags(setupFilter, category, [...chosen.values()]);
    renderSetupExplorer();
    updateSetupCount();
  });
  $('#setup-clear-tags').addEventListener('click', clearSetupFilters);
  $('#start-ranking').addEventListener('click', startNewRanking);
  $('#back-to-setup').addEventListener('click', showSetup);
  $('#ranking-title').addEventListener('input', () => { state.title = $('#ranking-title').value; persist(); });
  $('#mode-switch').addEventListener('change', () => updateMode($('#mode-switch').value));
  $('#gaussian-spread').addEventListener('change', () => updateGaussianSpread($('#gaussian-spread').value));
  $('#pool-search').addEventListener('input', () => { state.poolSearch = $('#pool-search').value; renderPool(); persist(); });
  $('#pool-tag-group').addEventListener('change', () => { activePoolFacet = $('#pool-tag-group').value; $('#pool-tag-search').value = ''; renderPoolTagOptions(); });
  $('#pool-tag-search').addEventListener('input', renderPoolTagOptions);
  $('#pool-tag-logic').addEventListener('change', () => {
    state.poolFilters.tagLogic = $('#pool-tag-logic').value;
    updateTagLogicHint(state.poolFilters.tagLogic, '#pool-tag-logic-help');
    renderPool(); updateEditorAddMatches(); persist();
  });
  $('#pool-tag-options').addEventListener('change', event => {
    if (!event.target.matches('input[type="checkbox"]')) return;
    const category = activePoolFacet;
    const chosen = new Map(facetTags(state.poolFilters, category).map(tag => [cleanText(tag), tag]));
    $$('#pool-tag-options input[type="checkbox"]').forEach(input => {
      if (input.checked) chosen.set(cleanText(input.value), input.value);
      else chosen.delete(cleanText(input.value));
    });
    setFacetTags(state.poolFilters, category, [...chosen.values()]);
    renderAll(); updateEditorAddMatches();
  });
  $('#pool-year').addEventListener('input', () => {
    state.poolFilters.year = $('#pool-year').value.trim();
    const valid = !state.poolFilters.year || /^\d{1,4}(?:\s*[-–—]\s*\d{1,4})?$/.test(state.poolFilters.year);
    $('#pool-year-hint').textContent = valid ? 'Dopasuj daty życia lub aktywności.' : 'Wpisz rok, np. 1950, albo zakres 1900–1950.';
    $('#pool-year-hint').classList.toggle('invalid-hint', !valid);
    renderPool(); updateEditorAddMatches(); persist();
  });
  $('#pool-filter-reset').addEventListener('click', () => {
    clearPoolFilters();
  });
  $('#pool-empty-reset').addEventListener('click', clearPoolFilters);
  $('#pool-add-matches').addEventListener('click', addMatchingProfiles);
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
  $('#gaussian-chart').addEventListener('click', event => {
    const avatar = event.target.closest('.gaussian-avatar');
    const profile = profilesById.get(avatar?.dataset.profileId);
    if (profile) openProfileDetails(profile);
  });
  $('#restore-all').addEventListener('click', () => { state.trashIds = []; renderAll(); showToast('Wszystkie profile wróciły do puli.'); });
  $('#open-settings').addEventListener('click', () => { renderTierSettings(); $('#settings-dialog').showModal(); });
  $('#add-tier').addEventListener('click', addTier);
  $('#confirm-delete-tier').addEventListener('click', confirmTierDelete);
  $('#settings-dialog').addEventListener('close', () => { renderAll(); });
  $('#delete-tier-dialog').addEventListener('close', () => { pendingTierDeleteId = null; });
  $('#open-export').addEventListener('click', () => {
    $('#export-gaussian').checked = state.mode === 'gaussian';
    $('#export-gaussian').disabled = state.mode !== 'gaussian';
    $('#export-dialog').showModal(); refreshExportPreview();
  });
  ['export-size', 'export-names', 'export-date', 'export-gaussian'].forEach(id => $(`#${id}`).addEventListener('change', refreshExportPreview));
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
    $('#data-status').textContent = `${profiles.length} profili w bazie`;
    state = readCurrent();
    if (state) {
      state = sanitizeImportedState(state);
      if (!state.participantIds.length) state = null;
    }
    setupFilter = state ? clone(state.initialFilters || createFilter()) : createFilter();
    if (state) {
      migrateLegacyFilterGroups(setupFilter, setupFilter.categories);
      state.initialFilters = clone(setupFilter);
      if (state.poolFilters) migrateLegacyFilterGroups(state.poolFilters, setupFilter.categories);
      showEditor(); renderAll();
    } else { renderSetupExplorer(); updateSetupCount(); }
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
