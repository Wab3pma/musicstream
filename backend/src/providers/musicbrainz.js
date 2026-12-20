import { setTimeout as delay } from 'node:timers/promises'
import { ApiError, WorkQueue } from '../errors.js'

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const versionOf = value => /\blive\b|концерт/i.test(value) ? 'live' : /remix|ремикс/i.test(value) ? 'remix' : /acoustic|акуст/i.test(value) ? 'acoustic' : /instrumental/i.test(value) ? 'instrumental' : 'studio'

export class MusicBrainzProvider {
  id = 'musicbrainz'
  constructor({ fetcher = fetch, userAgent = 'MusicStream/0.2 (https://github.com/Wab3pma/musicstream)', intervalMs = 1100, retryDelayMs = 1500 } = {}) {
    this.fetcher = fetcher; this.userAgent = userAgent; this.intervalMs = intervalMs; this.retryDelayMs = retryDelayMs; this.queue = new WorkQueue({ concurrency: 1, maxPending: 16 }); this.nextStart = 0; this.cache = new Map()
  }
  async request(path, params, signal) {
    const url = new URL(`https://musicbrainz.org/ws/2/${path}${path.includes('/') ? '' : '/'}`)
    for (const [key, value] of Object.entries({ ...params, fmt: 'json' })) if (value !== undefined) url.searchParams.set(key, value)
    const key = url.href, cached = this.cache.get(key)
    if (cached && cached.until > Date.now()) return structuredClone(cached.data)
    return this.queue.run(async () => {
      const fresh = this.cache.get(key); if (fresh && fresh.until > Date.now()) return structuredClone(fresh.data)
      await delay(Math.max(0, this.nextStart - Date.now()), undefined, { signal }); this.nextStart = Date.now() + this.intervalMs
      try {
        const fetchOptions = () => ({ headers: { 'User-Agent': this.userAgent, Accept: 'application/json' }, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000) })
        let response = await this.fetcher(url, fetchOptions())
        if ([429,503].includes(response.status)) {
          const retryAfter = Number(response.headers.get('retry-after'))
          await response.body?.cancel()
          await delay(Math.min(5000,Math.max(this.retryDelayMs,Number.isFinite(retryAfter)?retryAfter*1000:0)),undefined,{signal})
          response = await this.fetcher(url,fetchOptions()); this.nextStart = Date.now() + this.intervalMs
        }
        if (!response.ok) throw new ApiError('CATALOG_UNAVAILABLE', 'Каталог временно не отвечает. Попробуй ещё раз.', response.status === 404 ? 404 : 503, response.status !== 404)
        const data = await response.json(); if (this.cache.size >= 150) this.cache.delete(this.cache.keys().next().value)
        this.cache.set(key, { data, until: Date.now() + 300000 }); return structuredClone(data)
      } catch (error) { if (signal?.aborted) throw error; if (error instanceof ApiError) throw error; throw new ApiError('CATALOG_UNAVAILABLE', 'Не удалось связаться с каталогом.', 503, true) }
    }, signal)
  }
  bundle() { return { artists: [], releases: [], tracks: [] } }
  addArtist(raw, bundle) {
    if (!raw?.id) return
    if (!bundle.artists.some(x => x.id === raw.id)) bundle.artists.push({ id: raw.id, name: raw.name || raw['sort-name'] || 'Неизвестный исполнитель', genre: raw.type || '', bio: raw.disambiguation || '', color: '#7c9df0', complete: false })
  }
  credits(raw, bundle) { const entries = (raw['artist-credit'] || []).filter(x => x.artist?.id); entries.forEach(x => this.addArtist(x.artist, bundle)); return entries.map(x => x.artist.id) }
  addRelease(raw, bundle, fallbackArtists = []) {
    if (!raw?.id) return
    const existing = bundle.releases.find(x => x.id === raw.id); if (existing) return existing
    const artistIds = this.credits(raw, bundle); const primary = raw['release-group']?.['primary-type'] || 'Album'
    const release = { id: raw.id, title: raw.title || 'Релиз не указан', artistIds: artistIds.length ? artistIds : fallbackArtists, type: primary === 'Single' ? 'Сингл' : primary === 'EP' ? 'EP' : 'Альбом', year: (raw.date || '').slice(0,4), releaseDate: raw.date, artwork: '/assets/covers/catalog.svg', color: '#7c9df0', trackIds: [], complete: false }
    if(raw['cover-art-archive']?.front){release.artwork=`https://coverartarchive.org/release/${raw.id}/front-250`;release.artworkUrl=release.artwork}
    bundle.releases.push(release); return release
  }
  addTrack(raw, bundle, release = null, position = null) {
    if (!raw?.id) return
    let artistIds = this.credits(raw, bundle)
    if (!artistIds.length && release) artistIds = release.artistIds
    if (!release && raw.releases?.length) release = this.addRelease(raw.releases[0], bundle, artistIds)
    const track = { id: raw.id, title: raw.title, artistIds, releaseId: release?.id ?? null, durationMs: raw.length || 0, version: versionOf(`${raw.title} ${raw.disambiguation || ''}`), explicit: false, available: true, complete: true }
    const index = bundle.tracks.findIndex(x => x.id === raw.id); if (index < 0) bundle.tracks.push(track); else bundle.tracks[index] = { ...bundle.tracks[index], ...track }
    if (release && !release.trackIds.includes(raw.id)) release.trackIds.push(raw.id)
    return track
  }
  async search(query, { type = 'all', cursor, signal } = {}) {
    const offset = cursor ? Number(cursor) : 0
    if (!Number.isInteger(offset) || offset < 0 || offset > 1000) throw new ApiError('INVALID_REQUEST', 'Некорректная страница поиска.', 400)
    const bundle = this.bundle(); bundle.matches = { artists: [], releases: [], tracks: [] }; let more = false
    const indexes = { artists: ['artist','artists'], releases: ['release','releases'], tracks: ['recording','recordings'] }
    for (const kind of ['artists','releases','tracks'].filter(k => type === 'all' || type === k)) {
      const [entity, key] = indexes[kind]
      const phrase = `"${query.replace(/[\\"]/g,'\\$&')}"`
      const searchQuery = /\b(?:recording|artist|release):/.test(query) ? query : kind === 'artists' ? `artist:${phrase}` : `(${entity}:${phrase} OR artist:${phrase})`
      const data = await this.request(entity, { query: searchQuery, limit: 8, offset }, signal)
      for (const raw of data[key] || []) {
        if (kind === 'artists') this.addArtist(raw, bundle)
        else if (kind === 'releases') this.addRelease(raw, bundle)
        else this.addTrack(raw, bundle)
        bundle.matches[kind].push(raw.id)
      }
      more ||= (data.count || 0) > offset + 8
    }
    bundle.nextCursor = more ? String(offset + 8) : null; return bundle
  }
  async get(kind, externalId, { signal } = {}) {
    if (!idPattern.test(externalId)) throw new ApiError('NOT_FOUND', 'Запись не найдена.', 404)
    const bundle = this.bundle()
    if (kind === 'releases') {
      const raw = await this.request(`release/${externalId}`, { inc: 'recordings+artist-credits+release-groups' }, signal)
      const release = this.addRelease(raw, bundle)
      release.tracks = []
      for (const medium of raw.media || []) for (const entry of medium.tracks || []) {
        this.addTrack({ ...entry.recording, length: entry.length || entry.recording?.length, 'artist-credit': entry['artist-credit'] || entry.recording?.['artist-credit'] }, bundle, release)
        release.tracks.push({ trackId: entry.recording.id, discNumber: medium.position || 1, position: entry.position })
      }
      release.trackIds = release.tracks.map(entry=>entry.trackId)
      release.complete = true
    } else if (kind === 'tracks') {
      const raw = await this.request(`recording/${externalId}`, { inc: 'artists+releases' }, signal); this.addTrack(raw, bundle)
    } else {
      const raw = await this.request(`artist/${externalId}`, {}, signal); this.addArtist(raw, bundle)
      const releases = await this.request('release', { artist: externalId, limit: 12, inc: 'artist-credits+release-groups' }, signal)
      for (const release of releases.releases || []) this.addRelease(release, bundle, [externalId])
      bundle.artists[0].complete = true; bundle.artists[0].releaseIds = bundle.releases.map(r => r.id)
    }
    return bundle
  }
}
