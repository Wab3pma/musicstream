import {ApiError,WorkQueue} from './errors.js'
import {normalize} from '../../dist/domain.js'
export function parseLrc(value){
  const offset=Number(String(value).match(/\[offset:([+-]?\d+)\]/i)?.[1]||0),events=[]
  for(const line of String(value).split(/\r?\n/)){const stamps=[...line.matchAll(/\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g)],text=line.replace(/\[[^\]]*\]/g,'').trim();if(!text)continue;for(const stamp of stamps)events.push({timeMs:Math.max(0,Number(stamp[1])*60000+Number(stamp[2])*1000+Number((stamp[3]||'').padEnd(3,'0'))+offset),text})}
  return events.sort((a,b)=>a.timeMs-b.timeMs)
}
export function lyricSignature(track,artists,release){
  let title=track.title,artist=artists.join(', ')
  if(track.externalReferences?.some(ref=>ref.providerId==='youtube')){
    title=title.replace(/\s*[([]\s*(?:official(?:\s+music)?\s*(?:video|audio)?|lyrics?|hd|4k)[^)\]]*[)\]]/gi,'').trim()
    const parts=title.split(/\s[-–—]\s/);if(parts.length>=2){artist=parts.shift().trim();title=parts.join(' - ').trim()}else artist=artist.replace(/\s-\sTopic$/i,'')
  }
  return{title,artist,album:release?.externalReferences?.some(ref=>ref.providerId==='musicbrainz')?release.title:undefined,duration:Math.round(track.durationMs/1000)}
}
export class LyricsService{
  constructor(repository,{fetcher=fetch}={}){this.repository=repository;this.fetcher=fetcher;this.cache=new Map();this.queue=new WorkQueue({concurrency:3,maxPending:12})}
  async get(trackId,{signal}={}){
    const cached=this.cache.get(trackId);if(cached?.until>Date.now())return cached.data
    const track=await this.repository.get('tracks',trackId);if(!track)throw new ApiError('NOT_FOUND','Запись не найдена.',404)
    if(track.externalReferences?.some(ref=>ref.providerId==='demo-catalog'))return{status:'instrumental',events:[],plainLyrics:null,source:null}
    const artists=await Promise.all(track.artistIds.map(async id=>(await this.repository.get('artists',id))?.name)),release=track.releaseId?await this.repository.get('releases',track.releaseId):null,signature=lyricSignature(track,artists.filter(Boolean),release)
    return this.queue.run(async()=>{
      const url=new URL('https://lrclib.net/api/get');url.searchParams.set('track_name',signature.title);url.searchParams.set('artist_name',signature.artist);if(signature.album)url.searchParams.set('album_name',signature.album);if(signature.duration>0&&signature.duration<=3600)url.searchParams.set('duration',String(signature.duration))
      let response,data
      try{response=await this.fetcher(url,{headers:{'User-Agent':'MusicStream/0.3 (https://github.com/Wab3pma/musicstream)'},signal:signal?AbortSignal.any([signal,AbortSignal.timeout(10000)]):AbortSignal.timeout(10000)});if(response.status!==404&&!response.ok)throw Error();if(response.ok)data=await response.json()}catch(error){if(signal?.aborted)throw error;throw new ApiError('SOURCE_UNAVAILABLE','Сервис текстов временно недоступен.',503,true)}
      let result={status:'not-found',events:[],plainLyrics:null,source:null}
      if(data&&normalize(data.trackName)===normalize(signature.title)&&normalize(data.artistName)===normalize(signature.artist)&&(!signature.duration||Math.abs(data.duration-signature.duration)<=3))result={status:data.instrumental?'instrumental':data.syncedLyrics?'synced':data.plainLyrics?'plain':'not-found',events:data.syncedLyrics?parseLrc(data.syncedLyrics):[],plainLyrics:data.plainLyrics||null,source:'LRCLIB',sourceId:data.id}
      if(this.cache.size>=500)this.cache.delete(this.cache.keys().next().value);this.cache.set(trackId,{data:result,until:Date.now()+(result.status==='not-found'?300000:3600000)});return result
    },signal)
  }
}
