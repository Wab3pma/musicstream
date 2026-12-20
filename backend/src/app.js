import Fastify from 'fastify'
import cors from '@fastify/cors'
import rateLimit from '@fastify/rate-limit'
import { fileURLToPath } from 'node:url'
import { FileCatalogRepository, PostgresCatalogRepository } from './repository.js'
import { DemoMetadataProvider, DemoServerAudioProvider } from './providers/demo.js'
import { MusicBrainzProvider } from './providers/musicbrainz.js'
import { YtDlpAudioProvider, YtDlpRunner } from './providers/ytdlp.js'
import { CatalogService, PlaybackService } from './services.js'
import { ApiError } from './errors.js'
import { sendFile } from './http-files.js'
import { AccountRepository,accountRoutes } from './accounts.js'
import {YouTubeClient,YouTubeMetadataProvider,YouTubeEmbedProvider,youtubeBundle} from './providers/youtube.js'
import {LyricsService} from './lyrics.js'
import {RadioService} from './radio.js'
import {downloadRoutes} from './downloads.js'
import { artists, releases, tracks, editorialPlaylists } from '../../dist/demo-data.js'

const distRoot = fileURLToPath(new URL('../../dist/', import.meta.url))
const idSchema = { type: 'string', pattern: '^(trk|art|rel)_[a-zA-Z0-9_-]+$', maxLength: 100 }
const bodySchema = (properties, required) => ({ type: 'object', additionalProperties: false, properties, required })
export async function buildApp(options = {}) {
  const env = options.env || process.env
  const app = Fastify({ logger: options.logger ?? false, bodyLimit: 1048576 })
  await app.register(cors, { origin: env.FRONTEND_URL ? env.FRONTEND_URL.split(',') : false,credentials:true })
  await app.register(rateLimit, { max: 120, timeWindow: '1 minute',allowList:request=>!request.url.startsWith('/api/') })
  const repository = options.repository || (env.DATABASE_URL ? new PostgresCatalogRepository(env.DATABASE_URL) : new FileCatalogRepository(fileURLToPath(new URL('../.data/catalog.json', import.meta.url))))
  await repository.open()
  await repository.importBundle('demo-catalog', { artists: artists.map(x => ({ ...x, complete: true })), releases: releases.map(x => ({ ...x, complete: true })), tracks: tracks.map(x => ({ ...x, complete: true })) })
  const youtubeClient=env.YOUTUBE_API_KEY?new YouTubeClient({apiKey:env.YOUTUBE_API_KEY,region:env.MUSIC_REGION||'US'}):null
  const finder=new YtDlpAudioProvider({runner:new YtDlpRunner({binary:env.YTDLP_BINARY||'yt-dlp'}),client:youtubeClient})
  const metadata = options.metadataProviders || [new DemoMetadataProvider(), new MusicBrainzProvider({ userAgent: env.MUSICBRAINZ_USER_AGENT }),...(youtubeClient?[new YouTubeMetadataProvider(youtubeClient)]:[])]
  const audio = options.audioProviders || [new DemoServerAudioProvider(), new DemoServerAudioProvider('demo-alternate'), ...(env.ENABLE_YTDLP === 'true' ? [finder] : []),...(youtubeClient?[new YouTubeEmbedProvider(finder)]:[])]
  const defaultProvider = env.CATALOG_PROVIDER === 'musicbrainz' ? 'musicbrainz' : 'demo-catalog'
  const catalog = new CatalogService(repository, metadata, defaultProvider), playback = new PlaybackService(repository, audio)
  const accounts=new AccountRepository(repository)
  await accounts.open()
  const lyrics=new LyricsService(repository),radio=new RadioService(repository,youtubeClient)
  app.decorate('services', { repository, catalog, playback,accounts,youtubeClient,lyrics,radio })
  app.addHook('onClose', async () => {await accounts.close();await repository.close()})
  app.addHook('onRequest', async (request, reply) => {
    const controller = new AbortController(); request.operationSignal = controller.signal
    request.raw.once('aborted', () => controller.abort())
    reply.raw.once('close', () => { if (!reply.raw.writableEnded) controller.abort() })
  })
  app.setErrorHandler((error, request, reply) => {
    if (request.operationSignal?.aborted) return reply.code(499).send({ code: 'CANCELLED', message: 'Запрос отменён.', retryable: true })
    if (error.validation) return reply.code(400).send({ code: 'INVALID_REQUEST', message: 'Проверь параметры запроса.', retryable: false })
    if (error.statusCode === 429) return reply.code(429).send({ code: 'RATE_LIMITED', message: 'Слишком много запросов. Попробуй позже.', retryable: true })
    if (error instanceof ApiError) return reply.code(error.statusCode).send({ code: error.code, message: error.message, retryable: error.retryable })
    app.log.error({ code: error.code, name: error.name }, 'Unhandled service error')
    return reply.code(500).send({ code: 'INTERNAL_ERROR', message: 'Сервис временно недоступен.', retryable: true })
  })
  await accountRoutes(app,{accounts,catalog,env})
  downloadRoutes(app,{playback,distRoot})
  app.get('/health', async () => ({ status: 'ok', version: 3, storage: env.DATABASE_URL ? 'postgres' : 'local-file' }))
  app.get('/runtime-config.js', async (request, reply) => reply.type('text/javascript').header('Cache-Control','no-store').send(`export const runtime = ${JSON.stringify({ apiBaseUrl: '/api/v2', catalogProvider: defaultProvider,catalogProviders:metadata.map(p=>p.id), audioProviders: audio.map(p => p.id) })}\n`))
  app.get('/api/v2/bootstrap', async request => {
    if(defaultProvider==='demo-catalog')return{artists:await Promise.all(artists.map(x=>repository.get('artists',x.id))),releases:await Promise.all(releases.map(x=>repository.get('releases',x.id))),tracks:await Promise.all(tracks.map(x=>repository.get('tracks',x.id))),editorialPlaylists}
    if(youtubeClient)try{const bundle=await repository.importBundle('youtube',youtubeBundle(await youtubeClient.charts({signal:request.operationSignal}))),featuredTrackIds=bundle.tracks.map(t=>t.id);return{...bundle,featuredTrackIds,editorialPlaylists:[{id:'feed_trending',name:'Популярное на YouTube',subtitle:'Музыкальные записи из текущей подборки YouTube',trackIds:featuredTrackIds}]}}catch{}
    return{artists:[],releases:[],tracks:[],editorialPlaylists:[],featuredTrackIds:[],feedError:true}
  })
  app.get('/api/v2/search', { schema: { querystring: bodySchema({ q: { type: 'string', minLength: 1, maxLength: 200 }, type: { enum: ['all','tracks','releases','artists'], default: 'all' }, cursor: { type: 'string', maxLength: 200 }, providerId: { enum: ['demo-catalog','musicbrainz','youtube'] } }, ['q']) } }, async request => catalog.search(request.query.q, { ...request.query, signal: request.operationSignal }))
  for (const kind of ['artists','tracks','releases']) app.get(`/api/v2/${kind}/:id`, { schema: { params: bodySchema({ id: idSchema }, ['id']) } }, request => catalog.get(kind, request.params.id, { signal: request.operationSignal }))
  app.get('/api/v2/tracks/:id/lyrics',{schema:{params:bodySchema({id:idSchema},['id'])}},request=>lyrics.get(request.params.id,{signal:request.operationSignal}))
  app.get('/api/v2/radio/:id',{schema:{params:bodySchema({id:idSchema},['id']),querystring:bodySchema({exclude:{type:'string',maxLength:12000}},[])}},request=>radio.get(request.params.id,{exclude:(request.query.exclude||'').split(',').filter(Boolean),signal:request.operationSignal}))
  app.post('/api/v2/catalog/hydrate', { schema: { body: bodySchema({ ids: { type: 'array', maxItems: 200, items: idSchema } }, ['ids']) } }, async request => {
    const bundle = { artists: [], releases: [], tracks: [] }, seen = new Set()
    for (const id of request.body.ids) {
      const kind = id.startsWith('trk_') ? 'tracks' : id.startsWith('art_') ? 'artists' : 'releases'
      if (!await repository.get(kind,id)) continue
      // Hydration reads cached canonical data and never waits on an external provider.
      const part = await catalog.get(kind,id,{ fetchFresh: false })
      for (const type of ['artists','tracks','releases']) for (const entity of part[type]) if (!seen.has(entity.id)) { seen.add(entity.id); bundle[type].push(entity) }
    }
    return bundle
  })
  for (const action of ['resolve','refresh']) app.post(`/api/v2/playback/${action}`, { schema: { body: bodySchema({ trackId: idSchema, preferredProviderId: { type: 'string', maxLength: 50 }, providerId: { type: 'string', maxLength: 50 } }, ['trackId']) } }, async (request, reply) => {
    reply.header('Cache-Control','no-store')
    const resource=await playback.resolve(request.body.trackId, { preferredProviderId: request.body.providerId || request.body.preferredProviderId, refresh: action === 'refresh', signal: request.operationSignal })
    return resource.providerId==='youtube-ytdlp'?{...resource,url:`/api/v2/stream/${resource.trackId}`}:resource
  })
  app.get('/api/v2/audio/:file', async (request, reply) => {
    if (!/^demo-[012]\.wav$/.test(request.params.file)) throw new ApiError('NOT_FOUND','Аудио не найдено.',404)
    return sendFile(reply, request, distRoot, `/assets/audio/${request.params.file}`)
  })
  if (options.serveFrontend !== false) app.get('/*', async (request, reply) => {
    const path = new URL(request.url, 'http://local').pathname
    if (path.startsWith('/api/')) return reply.code(404).send({ code: 'NOT_FOUND', message: 'Маршрут не найден.', retryable: false })
    return sendFile(reply,request,distRoot,path === '/' ? '/index.html' : path)
  })
  return app
}
