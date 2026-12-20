import { MusicBrainzProvider } from '../src/providers/musicbrainz.js'
import { PostgresCatalogRepository, FileCatalogRepository } from '../src/repository.js'
import { YtDlpAudioProvider } from '../src/providers/ytdlp.js'
import { PlaybackService } from '../src/services.js'
const repository = process.env.DATABASE_URL ? new PostgresCatalogRepository(process.env.DATABASE_URL) : new FileCatalogRepository()
await repository.open()
const result = {}
try {
  const provider = new MusicBrainzProvider()
  const bundle = await provider.search('recording:"Teardrop" AND artist:"Massive Attack"',{ type:'tracks' })
  const first = await repository.importBundle(provider.id,bundle), second = await repository.importBundle(provider.id,bundle)
  result.catalog = { status:'passed', count:first.tracks.length, sample:first.tracks.slice(0,2).map(t=>({id:t.id,title:t.title})), stableIds:first.tracks.every((t,i)=>t.id===second.tracks[i].id) }
  if (process.argv.includes('--audio') && first.tracks.length) {
    try {
      const audio = new YtDlpAudioProvider()
      const service=new PlaybackService(repository,[audio]);let resource
      for(const track of first.tracks.filter(t=>t.version==='studio')) {
        try {resource=await service.resolve(track.id);break}catch(error){if(error.code!=='NO_MATCH')throw error}
      }
      if(!resource)throw Object.assign(new Error('Подходящая версия не найдена.'),{code:'NO_MATCH'})
      result.audio={status:'resolved',trackId:resource.trackId,providerId:resource.providerId,mimeType:resource.mimeType,expiresInSeconds:Math.round((resource.expiresAt-Date.now())/1000)}
    }catch(error){result.audio={status:'unavailable',code:error.code,message:error.message}}
  }
}catch(error){ result.catalog={status:'unavailable',code:error.code,message:error.message} }
finally{await repository.close()}
console.log(JSON.stringify(result,null,2))
