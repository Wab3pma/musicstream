import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {extractAudio} from '../src/extract-audio.js'

function processStub(){
  const child=new EventEmitter()
  child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough()
  child.kill=()=>{child.killed=true;child.stdout.end();queueMicrotask(()=>child.emit('close',1))}
  return child
}
const media=()=>new Response(new Uint8Array([1,2,3]),{headers:{'content-type':'video/mp4'}})
async function collect(stream){const chunks=[];for await(const chunk of stream)chunks.push(chunk);return Buffer.concat(chunks).toString()}

test('downloads map only the audio track and do not disable TLS or invoke a shell',async()=>{
  const child=processStub();let args,options
  const output=extractAudio(media(),{spawnProcess:(binary,actual,opts)=>{assert.equal(binary,'ffmpeg');args=actual;options=opts;return child}})
  child.stdin.once('finish',()=>{child.stdout.end('sound');queueMicrotask(()=>child.emit('close',0))})
  assert.equal(await collect(output),'sound');assert.equal(options.shell,false);assert.ok(args.includes('-vn'));assert.equal(args[args.indexOf('-map')+1],'0:a:0');assert.equal(args[args.indexOf('-c:a')+1],'copy')
})

test('a failed demux after partial output fails the stream rather than completing a corrupt download',async()=>{
  const child=processStub(),output=extractAudio(media(),{spawnProcess:()=>child})
  child.stdin.once('finish',()=>{child.stdout.end('partial');queueMicrotask(()=>child.emit('close',1))})
  await assert.rejects(collect(output),error=>error.code==='SOURCE_UNAVAILABLE')
})

test('download cancellation terminates ffmpeg and surfaces cancellation',async()=>{
  const child=processStub(),controller=new AbortController(),output=extractAudio(media(),{signal:controller.signal,spawnProcess:()=>child})
  const task=collect(output);controller.abort();await assert.rejects(task,error=>error.name==='AbortError');assert.equal(child.killed,true)
})
