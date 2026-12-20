import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildApp } from '../src/app.js'
import { FileCatalogRepository, PostgresCatalogRepository } from '../src/repository.js'
import { PlaybackService } from '../src/services.js'
import { MusicBrainzProvider } from '../src/providers/musicbrainz.js'
import { WorkQueue } from '../src/errors.js'
import { scoreCandidate } from '../../dist/domain.js'
import { MusicStreamApi, ServerAudioProvider } from '../../dist/api.js'

const metadata = { artists: [{ id: 'external-artist', name: 'Test Artist' }], releases: [{ id: 'external-release', title: 'Test Album', artistIds: ['external-artist'], trackIds: ['external-track'], complete: true }], tracks: [{ id: 'external-track', title: 'Signal', artistIds: ['external-artist'], releaseId: 'external-release', durationMs: 180000, version: 'studio' }] }
async function appFor(t, options = {}) { const app = await buildApp({ repository: new FileCatalogRepository(), env: {}, ...options }); t.after(() => app.close()); return app }

test('file catalog keeps canonical IDs across imports, relationships and process restarts', async t => {
  const dir = await mkdtemp(join(tmpdir(),'musicstream-')); t.after(() => rm(dir,{ recursive: true, force: true }))
  const path = join(dir,'catalog.json'), repo = await new FileCatalogRepository(path).open()
  const [first, second] = await Promise.all([repo.importBundle('test-provider',metadata),repo.importBundle('test-provider',metadata)])
  assert.equal(first.tracks[0].id,second.tracks[0].id); assert.notEqual(first.tracks[0].id,'external-track')
  assert.equal(first.tracks[0].releaseId,first.releases[0].id)
  assert.equal(first.releases[0].trackIds[0],first.tracks[0].id)
  assert.deepEqual(first.tracks[0].artistIds,[first.artists[0].id])
  const reopened = await new FileCatalogRepository(path).open()
  assert.equal((await reopened.importBundle('test-provider',metadata)).tracks[0].id,first.tracks[0].id)
  assert.equal((await reopened.get('tracks',first.tracks[0].id)).externalReferences[0].externalId,'external-track')
})
test('summary refresh does not destroy a fully loaded release', async () => {
  const repo = await new FileCatalogRepository().open(); const first = await repo.importBundle('p',metadata)
  await repo.importBundle('p',{ artists: metadata.artists, releases: [{ ...metadata.releases[0],trackIds:[],complete:false }] })
  assert.deepEqual((await repo.get('releases',first.releases[0].id)).trackIds,[first.tracks[0].id])
})
test('HTTP search, entity and hydration use the same IDs independently of playback',async t => {
  const app = await appFor(t)
  const search = await app.inject('/api/v2/search?q=NOVA'); assert.equal(search.statusCode,200)
  assert.ok(search.json().matches.tracks.includes('trk_midnight_1'))
  const release = await app.inject('/api/v2/releases/rel_midnight'); assert.equal(release.json().entity.trackIds.length,4)
  const hydrated = await app.inject({ method:'POST',url:'/api/v2/catalog/hydrate',payload:{ids:['trk_midnight_1','trk_missing']} })
  assert.equal(hydrated.statusCode,200); assert.ok(hydrated.json().tracks.some(t=>t.id==='trk_midnight_1'))
})
test('resolve, refresh and alternate source retain canonical identity with actual Range audio', async t => {
  const app = await appFor(t)
  const resolve = await app.inject({ method:'POST',url:'/api/v2/playback/resolve',payload:{trackId:'trk_midnight_1'} })
  assert.equal(resolve.statusCode,200); const resource = resolve.json(); assert.equal(resource.trackId,'trk_midnight_1')
  assert.equal(resolve.headers['cache-control'],'no-store')
  const audio = await app.inject({url:resource.url,headers:{range:'bytes=0-99'}})
  assert.equal(audio.statusCode,206); assert.equal(audio.rawPayload.length,100); assert.equal(audio.rawPayload.subarray(0,4).toString(),'RIFF')
  const invalidRange = await app.inject({url:resource.url,headers:{range:'bytes=999999999-'}}); assert.equal(invalidRange.statusCode,416)
  const refresh = await app.inject({method:'POST',url:'/api/v2/playback/refresh',payload:{trackId:'trk_midnight_1',providerId:'demo-alternate'}})
  assert.equal(refresh.json().trackId,resource.trackId); assert.equal(refresh.json().providerId,'demo-alternate')
})
test('unknown recordings, unconfigured sources, unavailable tracks and invalid input are structured errors',async t=>{
  const app = await appFor(t)
  for (const [payload,status,code] of [[{trackId:'trk_missing'},404,'NOT_FOUND'],[{trackId:'trk_blue_4'},404,'NO_MATCH'],[{trackId:'trk_midnight_1',preferredProviderId:'absent'},503,'SOURCE_UNAVAILABLE'],[{trackId:'https://attacker.invalid'},400,'INVALID_REQUEST']]) {
    const result = await app.inject({method:'POST',url:'/api/v2/playback/resolve',payload}); assert.equal(result.statusCode,status); assert.equal(result.json().code,code)
  }
  assert.equal((await app.inject('/api/v2/search?q=')).statusCode,400)
})
test('MusicBrainz adapter maps related entities, caches responses and reports upstream outages',async()=>{
  let calls=0
  const provider = new MusicBrainzProvider({intervalMs:0,fetcher:async()=>{calls++;return new Response(JSON.stringify({count:1,recordings:[{id:'r',title:'Signal',length:180000,'artist-credit':[{artist:{id:'a',name:'Test Artist'}}],releases:[{id:'b',title:'Album'}]}]}),{status:200})}})
  const bundle=await provider.search('Signal',{type:'tracks'}); await provider.search('Signal',{type:'tracks'})
  assert.equal(calls,1); assert.equal(bundle.tracks[0].releaseId,'b'); assert.equal(bundle.artists[0].name,'Test Artist'); assert.deepEqual(bundle.matches.tracks,['r'])
  const down=new MusicBrainzProvider({intervalMs:0,retryDelayMs:0,fetcher:async()=>new Response('{}',{status:503})})
  await assert.rejects(down.search('Signal',{type:'tracks'}),e=>e.code==='CATALOG_UNAVAILABLE'&&e.retryable)
})
test('matching rejects live substitutions and keeps low-confidence metadata unavailable',async()=>{
  const repo=await new FileCatalogRepository().open(); const bundle=await repo.importBundle('p',metadata); const track=bundle.tracks[0]
  const provider={id:'audio',findCandidates:async()=>[{providerId:'audio',externalId:'live',title:'Signal',artist:'Test Artist',durationMs:180000,version:'live'}],resolve:async()=>{throw Error('Must not resolve')}}
  await assert.rejects(new PlaybackService(repo,[provider]).resolve(track.id),e=>e.code==='NO_MATCH')
})
test('release import retains repeated recordings, disc numbers and track positions',async()=>{
  const provider=new MusicBrainzProvider({intervalMs:0,fetcher:async()=>new Response(JSON.stringify({id:'11111111-1111-4111-8111-111111111111',title:'Two discs','artist-credit':[{artist:{id:'artist',name:'Artist'}}],media:[{position:1,tracks:[{position:1,recording:{id:'recording',title:'Signal',length:180000}}]},{position:2,tracks:[{position:3,recording:{id:'recording',title:'Signal',length:180000}}]}]}),{status:200})})
  const bundle=await provider.get('releases','11111111-1111-4111-8111-111111111111')
  const repo=await new FileCatalogRepository().open();const imported=await repo.importBundle(provider.id,bundle)
  const release=imported.releases[0],trackId=imported.tracks[0].id
  assert.deepEqual(release.trackIds,[trackId,trackId]);assert.deepEqual(release.tracks,[{trackId,discNumber:1,position:1},{trackId,discNumber:2,position:3}])
})
test('matching accepts structured featured credits but rejects another primary artist and recording length',()=>{
  const track={title:'Signal',artist:'Test Artist',artistNames:['Test Artist'],durationMs:180000,version:'studio'}
  const candidate={title:'Signal',artist:'Test Artist, Guest',artistNames:['Test Artist','Guest'],durationMs:181000,version:'studio'}
  assert.ok(scoreCandidate(track,candidate)>=.85)
  assert.equal(scoreCandidate(track,{...candidate,artistNames:['Guest','Test Artist']}),0)
  assert.equal(scoreCandidate(track,{...candidate,durationMs:190000}),0)
})
test('playback cache expires and refresh forces a new resource',async()=>{
  const repo=await new FileCatalogRepository().open(); const b=await repo.importBundle('p',metadata);let now=100000,calls=0
  const provider={id:'audio',findCandidates:async()=>[{canonicalTrackId:b.tracks[0].id,version:'studio',providerId:'audio'}],resolve:async()=>({url:`https://audio.invalid/${++calls}`,expiresAt:now+60000})}
  const service=new PlaybackService(repo,[provider],{clock:()=>now})
  const first=await service.resolve(b.tracks[0].id);assert.equal((await service.resolve(b.tracks[0].id)).url,first.url)
  await service.resolve(b.tracks[0].id,{refresh:true});assert.equal(calls,2)
  now+=55000;await service.resolve(b.tracks[0].id);assert.equal(calls,3)
})
test('bounded work queue cancels pending requests and applies backpressure',async()=>{
  const queue=new WorkQueue({concurrency:1,maxPending:1});let finish
  const first=queue.run(()=>new Promise(resolve=>{finish=resolve}));await new Promise(resolve=>setImmediate(resolve))
  const controller=new AbortController(),second=queue.run(()=>assert.fail('Cancelled work ran'),controller.signal)
  await assert.rejects(queue.run(()=>{}),e=>e.code==='RATE_LIMITED')
  controller.abort();await assert.rejects(second,e=>e.name==='AbortError');finish();await first
})
test('HTTP audio adapter rejects a mismatched recording ID',async()=>{
  const api=new MusicStreamApi('/api/v2',async()=>new Response(JSON.stringify({trackId:'trk_wrong',expiresAt:Date.now()+60000}),{status:200}))
  await assert.rejects(new ServerAudioProvider(api).resolve({canonicalTrackId:'trk_expected'}),/другую запись/)
})
test('PostgreSQL migrations, concurrent imports and reopen preserve canonical IDs',{skip:!process.env.TEST_DATABASE_URL},async()=>{
  const repo=await new PostgresCatalogRepository(process.env.TEST_DATABASE_URL).open()
  try {
    const [a,b]=await Promise.all([repo.importBundle('integration-test',metadata),repo.importBundle('integration-test',metadata)])
    assert.equal(a.tracks[0].id,b.tracks[0].id);assert.equal((await repo.get('tracks',a.tracks[0].id)).releaseId,a.releases[0].id)
    const reopened=await new PostgresCatalogRepository(process.env.TEST_DATABASE_URL).open()
    try {assert.equal((await reopened.importBundle('integration-test',metadata)).tracks[0].id,a.tracks[0].id)}finally{await reopened.close()}
  }finally{await repo.close()}
})
