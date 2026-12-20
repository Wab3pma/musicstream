import {ApiError} from './errors.js'
import {youtubeBundle,isoDuration} from './providers/youtube.js'
import {artists,releases,tracks} from '../../dist/demo-data.js'
export function diverseTracks(items,{exclude=new Set(),maxPerArtist=3,max=25}={}){const seen=new Set(exclude),counts=new Map();return items.filter(track=>{const artist=track.artistIds[0];if(seen.has(track.id)||(counts.get(artist)||0)>=maxPerArtist||track.available===false)return false;seen.add(track.id);counts.set(artist,(counts.get(artist)||0)+1);return true}).slice(0,max)}
export class RadioService{
  constructor(repository,client){this.repository=repository;this.client=client}
  async get(trackId,{exclude=[],signal}={}){
    const track=await this.repository.get('tracks',trackId);if(!track)throw new ApiError('NOT_FOUND','Запись не найдена.',404)
    const excluded=new Set([trackId,...exclude])
    if(track.externalReferences?.some(ref=>ref.providerId==='demo-catalog')){const bundle=await this.repository.importBundle('demo-catalog',{artists,releases,tracks});return{...bundle,trackIds:diverseTracks(bundle.tracks,{exclude:excluded}).map(t=>t.id)}}
    if(!this.client)throw new ApiError('SOURCE_UNAVAILABLE','Радио пока не настроено.',503)
    const names=await Promise.all(track.artistIds.map(async id=>(await this.repository.get('artists',id))?.name)),artist=names.filter(Boolean).join(', ').replace(/\s-\sTopic$/i,'').replace(/VEVO$/i,'')
    const results=await Promise.all([`${artist} music`,`songs like ${artist}`].map(query=>this.client.searchVideos(query,{signal})))
    const videos=[...new Map(results.flatMap(result=>result.items).filter(video=>video.status?.embeddable!==false&&isoDuration(video.contentDetails?.duration)>=30000&&isoDuration(video.contentDetails?.duration)<=600000).map(video=>[video.id,video])).values()]
    const bundle=await this.repository.importBundle('youtube',youtubeBundle(videos)),selected=diverseTracks(bundle.tracks,{exclude:excluded})
    return{...bundle,trackIds:selected.map(t=>t.id)}
  }
}
