// Original demo catalog. These IDs belong to MusicStream, not an audio provider.
export const artists = [
  { id: 'art_nova', name: 'NOVA', genre: 'Электроника', color: '#78c9e2', bio: 'Мягкая электроника, далёкие голоса и музыка для города, который ещё не уснул.' },
  { id: 'art_northline', name: 'Northline', genre: 'Инди / электроника', color: '#d88d59', bio: 'Ритмы большого города, тёплые синтезаторы и немного пространства между звуками.' },
  { id: 'art_mira', name: 'Mira', genre: 'Альтернативный поп', color: '#cba5d8', bio: 'Невесомые мелодии и знакомые чувства, для которых иногда трудно найти слова.' },
  { id: 'art_line', name: 'Линия', genre: 'Инди', color: '#ef6759', bio: 'Наблюдения за повседневностью, собранные в короткие музыкальные истории.' },
  { id: 'art_sora', name: 'Sora', genre: 'Эмбиент', color: '#9cbd9b', bio: 'Медленно меняющиеся фактуры. Музыка, в которой можно немного задержаться.' },
  { id: 'art_atlas', name: 'Atlas', genre: 'Электроника', color: '#7c9df0', bio: 'Точка встречи живого ритма и бесконечного синего часа.' },
]

const definitions = [
  ['rel_midnight', 'После полуночи', 'art_nova', 'Альбом', 'midnight', ['Без лишних слов', 'После полуночи', 'На другой стороне', 'Останься здесь']],
  ['rel_cities', 'Inner Cities', 'art_northline', 'EP', 'cities', ['Morning Lines', 'Inner Cities', 'A Place to Go', 'Slow Motion']],
  ['rel_focus', 'Soft Focus', 'art_mira', 'Альбом', 'focus', ['Just a Little', 'Soft Focus', 'Almost There', 'Closer']],
  ['rel_silence', 'Форма тишины', 'art_line', 'Альбом', 'silence', ['Невидимое', 'Форма тишины', 'Между нами', 'Круги на воде']],
  ['rel_light', 'Свет внутри', 'art_sora', 'EP', 'light', ['Теплее', 'Свет внутри', 'Дыхание', 'Медленно']],
  ['rel_blue', 'Blue Hour', 'art_atlas', 'Альбом', 'blue', ['Distant Lights', 'Blue Hour', 'Parallel', 'Out of Reach']],
]

export const releases = definitions.map(([id, title, artistId, type, art], n) => ({
  id, title, artistIds: [artistId], type, year: 2026, art, color: artists[n].color,
  artwork: `./assets/covers/${art}.svg`, trackIds: definitions[n][5].map((_, i) => `trk_${art}_${i + 1}`),
}))

export const tracks = definitions.flatMap(([releaseId, , artistId, , art, titles], releaseIndex) => titles.map((title, i) => ({
  id: `trk_${art}_${i + 1}`, title, artistIds: [artistId], releaseId,
  durationMs: [28000, 32000, 24000][(i + releaseIndex) % 3],
  version: 'studio', explicit: false, available: !(art === 'blue' && i === 3),
  externalIds: { demo: `${art}-${i + 1}` }, demoAudio: (i + releaseIndex) % 3,
})))

export const editorialPlaylists = [
  { id: 'edit_night', name: 'Ночной маршрут', subtitle: 'Когда город становится тише', art: 'midnight', trackIds: ['trk_midnight_1', 'trk_cities_2', 'trk_blue_1', 'trk_focus_2', 'trk_light_3', 'trk_silence_1'] },
  { id: 'edit_focus', name: 'В своём темпе', subtitle: 'Мягкий фон для твоего дня', art: 'light', trackIds: ['trk_light_1', 'trk_light_2', 'trk_focus_1', 'trk_silence_3', 'trk_midnight_3'] },
  { id: 'edit_new', name: 'Новая волна', subtitle: 'Начни знакомство с нового звука', art: 'focus', trackIds: ['trk_focus_2', 'trk_cities_1', 'trk_silence_2', 'trk_blue_2', 'trk_midnight_2'] },
]

export const getTrack = id => tracks.find(t => t.id === id)
export const getRelease = id => releases.find(r => r.id === id)
export const getArtist = id => artists.find(a => a.id === id)
export const artistNames = item => item.artistIds.map(id => getArtist(id)?.name).filter(Boolean).join(', ')
export const coverForTrack = track => getRelease(track.releaseId).artwork

export const demoCatalog = {
  id: 'demo-catalog',
  async search(query, { type = 'all', signal } = {}) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    const q = query.trim().toLocaleLowerCase()
    const result = {
      tracks: tracks.filter(t => `${t.title} ${artistNames(t)} ${getRelease(t.releaseId).title}`.toLocaleLowerCase().includes(q)),
      releases: releases.filter(r => `${r.title} ${artistNames(r)}`.toLocaleLowerCase().includes(q)),
      artists: artists.filter(a => `${a.name} ${a.genre}`.toLocaleLowerCase().includes(q)),
    }
    return { ...result, type, nextCursor: null }
  },
  async getTrack(id) { return getTrack(id) ?? null },
  async getRelease(id) { return getRelease(id) ?? null },
  async getArtist(id) { return getArtist(id) ?? null },
}
