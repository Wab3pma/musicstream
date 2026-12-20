export const emptyLibrary = () => ({ version:1, savedTrackIds:[], savedReleaseIds:[], followedArtistIds:[], playlists:[], history:[] })
const unique = values => [...new Set(values)]
const setMembership = (list,id,saved) => saved ? unique([...list,id]) : list.filter(value=>value!==id)
export function applyLibraryOperation(current,operation) {
  const library=structuredClone(current), op=operation
  const playlist=library.playlists.find(item=>item.id===op.playlistId)
  switch(op.type) {
    case 'save-track': library.savedTrackIds=setMembership(library.savedTrackIds,op.trackId,op.saved);break
    case 'save-release': library.savedReleaseIds=setMembership(library.savedReleaseIds,op.releaseId,op.saved);break
    case 'follow-artist': library.followedArtistIds=setMembership(library.followedArtistIds,op.artistId,op.saved);break
    case 'create-playlist': if(!library.playlists.some(p=>p.id===op.playlist.id))library.playlists.push({...op.playlist,visibility:op.playlist.visibility||'private',trackIds:unique(op.playlist.trackIds||[])});break
    case 'rename-playlist': if(playlist)playlist.name=op.name;break
    case 'delete-playlist': library.playlists=library.playlists.filter(p=>p.id!==op.playlistId);break
    case 'playlist-visibility': if(playlist)playlist.visibility=op.visibility;break
    case 'add-playlist-track': if(playlist)playlist.trackIds=unique([...playlist.trackIds,op.trackId]);break
    case 'remove-playlist-track': if(playlist)playlist.trackIds=playlist.trackIds.filter(id=>id!==op.trackId);break
    case 'reorder-playlist': if(playlist){const ordered=unique(op.trackIds.filter(id=>playlist.trackIds.includes(id)));playlist.trackIds=[...ordered,...playlist.trackIds.filter(id=>!ordered.includes(id))]}break
    case 'listen': if(!library.history.some(item=>item.eventId===op.eventId))library.history=[{trackId:op.trackId,eventId:op.eventId,listenedAt:op.listenedAt,listenedSeconds:op.listenedSeconds},...library.history].slice(0,200);break
    case 'clear-history': library.history=[];break
    case 'import-library': {
      const incoming=op.library
      library.savedTrackIds=unique([...library.savedTrackIds,...incoming.savedTrackIds])
      library.savedReleaseIds=unique([...library.savedReleaseIds,...incoming.savedReleaseIds])
      library.followedArtistIds=unique([...library.followedArtistIds,...incoming.followedArtistIds])
      for(const p of incoming.playlists)if(!library.playlists.some(existing=>existing.id===p.id))library.playlists.push({...p,trackIds:unique(p.trackIds),visibility:p.visibility||'private'})
      const history=[...library.history,...incoming.history].sort((a,b)=>b.listenedAt-a.listenedAt), seen=new Set()
      library.history=history.filter(h=>{const key=h.eventId||`${h.trackId}:${h.listenedAt}`;if(seen.has(key))return false;seen.add(key);return true}).slice(0,200)
      break
    }
    default: throw new Error('Неизвестное действие с библиотекой.')
  }
  return library
}
