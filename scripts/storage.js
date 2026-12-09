import { createFilter } from './logic.js';

export const CURRENT_KEY = 'neolista.current.v1';
export const SAVED_KEY = 'neolista.saved.v1';
const DEFAULT_NAMES = ['S', 'A', 'B', 'C', 'D', 'E', 'F'];
const DEFAULT_COLORS = ['#ff7487', '#ffad70', '#ffd56d', '#a8dd8b', '#68d7bf', '#68b7ec', '#a995ed'];

export function makeTier(name, color, index = 0) {
  return { id: `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, name, color, index };
}

export function makeInitialState(profileIds, { title = 'Moja NeoLista', mode = 'standard', filter = createFilter(), gaussianSpread = 1 } = {}) {
  const tiers = DEFAULT_NAMES.map((name, index) => makeTier(name, DEFAULT_COLORS[index], index));
  const assignments = Object.fromEntries(tiers.map(tier => [tier.id, []]));
  return {
    version: 1,
    rankingId: `r-${Date.now().toString(36)}`,
    title,
    mode,
    gaussianSpread: Math.min(1.5, Math.max(0.65, Number(gaussianSpread) || 1)),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    tiers,
    participantIds: [...new Set(profileIds)],
    trashIds: [],
    removedIds: [],
    assignments,
    initialFilters: structuredClone(filter),
    poolFilters: structuredClone(filter),
    poolSearch: '',
    poolCategory: 'all',
    showNames: true,
    showDate: true
  };
}

export function normalizeState(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.tiers) || !Array.isArray(raw.participantIds)) throw new Error('Plik nie zawiera prawidłowego rankingu NeoListy.');
  const tiers = raw.tiers.slice(0, 12).map((tier, index) => ({ ...tier, id: String(tier.id || `t-import-${index}`), name: String(tier.name || String.fromCharCode(65 + index)).slice(0, 12), color: /^#[0-9a-f]{6}$/i.test(tier.color) ? tier.color : DEFAULT_COLORS[index % DEFAULT_COLORS.length] }));
  if (tiers.length < 3) throw new Error('Ranking musi mieć co najmniej 3 poziomy.');
  const assignments = Object.fromEntries(tiers.map(tier => [tier.id, Array.isArray(raw.assignments?.[tier.id]) ? raw.assignments[tier.id].map(String) : []]));
  const removedIds = Array.isArray(raw.removedIds) ? raw.removedIds.map(String) : [];
  const trashIds = Array.isArray(raw.trashIds) ? raw.trashIds.map(String).filter(id => !removedIds.includes(id)) : [];
  const assigned = new Set(Object.values(assignments).flat());
  return {
    ...raw,
    version: 1,
    rankingId: String(raw.rankingId || `r-${Date.now().toString(36)}`),
    title: String(raw.title || 'Moja NeoLista').slice(0, 80),
    mode: raw.mode === 'gaussian' ? 'gaussian' : 'standard',
    gaussianSpread: Math.min(1.5, Math.max(0.65, Number(raw.gaussianSpread) || 1)),
    tiers,
    assignments: Object.fromEntries(tiers.map(tier => [tier.id, [...new Set(assignments[tier.id])]])),
    participantIds: [...new Set(raw.participantIds.map(String).filter(id => !removedIds.includes(id)))],
    removedIds,
    trashIds: [...new Set(trashIds)],
    initialFilters: raw.initialFilters || createFilter(),
    poolFilters: raw.poolFilters || raw.initialFilters || createFilter(),
    poolSearch: String(raw.poolSearch || ''),
    poolCategory: String(raw.poolCategory || 'all'),
    showNames: raw.showNames !== false,
    showDate: raw.showDate !== false,
    _assignedIds: [...assigned]
  };
}

export function readCurrent() {
  try { const raw = localStorage.getItem(CURRENT_KEY); return raw ? normalizeState(JSON.parse(raw)) : null; }
  catch { return null; }
}

export function writeCurrent(state) {
  state.updatedAt = new Date().toISOString();
  const safe = { ...state };
  delete safe._assignedIds;
  localStorage.setItem(CURRENT_KEY, JSON.stringify(safe));
}

export function readSaved() {
  try { const rows = JSON.parse(localStorage.getItem(SAVED_KEY) || '[]'); return Array.isArray(rows) ? rows : []; }
  catch { return []; }
}

export function writeSaved(rows) { localStorage.setItem(SAVED_KEY, JSON.stringify(rows.slice(0, 40))); }
