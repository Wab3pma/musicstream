import { spawn } from 'node:child_process'
import { ApiError, abortError, WorkQueue } from '../errors.js'

const videoIdPattern = /^[\w-]{11}$/
export class YtDlpRunner {
  constructor({ binary = 'yt-dlp', concurrency = 2, timeoutMs = 25000, spawnProcess = spawn } = {}) { this.binary = binary; this.timeoutMs = timeoutMs; this.spawn = spawnProcess; this.queue = new WorkQueue({ concurrency, maxPending: 8 }) }
  json(args, { signal } = {}) {
    return this.queue.run(() => new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(abortError())
      let child, timer, output = '', diagnostic = '', settled = false
      const finish = (error, data) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); error ? reject(error) : resolve(data) }
      const abort = () => { child?.kill(); finish(abortError()) }
      try {
        child = this.spawn(this.binary, ['--ignore-config', '--no-warnings', '--js-runtimes', 'node', '--socket-timeout', '12', '--retries', '1', ...args], { shell: false, windowsHide: true, stdio: ['ignore','pipe','pipe'] })
        child.stdout.on('data', chunk => { output += chunk; if (Buffer.byteLength(output) > 8 * 1024 * 1024) { child.kill(); finish(new ApiError('SOURCE_UNAVAILABLE', 'Источник вернул слишком большой ответ.', 502, true)) } })
        // Drain stderr without sending upstream cookies, URLs or diagnostics to clients.
        child.stderr.on('data',chunk=>{diagnostic=(diagnostic+chunk).slice(-4096)})
        child.on('error', () => finish(new ApiError('SOURCE_UNAVAILABLE', 'Не удалось запустить аудиоисточник.', 503, true)))
        child.on('close', code => { if (settled) return; if (code !== 0) return finish(/429|not a bot|confirm.*sign|Sign in to confirm/i.test(diagnostic)?new ApiError('SOURCE_AUTH_REQUIRED','Источник требует входа. Доступна резервная видеоверсия.',503,true):new ApiError('SOURCE_UNAVAILABLE', 'Аудиоисточник временно недоступен.', 502, true)); try { finish(null, JSON.parse(output)) } catch { finish(new ApiError('SOURCE_UNAVAILABLE', 'Некорректный ответ аудиоисточника.', 502, true)) } })
        signal?.addEventListener('abort', abort, { once: true })
        timer = setTimeout(() => { child.kill(); finish(new ApiError('SOURCE_UNAVAILABLE', 'Источник не ответил вовремя.', 504, true)) }, this.timeoutMs)
      } catch { finish(new ApiError('SOURCE_UNAVAILABLE', 'Не удалось запустить аудиоисточник.', 503, true)) }
    }), signal)
  }
}
const versionOf = text => /\blive\b|концерт/i.test(text) ? 'live' : /remix|ремикс/i.test(text) ? 'remix' : /acoustic|акуст/i.test(text) ? 'acoustic' : /instrumental/i.test(text) ? 'instrumental' : 'studio'
export class YtDlpAudioProvider {
  id = 'youtube-ytdlp'
  capabilities = { seek: true, download: true, refresh: true }
  constructor({ runner = new YtDlpRunner(),client } = {}) { this.runner = runner; this.client=client;this.candidateCache = new Map() }
  async findCandidates(track, context) {
    if (context.signal?.aborted) throw abortError()
    if(track.available===false)return[]
    const direct=track.externalReferences?.find(ref=>ref.providerId==='youtube'&&videoIdPattern.test(ref.externalId))
    if(direct)return[{providerId:this.id,externalId:direct.externalId,canonicalTrackId:track.id,title:track.title,artist:track.artist,durationMs:track.durationMs,version:track.version,embeddable:track.embeddable!==false}]
    const key = JSON.stringify([track.artist,track.title]), cached = this.candidateCache.get(key)
    if (cached?.expiresAt > Date.now()) return structuredClone(cached.candidates)
    if(this.client){const candidates=(await this.client.candidates(track,context)).map(candidate=>({...candidate,providerId:this.id}));this.candidateCache.set(key,{candidates,expiresAt:Date.now()+120000});return candidates}
    const data = await this.runner.json(['--dump-single-json', '--skip-download', '--playlist-end', '3', '--', `ytsearch3:${track.artist} ${track.title} audio`], context)
    const candidates = (data.entries || []).filter(entry => videoIdPattern.test(entry.id) && entry.track && (entry.artist || entry.artists?.length) && Number(entry.duration) > 0).map(entry => ({
      providerId: this.id, externalId: entry.id, title: entry.track, artist: entry.artist || entry.artists.join(', '), artistNames: entry.artists || [entry.artist], durationMs: Math.round(entry.duration * 1000), version: versionOf(`${entry.title} ${entry.track}`),
    }))
    if (this.candidateCache.size >= 100) this.candidateCache.delete(this.candidateCache.keys().next().value)
    this.candidateCache.set(key,{ candidates,expiresAt:Date.now()+120000 }); return structuredClone(candidates)
  }
  async resolve(candidate, context) {
    if (!videoIdPattern.test(candidate.externalId)) throw new ApiError('NO_MATCH', 'Подходящая запись не найдена.', 404)
    let data,lastError
    // Preserve the working v1 client selection. Some recordings expose sound
    // only inside a progressive MP4; HTMLAudioElement can play that sound.
    for(const clientArgs of [['--extractor-args','youtube:player_client=android,web'],[]]){
      try{data=await this.runner.json(['--dump-single-json','--skip-download','--no-playlist',...clientArgs,'-f','bestaudio/best','--',`https://www.youtube.com/watch?v=${candidate.externalId}`],context);break}
      catch(error){if(context.signal?.aborted||error.name==='AbortError')throw error;lastError=error}
    }
    if(!data)throw lastError
    let url
    try { url = new URL(data.url) } catch { throw new ApiError('SOURCE_UNAVAILABLE', 'Источник не предоставил аудио.', 502, true) }
    if (data.id && data.id !== candidate.externalId) throw new ApiError('NO_MATCH','Источник вернул другую запись.',502)
    if (url.protocol !== 'https:' || !data.acodec || data.acodec === 'none' || !['m4a','mp4','webm','ogg'].includes(data.ext)) throw new ApiError('SOURCE_UNAVAILABLE', 'Источник не предоставил подходящий аудиоформат.', 502)
    const containsVideo=!!data.vcodec&&data.vcodec!=='none'
    if(containsVideo&&!['mp4','webm'].includes(data.ext))throw new ApiError('SOURCE_UNAVAILABLE','Источник вернул неподходящий контейнер.',502)
    const expires = Number(url.searchParams.get('expire')) * 1000
    const expiresAt = Math.min(Date.now() + 300000, Number.isFinite(expires) && expires > 0 ? expires - 30000 : Date.now() + 60000)
    if (expiresAt <= Date.now() + 5000) throw new ApiError('RESOURCE_EXPIRED', 'Ссылка источника уже истекла. Попробуй ещё раз.', 502, true)
    const container=data.ext==='m4a'?'mp4':data.ext
    return {kind:'audio',providerId: this.id, url: url.href, mimeType:`${containsVideo?'video':'audio'}/${container}`,containsVideo,codec:data.acodec,expiresAt,seekable:true,downloadable:true}
  }
}
