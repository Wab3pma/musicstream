import { runtime } from './runtime-config.js'
import { MusicStreamApi } from './api.js'
import {offlineStore} from './offline.js'
export { runtime }
export const apiClient = runtime.apiBaseUrl ? new MusicStreamApi(runtime.apiBaseUrl) : null
// The static version starts with fixtures; API mode hydrates canonical entities.
import * as fixtures from './demo-data.js'
export const artists = structuredClone(fixtures.artists)
export const releases = structuredClone(fixtures.releases)
export const tracks = structuredClone(fixtures.tracks)
export const editorialPlaylists = structuredClone(fixtures.editorialPlaylists)
export const homeFeed={trackIds:[],error:false}
const unknownRelease = { id: '', title: 'Релиз не указан', artistIds: [], artwork: './assets/covers/catalog.svg', color: '#7c9df0', trackIds: [], type: 'Запись', year: '' }
export const getTrack = id => tracks.find(t => t.id === id)
export const getRelease = id => releases.find(r => r.id === id) || (id == null ? unknownRelease : undefined)
export const getArtist = id => artists.find(a => a.id === id)
export const artistNames = item => item.artistIds.map(id => getArtist(id)?.name).filter(Boolean).join(', ') || 'Исполнитель не указан'
export const coverForTrack = track => getRelease(track.releaseId).artwork
const localCatalog = fixtures.demoCatalog

export function mergeCatalog(bundle) {
  for (const [kind, target] of [['artists',artists],['releases',releases],['tracks',tracks]]) for (const entity of bundle[kind] || []) {
    const normalized = kind === 'releases' ? { ...entity, type: ({album:'Альбом',single:'Сингл',ep:'EP',compilation:'Сборник',video:'Видеозапись'})[entity.type] || entity.type, artwork: entity.artworkUrl || entity.artwork, trackIds: entity.complete && entity.tracks ? entity.tracks.map(entry=>entry.trackId) : entity.trackIds || [], year: entity.releaseDate?.slice(0,4) || entity.year || '' } : entity
    const index = target.findIndex(x => x.id === entity.id)
    if (index >= 0) target[index] = { ...target[index], ...normalized }; else target.push(normalized)
  }
}
export async function ensureEntity(kind,id,{signal} = {}) {
  if (!apiClient) return
  const existing = (kind === 'artists' ? artists : kind === 'releases' ? releases : tracks).find(x => x.id === id)
  if (existing?.complete) return
  mergeCatalog(await apiClient.get(kind,id,{signal}))
}
export const demoCatalog = apiClient ? {
  async search(query,options) {
    const result = await apiClient.search(query,options); mergeCatalog(result)
    return { ...result, ...Object.fromEntries(['artists','releases','tracks'].map(kind => [kind,(result.matches?.[kind] || result[kind].map(x => x.id)).map(id => (kind === 'artists' ? getArtist : kind === 'releases' ? getRelease : getTrack)(id)).filter(Boolean)])) }
  },
} : localCatalog
export let connectionError = null
if (apiClient) {
  if(runtime.catalogProvider!=='demo-catalog'){artists.length=0;releases.length=0;tracks.length=0;editorialPlaylists.length=0}
  try {
    const bootstrap=await apiClient.bootstrap()
    mergeCatalog(bootstrap);homeFeed.trackIds=bootstrap.featuredTrackIds||[];homeFeed.error=bootstrap.feedError||false
    if(bootstrap.editorialPlaylists){editorialPlaylists.length=0;editorialPlaylists.push(...bootstrap.editorialPlaylists)}
    let raw
    try { raw = JSON.parse(localStorage.getItem('musicstream:v2:library')) } catch {}
    if (raw) {
      const ids = [...(raw.savedTrackIds || []),...(raw.savedReleaseIds || []),...(raw.followedArtistIds || []),...(raw.playlists || []).flatMap(p => p.trackIds || []),...(raw.history || []).map(x => x.trackId)].filter(id => typeof id === 'string' && /^(trk|rel|art)_[\w-]+$/.test(id))
      if (ids.length) mergeCatalog(await apiClient.hydrate(ids))
    }
  } catch { connectionError = navigator.onLine===false?'Ты офлайн. Сохранённая музыка доступна в загрузках.':'Не удалось подключиться к MusicStream. Попробуй обновить страницу.' }
}
try{for(const item of await offlineStore.list())if(item.catalog)mergeCatalog(item.catalog)}catch{}
