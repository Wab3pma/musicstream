export const normalize = value => String(value ?? '').normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

// A live recording must never silently replace a studio recording.
export function scoreCandidate(track, candidate) {
  if (candidate.version !== track.version) return 0
  if (candidate.canonicalTrackId && candidate.canonicalTrackId !== track.id) return 0
  if (candidate.canonicalTrackId && candidate.canonicalTrackId === track.id) return 1
  const title = normalize(track.title) === normalize(candidate.title)
  const sameCredits = normalize(track.artist) === normalize(candidate.artist)
  // Structured credits may add a featured singer while retaining the same main
  // artist. A generic video title is never used as structured artist metadata.
  const originalCredits = track.artistNames?.map(normalize), sourceCredits = candidate.artistNames?.map(normalize)
  const compatibleCredits = originalCredits?.length && sourceCredits?.length && originalCredits[0] === sourceCredits[0] && originalCredits.every(name => sourceCredits.includes(name))
  const artist = sameCredits || compatibleCredits
  const difference = Math.abs((track.durationMs || 0) - (candidate.durationMs || 0))
  if (!title || !artist || difference > 5000) return 0
  return Math.max(0, 1 - difference / 25000)
}

export function selectCandidate(track, candidates, preferredProvider) {
  return candidates.map(candidate => ({ ...candidate, confidence: scoreCandidate(track, candidate) }))
    .filter(candidate => candidate.confidence >= 0.85)
    .sort((a, b) => b.confidence - a.confidence || Number(b.providerId === preferredProvider) - Number(a.providerId === preferredProvider))[0] ?? null
}

export class QueueModel {
  constructor() { this.items = []; this.index = -1; this.repeat = 'off'; this.shuffle = false }
  get currentId() { return this.items[this.index] ?? null }
  replace(ids, index = 0) { this.items = [...ids]; this.index = ids.length ? Math.min(Math.max(index, 0), ids.length - 1) : -1 }
  append(id) { this.items.push(id); if (this.index < 0) this.index = 0 }
  insertNext(id) { this.items.splice(this.index + 1, 0, id); if (this.index < 0) this.index = 0 }
  remove(index) {
    if (index < 0 || index >= this.items.length) return
    this.items.splice(index, 1)
    if (!this.items.length) this.index = -1
    else if (index < this.index) this.index--
    else if (this.index >= this.items.length) this.index = this.items.length - 1
  }
  move(from, to) {
    if (from < 0 || to < 0 || from >= this.items.length || to >= this.items.length || from === to) return
    const activeIndex = this.index
    const [item] = this.items.splice(from, 1); this.items.splice(to, 0, item)
    if (from === activeIndex) this.index = to
    else if (from < activeIndex && to >= activeIndex) this.index--
    else if (from > activeIndex && to <= activeIndex) this.index++
  }
  advance({ natural = false, random = Math.random } = {}) {
    if (!this.items.length) return false
    if (natural && this.repeat === 'one') return true
    if (this.shuffle && this.items.length > 1) {
      const offset = 1 + Math.floor(random() * (this.items.length - 1)); this.index = (this.index + offset) % this.items.length; return true
    }
    if (this.index + 1 < this.items.length) { this.index++; return true }
    if (this.repeat === 'all') { this.index = 0; return true }
    return false
  }
}

export function newLibrary() {
  return { version: 1, savedTrackIds: ['trk_midnight_1', 'trk_focus_2'], savedReleaseIds: ['rel_midnight'], followedArtistIds: ['art_nova'], playlists: [
    { id: 'pl_walk', name: 'На прогулку', trackIds: ['trk_midnight_1', 'trk_cities_2', 'trk_focus_2'], createdAt: 0 },
    { id: 'pl_later', name: 'Послушать позже', trackIds: ['trk_light_1', 'trk_blue_2'], createdAt: 0 },
  ], history: [] }
}

export function readLibrary(raw, validTrackIds) {
  if (!raw || raw.version !== 1) return newLibrary()
  const ids = value => Array.isArray(value) ? [...new Set(value.filter(x => typeof x === 'string' && (!validTrackIds || validTrackIds.has(x))))] : []
  return {
    version: 1, savedTrackIds: ids(raw.savedTrackIds),
    savedReleaseIds: Array.isArray(raw.savedReleaseIds) ? raw.savedReleaseIds.filter(x => typeof x === 'string') : [],
    followedArtistIds: Array.isArray(raw.followedArtistIds) ? raw.followedArtistIds.filter(x => typeof x === 'string') : [],
    playlists: Array.isArray(raw.playlists) ? raw.playlists.filter(p => p && typeof p.id === 'string' && typeof p.name === 'string').map(p => ({ id: p.id, name: p.name.slice(0, 80), trackIds: ids(p.trackIds), createdAt: Number(p.createdAt) || 0 })) : [],
    history: Array.isArray(raw.history) ? raw.history.filter(x => x && typeof x.trackId === 'string' && Number.isFinite(x.listenedAt) && (!validTrackIds || validTrackIds.has(x.trackId))).slice(0, 40) : [],
  }
}

export function addTrackToPlaylist(library, playlistId, trackId) {
  const playlist = library.playlists.find(p => p.id === playlistId)
  if (!playlist) return false
  if (playlist.trackIds.includes(trackId)) return false
  playlist.trackIds.push(trackId); return true
}

export function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'))
    const abort = () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')) }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve() }, ms)
    signal?.addEventListener('abort', abort, { once: true })
  })
}

export class DemoAudioProvider {
  constructor(id = 'demo-primary') { this.id = id; this.capabilities = { seek: true, download: false, refresh: true } }
  async findCandidates(track, { signal } = {}) {
    await wait(180, signal)
    return track.available ? [{ providerId: this.id, externalId: `${this.id}:${track.demoAudio}`, canonicalTrackId: track.id, version: track.version, durationMs: track.durationMs, demoAudio: track.demoAudio }] : []
  }
  async resolve(candidate, { signal } = {}) {
    await wait(140, signal)
    return { url: `./assets/audio/demo-${candidate.demoAudio}.wav`, mimeType: 'audio/wav', codec: 'pcm_s16le', expiresAt: Date.now() + 60000, seekable: true, providerId: this.id, trackId: candidate.canonicalTrackId }
  }
}
