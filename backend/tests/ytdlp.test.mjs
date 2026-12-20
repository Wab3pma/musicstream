import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { YtDlpRunner, YtDlpAudioProvider } from '../src/providers/ytdlp.js'

const child = () => { const process = new EventEmitter(); process.stdout=new PassThrough();process.stderr=new PassThrough();process.killed=false;process.kill=()=>{process.killed=true};return process }
test('yt-dlp uses argument arrays without a shell and propagates cancellation to the process',async()=>{
  let proc,args,options
  const runner=new YtDlpRunner({spawnProcess:(binary,actual,opts)=>{args=actual;options=opts;proc=child();return proc}})
  const controller=new AbortController();const task=runner.json(['--','ytsearch1:Signal; echo example'],{signal:controller.signal})
  await new Promise(resolve=>setImmediate(resolve));assert.equal(options.shell,false);assert.equal(options.windowsHide,true);assert.equal(args.at(-1),'ytsearch1:Signal; echo example')
  controller.abort();await assert.rejects(task,e=>e.name==='AbortError');assert.equal(proc.killed,true)
})
test('yt-dlp timeout kills work and returns a recoverable error',async()=>{
  const proc=child();const runner=new YtDlpRunner({timeoutMs:10,spawnProcess:()=>proc})
  await assert.rejects(runner.json(['--','https://example.invalid']),e=>e.code==='SOURCE_UNAVAILABLE'&&e.statusCode===504)
  assert.equal(proc.killed,true)
})
test('yt-dlp does not infer recording metadata from a generic video title',async()=>{
  const provider=new YtDlpAudioProvider({runner:{json:async()=>({entries:[{id:'abcdefghijk',title:'Test Artist - Signal (Official Video)',duration:180},{id:'abcdefghij2',title:'Signal',track:'Signal',artist:'Test Artist',duration:180}]})}})
  const candidates=await provider.findCandidates({title:'Signal',artist:'Test Artist'},{})
  assert.equal(candidates.length,1);assert.equal(candidates[0].externalId,'abcdefghij2');assert.equal(candidates[0].canonicalTrackId,undefined)
})
test('yt-dlp uses upstream expiration and rejects expired media or media without sound',async()=>{
  let payload={url:`https://cdn.invalid/audio?expire=${Math.floor(Date.now()/1000)+120}`,vcodec:'none',acodec:'opus',ext:'webm'}
  const provider=new YtDlpAudioProvider({runner:{json:async()=>payload}})
  const result=await provider.resolve({externalId:'abcdefghijk'},{})
  assert.ok(result.expiresAt<Date.now()+100000);assert.equal(result.mimeType,'audio/webm')
  payload={...payload,url:'https://cdn.invalid/audio?expire=100'}
  await assert.rejects(provider.resolve({externalId:'abcdefghijk'},{}),e=>e.code==='RESOURCE_EXPIRED')
  payload={...payload,acodec:'none',vcodec:'h264'}
  await assert.rejects(provider.resolve({externalId:'abcdefghijk'},{}),e=>e.code==='SOURCE_UNAVAILABLE')
})

test('the v1 client selection can play sound inside progressive MP4 instead of requiring an audio-only format',async()=>{
  let args
  const provider=new YtDlpAudioProvider({runner:{json:async actual=>{args=actual;return{id:'abcdefghijk',url:'https://r1.googlevideo.com/media',ext:'mp4',vcodec:'avc1.42001E',acodec:'mp4a.40.2'}}}})
  const resource=await provider.resolve({externalId:'abcdefghijk'},{})
  assert.ok(args.includes('youtube:player_client=android,web'));assert.equal(args[args.indexOf('-f')+1],'bestaudio/best')
  assert.equal(resource.kind,'audio');assert.equal(resource.mimeType,'video/mp4');assert.equal(resource.containsVideo,true)
})

test('a failed client profile retries the same recording and a blocked recording does not disable other music',async()=>{
  const calls=[]
  const runner={json:async args=>{calls.push(args);if(args.at(-1).endsWith('blocked0001'))throw Object.assign(new Error('blocked'),{code:'SOURCE_AUTH_REQUIRED'});if(args.includes('--extractor-args'))throw Object.assign(new Error('profile unavailable'),{code:'SOURCE_UNAVAILABLE'});return{url:'https://r1.googlevideo.com/audio',ext:'m4a',vcodec:'none',acodec:'mp4a.40.2'}}}
  const provider=new YtDlpAudioProvider({runner})
  await assert.rejects(provider.resolve({externalId:'blocked0001'},{}),e=>e.code==='SOURCE_AUTH_REQUIRED')
  const result=await provider.resolve({externalId:'working0001'},{})
  assert.equal(result.containsVideo,false);assert.equal(calls.length,4);assert.ok(calls.slice(2).every(args=>args.at(-1).endsWith('working0001')))
})
