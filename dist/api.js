export class MusicStreamApi {
  constructor(baseUrl, fetcher = globalThis.fetch.bind(globalThis)) { this.baseUrl = baseUrl.replace(/\/$/, ''); this.fetcher = fetcher }
  async request(path, { signal, body, ...options } = {}) {
    let response
    try { response = await this.fetcher(`${this.baseUrl}${path}`, { ...options, signal, credentials:'include',headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }) }
    catch(error) { if (error.name === 'AbortError') throw error; throw new Error('Не удалось связаться с MusicStream. Попробуй ещё раз.') }
    let data
    try { data = await response.json() } catch { throw new Error('Сервис вернул некорректный ответ.') }
    if (!response.ok) { const error = new Error(data.message || 'Не удалось связаться с сервисом.'); error.code = data.code; error.retryable = data.retryable; throw error }
    return data
  }
  search(query, { type = 'all', signal,providerId,cursor } = {}) { return this.request(`/search?${new URLSearchParams({ q: query, type,...(providerId?{providerId}:{}),...(cursor?{cursor}:{}) })}`, { signal }) }
  get(kind,id,options) { return this.request(`/${kind}/${encodeURIComponent(id)}`,options) }
  bootstrap() { return this.request('/bootstrap') }
  hydrate(ids) { return this.request('/catalog/hydrate', { method: 'POST', body: { ids: [...new Set(ids)].slice(0,200) } }) }
  resolve(trackId, { preferredProviderId, signal, refresh = false } = {}) { return this.request(`/playback/${refresh ? 'refresh' : 'resolve'}`, { method: 'POST', signal, body: { trackId, ...(preferredProviderId && preferredProviderId !== 'auto' ? { preferredProviderId } : {}) } }) }
}

export class ServerAudioProvider {
  id = 'musicstream-api'
  capabilities = { seek: true, download: false, refresh: true }
  constructor(api) { this.api = api }
  async findCandidates(track, context) {
    if (context.signal?.aborted) throw new DOMException('Aborted','AbortError')
    // Matching belongs to the server. The browser never invents a source ID.
    return [{ providerId: this.id, canonicalTrackId: track.id, version: track.version, preferredProviderId: context.preferredProviderId, refresh: context.refresh }]
  }
  async resolve(candidate, { signal } = {}) {
    const result = await this.api.resolve(candidate.canonicalTrackId, { preferredProviderId: candidate.preferredProviderId, signal, refresh: candidate.refresh })
    if (result.trackId !== candidate.canonicalTrackId) throw new Error('Источник вернул другую запись.')
    if (result.expiresAt <= Date.now()) throw new Error('Ссылка на аудио истекла. Попробуй ещё раз.')
    return result
  }
}
