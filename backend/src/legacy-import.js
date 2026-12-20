import {createHash,randomUUID} from 'node:crypto'
import {AccountRepository} from './accounts.js'
import {youtubeBundle} from './providers/youtube.js'
import {emptyLibrary} from '../../dist/library-model.js'

export async function importLegacyDatabase(sourcePool,target,{sourceId='musicstream-v1',youtubeClient}={}){
  const source=await sourcePool.connect();let snapshot
  try{
    await source.query('BEGIN READ ONLY')
    snapshot={};for(const table of ['users','playlists','playlist_tracks','favorites','listen_history','follows'])snapshot[table]=(await source.query(`SELECT *${table==='listen_history'?", listened_at AT TIME ZONE current_setting('TimeZone') AS migration_listened_at":''}${table==='playlists'?", created_at AT TIME ZONE current_setting('TimeZone') AS migration_created_at":''} FROM ${table}`)).rows
    await source.query('COMMIT')
  }catch(error){await source.query('ROLLBACK');throw error}finally{source.release()}
  const byVideo=new Map()
  for(const row of [...snapshot.listen_history,...snapshot.playlist_tracks,...snapshot.favorites])if(row.video_id)byVideo.set(row.video_id,{...(byVideo.get(row.video_id)||{}),...Object.fromEntries(Object.entries(row).filter(([,value])=>value!==null&&value!==''))})
  const previousImports=(await target.pool.query('SELECT legacy_user_id,stats FROM ms_legacy_imports WHERE source=$1',[sourceId])).rows
  if(snapshot.users.every(user=>previousImports.some(row=>row.legacy_user_id===String(user.id))))return{sourceCounts:{users:snapshot.users.length,playlists:snapshot.playlists.length,playlistTracks:snapshot.playlist_tracks.length,favorites:snapshot.favorites.length,follows:snapshot.follows.length,history:snapshot.listen_history.length},uniqueTracks:byVideo.size,results:snapshot.users.map(user=>({...previousImports.find(row=>row.legacy_user_id===String(user.id)).stats,alreadyImported:true}))}
  let enriched=[]
  if(youtubeClient)try{enriched=await youtubeClient.videos([...byVideo.keys()])}catch{}
  const enrichment=new Map(enriched.map(video=>[video.id,video])),followByName=new Map(snapshot.follows.map(follow=>[follow.channel_name,follow]))
  const videos=[...byVideo].map(([id,row])=>{
    const fresh=enrichment.get(id),follow=followByName.get(row.artist)
    return{id,snippet:{...(fresh?.snippet||{}),title:row.title||fresh?.snippet.title||'Сохранённая запись',channelId:fresh?.snippet.channelId||follow?.channel_id,channelTitle:row.artist||fresh?.snippet.channelTitle||'Исполнитель не указан',thumbnails:{medium:{url:row.thumbnail||fresh?.snippet.thumbnails?.medium?.url||'/assets/covers/catalog.svg'}}},contentDetails:fresh?.contentDetails,durationMs:row.duration?Number(row.duration)*1000:0,status:fresh?.status||(youtubeClient?{privacyStatus:'private'}:{})}
  })
  const bundle=youtubeBundle(videos,snapshot.follows.map(follow=>({id:follow.channel_id,snippet:{title:follow.channel_name,thumbnails:{medium:{url:follow.channel_thumbnail}}}})))
  const imported=await target.importBundle('youtube',bundle),trackIds=new Map(imported.tracks.map(track=>[track.externalReferences.find(ref=>ref.providerId==='youtube').externalId,track.id])),artistIds=new Map(imported.artists.map(artist=>[artist.externalReferences.find(ref=>ref.providerId==='youtube').externalId,artist.id]))
  const accounts=new AccountRepository(target),results=[]
  for(const old of snapshot.users){
    const completed=(await target.pool.query('SELECT stats FROM ms_legacy_imports WHERE source=$1 AND legacy_user_id=$2',[sourceId,String(old.id)])).rows[0]
    if(completed){results.push({...completed.stats,alreadyImported:true});continue}
    let user=(await target.pool.query('SELECT * FROM ms_users WHERE legacy_source=$1 AND legacy_user_id=$2',[sourceId,String(old.id)])).rows[0]
    if(!user){if(await accounts.findUser(old.email)){results.push({status:'conflict',legacyUserId:old.id,reason:'An account with this email already exists; it was not overwritten.'});continue}user=await accounts.createUser({id:`usr_${randomUUID()}`,username:old.username,email:old.email,passwordHash:old.password_hash,legacySource:sourceId,legacyUserId:String(old.id)})}
    const library=emptyLibrary(),userPlaylists=snapshot.playlists.filter(p=>p.user_id===old.id),playlistIds=new Set(userPlaylists.map(p=>p.id))
    library.savedTrackIds=snapshot.favorites.filter(row=>row.user_id===old.id).map(row=>trackIds.get(row.video_id)).filter(Boolean)
    library.followedArtistIds=snapshot.follows.filter(row=>row.user_id===old.id).map(row=>artistIds.get(row.channel_id)).filter(Boolean)
    library.playlists=userPlaylists.map(p=>({id:`pl_${createHash('sha256').update(`${sourceId}:${old.id}:${p.id}`).digest('hex').slice(0,32)}`,name:p.name,description:p.description||'',visibility:p.is_public?'public':'private',createdAt:new Date(p.migration_created_at).getTime(),trackIds:snapshot.playlist_tracks.filter(row=>row.playlist_id===p.id).sort((a,b)=>(a.position??0)-(b.position??0)||a.id-b.id).map(row=>trackIds.get(row.video_id)).filter(Boolean)}))
    const history=snapshot.listen_history.filter(row=>row.user_id===old.id).map(row=>({trackId:trackIds.get(row.video_id),eventId:`legacy:${sourceId}:${row.id}`,listenedAt:new Date(row.migration_listened_at).getTime(),listenedSeconds:null,legacy:true})).filter(row=>row.trackId).sort((a,b)=>b.listenedAt-a.listenedAt)
    library.history=history.slice(0,200)
    await accounts.mutateLibrary(user.id,{id:`legacy:${sourceId}:${old.id}`,type:'import-library',library})
    const client=await target.pool.connect()
    const stats={status:'imported',legacyUserId:old.id,userId:user.id,playlists:library.playlists.length,playlistTracks:library.playlists.reduce((n,p)=>n+p.trackIds.length,0),favorites:library.savedTrackIds.length,follows:library.followedArtistIds.length,history:history.length}
    try{
      await client.query('BEGIN')
      for(const event of history)await client.query('INSERT INTO ms_listen_history(user_id,event_id,track_id,listened_at,listened_seconds,legacy) VALUES($1,$2,$3,$4,NULL,true) ON CONFLICT DO NOTHING',[user.id,event.eventId,event.trackId,new Date(event.listenedAt)])
      await client.query('INSERT INTO ms_legacy_imports(source,legacy_user_id,user_id,stats) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[sourceId,String(old.id),user.id,stats]);await client.query('COMMIT')
    }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
    results.push(stats)
  }
  return{sourceCounts:{users:snapshot.users.length,playlists:snapshot.playlists.length,playlistTracks:snapshot.playlist_tracks.length,favorites:snapshot.favorites.length,follows:snapshot.follows.length,history:snapshot.listen_history.length},uniqueTracks:trackIds.size,results}
}
