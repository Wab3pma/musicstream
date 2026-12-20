import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import Fastify from 'fastify'
import {Readable} from 'node:stream'
import {fileURLToPath} from 'node:url'
import {FileCatalogRepository} from '../src/repository.js'
import {AccountRepository,hashPassword} from '../src/accounts.js'
import {LyricsService,parseLrc,lyricSignature} from '../src/lyrics.js'
import {RadioService,diverseTracks} from '../src/radio.js'
import {YouTubeMetadataProvider} from '../src/providers/youtube.js'
import {downloadRoutes} from '../src/downloads.js'
import {buildApp} from '../src/app.js'

test('local account, session and operations survive closing and reopening the application',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'musicstream-account-'));t.after(()=>rm(dir,{recursive:true,force:true}))
  const path=join(dir,'catalog.json'),repo=await new FileCatalogRepository(path).open(),accounts=await new AccountRepository(repo).open()
  const user=await accounts.createUser({username:'Local user',email:'local@test.invalid',passwordHash:await hashPassword('example123')})
  const token=await accounts.createSession(user.id),operation={id:'persisted-operation',type:'save-track',trackId:'trk_example',saved:true}
  await accounts.mutateLibrary(user.id,operation);await accounts.close();await repo.close()
  const restored=await new AccountRepository(await new FileCatalogRepository(path).open()).open()
  assert.equal((await restored.userForToken(token)).id,user.id)
  assert.deepEqual((await restored.mutateLibrary(user.id,operation)).library.savedTrackIds,['trk_example'])
  assert.equal((await restored.library(user.id)).revision,1)
  await restored.deleteSession(token);await restored.close()
  assert.equal(await (await new AccountRepository({path}).open()).userForToken(token),null)
})

test('LRC parses repeated timestamps and offsets; lyrics require matching artist, title and duration',async()=>{
  assert.deepEqual(parseLrc('[offset:-500]\n[00:01.25][00:03.000]A test line'),[{timeMs:750,text:'A test line'},{timeMs:2500,text:'A test line'}])
  const repo=await new FileCatalogRepository().open(),bundle=await repo.importBundle('test',{artists:[{id:'a',name:'Test Artist'}],tracks:[{id:'t',title:'Signal',artistIds:['a'],durationMs:180000}]})
  const track=bundle.tracks[0];let duration=180
  const fetcher=async()=>Response.json({id:1,trackName:'Signal',artistName:'Test Artist',duration,syncedLyrics:'[00:01.00]A synthetic test line'})
  const good=await new LyricsService(repo,{fetcher}).get(track.id);assert.equal(good.status,'synced');assert.equal(good.events[0].timeMs,1000)
  duration=240;assert.equal((await new LyricsService(repo,{fetcher}).get(track.id)).status,'not-found')
  assert.deepEqual(lyricSignature({title:'Test Artist - Signal (Official Music Video)',durationMs:180000,externalReferences:[{providerId:'youtube'}]},['Channel VEVO']),{title:'Signal',artist:'Test Artist',duration:180,album:undefined})
})

test('history keeps more than the recent-library window and paginates without losing events',async()=>{
  const accounts=await new AccountRepository({}).open(),user=await accounts.createUser({username:'History user',email:'history@test.invalid',passwordHash:'test-only'})
  for(let n=0;n<205;n++)await accounts.mutateLibrary(user.id,{id:`op_${n}`,type:'listen',trackId:'trk_test',eventId:`event_${String(n).padStart(4,'0')}`,listenedAt:1000+n,listenedSeconds:12})
  assert.equal((await accounts.library(user.id)).library.history.length,200)
  const found=[];let cursor
  do{const page=await accounts.history(user.id,{cursor,limit:50});found.push(...page.items);cursor=page.nextCursor}while(cursor)
  assert.equal(found.length,205);assert.equal(new Set(found.map(e=>e.eventId)).size,205)
  await accounts.mutateLibrary(user.id,{id:'clear_history',type:'clear-history'});assert.equal((await accounts.history(user.id)).items.length,0)
})

test('radio excludes the seed and played tracks and limits repeated artists',async t=>{
  const app=await buildApp({repository:new FileCatalogRepository(),env:{}});t.after(()=>app.close())
  const result=await app.services.radio.get('trk_midnight_1',{exclude:['trk_midnight_2']})
  assert.ok(result.trackIds.length>2);assert.ok(!result.trackIds.includes('trk_midnight_1'));assert.ok(!result.trackIds.includes('trk_midnight_2'))
  const items=[1,2,3,4,5].map(n=>({id:String(n),artistIds:['a']}))
  assert.equal(diverseTracks([...items,...items]).length,3)
})

test('a malformed YouTube URL never searches for an unrelated recording',async()=>{
  let searched=false
  const provider=new YouTubeMetadataProvider({searchVideos:async()=>{searched=true;return{items:[]}},videos:async ids=>ids.map(id=>({id,snippet:{title:'Known video',channelId:'known',channelTitle:'Artist'},contentDetails:{duration:'PT3M'}}))})
  await assert.rejects(provider.search('https://youtube.com/watch?v=dQw4w9WgXc'),e=>e.code==='INVALID_REQUEST');assert.equal(searched,false)
  assert.equal((await provider.search('https://youtu.be/dQw4w9WgXcQ')).tracks[0].id,'dQw4w9WgXcQ')
})

test('audio proxy forwards byte ranges, rejects non-audio responses and refuses arbitrary hosts',async t=>{
  const app=Fastify(),distRoot=fileURLToPath(new URL('../../dist/',import.meta.url));t.after(()=>app.close())
  let url='https://r1.googlevideo.com/videoplayback',mime='audio/mp4',headers
  downloadRoutes(app,{distRoot,playback:{resolve:async()=>({kind:'audio',url,mimeType:'audio/mp4'})},fetcher:async(target,options)=>{headers=options.headers;return new Response(new Uint8Array([1,2,3]),{status:206,headers:{'content-type':mime,'content-range':'bytes 0-2/3','content-length':'3'}})}})
  let response=await app.inject({url:'/api/v2/stream/trk_test',headers:{range:'bytes=0-2'}})
  assert.equal(response.statusCode,206);assert.equal(headers.Range,'bytes=0-2');assert.equal(response.headers['content-range'],'bytes 0-2/3');assert.equal(response.rawPayload.length,3)
  mime='text/html';response=await app.inject('/api/v2/stream/trk_test');assert.equal(response.statusCode,409)
  url='https://localhost/private';response=await app.inject('/api/v2/stream/trk_test');assert.equal(response.statusCode,502)
})

test('demo downloads return a playable WAV with Range; embedded video cannot pretend to be an audio download',async t=>{
  const app=await buildApp({repository:new FileCatalogRepository(),env:{}});t.after(()=>app.close())
  const response=await app.inject({url:'/api/v2/tracks/trk_midnight_1/download',headers:{range:'bytes=0-43'}})
  assert.equal(response.statusCode,206);assert.match(response.headers['content-type'],/^audio\/wav/);assert.equal(response.rawPayload.subarray(0,4).toString(),'RIFF')
  const video=Fastify();t.after(()=>video.close());downloadRoutes(video,{distRoot:'',playback:{resolve:async()=>({kind:'youtube-embed',downloadable:false})}})
  assert.equal((await video.inject('/api/v2/tracks/trk_test/download')).statusCode,409)
})

test('progressive MP4 streams in its real MIME type; downloads remove the video track and upstream length',async t=>{
  const app=Fastify();t.after(()=>app.close());let demuxCalls=0
  downloadRoutes(app,{distRoot:'',playback:{resolve:async()=>({kind:'audio',url:'https://r1.googlevideo.com/media',mimeType:'video/mp4',containsVideo:true})},fetcher:async()=>new Response(new Uint8Array([1,2,3,4]),{status:206,headers:{'content-type':'video/mp4','content-length':'4','content-range':'bytes 0-3/4'}}),remuxer:response=>{demuxCalls++;response.body.cancel();return Readable.from([Buffer.from('audio-only')])}})
  const streamed=await app.inject({url:'/api/v2/stream/trk_test',headers:{range:'bytes=0-3'}})
  assert.equal(streamed.statusCode,206);assert.equal(streamed.headers['content-type'],'video/mp4');assert.equal(demuxCalls,0)
  const downloaded=await app.inject('/api/v2/tracks/trk_test/download')
  assert.equal(downloaded.statusCode,200);assert.equal(downloaded.headers['content-type'],'audio/mp4');assert.equal(downloaded.body,'audio-only');assert.equal(demuxCalls,1);assert.notEqual(downloaded.headers['content-length'],'4');assert.equal(downloaded.headers['content-range'],undefined)
})
