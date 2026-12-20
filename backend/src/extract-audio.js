import {spawn} from 'node:child_process'
import {Readable} from 'node:stream'
import {ApiError,abortError,WorkQueue} from './errors.js'

const queue=new WorkQueue({concurrency:2,maxPending:4})

// Only downloads need demuxing. Playback uses the native audio element, which
// reads the audio track of the original MP4 and retains efficient byte seeking.
export function extractAudio(response,{signal,spawnProcess=spawn,timeoutMs=60000}={}){
  const webm=response.headers.get('content-type')?.includes('webm')
  const child=spawnProcess('ffmpeg',['-hide_banner','-loglevel','error','-i','pipe:0','-map','0:a:0','-vn','-c:a','copy',
    ...(webm?['-f','webm']:['-f','mp4','-movflags','empty_moov+frag_keyframe','-frag_duration','1000000']),'pipe:1'],
    {shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']})
  const input=Readable.fromWeb(response.body)
  let failure,finished=false,timer
  const stop=error=>{failure=error;input.destroy();child.kill()}
  const aborted=()=>stop(abortError())
  const completion=new Promise((resolve,reject)=>{
    child.once('error',()=>{failure=new ApiError('SOURCE_UNAVAILABLE','Не удалось подготовить аудиофайл.',503,true);reject(failure)})
    child.once('close',code=>{finished=true;clearTimeout(timer);signal?.removeEventListener('abort',aborted);input.destroy();failure||code!==0?reject(failure||new ApiError('SOURCE_UNAVAILABLE','Не удалось извлечь звук из записи. Попробуй ещё раз.',502,true)):resolve()})
  })
  completion.catch(()=>{})
  input.once('error',()=>stop(new ApiError('SOURCE_UNAVAILABLE','Передача записи прервалась. Попробуй ещё раз.',502,true)))
  child.stdin.on('error',()=>{})
  child.stderr.resume()
  signal?.addEventListener('abort',aborted,{once:true})
  timer=setTimeout(()=>stop(new ApiError('SOURCE_UNAVAILABLE','Подготовка аудио заняла слишком много времени.',504,true)),timeoutMs)
  if(signal?.aborted)aborted();else input.pipe(child.stdin)
  const output=Readable.from((async function*(){try{for await(const chunk of child.stdout)yield chunk;await completion}finally{if(!finished)stop(failure||abortError())}})())
  output.once('close',()=>{if(!finished)stop(failure||abortError())})
  return output
}

export function queueAudioDownload(task,signal){return queue.run(task,signal)}
