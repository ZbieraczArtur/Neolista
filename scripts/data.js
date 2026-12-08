const DATA_ROOT = new URL('../data/political_profiles/', import.meta.url);

export async function loadProfiles() {
  const manifestResponse = await fetch(new URL('manifest.json', DATA_ROOT));
  if (!manifestResponse.ok) throw new Error('Nie udało się odczytać manifestu profili.');
  const manifest = await manifestResponse.json();
  const collections = await Promise.all(Object.entries(manifest.files || {}).map(async ([category, fileList]) => {
    const files = Array.isArray(fileList) ? fileList : [fileList];
    const chunks = await Promise.all(files.map(async file => {
      const response = await fetch(new URL(file, DATA_ROOT));
      if (!response.ok) throw new Error(`Nie udało się odczytać pliku ${file}.`);
      return response.json();
    }));
    const profiles = chunks.flatMap(chunk => Array.isArray(chunk) ? chunk : chunk && typeof chunk === 'object' ? [chunk] : []);
    return [category, profiles];
  }));

  const profiles = collections.flatMap(([category, records]) => records.map(profile => normalizeProfile(profile, category)));
  const ids = new Set();
  for (const profile of profiles) {
    if (!profile.id || ids.has(profile.id)) throw new Error(`Brakujący lub powtórzony identyfikator profilu: ${profile.name || 'bez nazwy'}.`);
    ids.add(profile.id);
  }
  return { manifest, profiles };
}

export function normalizeProfile(profile, collection) {
  const type = profile?.type || ({ figures: 'figure', ideologies: 'ideology', parties: 'party', users: 'user' }[collection] || 'user');
  const id = String(profile?.id || `${type}:${profile?.key || profile?.name || 'profile'}`);
  return { ...profile, id, type, name: String(profile?.name || profile?.key || 'Profil bez nazwy'), logo: String(profile?.logo || ''), tags: Array.isArray(profile?.tags) ? profile.tags : [] };
}
