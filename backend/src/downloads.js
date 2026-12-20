import {Readable,Transform} from 'node:stream'
import {ApiError} from './errors.js'
import {sendFile} from './http-files.js'
import {extractAudio,queueAudioDownload} from './extract-audio.js'
const allowedUrl=value=>{const url=new URL(value);if(url.protocol!=='https:'||!url.hostname.endsWith('.googlevideo.com'))throw new ApiError('SOURCE_UNAVAILABLE','Источник не разрешает загрузить этот аудиофайл.',502);return url}
export function downloadRoutes(app,{playback,distRoot,fetcher=fetch,remuxer=extractAudio}){
  const serve=async(request,reply,stream=false)=>{
    const resource=await playback.resolve(request.params.id,{signal:request.operationSignal,...(stream?{preferredProviderId:'youtube-ytdlp'}:{})})
    if(resource.kind==='youtube-embed'||resource.downloadable===false)throw new ApiError('DOWNLOAD_UNSUPPORTED','Эта видеоверсия доступна только онлайн. Выбери аудиоисточник для сохранения.',409)
    reply.header('Cache-Control','no-store')
    if(/^\/api\/v2\/audio\/demo-[012]\.wav$/.test(resource.url))return sendFile(reply,request,distRoot,resource.url.replace('/api/v2/audio/','/assets/audio/'))
    let url=allowedUrl(resource.url),upstream
    for(let redirects=0;redirects<3;redirects++){
      const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),12000)
      try{upstream=await fetcher(url,{redirect:'manual',signal:request.operationSignal?AbortSignal.any([controller.signal,request.operationSignal]):controller.signal,headers:{Range:request.headers.range||'bytes=0-'}})}catch(error){if(request.operationSignal?.aborted)throw error;throw new ApiError('SOURCE_UNAVAILABLE','Аудиоисточник не ответил вовремя. Попробуй ещё раз.',504,true)}finally{clearTimeout(timeout)}
      if([301,302,303,307,308].includes(upstream.status)){const location=upstream.headers.get('location');await upstream.body?.cancel();if(!location)break;url=allowedUrl(new URL(location,url).href);continue}break
    }
    if(!upstream?.ok||!upstream.body)throw new ApiError('SOURCE_UNAVAILABLE','Не удалось загрузить аудио. Попробуй другой источник.',502,true)
    const mime=upstream.headers.get('content-type')||resource.mimeType,length=Number(upstream.headers.get('content-length'))
    const muxed=resource.containsVideo===true&&['video/mp4','video/webm'].includes(mime.split(';')[0])
    if(!mime.startsWith('audio/')&&!muxed||length>128*1024*1024){await upstream.body.cancel();throw new ApiError('DOWNLOAD_UNSUPPORTED','Этот файл не подходит для сохранения.',409)}
    if(muxed&&!stream){
      // Range is meaningful for the original media, not for a freshly demuxed
      // file. Fetch the complete source and let ffmpeg remove its video track.
      if(request.headers.range){await upstream.body.cancel();throw new ApiError('INVALID_REQUEST','Этот аудиофайл загружается целиком.',416)}
      reply.header('Content-Type',mime.includes('webm')?'audio/webm':'audio/mp4')
      return reply.send(remuxer(upstream,{signal:request.operationSignal}))
    }
    reply.header('Content-Type',mime);if(length>0)reply.header('Content-Length',length)
    for(const name of ['content-range','accept-ranges'])if(upstream.headers.has(name))reply.header(name,upstream.headers.get(name))
    reply.code(upstream.status)
    let received=0;const limiter=new Transform({transform(chunk,encoding,callback){received+=chunk.length;callback(received>128*1024*1024?new Error('Audio exceeds download limit'):null,chunk)}})
    const source=Readable.fromWeb(upstream.body);source.on('error',error=>limiter.destroy(error));limiter.on('close',()=>source.destroy());return reply.send(source.pipe(limiter))
  }
  app.get('/api/v2/tracks/:id/download',(request,reply)=>queueAudioDownload(()=>serve(request,reply),request.operationSignal))
  app.get('/api/v2/stream/:id',(request,reply)=>serve(request,reply,true))
}
