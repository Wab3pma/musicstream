import { ApiError } from './errors.js'
import { selectCandidate } from '../../dist/domain.js'

export class CatalogService {
  constructor(repository, providers, defaultProvider = 'demo-catalog') { this.repository = repository; this.providers = providers; this.defaultProvider = defaultProvider }
  async search(query, options = {}) {
    const provider = this.providers.find(x => x.id === (options.providerId || this.defaultProvider))
    if (!provider) throw new ApiError('INVALID_REQUEST', 'Неизвестный каталог.', 400)
    const result = await this.repository.importBundle(provider.id, await provider.search(query, options))
    const matches = result.matches || Object.fromEntries(['artists','tracks','releases'].map(kind => [kind,result[kind].map(x => x.id)]))
    return { ...result, matches }
  }
  async get(kind, id, { signal, fetchFresh = true } = {}) {
    let entity = await this.repository.get(kind, id)
    if (!entity) throw new ApiError('NOT_FOUND', 'Не найдено в каталоге.', 404)
    if (fetchFresh && !entity.complete) {
      const reference = entity.externalReferences?.[0], provider = this.providers.find(p => p.id === reference?.providerId)
      if (provider && provider.id !== 'demo-catalog') {
        await this.repository.importBundle(provider.id, await provider.get(kind, reference.externalId, { signal }))
        entity = await this.repository.get(kind, id)
      }
    }
    const bundle = { artists: [], releases: [], tracks: [] }, seen = new Set()
    const add = async (entityKind, entityId) => {
      if (!entityId || seen.has(entityId)) return; seen.add(entityId)
      const item = await this.repository.get(entityKind, entityId); if (!item) return
      bundle[entityKind].push(item)
      for (const artistId of item.artistIds || []) await add('artists', artistId)
      if (item.releaseId) await add('releases', item.releaseId)
      for (const trackId of item.trackIds || []) await add('tracks', trackId)
      for (const releaseId of item.releaseIds || []) await add('releases', releaseId)
    }
    await add(kind, id); return { entity, ...bundle }
  }
}

export class PlaybackService {
  constructor(repository, providers, { clock = Date.now } = {}) { this.repository = repository; this.providers = providers; this.clock = clock; this.cache = new Map() }
  async resolve(trackId, { preferredProviderId, signal, refresh = false } = {}) {
    const track = await this.repository.get('tracks', trackId)
    if (!track) throw new ApiError('NOT_FOUND', 'Запись не найдена.', 404)
    const providers = this.providers.filter(p => !preferredProviderId || p.id === preferredProviderId)
    if (!providers.length) throw new ApiError('SOURCE_UNAVAILABLE', 'Этот источник не подключён.', 503)
    const key = JSON.stringify([trackId, preferredProviderId || 'auto'])
    const cached = this.cache.get(key)
    if (!refresh && cached?.expiresAt > this.clock() + 10000) return { ...cached }
    this.cache.delete(key)
    const names = await Promise.all(track.artistIds.map(async id => (await this.repository.get('artists', id))?.name))
    const recording = { ...track, artist: names.filter(Boolean).join(', '), artistNames: names.filter(Boolean) }
    let unavailable = null
    for (const provider of providers) {
      try {
        const candidate = selectCandidate(recording, await provider.findCandidates(recording, { signal }), provider.id)
        if (!candidate) continue
        const resource = { ...await provider.resolve(candidate, { signal }), trackId, providerId: provider.id }
        if (resource.expiresAt <= this.clock() + 5000) throw new ApiError('RESOURCE_EXPIRED', 'Ссылка уже истекла.', 502, true)
        if (this.cache.size >= 500) this.cache.delete(this.cache.keys().next().value)
        this.cache.set(key, resource); return { ...resource }
      } catch (error) { if (signal?.aborted || error.name === 'AbortError') throw error; unavailable = error }
    }
    if (unavailable) throw unavailable
    throw new ApiError('NO_MATCH', 'Подходящий вариант этой записи пока не найден.', 404)
  }
}
