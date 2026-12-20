import {ApiError,WorkQueue} from '../errors.js'
import {normalize} from '../../../dist/domain.js'
const videoPattern=/^[\w-]{11}$/
export const recordingVersion=text=>/\blive\b|концерт/i.test(text)?'live':/remix|ремикс|\bmix\b/i.test(text)?'remix':/acoustic|акуст/i.test(text)?'acoustic':/instrumental/i.test(text)?'instrumental':'studio'
export function isoDuration(value){const match=String(value||'').match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/);return match?Math.round(((Number(match[1])||0)*3600+(Number(match[2])||0)*60+(Number(match[3])||0))*1000):0}
export function musicTitle(value,artist){
  let title=String(value||'Сохранённая запись').replace(/\s*[([]\s*(?:official(?:\s+music)?\s*(?:video|audio)?|lyrics?|hd|4k)[^)\]]*[)\]]/gi,'').trim()
  const parts=title.split(/\s[-–—]\s/),name=String(artist||'').replace(/\s-\sTopic$/i,'').replace(/VEVO$/i,'')
  if(parts.length>=2&&normalize(parts[0])===normalize(name))title=parts.slice(1).join(' - ')
  return title||String(value)
}
export function youtubeBundle(videos,channels=[]){
  const bundle={artists:[],releases:[],tracks:[],matches:{artists:[],releases:[],tracks:[]}}
  for(const channel of channels){const s=channel.snippet;bundle.artists.push({id:channel.id,name:s.title,genre:'Канал',bio:s.description||'',imageUrl:s.thumbnails?.medium?.url,complete:false,color:'#9ab7a5',youtubeChannelId:channel.id})}
  for(const video of videos){
    const s=video.snippet||{},channelId=s.channelId||`legacy-name:${normalize(s.channelTitle)}`,artistName=s.channelTitle||'Исполнитель не указан'
    if(!bundle.artists.some(a=>a.id===channelId))bundle.artists.push({id:channelId,name:artistName,genre:'Канал',bio:'',complete:!s.channelId,color:'#9ab7a5',youtubeChannelId:s.channelId})
    const artwork=s.thumbnails?.medium?.url||s.thumbnails?.default?.url||'/assets/covers/catalog.svg',releaseId=`video:${video.id}`
    bundle.releases.push({id:releaseId,title:s.title||'Сохранённая запись',artistIds:[channelId],type:'video',year:s.publishedAt?.slice(0,4)||'',releaseDate:s.publishedAt?.slice(0,10),artwork,artworkUrl:artwork,color:'#9ab7a5',trackIds:[video.id],complete:true})
    bundle.tracks.push({id:video.id,title:musicTitle(s.title,artistName),videoTitle:s.title,artistIds:[channelId],releaseId,durationMs:isoDuration(video.contentDetails?.duration)||video.durationMs||0,version:recordingVersion(s.title||''),explicit:false,available:video.status?.privacyStatus!=='private',youtubeVideoId:video.id,embeddable:video.status?.embeddable!==false,complete:true})
    bundle.matches.tracks.push(video.id)
  }
  bundle.matches.artists=channels.length?channels.map(c=>c.id):[]
  return bundle
}
export class YouTubeClient{
  constructor({apiKey,fetcher=fetch,region='US'}={}){this.apiKey=apiKey;this.fetcher=fetcher;this.region=region;this.queue=new WorkQueue({concurrency:3,maxPending:20});this.cache=new Map()}
  async request(resource,parameters,{signal,ttl=600000}={}){
    if(!this.apiKey)throw new ApiError('SOURCE_UNAVAILABLE','Поиск YouTube пока не настроен.',503)
    const key=JSON.stringify([resource,parameters]),cached=this.cache.get(key);if(cached?.expires>Date.now())return structuredClone(cached.value)
    return this.queue.run(async()=>{
      const url=new URL(`https://www.googleapis.com/youtube/v3/${resource}`);for(const[k,v]of Object.entries({...parameters,key:this.apiKey}))if(v!==undefined)url.searchParams.set(k,v)
      let response,data
      try{response=await this.fetcher(url,{signal:signal?AbortSignal.any([signal,AbortSignal.timeout(12000)]):AbortSignal.timeout(12000)});data=await response.json()}catch(error){if(signal?.aborted)throw error;throw new ApiError('SOURCE_UNAVAILABLE','Не удалось связаться с YouTube.',503,true)}
      if(!response.ok){const reason=data.error?.errors?.[0]?.reason;throw new ApiError(reason==='quotaExceeded'?'RATE_LIMITED':'SOURCE_UNAVAILABLE',reason==='quotaExceeded'?'Лимит поиска YouTube временно исчерпан.':'YouTube временно недоступен.',reason==='quotaExceeded'?429:503,true)}
      if(this.cache.size>=200)this.cache.delete(this.cache.keys().next().value);this.cache.set(key,{value:data,expires:Date.now()+ttl});return structuredClone(data)
    },signal)
  }
  async videos(ids,options={}){const valid=[...new Set(ids.filter(id=>videoPattern.test(id)))],items=[];for(let i=0;i<valid.length;i+=50)items.push(...(await this.request('videos',{part:'snippet,contentDetails,status',id:valid.slice(i,i+50).join(',')},options)).items);return items}
  async searchVideos(query,{cursor,signal}={}){const result=await this.request('search',{part:'snippet',q:query,type:'video',videoCategoryId:'10',maxResults:12,pageToken:cursor}, {signal});return{items:await this.videos(result.items.map(item=>item.id.videoId),{signal}),nextCursor:result.nextPageToken||null}}
  async candidates(track,{signal}={}){
    const result=await this.searchVideos(`${track.artist} ${track.title}`,{signal})
    return result.items.filter(video=>/\s-\sTopic$/i.test(video.snippet.channelTitle)).map(video=>{const artist=video.snippet.channelTitle.replace(/\s-\sTopic$/i,'');return{externalId:video.id,title:video.snippet.title,artist,artistNames:[artist],durationMs:isoDuration(video.contentDetails.duration),version:recordingVersion(video.snippet.title),embeddable:video.status?.embeddable!==false}})
  }
  async charts(options={}){const result=await this.request('videos',{part:'snippet,contentDetails,status',chart:'mostPopular',videoCategoryId:'10',maxResults:18,regionCode:this.region},{...options,ttl:3600000});return result.items}
}
export class YouTubeMetadataProvider{
  id='youtube'
  constructor(client){this.client=client}
  async search(query,{type='all',cursor,signal}={}){
    let videoId,youtubeUrl=false
    try{const url=new URL(query);if(['youtube.com','www.youtube.com','m.youtube.com'].includes(url.hostname)){youtubeUrl=true;videoId=url.searchParams.get('v')||url.pathname.match(/^\/(?:shorts|embed)\/([\w-]{11})/)?.[1]}else if(url.hostname==='youtu.be'){youtubeUrl=true;videoId=url.pathname.slice(1)}}catch{}
    if(youtubeUrl&&!videoPattern.test(videoId||''))throw new ApiError('INVALID_REQUEST','В ссылке не найден корректный идентификатор видео.',400)
    if(videoId&&videoPattern.test(videoId))return youtubeBundle(await this.client.videos([videoId],{signal}))
    if(type==='releases')return{artists:[],releases:[],tracks:[],matches:{artists:[],releases:[],tracks:[]},nextCursor:null}
    if(type==='artists'){const result=await this.client.request('search',{part:'snippet',q:query,type:'channel',maxResults:12,pageToken:cursor},{signal});const bundle=youtubeBundle([],result.items.map(item=>({id:item.id.channelId,snippet:item.snippet})));bundle.nextCursor=result.nextPageToken||null;return bundle}
    const result=await this.client.searchVideos(query,{cursor,signal}),bundle=youtubeBundle(result.items);bundle.nextCursor=result.nextCursor;return bundle
  }
  async get(kind,externalId,{signal}={}){
    if(kind==='artists'){
      const channels=await this.client.request('channels',{part:'snippet,contentDetails',id:externalId},{signal});if(!channels.items.length)throw new ApiError('NOT_FOUND','Исполнитель не найден.',404)
      const uploads=channels.items[0].contentDetails?.relatedPlaylists?.uploads,ids=uploads?(await this.client.request('playlistItems',{part:'contentDetails',playlistId:uploads,maxResults:15},{signal})).items.map(i=>i.contentDetails.videoId):[]
      const bundle=youtubeBundle(await this.client.videos(ids,{signal}),channels.items);bundle.artists.find(a=>a.id===externalId).complete=true;bundle.artists.find(a=>a.id===externalId).releaseIds=bundle.releases.map(r=>r.id);return bundle
    }
    const id=kind==='releases'?externalId.replace(/^video:/,''):externalId,items=await this.client.videos([id],{signal});if(!items.length)throw new ApiError('NOT_FOUND','Запись недоступна на YouTube.',404);return youtubeBundle(items)
  }
}
export class YouTubeEmbedProvider{
  id='youtube-embed'
  capabilities={seek:true,download:false,refresh:false}
  constructor(finder){this.finder=finder}
  async findCandidates(track,context){return(await this.finder.findCandidates(track,context)).filter(c=>c.embeddable!==false).map(c=>({...c,providerId:this.id}))}
  async resolve(candidate){if(!videoPattern.test(candidate.externalId))throw new ApiError('NO_MATCH','Запись не найдена.',404);return{kind:'youtube-embed',videoId:candidate.externalId,url:`https://www.youtube.com/embed/${candidate.externalId}`,mimeType:'video/youtube',expiresAt:Date.now()+3600000,seekable:true,downloadable:false}}
}
