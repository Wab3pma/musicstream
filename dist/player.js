import { QueueModel, DemoAudioProvider, selectCandidate } from './domain.js'
import { getTrack, artistNames, coverForTrack, apiClient } from './data.js'
import { ServerAudioProvider } from './api.js'
import {UnifiedMedia} from './media.js'
import {offlineStore} from './offline.js'

export class MusicPlayer extends EventTarget {
  constructor() {
    super(); this.queue = new QueueModel(); this.audio = new UnifiedMedia(); this.audio.preload = 'metadata'
    this.audio.volume = 0.65; this.providers = apiClient ? [new ServerAudioProvider(apiClient)] : [new DemoAudioProvider(), new DemoAudioProvider('demo-alternate')]
    this.preferredProvider = apiClient ? 'auto' : 'demo-primary'; this.resource = null; this.controller = null; this.generation = 0;this.offlineOwnerId='guest';this.offlineUrl=null
    this.state = { status: 'idle', position: 0, duration: 0, error: null, listenedSeconds: 0 }
    this.lastTime = 0; this.recorded = false
    this.audio.addEventListener('timeupdate', () => {
      const delta = this.audio.currentTime - this.lastTime
      if (!this.audio.paused && delta > 0 && delta < 2) this.state.listenedSeconds += delta
      this.lastTime = this.audio.currentTime; this.state.position = this.audio.currentTime
      if (!this.recorded && this.state.listenedSeconds >= 10) { this.recorded = true; this.dispatchEvent(new CustomEvent('listen', { detail: { trackId: this.queue.currentId, listenedAt: Date.now(), listenedSeconds: this.state.listenedSeconds } })) }
      this.emit('time')
    })
    this.audio.addEventListener('loadedmetadata', () => { if(this.audio.duration>0)this.state.duration = this.audio.duration; this.emit() })
    this.audio.addEventListener('playing', () => { this.setStatus('playing'); this.updateMedia() })
    this.audio.addEventListener('pause', () => { if (this.state.status === 'playing') this.setStatus('paused'); this.updateMedia() })
    this.audio.addEventListener('waiting', () => { if (!this.audio.paused) this.setStatus('loading') })
    this.audio.addEventListener('ended', () => { if (this.queue.advance({ natural: true })) this.loadCurrent(); else this.setStatus('ended') })
    this.audio.addEventListener('error', () => { if (this.audio.getAttribute('src')&&!this.tryVideoFallback()) this.fail(this.audio.lastErrorMessage||'Не удалось загрузить аудио. Попробуй ещё раз.') })
    if ('mediaSession' in navigator) {
      const actions = { play: () => this.resume(), pause: () => this.pause(), nexttrack: () => this.next(), previoustrack: () => this.prev(), seekto: e => this.seek(e.seekTime ?? 0) }
      for (const [key, fn] of Object.entries(actions)) { try { navigator.mediaSession.setActionHandler(key, fn) } catch {} }
    }
  }
  get track() { return getTrack(this.queue.currentId) }
  emit(type = 'change') { this.dispatchEvent(new Event(type)) }
  setStatus(status) { this.state.status = status; this.emit() }
  fail(message) { this.state.error = message; this.setStatus('error') }
  async playList(ids, index = 0) { this.queue.replace(ids.filter(id => getTrack(id)), index); await this.loadCurrent() }
  tryVideoFallback(){
    if(!apiClient||this.preferredProvider!=='auto'||this.resource?.providerId!=='youtube-ytdlp')return false
    this.loadCurrent({position:this.state.position,autoplay:true,preserveListen:true,fallbackProvider:'youtube-embed'})
    return true
  }
  async loadCurrent({ position = 0, autoplay = true, refresh = false, preserveListen = false, fallbackProvider } = {}) {
    this.controller?.abort(); const controller = new AbortController(); this.controller = controller
    const generation = ++this.generation
    const priorListened = preserveListen ? this.state.listenedSeconds : 0, priorRecorded = preserveListen && this.recorded
    this.audio.pause(); this.audio.removeAttribute('src'); this.audio.load(); this.resource = null
    if(this.offlineUrl){URL.revokeObjectURL(this.offlineUrl);this.offlineUrl=null}
    const track = this.track
    this.state = { status: track ? 'resolving' : 'idle', position: 0, duration: track ? track.durationMs / 1000 : 0, error: null, listenedSeconds: 0 }
    this.state.listenedSeconds = priorListened; this.lastTime = 0; this.recorded = priorRecorded; this.emit()
    if (!track) return
    try {
      const context = { signal: controller.signal, preferredProviderId: fallbackProvider||this.preferredProvider, refresh }
      let resource
      if(this.preferredProvider==='auto'||navigator.onLine===false)try{resource=await offlineStore.resource(track.id,this.offlineOwnerId)}catch{}
      if(!resource){
        if(navigator.onLine===false)throw new Error('Эта запись не сохранена на устройстве. Подключись к сети или открой загрузки.')
        const candidates = (await Promise.all(this.providers.map(p => p.findCandidates(track, context)))).flat()
        const candidate = selectCandidate(track, candidates, this.preferredProvider)
        if (!candidate) throw new Error('Эта запись пока недоступна. Выбери другой трек.')
        const provider = this.providers.find(p => p.id === candidate.providerId)
        resource = await provider.resolve(candidate, context)
      }
      if (generation !== this.generation || controller.signal.aborted) {if(resource.providerId==='offline')URL.revokeObjectURL(resource.url);return}
      if(resource.providerId==='offline')this.offlineUrl=resource.url
      this.resource = resource; this.setStatus('loading');await this.audio.attachResource(resource,controller.signal)
      if(generation!==this.generation||controller.signal.aborted)return
      if (position) {this.audio.addEventListener('loadedmetadata', () => { if (generation === this.generation) this.seek(position) }, { once: true });if(this.audio.duration>0)this.seek(position)}
      this.audio.load()
      if (autoplay) await this.audio.play()
      else this.setStatus('paused')
    } catch (error) {
      if (generation !== this.generation || error.name === 'AbortError') return
      if (error.name === 'NotAllowedError') { this.state.error = 'Нажми воспроизведение, чтобы начать.'; this.setStatus('paused') }
      else if(!this.tryVideoFallback())this.fail(error.message || 'Не удалось начать воспроизведение.')
    }
  }
  async resume() {
    if (!this.track) return
    if (this.state.status === 'resolving' || this.state.status === 'loading') return
    if (!this.audio.src || this.state.status === 'error' || (this.resource?.expiresAt ?? 0) <= Date.now()) return this.loadCurrent({ position: this.audio.currentTime, refresh: true, preserveListen: true })
    if (this.audio.ended) this.seek(0)
    try { await this.audio.play() } catch (e) { this.fail(e.message) }
  }
  pause() {
    if (this.state.status === 'resolving'||this.state.status==='loading') { this.controller?.abort(); this.generation++; this.setStatus('paused') }
    this.audio.pause()
    if (this.track) this.setStatus('paused')
  }
  toggle() { ['playing', 'resolving', 'loading'].includes(this.state.status) ? this.pause() : this.resume() }
  next() { if (this.queue.advance()) this.loadCurrent(); else { this.audio.pause(); this.setStatus('ended') } }
  prev() { if (this.audio.currentTime > 3) return this.seek(0); if (this.queue.index > 0) { this.queue.index--; this.loadCurrent() } else this.seek(0) }
  seek(value) { if (!Number.isFinite(this.audio.duration)) return; this.audio.currentTime = Math.max(0, Math.min(value, this.audio.duration)); this.lastTime = this.audio.currentTime; this.state.position = this.audio.currentTime; this.emit('time') }
  setVolume(value) { this.audio.volume = Math.max(0, Math.min(1, value)); this.emit() }
  addNext(id) { this.queue.insertNext(id); this.emit() }
  addLast(id) { this.queue.append(id); this.emit() }
  remove(index) { const active = index === this.queue.index; this.queue.remove(index); active ? this.loadCurrent() : this.emit() }
  move(from, to) { this.queue.move(from, to); this.emit() }
  select(index) { if (index < 0 || index >= this.queue.items.length) return; this.queue.index = index; this.loadCurrent() }
  async changeSource(providerId) { this.preferredProvider = providerId; if (this.track) await this.loadCurrent({ position: this.audio.currentTime, autoplay: this.state.status === 'playing', preserveListen: true }) }
  updateMedia() {
    if (!('mediaSession' in navigator) || !this.track) return
    navigator.mediaSession.metadata = new MediaMetadata({ title: this.track.title, artist: artistNames(this.track), artwork: [{ src: new URL(coverForTrack(this.track), location.href).href, type: 'image/svg+xml' }] })
    navigator.mediaSession.playbackState = this.audio.paused ? 'paused' : 'playing'
  }
}
