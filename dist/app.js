import { artists, releases, tracks, editorialPlaylists, getTrack, getRelease, getArtist, artistNames, coverForTrack, demoCatalog, runtime, apiClient, ensureEntity, connectionError,mergeCatalog,homeFeed } from './data.js'
import { newLibrary, readLibrary, addTrackToPlaylist } from './domain.js'
import { MusicPlayer } from './player.js'
import { AccountSession } from './session.js'
import { emptyLibrary } from './library-model.js'
import {DownloadManager,offlineStore} from './offline.js'

const $ = selector => document.querySelector(selector)
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const icon = (name, cls = '') => `<svg class="icon ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`
const fmt = seconds => `${Math.floor((seconds || 0) / 60)}:${String(Math.floor((seconds || 0) % 60)).padStart(2, '0')}`
const plural = (n, forms) => n % 10 === 1 && n % 100 !== 11 ? forms[0] : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? forms[1] : forms[2]
const countText = ids => `${ids.length} ${plural(ids.length, ['трек', 'трека', 'треков'])}`
const durationText = ids => { const seconds = ids.reduce((s, id) => s + (getTrack(id)?.durationMs || 0) / 1000, 0); return seconds >= 60 ? `${Math.floor(seconds / 60)} мин. ${seconds % 60 ? `${seconds % 60} с` : ''}` : `${seconds} с` }
const libraryKey = 'musicstream:v2:library'
const accountSession=apiClient?new AccountSession(apiClient):null
const freshGuestLibrary=()=>apiClient&&runtime.catalogProvider!=='demo-catalog'?emptyLibrary():newLibrary()
const guestLibrary=()=>{try{const raw=JSON.parse(localStorage.getItem(libraryKey));return raw?readLibrary(raw,apiClient?undefined:new Set(tracks.map(t=>t.id))):freshGuestLibrary()}catch{return freshGuestLibrary()}}
let library
try { const raw=JSON.parse(localStorage.getItem(libraryKey));library=raw?readLibrary(raw,apiClient?undefined:new Set(tracks.map(t=>t.id))):freshGuestLibrary() } catch { library = freshGuestLibrary() }
try { document.documentElement.dataset.theme = localStorage.getItem('musicstream:v2:theme') || 'dark' } catch {}

const state = { route: '/home', contentRoute: '/home', nowTab: 'art', query: '', searchType: 'all',catalogSource:runtime.catalogProvider||'demo-catalog',searchCache:new Map(),searchLoadMore:false,libraryTab: 'all', queueOpen: false, pendingTrack: null, currentMenuTrack: null, lastVolume: .65,sharedPlaylists:{},historyItems:null,historyCursor:null }
const player = new MusicPlayer()
const downloads=new DownloadManager(apiClient,track=>({tracks:[track],artists:track.artistIds.map(getArtist).filter(Boolean),releases:[getRelease(track.releaseId)].filter(Boolean)}),()=>accountSession?.user?.id||'guest')
const lyricsCache=new Map()
let lyricsController,lastLyricIndex=-1,lastManualLyricsScroll=0,radioController
player.queue.replace(apiClient&&runtime.catalogProvider!=='demo-catalog'?[]:['trk_midnight_1', 'trk_midnight_2', 'trk_midnight_3', 'trk_midnight_4'])
player.state.status = player.track?'paused':'idle'; player.state.duration = player.track?.durationMs/1000||0
let toastTimer, searchGeneration = 0, searchTimer, searchController, navigationGeneration = 0, playIntent = 0, nowPanelSignature = ''

function persist(operation) {
  if(accountSession?.user&&operation)accountSession.enqueue(operation)
  else try { localStorage.setItem(libraryKey, JSON.stringify(library)) } catch { toast('Браузер не смог сохранить изменения. Проверь доступное место.') }
  renderSidebar()
}
function toast(message) { clearTimeout(toastTimer); $('#toast').textContent = message; $('#toast').hidden = false; toastTimer = setTimeout(() => { $('#toast').hidden = true }, 3500) }
function go(path) { closeMenu(); if (location.hash === `#${path}`) renderRoute(); else location.hash = path }
function saved(id) { return library.savedTrackIds.includes(id) }
function toggleSaved(id) {
  if (!getTrack(id)) return
  library.savedTrackIds = saved(id) ? library.savedTrackIds.filter(x => x !== id) : [...library.savedTrackIds, id]
  persist({type:'save-track',trackId:id,saved:saved(id)}); renderPlayer(); renderRoute({ preserveScroll: true }); toast(saved(id) ? 'Добавлено в любимые треки' : 'Убрано из любимых треков')
}

function renderAccountIdentity(){
  const user=accountSession?.user,initial=user?.username?.slice(0,1).toUpperCase()||'S'
  if($('.top-avatar')){$('.top-avatar').textContent=initial;$('.top-avatar').setAttribute('aria-label',user?'Мой аккаунт':'Войти в аккаунт')}
  if($('.demo-profile'))$('.demo-profile').innerHTML=`<span class="avatar">${esc(initial)}</span><span>${esc(user?.username||'Твоя музыка')}<small>${user?'Коллекция в аккаунте':apiClient?'Войти и сохранить музыку':'Демонстрационный профиль'}</small></span>${icon('more')}`
}
function renderAccount(){
  const user=accountSession?.user
  if(!apiClient)return `${pageHeading('Твоя музыка')}<section class="account-card"><h2>Демонстрационная коллекция</h2><p>Избранное и плейлисты этой версии сохраняются в текущем браузере.</p><button class="button-primary" data-route="/library">Открыть мою музыку</button></section>`
  if(!user)return `<div class="account-hero"><h1>Музыка остаётся с тобой.</h1><p>Войди, чтобы сохранять избранное, плейлисты и историю в аккаунте<br>и возвращаться к ним в другом браузере.</p><div class="account-actions"><button class="button-primary" data-action="auth-dialog" data-id="login">Войти</button><button class="button-secondary" data-action="auth-dialog" data-id="register">Создать аккаунт</button></div></div><section class="account-card"><h2>Слушай и без аккаунта</h2><p>Твоя текущая коллекция остаётся в этом браузере. При входе её можно перенести в аккаунт.</p><button class="button-secondary" data-route="/library">Моя музыка</button></section>`
  const status=accountSession.status,label=accountSession.requiresLogin?'Войди повторно для синхронизации':status==='saved'?'Изменения сохранены':status==='saving'?`Сохраняем изменения… (${accountSession.pending.length})`:status==='offline'?'Нет соединения. Коллекция доступна на этом устройстве.':'Есть несохранённые изменения.'
  return `${pageHeading('Мой аккаунт')}<section class="account-card"><div class="profile-identity"><span class="avatar">${esc(user.username.slice(0,1).toUpperCase())}</span><div><h2>${esc(user.username)}</h2><p>${esc(user.email)}</p></div></div><div class="account-actions"><span class="sync-state" data-status="${status}">${esc(label)}</span>${accountSession.requiresLogin?'<button class="button-secondary" data-action="auth-dialog" data-id="login">Войти повторно</button>':status==='error'||status==='offline'?'<button class="button-secondary" data-action="sync-retry">Повторить сохранение</button>':''}</div>${accountSession.lastError&&status==='error'?`<p>${esc(accountSession.lastError)}</p>`:''}</section><section class="account-card"><h2>Твоя коллекция</h2><p>${library.savedTrackIds.length} любимых треков · ${library.playlists.length} плейлистов · ${library.followedArtistIds.length} исполнителей</p><div class="account-actions"><button class="button-secondary" data-route="/library">Моя музыка</button><button class="button-secondary" data-route="/history">История прослушиваний</button></div></section><button class="button-secondary" data-action="logout">Выйти из аккаунта</button>`
}
function renderDownloads(){
  const size=bytes=>bytes>=1024*1024?`${(bytes/1024/1024).toFixed(1)} МБ`:`${Math.round(bytes/1024)} КБ`,jobs=[...downloads.jobs.values()].filter(job=>job.id.startsWith((accountSession?.user?.id||'guest')+':'))
  return `${pageHeading('Загрузки','Музыка, которая останется доступной без сети.')}<div class="download-jobs">${jobs.map(job=>`<article class="download-job"><div><strong>${esc(getTrack(job.trackId)?.title||'Запись')}</strong><p>${job.status==='error'?esc(job.error):job.total?`Сохраняем · ${Math.round(job.received/job.total*100)}%`:`Сохраняем · ${size(job.received)}`}</p></div>${job.status==='loading'?`<button class="button-secondary" data-action="cancel-download" data-id="${job.trackId}">Отменить</button>`:`<button class="button-secondary" data-action="download-track" data-id="${job.trackId}">Повторить</button>`}</article>`).join('')}</div>${downloads.items.length?`${trackList(downloads.items.map(item=>item.trackId),'downloads',true)}<p class="playlist-hint">${downloads.items.length} записей · ${size(downloads.items.reduce((total,item)=>total+item.size,0))}. Удалить загрузку можно через меню записи.</p>`:empty('Возьми музыку с собой','Открой меню трека и выбери «Сохранить на устройство». Видеоверсии доступны только онлайн.')}`
}
function renderHistory(){const items=state.historyItems||library.history;return `${pageHeading('Недавно слушали','История музыки, к которой хочется вернуться.',items.length?'<button class="button-secondary" data-action="clear-history">Очистить историю</button>':'')}${items.length?trackList(items.map(item=>item.trackId),'history',true):empty('Твоя история начнётся с первого прослушивания','Включи трек — он появится здесь после 10 секунд воспроизведения.')}${state.historyCursor?'<button class="button-secondary" data-action="history-more">Показать ещё</button>':''}`}
function showAuthDialog(mode='login'){
  const register=mode==='register'
  showDialog(`${dialogHeading(register?'Создать аккаунт':'Рады видеть снова')}<form class="auth-form" id="auth-form" data-mode="${mode}">${register?'<div><label class="form-label" for="auth-username">Как тебя зовут?</label><input class="dialog-input" id="auth-username" name="username" autocomplete="nickname" minlength="3" maxlength="50" required></div>':''}<div><label class="form-label" for="auth-email">Email</label><input class="dialog-input" id="auth-email" name="email" type="email" autocomplete="username" maxlength="254" required></div><div><label class="form-label" for="auth-password">Пароль</label><input class="dialog-input" id="auth-password" name="password" type="password" autocomplete="${register?'new-password':'current-password'}" minlength="${register?8:1}" maxlength="128" required></div>${!accountSession.user&&(library.savedTrackIds.length||library.playlists.length||library.followedArtistIds.length)?'<label class="auth-import"><input type="checkbox" name="importGuest" checked>Перенести текущую коллекцию в аккаунт</label>':''}<p class="auth-error" id="auth-error" role="alert"></p><button class="button-primary" type="submit">${register?'Создать аккаунт':'Войти'}</button></form><p class="auth-switch">${register?'Уже есть аккаунт?':'Ещё нет аккаунта?'} <button data-action="auth-dialog" data-id="${register?'login':'register'}">${register?'Войти':'Зарегистрироваться'}</button></p>`)
}

function albumCard(release) {
  return `<article class="album-card"><div class="album-cover"><a href="#/release/${release.id}" aria-label="Альбом ${esc(release.title)}"><img src="${release.artwork}" alt="Обложка ${esc(release.title)}" loading="lazy"></a><button class="floating-play" data-action="play-release" data-id="${release.id}" aria-label="Слушать ${esc(release.title)}">${icon('play')}</button></div><a class="album-title" href="#/release/${release.id}">${esc(release.title)}</a><a class="album-subtitle" href="#/artist/${release.artistIds[0]}">${esc(artistNames(release))} · ${esc(release.type)}</a></article>`
}
function artistCard(artist) {
  const release = releases.find(r => r.artistIds.includes(artist.id))
  return `<article class="artist-card"><a href="#/artist/${artist.id}"><div class="artist-portrait"><img src="${artist.imageUrl||release?.artwork || './assets/covers/catalog.svg'}" alt="" loading="lazy"></div><span class="album-title">${esc(artist.name)}</span><span class="album-subtitle">${esc(artist.genre)}</span></a></article>`
}
function trackRow(track, index, context = '') {
  const release = getRelease(track.releaseId)
  const current = track.id === player.queue.currentId
  return `<div class="track-row ${current ? 'current' : ''} ${track.available ? '' : 'unavailable'}" data-track-row="${track.id}">
    <button class="row-play" data-action="play-track" data-id="${track.id}" data-context="${context}" aria-label="Включить ${esc(track.title)}"><span class="row-number track-index">${current && player.state.status === 'playing' ? '♫' : index + 1}</span>${icon('play', 'play-icon')}</button>
    <a class="track-cover" href="#/release/${release.id}" aria-label="Альбом ${esc(release.title)}"><img src="${release.artwork}" alt="" loading="lazy"></a>
    <div class="track-info"><button class="track-name" data-action="play-track" data-id="${track.id}" data-context="${context}">${esc(track.title)}</button><a class="track-artist" href="#/artist/${track.artistIds[0]}">${esc(artistNames(track))}${track.available ? '' : ' · Недоступен'}</a></div>
    <a class="track-album" href="#/release/${release.id}">${esc(release.title)}</a>
    <button class="icon-button ${saved(track.id) ? 'heart-on' : ''}" data-action="like-track" data-id="${track.id}" aria-label="${saved(track.id) ? 'Убрать из любимых' : 'В любимые'}: ${esc(track.title)}" aria-pressed="${saved(track.id)}">${icon('heart')}</button>
    <span class="track-duration">${fmt(track.durationMs / 1000)}</span>
    <button class="icon-button" data-action="track-menu" data-id="${track.id}" aria-label="Действия с треком ${esc(track.title)}" aria-haspopup="menu">${icon('more')}</button>
  </div>`
}
function trackList(ids, context = '', headings = false) {
  return `<div class="track-list">${headings ? `<div class="track-row list-header"><span>#</span><span>НАЗВАНИЕ</span><span>АЛЬБОМ</span><span>${icon('clock')}</span></div>` : ''}${ids.map(getTrack).filter(Boolean).map((t, i) => trackRow(t, i, context)).join('')}</div>`
}
function section(title, content, { subtitle = '', link = '', label = 'Смотреть всё' } = {}) { return `<section class="section"><div class="section-heading"><div><h2>${title}</h2>${subtitle ? `<p class="section-subtitle">${subtitle}</p>` : ''}</div>${link ? `<a class="text-link" href="#${link}">${label}${icon('arrow')}</a>` : ''}</div>${content}</section>` }
function pageHeading(title, subtitle = '', action = '') { return `<div class="page-heading"><div><h1>${esc(title)}</h1>${subtitle ? `<p>${subtitle}</p>` : ''}</div>${action}</div>` }
function empty(title, copy, action = 'explore') { return `<div class="empty-state">${icon('music')}<h2>${esc(title)}</h2><p>${esc(copy)}</p>${action === 'explore' ? '<button class="button-primary" data-route="/search">Найти музыку</button>' : ''}</div>` }
const isDemo = item => !item?.externalReferences || item.externalReferences.some(ref => ref.providerId === 'demo-catalog')
const playbackLabel = () => player.resource?.providerId==='offline'?'На устройстве':isDemo(player.track) ? 'Демо · оригинал' : player.resource?.kind==='youtube-embed'?'YouTube · видеоверсия':player.resource?.providerId === 'youtube-ytdlp' ? 'YouTube · аудио' : 'Вариант воспроизведения'
function demoFootnote() { const text=apiClient&&state.route==='/search'&&state.catalogSource==='youtube'?'Записи и каналы YouTube':apiClient&&state.route==='/search'&&state.catalogSource==='musicbrainz'?'Данные каталога: <a href="https://musicbrainz.org" target="_blank" rel="noopener noreferrer">MusicBrainz</a>':apiClient&&runtime.catalogProvider!=='demo-catalog'?'Каталог MusicStream · доступность зависит от источника':'Демонстрационный каталог · оригинальные аудиофрагменты, 24–32 с';return `<p class="section-footer">${icon('info')}${text}</p>` }

function renderHome() {
  if(apiClient&&runtime.catalogProvider!=='demo-catalog')return renderRealHome()
  const recent = [...new Set(library.history.map(x => x.trackId))].slice(0, 6)
  const recentHtml = recent.length ? `<section class="section"><div class="section-heading"><h2>Недавно слушали</h2></div><div class="recent-grid">${recent.map(getTrack).filter(Boolean).map(t => `<button class="recent-tile" data-action="play-track" data-id="${t.id}"><img src="${coverForTrack(t)}" alt=""><span>${esc(t.title)}</span></button>`).join('')}</div></section>` : ''
  return `${pageHeading('В своём ритме', 'Знакомые чувства. Новая музыка.', '<span class="date-note">Хорошая музыка всегда кстати</span>')}
    ${recentHtml}
    <section class="hero"><div class="hero-text"><span class="eyebrow">ПОДБОРКА MUSICSTREAM</span><h2>Ночной<br>маршрут</h2><p>Мягкая электроника и огни за окном.<br>Музыка для времени, которое только твоё.</p><div class="hero-actions"><button class="button-primary" data-action="play-editorial" data-id="edit_night">${icon('play')}Слушать подборку</button><a class="text-link" href="#/playlist/edit_night">Открыть${icon('arrow')}</a></div></div><div class="hero-cover"><img src="./assets/covers/midnight.svg" alt="Ночной маршрут — После полуночи"></div></section>
    ${section('Открой для себя', `<div class="album-grid">${releases.filter(isDemo).map(albumCard).join('')}</div>`, { link: '/search', label: 'Исследовать' })}
    <div class="two-column-section"><div>${section('Задержись на этих треках', trackList(['trk_midnight_1', 'trk_focus_2', 'trk_cities_1', 'trk_silence_2'], 'home'), { subtitle: 'Несколько отправных точек для нового маршрута', link: '/playlist/edit_new', label: 'Вся подборка' })}</div><aside class="listening-note"><div class="note-art" aria-hidden="true"><i></i><i></i><i></i><i></i></div><span class="eyebrow">МЕНЬШЕ ШУМА</span><h3>Больше места<br>для музыки.</h3><p>Собери свою коллекцию.<br>Возвращайся к тому, что откликается.</p><a class="text-link" href="#/library">Моя музыка${icon('arrow')}</a></aside></div>
    ${demoFootnote()}`
}
function renderRealHome(){
  const recent=[...new Set(library.history.map(item=>item.trackId))].filter(id=>getTrack(id)).slice(0,6),albums=library.savedReleaseIds.map(getRelease).filter(Boolean),followed=library.followedArtistIds.map(getArtist).filter(Boolean)
  const start=recent[0]||library.savedTrackIds.find(id=>getTrack(id)),welcome=accountSession?.user?`С возвращением, ${accountSession.user.username}`:'Музыка в твоём ритме'
  return `${pageHeading(welcome,'Слушай знакомое. Находи своё.')}<section class="hero real-home-hero"><div class="hero-text"><span class="eyebrow">ТВОЙ MUSICSTREAM</span><h2>Включи то,<br>что откликается.</h2><p>От любимого исполнителя до новой находки.<br>Всё начинается с одной песни.</p><div class="hero-actions">${start?`<button class="button-primary" data-action="play-track" data-id="${start}">${icon('play')}Продолжить слушать</button>`:'<button class="button-primary" data-route="/search">Найти музыку</button>'}<a class="text-link" href="#/library">Моя музыка${icon('arrow')}</a></div></div><div class="real-home-art" aria-hidden="true"><span></span><span></span><span></span><span></span><span></span></div></section>
    ${recent.length?section('Недавно слушали',`<div class="recent-grid">${recent.map(getTrack).map(track=>`<button class="recent-tile" data-action="play-track" data-id="${track.id}"><img src="${coverForTrack(track)}" alt=""><span>${esc(track.title)}</span></button>`).join('')}</div>`,{link:'/history',label:'Вся история'}):''}
    ${homeFeed.trackIds.length?section('Сейчас на YouTube',trackList(homeFeed.trackIds.slice(0,8),'feed_trending'),{subtitle:'Музыкальные записи из текущей подборки YouTube',link:'/playlist/feed_trending',label:'Вся подборка'}):''}
    ${library.playlists.length?section('Твои плейлисты',`<div class="playlist-grid">${library.playlists.slice(0,4).map(playlistCard).join('')}</div>`,{link:'/library',label:'Вся коллекция'}):''}
    ${albums.length?section('Твои альбомы',`<div class="album-grid">${albums.slice(0,6).map(albumCard).join('')}</div>`):''}
    ${followed.length?section('Твои исполнители',`<div class="artist-grid">${followed.slice(0,6).map(artistCard).join('')}</div>`):''}
    ${!recent.length&&!homeFeed.trackIds.length?section('С чего начнём?',empty('Найди первую запись','В поиске доступны исполнители, альбомы и треки. Сохраняй то, к чему захочется вернуться.')):''}`
}
function searchSources(){return apiClient&&runtime.catalogProviders?.includes('youtube')?`<div class="filter-row source-filters" aria-label="Где искать">${[['musicbrainz','Музыка'],['youtube','YouTube']].map(([id,name])=>`<button class="filter-pill ${state.catalogSource===id?'active':''}" data-action="search-source" data-id="${id}" aria-pressed="${state.catalogSource===id}">${name}</button>`).join('')}</div>`:''}
const searchKey=()=>JSON.stringify([state.query.trim(),state.searchType,state.catalogSource])

async function renderSearch() {
  const generation = ++searchGeneration
  const query = state.query.trim()
  const filters = [['all', 'Всё'], ['tracks', 'Треки'], ['releases', 'Альбомы'], ['artists', 'Исполнители']]
  let html = pageHeading(query ? `Результаты поиска` : 'Найди своё звучание', query ? `По запросу «${esc(query)}»` : 'От знакомого имени до случайной находки.')
  html+=searchSources()
  if (!query) {
    html += `<div class="search-prompt"><h2>С чего начнём?</h2><p>${apiClient && runtime.catalogProvider === 'musicbrainz' ? 'Введи название трека, альбома или имя исполнителя.' : 'Введи название, имя исполнителя или настроение. В демокаталоге попробуй «NOVA», «ночь» или «Soft Focus».'}</p></div><div class="browse-grid">${[['Электроника', 'Электроника', 'midnight'], ['Инди', 'Инди', 'cities'], ['Эмбиент', 'Эмбиент', 'light']].map(([label, q, art]) => `<button class="browse-tile" data-action="search-query" data-query="${q}"><span>${label}</span><img src="./assets/covers/${art}.svg" alt=""></button>`).join('')}</div>`
    html += `<div style="margin-top:32px">${section('Начни с исполнителя', `<div class="artist-grid">${artists.map(artistCard).join('')}</div>`)}</div>`
    return html
  }
  searchController = new AbortController()
  const key=searchKey(),cached=state.searchCache.get(key)
  let result=cached?structuredClone(cached):null
  if(!result||state.searchLoadMore){
    const next=await demoCatalog.search(query,{type:state.searchType,providerId:state.catalogSource,signal:searchController.signal,cursor:state.searchLoadMore?cached?.nextCursor:undefined})
    if(generation!==searchGeneration||state.route!=='/search')return null
    result=cached&&state.searchLoadMore?{...next,...Object.fromEntries(['artists','releases','tracks'].map(kind=>[kind,[...new Map([...cached[kind],...next[kind]].map(entity=>[entity.id,entity])).values()]]))}:next
    state.searchLoadMore=false;if(state.searchCache.size>=12)state.searchCache.delete(state.searchCache.keys().next().value);state.searchCache.set(key,structuredClone(result))
  }
  if (generation !== searchGeneration || state.route !== '/search') return null
  // Genre browsing is a catalog concern; audio providers are never queried here.
  const genreArtists = artists.filter(a => a.genre.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
  if (genreArtists.length && !apiClient) {
    for (const a of genreArtists) {
      if (!result.artists.some(x => x.id === a.id)) result.artists.push(a)
      for (const r of releases.filter(r => r.artistIds.includes(a.id))) if (!result.releases.some(x => x.id === r.id)) result.releases.push(r)
      for (const t of tracks.filter(t => t.artistIds.includes(a.id))) if (!result.tracks.some(x => x.id === t.id)) result.tracks.push(t)
    }
  }
  if (query.toLocaleLowerCase() === 'ночь' && !apiClient) {
    result.tracks = tracks.filter(t => t.releaseId === 'rel_midnight'); result.releases = [getRelease('rel_midnight')]; result.artists = [getArtist('art_nova')]
  }
  html += `<div class="filter-row">${filters.map(([key, label]) => `<button class="filter-pill ${state.searchType === key ? 'active' : ''}" data-action="search-filter" data-id="${key}" aria-pressed="${state.searchType === key}">${label}</button>`).join('')}</div>`
  const type = state.searchType
  const exactArtist = result.artists.find(artist => artist.name.toLocaleLowerCase() === query.toLocaleLowerCase())
  if (apiClient && type === 'all' && exactArtist) html += section('Лучшее совпадение', `<div class="artist-grid">${artistCard(exactArtist)}</div>`)
  const hasAny = (type === 'all' ? result.tracks.length + result.releases.length + result.artists.length : result[type].length) > 0
  if (!hasAny) return html + empty('Пока ничего не нашлось', apiClient && runtime.catalogProvider === 'musicbrainz' ? 'Попробуй другое название или имя исполнителя.' : 'Попробуй другое название или имя исполнителя. В прототипе доступен небольшой демонстрационный каталог.', '')
  if ((type === 'all' || type === 'tracks') && result.tracks.length) html += section('Треки', trackList(type === 'all' ? result.tracks.slice(0, 5).map(t => t.id) : result.tracks.map(t => t.id), 'search'))
  if ((type === 'all' || type === 'releases') && result.releases.length) html += section('Альбомы и EP', `<div class="album-grid">${result.releases.map(albumCard).join('')}</div>`)
  if ((type === 'all' || type === 'artists') && result.artists.length) html += section('Исполнители', `<div class="artist-grid">${result.artists.map(artistCard).join('')}</div>`)
  return html + (result.nextCursor&&type!=='all'?'<button class="button-secondary" data-action="search-more">Показать ещё</button>':'') + demoFootnote()
}

function renderRelease(id) {
  const release = getRelease(id)
  if (!release) return empty('Альбом не найден', 'Загляни в каталог — там есть с чего начать.')
  const isSaved = library.savedReleaseIds.includes(id)
  return `<section class="release-hero"><img class="release-hero-cover" src="${release.artwork}" alt="Обложка ${esc(release.title)}"><div class="release-hero-text"><p class="eyebrow">${esc(release.type.toUpperCase())}</p><h1>${esc(release.title)}</h1><div class="release-description"><a href="#/artist/${release.artistIds[0]}">${esc(artistNames(release))}</a><span class="dot">·</span><span>${release.year}</span><span class="dot">·</span><span>${countText(release.trackIds)}</span><span class="dot">·</span><span>${durationText(release.trackIds)}</span></div></div></section>
    <div class="release-actions"><button class="play-round" data-action="play-release" data-id="${id}" aria-label="Слушать альбом ${esc(release.title)}">${icon('play')}</button><button class="button-secondary ${isSaved ? 'saved' : ''}" data-action="save-release" data-id="${id}" aria-pressed="${isSaved}">${icon(isSaved ? 'check' : 'plus')}${isSaved ? 'В библиотеке' : 'Сохранить альбом'}</button><span class="duration-note">${isDemo(release) ? 'Демофрагменты' : ''}</span></div>
    ${trackList(release.trackIds, id, true)}<p class="release-notes">${isDemo(release) ? '2026 · MusicStream Demo Sessions<br>Оригинальная демонстрационная музыка. Исполнители и названия вымышлены.' : release.externalReferences?.some(ref=>ref.providerId==='youtube')?'Музыкальная запись YouTube. Доступность зависит от источника.':'Данные релиза: MusicBrainz. Для воспроизведения требуется доступный аудиоисточник.'}</p>
    ${section('Ещё для тебя', `<div class="album-grid">${releases.filter(r => r.id !== id).slice(0, 3).map(albumCard).join('')}</div>`)}`
}
function renderArtist(id) {
  const artist = getArtist(id)
  if (!artist) return empty('Исполнитель не найден', 'Попробуй найти другую музыку.')
  const albums = releases.filter(r => r.artistIds.includes(id)); const following = library.followedArtistIds.includes(id)
  return `<section class="artist-hero"><img src="${albums[0]?.artwork || './assets/covers/catalog.svg'}" alt=""><div><span class="eyebrow">ИСПОЛНИТЕЛЬ · ${esc((artist.genre || '').toUpperCase())}</span><h1>${esc(artist.name)}</h1><p>${esc(artist.bio)}</p><button class="button-secondary ${following ? 'saved' : ''}" data-action="follow-artist" data-id="${id}" aria-pressed="${following}">${icon(following ? 'check' : 'plus')}${following ? 'Вы подписаны' : 'Подписаться'}</button></div></section>
  ${section('Начни с этих треков', trackList(albums.flatMap(r => r.trackIds), albums[0]?.id || ''))}
  ${section('Релизы', `<div class="album-grid">${albums.map(albumCard).join('')}</div>`)}${demoFootnote()}`
}
function playlistCard(playlist) {
  const first = getTrack(playlist.trackIds[0]); const art = first ? coverForTrack(first) : null
  return `<article class="playlist-card"><a href="#/playlist/${playlist.id}">${art ? `<div class="album-cover"><img src="${art}" alt="" loading="lazy"></div>` : `<div class="playlist-cover">${icon('music')}</div>`}<span class="album-title">${esc(playlist.name)}</span><span class="album-subtitle">${countText(playlist.trackIds)} · Твой плейлист</span></a></article>`
}
function renderLibrary() {
  const tab = state.libraryTab
  let html = pageHeading('Моя музыка', 'Всё, что хочется оставить с собой.')
  html+='<div class="account-actions library-shortcuts"><button class="button-secondary" data-route="/history">История</button><button class="button-secondary" data-route="/downloads">Загрузки</button></div>'
  html += `<div class="library-top"><div class="filter-row">${[['all', 'Всё'], ['playlists', 'Плейлисты'], ['releases', 'Альбомы'], ['artists', 'Исполнители']].map(([id, label]) => `<button class="filter-pill ${tab === id ? 'active' : ''}" data-action="library-filter" data-id="${id}" aria-pressed="${tab === id}">${label}</button>`).join('')}</div><button class="button-secondary" data-action="create-playlist">${icon('plus')}Новый плейлист</button></div>`
  if (tab === 'all' || tab === 'playlists') html += section(tab === 'all' ? 'Твои плейлисты' : 'Плейлисты', `<div class="playlist-grid"><article class="playlist-card"><a href="#/liked"><div class="playlist-cover liked-cover">${icon('heart')}</div><span class="album-title">Любимые треки</span><span class="album-subtitle">${countText(library.savedTrackIds)}</span></a></article>${library.playlists.map(playlistCard).join('')}</div>`)
  if (tab === 'all' || tab === 'releases') { const albums = library.savedReleaseIds.map(getRelease).filter(Boolean); html += section('Сохранённые альбомы', albums.length ? `<div class="album-grid">${albums.map(albumCard).join('')}</div>` : empty('Место для любимых альбомов', 'Сохрани альбом — он появится здесь.')) }
  if (tab === 'all' || tab === 'artists') { const followed = library.followedArtistIds.map(getArtist).filter(Boolean); html += section('Твои исполнители', followed.length ? `<div class="artist-grid library-artist-grid">${followed.map(artistCard).join('')}</div>` : empty('Следи за своим звучанием', 'Подпишись на исполнителей, к которым хочется возвращаться.')) }
  return html
}
function renderPlaylist(id) {
  const liked = id === 'liked'; const editorial = editorialPlaylists.find(p => p.id === id)
  const playlist = liked ? { id: 'liked', name: 'Любимые треки', trackIds: library.savedTrackIds } : editorial || library.playlists.find(p => p.id === id) || state.sharedPlaylists[id]
  if (!playlist) return empty('Плейлист не найден', 'Создай свой плейлист или выбери подборку в каталоге.')
  const first = getTrack(playlist.trackIds[0]); const art = first ? coverForTrack(first) : null
  return `<section class="release-hero">${liked ? `<div class="playlist-cover liked-cover">${icon('heart')}</div>` : art ? `<img class="release-hero-cover" src="${art}" alt="">` : `<div class="playlist-cover">${icon('music')}</div>`}<div class="release-hero-text"><p class="eyebrow">${editorial ? 'ПОДБОРКА MUSICSTREAM' : 'ТВОЯ КОЛЛЕКЦИЯ'}</p><h1>${esc(playlist.name)}</h1><div class="release-description"><span>${countText(playlist.trackIds)}</span><span class="dot">·</span><span>${durationText(playlist.trackIds)}</span></div>${editorial ? `<p class="release-notes" style="margin:9px 0 0">${esc(editorial.subtitle)}</p>` : ''}</div></section>
  <div class="release-actions"><button class="play-round" data-action="play-playlist" data-id="${id}" aria-label="Слушать плейлист ${esc(playlist.name)}" ${playlist.trackIds.length ? '' : 'disabled'}>${icon('play')}</button>${!editorial && !liked && library.playlists.some(p=>p.id===id) ? `<div class="playlist-management"><button class="button-secondary" data-action="rename-playlist" data-id="${id}">Изменить название</button><button class="button-secondary button-danger" data-action="delete-playlist" data-id="${id}">Удалить</button>${accountSession?.user?`<button class="button-secondary" data-action="playlist-visibility" data-id="${id}">${playlist.visibility==='public'?'Сделать приватным':'Открыть по ссылке'}</button>${playlist.visibility==='public'?`<button class="button-secondary" data-action="share-playlist" data-id="${id}">Скопировать ссылку</button>`:''}`:''}</div>` : ''}<a class="text-link" href="#/search">Добавить музыку${icon('arrow')}</a></div>
  ${playlist.trackIds.length ? trackList(playlist.trackIds, id, true) : empty('Здесь начинается твой плейлист', 'Найди трек и добавь его через меню с тремя точками.')}`
}
function transportMarkup() {
  const active = ['playing', 'loading', 'resolving'].includes(player.state.status)
  const loading = ['loading', 'resolving'].includes(player.state.status)
  return `<div class="transport"><button class="icon-button shuffle ${player.queue.shuffle ? 'active' : ''}" data-action="shuffle" aria-label="Перемешивание" aria-pressed="${player.queue.shuffle}">${icon('shuffle')}</button><button class="icon-button previous" data-action="previous" aria-label="Предыдущий трек">${icon('prev')}</button><button class="play-main" data-action="play-toggle" aria-label="${active ? 'Пауза' : player.state.status === 'error' ? 'Повторить воспроизведение' : 'Воспроизвести'}">${loading ? '<span class="spinner" aria-hidden="true"></span>' : icon(active ? 'pause' : 'play')}</button><button class="icon-button next" data-action="next" aria-label="Следующий трек">${icon('next')}</button><button class="icon-button repeat ${player.queue.repeat !== 'off' ? 'active' : ''} ${player.queue.repeat === 'one' ? 'repeat-one' : ''}" data-action="repeat" aria-label="Повтор: ${player.queue.repeat === 'off' ? 'выключен' : player.queue.repeat === 'one' ? 'одного трека' : 'всей очереди'}" aria-pressed="${player.queue.repeat !== 'off'}">${icon('repeat')}</button></div>`
}
function volumeMarkup() {
  return `<div class="volume-control"><button class="icon-button volume-toggle" data-action="mute" aria-label="${player.audio.volume ? 'Выключить звук' : 'Включить звук'}">${icon(player.audio.volume ? 'volume' : 'muted')}</button><input class="volume-range" aria-label="Громкость" type="range" min="0" max="1" step="0.01" value="${player.audio.volume}"></div>`
}
function nowQueueMarkup() {
  const upcoming = player.queue.items.map((id, index) => ({ track: getTrack(id), index })).filter(x => x.track && x.index > player.queue.index)
  return `<div class="listening-queue-heading"><h2>Следующие треки</h2><span>${upcoming.length}</span></div><div class="listening-queue-list">${upcoming.map(({ track: t, index }) => `<article class="listening-queue-item"><button class="listening-queue-cover" data-action="queue-select" data-index="${index}" aria-label="Включить ${esc(t.title)} из очереди"><img src="${coverForTrack(t)}" alt="">${icon('play')}</button><div class="listening-queue-copy"><button class="listening-queue-title" data-action="queue-select" data-index="${index}">${esc(t.title)}</button><a href="#/artist/${t.artistIds[0]}">${esc(artistNames(t))}</a></div><span class="listening-queue-duration">${fmt(t.durationMs / 1000)}</span><div class="listening-queue-actions"><button class="icon-button" data-action="queue-up" data-index="${index}" aria-label="Выше в очереди: ${esc(t.title)}" ${index === player.queue.index + 1 ? 'disabled' : ''}>${icon('up')}</button><button class="icon-button" data-action="queue-remove" data-index="${index}" aria-label="Убрать из очереди: ${esc(t.title)}">${icon('close')}</button></div></article>`).join('')}</div>${upcoming.length ? '' : `<div class="listening-empty">${icon('queue')}<h3>Что послушаем дальше?</h3><p>Добавляй треки в очередь<br>и оставайся в своём ритме.</p></div>`}<button class="listening-add" data-route="/search">${icon('plus')}Добавить музыку</button>`
}
function nowPanelMarkup() {
  if(state.nowTab!=='lyrics')return nowQueueMarkup()
  const entry=lyricsCache.get(player.queue.currentId),data=entry?.data
  if(entry?.status==='loading')return `<div class="listening-lyrics-empty" role="status"><span class="spinner"></span><p>Ищем текст…</p></div>`
  if(data?.events?.length)return `<div class="lyrics-lines">${data.events.map((line,index)=>`<button data-action="seek-lyric" data-time="${line.timeMs/1000}" data-lyric-index="${index}">${esc(line.text)}</button>`).join('')}</div><p class="lyrics-credit">Текст: <a href="https://lrclib.net" target="_blank" rel="noopener noreferrer">LRCLIB</a></p>`
  if(data?.plainLyrics)return `<div class="lyrics-plain">${esc(data.plainLyrics).replace(/\n/g,'<br>')}</div><p class="lyrics-credit">Текст: LRCLIB</p>`
  const instrumental=isDemo(player.track)||data?.status==='instrumental'
  return `<div class="listening-lyrics-empty"><div class="listening-lyrics-symbol">${icon('music')}</div><h2>${instrumental?'Музыка без слов':'Текст пока недоступен'}</h2><p>${instrumental?'У этого инструментального<br>фрагмента нет текста.':esc(entry?.error||'Для этой записи текст не найден.')}</p>${!instrumental?'<button class="listening-text-link" data-action="lyrics-retry">Попробовать ещё раз</button>':''}<button class="listening-text-link" data-action="now-tab" data-id="queue">Открыть очередь${icon('arrow')}</button></div>`
}
function loadLyrics(){
  const id=player.queue.currentId;if(!id||state.nowTab!=='lyrics'||lyricsCache.has(id))return
  if(isDemo(player.track)){lyricsCache.set(id,{status:'ready',data:{status:'instrumental'}});return}
  if(!apiClient){lyricsCache.set(id,{status:'ready',data:{status:'not-found'}});return}
  lyricsController?.abort();lyricsController=new AbortController();lyricsCache.set(id,{status:'loading'});lastLyricIndex=-1
  apiClient.request(`/tracks/${id}/lyrics`,{signal:lyricsController.signal}).then(data=>{lyricsCache.set(id,{status:'ready',data});if(player.queue.currentId===id)updateNowPanel()}).catch(error=>{if(error.name==='AbortError')lyricsCache.delete(id);else{lyricsCache.set(id,{status:'error',error:error.message});if(player.queue.currentId===id)updateNowPanel()}})
}
function updateLyricsHighlight(){
  if(state.route!=='/now'||state.nowTab!=='lyrics')return
  const lines=lyricsCache.get(player.queue.currentId)?.data?.events;if(!lines?.length)return
  let index=-1;for(let i=0;i<lines.length&&lines[i].timeMs<=player.state.position*1000;i++)index=i
  for(const line of document.querySelectorAll('[data-lyric-index]')){const active=Number(line.dataset.lyricIndex)===index;line.classList.toggle('is-active',active);if(active)line.setAttribute('aria-current','true');else line.removeAttribute('aria-current')}
  if(index!==lastLyricIndex&&Date.now()-lastManualLyricsScroll>8000){const active=document.querySelector(`[data-lyric-index="${index}"]`);active?.scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})}lastLyricIndex=index
}
function stopRadio(){state.radioSeed=null;state.radioLoading=false;radioController?.abort()}
async function startRadio(id){
  const intent=++playIntent;radioController?.abort();radioController=new AbortController();state.radioLoading=true;toast('Подбираем музыку для радио…')
  try{const result=apiClient?await apiClient.request(`/radio/${id}`,{signal:radioController.signal}):{trackIds:tracks.filter(track=>track.id!==id&&track.available).map(track=>track.id)};if(intent!==playIntent)return;mergeCatalog(result);const ids=[id,...result.trackIds.filter(trackId=>trackId!==id)];if(ids.length<2)throw new Error('Новых записей пока не нашлось. Попробуй другой трек.');state.radioSeed=id;if(player.queue.currentId===id&&player.resource){player.queue.replace(ids);player.emit();await player.resume()}else await player.playList(ids);toast('Радио по треку включено')}
  catch(error){if(error.name!=='AbortError')toast(error.message)}finally{state.radioLoading=false}
}
async function refillRadio(){
  if(!state.radioSeed||state.radioLoading||!apiClient||player.queue.items.length-player.queue.index>3)return
  state.radioLoading=true;const seed=state.radioSeed;radioController=new AbortController()
  try{const result=await apiClient.request(`/radio/${seed}?${new URLSearchParams({exclude:player.queue.items.slice(-200).join(',')})}`,{signal:radioController.signal});if(state.radioSeed!==seed)return;mergeCatalog(result);const fresh=result.trackIds.filter(id=>!player.queue.items.includes(id));if(!fresh.length){state.radioSeed=null;return}for(const id of fresh)player.queue.append(id);if(player.state.status==='ended')player.next();else player.emit()}
  catch(error){if(error.name!=='AbortError')state.radioSeed=null}finally{state.radioLoading=false}
}
function renderNow() {
  const track = player.track
  if (!track) return `<div class="listening-no-track"><button class="icon-button" data-action="collapse-player" aria-label="Свернуть плеер">${icon('down')}</button>${empty('Выбери первый трек', 'Твоя очередь начнётся с него.')}</div>`
  const release = getRelease(track.releaseId)
  return `<section class="listening-shell" data-view="${state.nowTab}" style="--album-color:${release.color};--album-art:url('${release.artwork}')" aria-label="Развёрнутый плеер">
    <div class="listening-atmosphere" aria-hidden="true"></div>
    <header class="listening-header"><button class="listening-collapse icon-button" data-action="collapse-player" aria-label="Свернуть плеер">${icon('down')}</button><div class="listening-context"><span>СЕЙЧАС ИГРАЕТ</span><a href="#/release/${release.id}">${esc(release.title)}</a></div><button class="listening-menu icon-button" data-action="track-menu" data-id="${track.id}" aria-label="Действия с текущим треком" aria-haspopup="menu">${icon('more')}</button></header>
    <div class="listening-layout"><div class="listening-primary" id="listening-primary"><div class="listening-art"><img src="${release.artwork}" alt="Обложка ${esc(release.title)}"></div>
      <div class="listening-track"><div><h1>${esc(track.title)}</h1><a class="listening-artist" href="#/artist/${track.artistIds[0]}">${esc(artistNames(track))}</a></div><button class="listening-like icon-button ${saved(track.id) ? 'heart-on' : ''}" data-action="like-track" data-id="${track.id}" aria-label="${saved(track.id) ? 'Убрать текущий трек из любимых' : 'Сохранить текущий трек'}" aria-pressed="${saved(track.id)}">${icon('heart')}</button></div>
      <div class="listening-progress"><input class="seek listening-seek" data-seek aria-label="Позиция воспроизведения" type="range" min="0" max="${player.state.duration || 1}" value="${player.state.position || 0}" step="0.1"><div class="listening-times"><span data-elapsed>${fmt(player.state.position)}</span><span data-duration>${fmt(player.state.duration)}</span></div></div>
      <div class="listening-controls">${transportMarkup()}</div><div class="listening-error" id="now-error" role="status">${esc(player.state.error || '')}</div>
      <div class="listening-utilities">${volumeMarkup()}<button class="listening-source" data-action="audio-source" aria-label="Вариант воспроизведения">${icon('disc')}<span data-source-label>${playbackLabel()}</span></button></div>
    </div><aside class="listening-panel" aria-label="Очередь и текст песни"><div class="listening-panel-tabs" role="tablist" aria-label="Дополнительно"><button role="tab" data-action="now-tab" data-id="queue" aria-selected="${state.nowTab !== 'lyrics'}" tabindex="${state.nowTab !== 'lyrics' ? 0 : -1}" aria-controls="listening-panel-content">Далее</button><button role="tab" data-action="now-tab" data-id="lyrics" aria-selected="${state.nowTab === 'lyrics'}" tabindex="${state.nowTab === 'lyrics' ? 0 : -1}" aria-controls="listening-panel-content">Текст песни</button></div><div id="listening-panel-content" class="listening-panel-content" role="tabpanel">${nowPanelMarkup()}</div><div class="listening-panel-player"><button class="listening-panel-current" data-action="now-tab" data-id="art" aria-label="Вернуться к обложке"><img src="${release.artwork}" alt=""><span>${esc(track.title)}<small>${esc(artistNames(track))}</small></span></button><div class="listening-panel-transport">${transportMarkup()}</div></div></aside></div>
    <nav class="listening-mobile-tabs" aria-label="Вид плеера" role="tablist">${[['art', 'disc', 'Обложка'], ['queue', 'queue', 'Далее'], ['lyrics', 'lyrics', 'Текст']].map(([id, symbol, label]) => `<button role="tab" data-action="now-tab" data-id="${id}" aria-selected="${state.nowTab === id}" tabindex="${state.nowTab === id ? 0 : -1}" aria-controls="${id === 'art' ? 'listening-primary' : 'listening-panel-content'}">${icon(symbol)}${label}</button>`).join('')}</nav>
  </section>`
}
function updateNowPanel() {
  const shell = $('.listening-shell'); if (!shell) return
  shell.dataset.view = state.nowTab
  for (const tab of document.querySelectorAll('.listening-panel-tabs [role="tab"],.listening-mobile-tabs [role="tab"]')) {
    const active = tab.closest('.listening-panel-tabs') ? (tab.dataset.id === 'lyrics') === (state.nowTab === 'lyrics') : tab.dataset.id === state.nowTab
    tab.setAttribute('aria-selected', String(active)); tab.tabIndex = active ? 0 : -1
  }
  loadLyrics()
  const signature = JSON.stringify([state.nowTab, player.queue.items, player.queue.index,player.queue.currentId,lyricsCache.get(player.queue.currentId)?.status])
  if (signature !== nowPanelSignature) { $('#listening-panel-content').innerHTML = nowPanelMarkup(); nowPanelSignature = signature;lastLyricIndex=-1;updateLyricsHighlight() }
}
function updateNowControls() {
  for (const controls of document.querySelectorAll('.listening-controls,.listening-panel-transport')) {
    const focusedAction = controls.contains(document.activeElement) ? document.activeElement.dataset.action : null
    controls.innerHTML = transportMarkup()
    if (focusedAction) controls.querySelector(`[data-action="${focusedAction}"]`)?.focus({ preventScroll: true })
  }
  if ($('#now-error')) $('#now-error').textContent = player.state.error || ''
  if($('#now-error')&&player.state.error&&apiClient&&!isDemo(player.track)){
    const videoId=player.track.youtubeVideoId||player.track.externalReferences?.find(ref=>ref.providerId==='youtube')?.externalId
    $('#now-error').innerHTML=`<span>${esc(player.state.error)}</span><div class="account-actions"><button class="button-secondary" data-action="search-related">Найти другую запись</button>${/^[\w-]{11}$/.test(videoId||'')?`<a class="button-secondary" href="https://www.youtube.com/watch?v=${videoId}" target="_blank" rel="noopener noreferrer">Открыть YouTube</a>`:''}</div>`
  }
  if ($('[data-source-label]')) $('[data-source-label]').textContent = playbackLabel()
  updateProgress(); updateVolumes()
}

async function renderRoute({ preserveScroll = false } = {}) {
  const generation = ++navigationGeneration
  searchController?.abort()
  const hash = location.hash.slice(1) || '/home'; const parsed = new URL(hash, location.origin)
  state.route = parsed.pathname
  if (state.route !== '/now') state.contentRoute = hash
  document.documentElement.dataset.playerExpanded = String(state.route === '/now')
  const scroll = $('#main-content').scrollTop
  if (state.route === '/search' && parsed.searchParams.has('q')) state.query = parsed.searchParams.get('q') || ''
  if (state.route === '/search' && document.activeElement !== $('#search-input')) $('#search-input').value = state.query
  for (const node of document.querySelectorAll('[data-route]')) {
    const route = node.dataset.route
    const active = route === '/library' ? ['/library', '/liked', '/playlist'].some(p => state.route.startsWith(p)) : state.route === route
    node.classList.toggle('active', active)
    if (active) node.setAttribute('aria-current', 'page'); else node.removeAttribute('aria-current')
  }
  let html
  try {
  if (state.route === '/home') html = renderHome()
  else if (state.route === '/search') { if (apiClient && state.query.trim()&&!state.searchCache.has(searchKey())) $('#main-content').innerHTML = `<div role="status">${pageHeading('Ищем музыку…', 'Ищем треки, альбомы и исполнителей.')}${searchSources()}<span class="spinner" aria-hidden="true"></span></div>`; html = await renderSearch() }
  else if (state.route === '/library') html = renderLibrary()
  else if (state.route === '/account') html=renderAccount()
  else if (state.route === '/downloads') html=renderDownloads()
  else if (state.route === '/history') {if(accountSession?.user&&state.historyItems===null){const result=await apiClient.request('/me/history');mergeCatalog(result);state.historyItems=result.items;state.historyCursor=result.nextCursor}html=renderHistory()}
  else if (state.route.startsWith('/release/')) { const id = state.route.split('/')[2]; await ensureEntity('releases',id); html = renderRelease(id) }
  else if (state.route.startsWith('/artist/')) { const id = state.route.split('/')[2]; await ensureEntity('artists',id); html = renderArtist(id) }
  else if (state.route.startsWith('/playlist/')) {const id=state.route.split('/')[2];if(apiClient&&!editorialPlaylists.some(p=>p.id===id)&&!library.playlists.some(p=>p.id===id)){const result=await apiClient.get('playlists',id);mergeCatalog(result);state.sharedPlaylists[id]=result.playlist}html = renderPlaylist(id)}
  else if (state.route === '/liked') html = renderPlaylist('liked')
  else if (state.route === '/now') html = renderNow()
  else html = empty('Такой страницы пока нет', 'Вернись к музыке через поиск.')
  } catch (error) {
    if (generation !== navigationGeneration || error.name === 'AbortError') return
    html = `${empty('Не удалось загрузить музыку', error.message, 'none')}<button class="button-primary" data-action="retry-page">Попробовать ещё раз</button>`
  }
  if (generation !== navigationGeneration) return
  if (html !== null) { $('#main-content').innerHTML = html; $('#main-content').scrollTop = preserveScroll ? scroll : 0 }
  if (state.route === '/now') { $('#main-content').dataset.nowId = player.queue.currentId || ''; nowPanelSignature = '';updateNowPanel(); updateProgress(); updateVolumes() }
  renderQueue()
  requestAnimationFrame(()=>player.audio.layoutDock?.())
  document.title = state.route.startsWith('/release/') ? `${getRelease(state.route.split('/')[2])?.title || 'Альбом'} — MusicStream` : 'MusicStream — твой ритм'
}
function renderSidebar() {
  $('#sidebar-liked-count').textContent = countText(library.savedTrackIds)
  $('#sidebar-playlists').innerHTML = library.playlists.map(p => `<button class="collection-item" data-route="/playlist/${p.id}"><span class="playlist-mark">${icon('music')}</span><span>${esc(p.name)}<small>${countText(p.trackIds)}</small></span></button>`).join('')
  renderAccountIdentity()
}

function renderPlayer() {
  const track = player.track
  const subtitle = player.state.status === 'resolving' ? 'Ищем запись…' : player.state.status === 'loading' ? 'Загружаем аудио…' : player.state.status === 'error' ? 'Не удалось воспроизвести · повторить' : track ? artistNames(track) : 'Выбери музыку в каталоге'
  $('#player').innerHTML = `<div class="player-track">${track ? `<button class="player-art" data-route="/now" aria-label="Открыть сейчас играет"><img src="${coverForTrack(track)}" alt=""></button>` : `<div class="player-art playlist-mark">${icon('music')}</div>`}<div class="player-track-copy"><button class="player-track-name" data-route="/now">${esc(track?.title || 'Твой следующий трек')}</button><p class="player-track-subtitle ${player.state.status === 'error' ? 'player-error' : ''}" title="${esc(player.state.error || '')}">${esc(subtitle)}</p></div>${track ? `<button class="icon-button ${saved(track.id) ? 'heart-on' : ''}" data-action="like-track" data-id="${track.id}" aria-label="${saved(track.id) ? 'Убрать текущий трек из любимых' : 'Сохранить текущий трек'}" aria-pressed="${saved(track.id)}">${icon('heart')}</button>` : ''}</div>
    <div class="player-center">${transportMarkup()}<div class="progress-row"><span id="elapsed" data-elapsed>${fmt(player.state.position)}</span><input class="seek" id="seek" aria-label="Позиция воспроизведения" type="range" min="0" max="${player.state.duration || 1}" value="${player.state.position || 0}" step="0.1"><span id="total-duration" data-duration>${fmt(player.state.duration)}</span></div></div>
    <div class="player-right"><button class="icon-button" data-action="lyrics-open" aria-label="Открыть текст песни">${icon('lyrics')}</button><button class="icon-button ${state.queueOpen ? 'active' : ''}" data-action="queue-toggle" aria-label="Открыть очередь" aria-expanded="${state.queueOpen}">${icon('queue')}</button>${volumeMarkup()}<button class="icon-button" data-route="/now" aria-label="Развернуть плеер">${icon('expand')}</button></div>`
  updateProgress(); updateVolumes()
}
function updateProgress() {
  const pct = Math.min(100, (player.state.position / (player.state.duration || 1)) * 100)
  for (const seek of document.querySelectorAll('#seek,[data-seek]')) { seek.max = player.state.duration || 1; seek.value = player.state.position || 0; seek.style.setProperty('--progress', `${pct}%`); seek.style.background = `linear-gradient(to right,currentColor ${pct}%,var(--line) ${pct}%)`; seek.setAttribute('aria-valuetext', `${fmt(player.state.position)} из ${fmt(player.state.duration)}`) }
  for (const label of document.querySelectorAll('[data-elapsed]')) label.textContent = fmt(player.state.position)
  for (const label of document.querySelectorAll('[data-duration]')) label.textContent = fmt(player.state.duration)
  updateLyricsHighlight()
}
function updateVolumes() {
  for (const input of document.querySelectorAll('.volume-range')) { if (input !== document.activeElement) input.value = player.audio.volume; input.style.setProperty('--volume', `${player.audio.volume * 100}%`); input.setAttribute('aria-valuetext', `${Math.round(player.audio.volume * 100)}%`) }
  for (const button of document.querySelectorAll('.volume-toggle')) { button.setAttribute('aria-label', player.audio.volume ? 'Выключить звук' : 'Включить звук'); button.innerHTML = icon(player.audio.volume ? 'volume' : 'muted') }
}
function renderQueue() {
  const panel = $('#queue-panel'); panel.hidden = !state.queueOpen || state.route === '/now'
  if (panel.hidden) return
  const track = player.track; const upcoming = player.queue.items.map((id, index) => ({ track: getTrack(id), index })).filter(x => x.index > player.queue.index && x.track)
  panel.innerHTML = `<div class="queue-heading"><h2>Далее</h2><button class="icon-button" data-action="queue-toggle" aria-label="Закрыть очередь">${icon('close')}</button></div><p class="queue-label">Сейчас играет</p>${track ? `<div class="queue-current"><img src="${coverForTrack(track)}" alt=""><div><strong>${esc(track.title)}</strong><span>${esc(artistNames(track))}</span></div></div>` : '<p class="queue-end">Выбери трек в каталоге</p>'}<div class="section-heading"><p class="queue-label" style="margin:0">Следующие треки</p><span class="muted" style="font-size:10px">${upcoming.length}</span></div>${upcoming.map(({ track: t, index }) => `<div class="queue-entry"><img src="${coverForTrack(t)}" alt=""><div><button class="track-name" data-action="queue-select" data-index="${index}">${esc(t.title)}</button><a class="track-artist" href="#/artist/${t.artistIds[0]}">${esc(artistNames(t))}</a><div class="queue-controls"><button class="icon-button" data-action="queue-up" data-index="${index}" aria-label="Выше в очереди: ${esc(t.title)}" ${index === player.queue.index + 1 ? 'disabled' : ''}>${icon('up')}</button><button class="icon-button" data-action="queue-down" data-index="${index}" aria-label="Ниже в очереди: ${esc(t.title)}" ${index === player.queue.items.length - 1 ? 'disabled' : ''}>${icon('down')}</button></div></div><button class="icon-button" data-action="queue-remove" data-index="${index}" aria-label="Убрать из очереди: ${esc(t.title)}">${icon('close')}</button></div>`).join('')}${!upcoming.length ? '<p class="queue-end">Дальше — твой выбор.<br>Добавь музыку через меню трека.</p>' : ''}<button class="queue-now-button" data-route="/now">Открыть плеер${icon('arrow')}</button>`
}
function onPlayerChange() {
  renderPlayer(); renderQueue()
  for (const row of document.querySelectorAll('[data-track-row]')) row.classList.toggle('current', row.dataset.trackRow === player.queue.currentId)
  if (state.route === '/now' && $('#main-content').dataset.nowId !== player.queue.currentId) { $('#main-content').dataset.nowId = player.queue.currentId || ''; renderRoute({ preserveScroll: true }) }
  if (state.route === '/now') { updateNowControls(); updateNowPanel() }
  refillRadio()
  requestAnimationFrame(()=>player.audio.layoutDock?.())
}
player.addEventListener('change', onPlayerChange)
player.addEventListener('time', updateProgress)
player.addEventListener('listen', event => { const entry={...event.detail,eventId:crypto.randomUUID()};library.history.unshift(entry);library.history=library.history.slice(0,200);persist({type:'listen',...entry}) })

function showDialog(content) { const dialog = $('#app-dialog'); if (dialog.open) dialog.close(); dialog.innerHTML = content; dialog.showModal() }
function dialogHeading(title) { return `<div class="dialog-heading"><h2 id="dialog-title">${esc(title)}</h2><button class="icon-button" data-action="dialog-close" aria-label="Закрыть диалог">${icon('close')}</button></div>` }
function playlistDialog(trackId) {
  state.pendingTrack = trackId
  const track = getTrack(trackId)
  showDialog(`${dialogHeading('Добавить в плейлист')}<p class="dialog-copy">${esc(track.title)} · ${esc(artistNames(track))}</p><div class="dialog-choices">${library.playlists.map(p => `<button class="dialog-choice" data-action="choose-playlist" data-id="${p.id}" ${p.trackIds.includes(trackId) ? 'disabled' : ''}><span class="playlist-mark">${icon('music')}</span><span>${esc(p.name)}<small>${p.trackIds.includes(trackId) ? 'Уже добавлен' : countText(p.trackIds)}</small></span></button>`).join('')}<button class="dialog-choice" data-action="create-playlist">${icon('plus')}Создать новый плейлист</button></div>`)
}
function createPlaylistDialog(id = null) {
  const playlist = id ? library.playlists.find(p => p.id === id) : null
  showDialog(`${dialogHeading(playlist ? 'Название плейлиста' : 'Новый плейлист')}<form id="playlist-form" data-playlist="${playlist?.id || ''}"><label class="form-label" for="playlist-name">Как назовём?</label><input class="dialog-input" id="playlist-name" name="name" placeholder="Например, по дороге домой" maxlength="80" value="${esc(playlist?.name || '')}" required autofocus><div class="dialog-footer"><button type="button" class="button-secondary" data-action="dialog-close">Отмена</button><button type="submit" class="button-primary">${playlist ? 'Сохранить' : 'Создать плейлист'}</button></div></form>`)
}
function showSourceDialog() {
  const names = { auto: 'Автоматически', 'demo-primary': 'Основной источник', 'demo-alternate': 'Резервный источник', 'youtube-ytdlp': 'YouTube · аудио','youtube-embed':'YouTube · видеоверсия' }
  const ids = apiClient ? ['auto',...runtime.audioProviders.filter(id => isDemo(player.track) ? id.startsWith('demo-') : !id.startsWith('demo-'))] : ['demo-primary','demo-alternate']
  showDialog(`${dialogHeading('Вариант воспроизведения')}<p class="dialog-copy">${esc(player.track?.title || '')}<br>Выбор источника сохраняет запись в твоей коллекции.</p><div class="dialog-choices">${ids.map(id => `<button class="dialog-choice ${player.preferredProvider === id ? 'active' : ''}" data-action="choose-source" data-id="${id}"><span class="playlist-mark">${icon('disc')}</span><span>${esc(names[id] || id)}<small>${isDemo(player.track) ? 'Оригинальный демофрагмент · WAV' : 'Только подходящая версия записи'}</small></span>${player.preferredProvider === id ? icon('check') : ''}</button>`).join('')}</div>`)
}
function closeMenu() { $('#context-menu').hidden = true; state.currentMenuTrack = null }
function showTrackMenu(button, id) {
  const track = getTrack(id); if (!track) return
  state.currentMenuTrack = id
  const menu = $('#context-menu')
  const ownPlaylistId = state.route.startsWith('/playlist/pl_')&&library.playlists.some(p=>p.id===state.route.split('/')[2]) ? state.route.split('/')[2] : null
  menu.innerHTML = `<button role="menuitem" data-action="next-track" data-id="${id}">${icon('next')}Воспроизвести следующим</button><button role="menuitem" data-action="last-track" data-id="${id}">${icon('queue')}Добавить в очередь</button><button role="menuitem" data-action="radio" data-id="${id}">${icon('shuffle')}Начать радио</button><button role="menuitem" data-action="add-playlist" data-id="${id}">${icon('plus')}Добавить в плейлист</button><button role="menuitem" data-action="like-track" data-id="${id}">${icon('heart')}${saved(id) ? 'Убрать из любимых' : 'В любимые'}</button><button role="menuitem" data-route="/release/${track.releaseId}">${icon('disc')}Открыть альбом</button>${ownPlaylistId ? `<button role="menuitem" data-action="remove-playlist-track" data-id="${id}" data-playlist="${ownPlaylistId}">${icon('close')}Убрать из плейлиста</button>` : ''}`
  if(ownPlaylistId){const playlist=library.playlists.find(p=>p.id===ownPlaylistId),index=playlist.trackIds.indexOf(id);for(const [direction,label,disabled]of [[-1,'Выше в плейлисте',index<=0],[1,'Ниже в плейлисте',index===playlist.trackIds.length-1]]){const button=document.createElement('button');button.setAttribute('role','menuitem');button.dataset.action='move-playlist-track';button.dataset.id=id;button.dataset.playlist=ownPlaylistId;button.dataset.direction=direction;button.disabled=disabled;button.textContent=label;menu.append(button)}}
  menu.hidden = false
  const downloaded=downloads.items.some(item=>item.trackId===id),offlineAction=document.createElement('button');offlineAction.setAttribute('role','menuitem');offlineAction.dataset.action=downloaded?'remove-download':'download-track';offlineAction.dataset.id=id;offlineAction.innerHTML=icon('down')+(downloaded?'Удалить загрузку':'Сохранить на устройство');menu.append(offlineAction)
  const box = button.getBoundingClientRect(); const menuBox = menu.getBoundingClientRect()
  menu.style.left = `${Math.max(12, Math.min(box.right - menuBox.width, innerWidth - menuBox.width - 12))}px`
  menu.style.top = `${Math.max(12, Math.min(box.bottom + 7, innerHeight - menuBox.height - 14))}px`
  menu.querySelector('button')?.focus()
}
function contextTrackIds(context, id) {
  if (getRelease(context)) return getRelease(context).trackIds
  if (context === 'liked') return library.savedTrackIds
  const playlist = editorialPlaylists.find(p => p.id === context) || library.playlists.find(p => p.id === context)
  return playlist ? playlist.trackIds : state.sharedPlaylists[context]?.trackIds || [id]
}

document.addEventListener('click', async event => {
  const button = event.target.closest('button, [data-route]')
  if (!event.target.closest('#context-menu') && button?.dataset.action !== 'track-menu') closeMenu()
  if (!button || button.disabled) return
  if (button.dataset.route) { go(button.dataset.route); return }
  const { action, id } = button.dataset; const index = Number(button.dataset.index)
  if (['play-release','play-editorial','play-playlist','play-track','play-toggle','next','previous','queue-select'].includes(action)) playIntent++
  if(['play-release','play-editorial','play-playlist','play-track'].includes(action))stopRadio()
  if (action !== 'track-menu') closeMenu()
  switch (action) {
    case 'play-release': { const intent = playIntent; try { await ensureEntity('releases',id); if (intent === playIntent) await player.playList(getRelease(id).trackIds) } catch (error) { if (intent === playIntent) toast(error.message) } break }
    case 'retry-page': renderRoute(); break
    case 'radio': await startRadio(id||player.queue.currentId);break
    case 'search-related': state.catalogSource=runtime.catalogProviders?.includes('youtube')?'youtube':runtime.catalogProvider;state.query=`${artistNames(player.track)} ${player.track.title}`;go('/search?q='+encodeURIComponent(state.query));break
    case 'seek-lyric': player.seek(Number(button.dataset.time));break
    case 'lyrics-retry': lyricsCache.delete(player.queue.currentId);nowPanelSignature='';updateNowPanel();break
    case 'play-editorial': await player.playList(editorialPlaylists.find(p => p.id === id).trackIds); break
    case 'play-playlist': { const ids = id === 'liked' ? library.savedTrackIds : (editorialPlaylists.find(p => p.id === id) || library.playlists.find(p => p.id === id)||state.sharedPlaylists[id]).trackIds; await player.playList(ids); break }
    case 'play-track': { const ids = contextTrackIds(button.dataset.context, id); await player.playList(ids, Math.max(0, ids.indexOf(id))); break }
    case 'play-toggle': player.toggle(); break
    case 'next': player.next(); break
    case 'previous': player.prev(); break
    case 'like-track': toggleSaved(id); break
    case 'save-release': library.savedReleaseIds = library.savedReleaseIds.includes(id) ? library.savedReleaseIds.filter(x => x !== id) : [...library.savedReleaseIds, id]; persist({type:'save-release',releaseId:id,saved:library.savedReleaseIds.includes(id)}); renderRoute({ preserveScroll: true }); break
    case 'follow-artist': library.followedArtistIds = library.followedArtistIds.includes(id) ? library.followedArtistIds.filter(x => x !== id) : [...library.followedArtistIds, id]; persist({type:'follow-artist',artistId:id,saved:library.followedArtistIds.includes(id)}); renderRoute({ preserveScroll: true }); break
    case 'shuffle': player.queue.shuffle = !player.queue.shuffle; player.emit(); break
    case 'repeat': player.queue.repeat = ['off', 'all', 'one'][(['off', 'all', 'one'].indexOf(player.queue.repeat) + 1) % 3]; player.emit(); break
    case 'queue-toggle': if (state.route === '/now') { state.nowTab = 'queue'; updateNowPanel() } else { state.queueOpen = !state.queueOpen; renderQueue(); renderPlayer() } break
    case 'now-tab': state.nowTab = id; updateNowPanel(); break
    case 'lyrics-open': state.nowTab = 'lyrics'; go('/now'); break
    case 'collapse-player': go(state.contentRoute || '/home'); break
    case 'mute': if (player.audio.volume > 0) { state.lastVolume = player.audio.volume; player.setVolume(0) } else player.setVolume(state.lastVolume || .65); break
    case 'queue-select': player.select(index); break
    case 'queue-remove': player.remove(index); break
    case 'queue-up': player.move(index, index - 1); break
    case 'queue-down': player.move(index, index + 1); break
    case 'track-menu': showTrackMenu(button, id); break
    case 'next-track': player.addNext(id); toast('Трек будет следующим'); break
    case 'last-track': player.addLast(id); toast('Добавлено в конец очереди'); break
    case 'add-playlist': playlistDialog(id); break
    case 'choose-playlist': { const added = addTrackToPlaylist(library, id, state.pendingTrack);persist({type:'add-playlist-track',playlistId:id,trackId:state.pendingTrack}); $('#app-dialog').close(); state.pendingTrack = null; toast(added ? 'Трек добавлен в плейлист' : 'Трек уже в этом плейлисте'); break }
    case 'create-playlist': if (!$('#app-dialog').open) state.pendingTrack = null; createPlaylistDialog(); break
    case 'rename-playlist': state.pendingTrack = null; createPlaylistDialog(id); break
    case 'move-playlist-track': {const playlist=library.playlists.find(p=>p.id===button.dataset.playlist);if(!playlist)break;const from=playlist.trackIds.indexOf(id),to=from+Number(button.dataset.direction);if(from<0||to<0||to>=playlist.trackIds.length)break;playlist.trackIds.splice(to,0,...playlist.trackIds.splice(from,1));persist({type:'reorder-playlist',playlistId:playlist.id,trackIds:[...playlist.trackIds]});renderRoute({preserveScroll:true});break}
    case 'remove-playlist-track': { const p = library.playlists.find(p => p.id === button.dataset.playlist); if (p) p.trackIds = p.trackIds.filter(x => x !== id);persist({type:'remove-playlist-track',playlistId:button.dataset.playlist,trackId:id}); renderRoute({ preserveScroll: true }); toast('Трек убран из плейлиста'); break }
    case 'delete-playlist': showDialog(`${dialogHeading('Удалить плейлист?')}<p class="dialog-copy">Плейлист «${esc(library.playlists.find(p=>p.id===id)?.name)}» будет удалён из твоей коллекции.</p><div class="dialog-footer"><button class="button-secondary" data-action="dialog-close">Отмена</button><button class="button-primary" data-action="confirm-delete-playlist" data-id="${id}">Удалить плейлист</button></div>`);break
    case 'confirm-delete-playlist': library.playlists=library.playlists.filter(p=>p.id!==id);persist({type:'delete-playlist',playlistId:id});$('#app-dialog').close();go('/library');toast('Плейлист удалён');break
    case 'playlist-visibility': {const p=library.playlists.find(p=>p.id===id);p.visibility=p.visibility==='public'?'private':'public';persist({type:'playlist-visibility',playlistId:id,visibility:p.visibility});renderRoute();break}
    case 'share-playlist': try{await navigator.clipboard.writeText(`${location.origin}${location.pathname}#/playlist/${id}`);toast('Ссылка скопирована')}catch{toast('Не удалось скопировать ссылку. Адрес плейлиста виден в строке браузера.')}break
    case 'account': go('/account');break
    case 'auth-dialog': showAuthDialog(id||'login');break
    case 'logout': try{for(const job of downloads.jobs.values())job.controller.abort();saveQueue();await accountSession.logout();player.pause();player.queue.replace([]);player.state.status='idle';player.emit();library=guestLibrary();state.historyItems=null;state.sharedPlaylists={};renderSidebar();renderRoute();toast('Ты вышел из аккаунта')}catch(error){toast(error.message)}break
    case 'download-track': try{const result=await downloads.download(getTrack(id));if(result==='saved')toast('Запись сохранена на устройстве');else if(result==='exists')toast('Запись уже сохранена на устройстве')}catch(error){toast(error.message)}break
    case 'remove-download': try{await downloads.remove(id);toast('Загрузка удалена')}catch(error){toast(error.message)}break
    case 'cancel-download': downloads.cancel(id);break
    case 'sync-retry': accountSession.retry();break
    case 'clear-history': library.history=[];state.historyItems=[];state.historyCursor=null;persist({type:'clear-history'});renderRoute();break
    case 'history-more': try{const result=await apiClient.request('/me/history?'+new URLSearchParams({cursor:state.historyCursor}));mergeCatalog(result);state.historyItems.push(...result.items);state.historyCursor=result.nextCursor;renderRoute({preserveScroll:true})}catch(error){toast(error.message)}break
    case 'search-source': state.catalogSource=id;state.searchType='all';state.searchLoadMore=false;renderRoute();break
    case 'search-more': state.searchLoadMore=true;renderRoute({preserveScroll:true});break
    case 'dialog-close': $('#app-dialog').close(); state.pendingTrack = null; break
    case 'search-filter': state.searchType = id;state.searchLoadMore=false; renderRoute({ preserveScroll: true }); break
    case 'library-filter': state.libraryTab = id; renderRoute({ preserveScroll: true }); break
    case 'search-query': state.query = button.dataset.query; $('#search-input').value = state.query; go(`/search?q=${encodeURIComponent(state.query)}`); break
    case 'back': if (history.length > 1) history.back(); else go('/home'); break
    case 'theme': { const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = theme; try { localStorage.setItem('musicstream:v2:theme', theme) } catch {} break }
    case 'audio-source': showSourceDialog(); break
    case 'choose-source': $('#app-dialog').close(); await player.changeSource(id); toast(player.state.error || 'Источник изменён. Трек и библиотека сохранены.'); break
    case 'about': showDialog(`${dialogHeading('Музыка начинается здесь')}<p class="dialog-copy">Это интерактивный прототип MusicStream v2. Все исполнители, альбомы и названия в демокаталоге вымышлены. Короткие аудиофрагменты созданы специально для демонстрации.</p><p class="dialog-copy">Плейлисты и избранное сохраняются в этом браузере. Старый MusicStream и его данные не изменяются.</p><button class="button-primary" data-action="dialog-close">Понятно, слушаем</button>`); break
  }
})
document.addEventListener('input', event => {
  if (event.target.id === 'search-input') {
    searchController?.abort()
    state.query = event.target.value; state.searchType = 'all'; clearTimeout(searchTimer)
    if(/^https?:\/\/(?:www\.|m\.)?(?:youtube\.com|youtu\.be)\//i.test(state.query)&&runtime.catalogProviders?.includes('youtube'))state.catalogSource='youtube'
    searchTimer = setTimeout(() => { const path = `/search?q=${encodeURIComponent(state.query)}`; if (state.route !== '/search') go(path); else { history.replaceState(null, '', `#${path}`); renderRoute({ preserveScroll: true }) } }, apiClient ? 350 : 100)
  }
  if (event.target.id === 'seek' || event.target.matches('[data-seek]')) player.seek(Number(event.target.value))
  if (event.target.matches('.volume-range')) { player.audio.volume = Number(event.target.value); if (player.audio.volume) state.lastVolume = player.audio.volume; updateVolumes() }
})
document.addEventListener('submit', event => {
  if (event.target.id !== 'playlist-form') return
  event.preventDefault(); const name = new FormData(event.target).get('name').trim(); if (!name) { $('#playlist-name').setCustomValidity('Введи название плейлиста'); $('#playlist-name').reportValidity(); return }
  const existing = event.target.dataset.playlist
  let playlist
  if (existing) { playlist = library.playlists.find(p => p.id === existing); playlist.name = name }
  else { playlist = { id: `pl_${crypto.randomUUID()}`, name, trackIds: state.pendingTrack ? [state.pendingTrack] : [], createdAt: Date.now() }; library.playlists.push(playlist) }
  state.pendingTrack = null;persist(existing?{type:'rename-playlist',playlistId:existing,name}:{type:'create-playlist',playlist}); $('#app-dialog').close(); go(`/playlist/${playlist.id}`); toast(existing ? 'Название сохранено' : 'Плейлист создан')
})
document.addEventListener('input', event => { if (event.target.id === 'playlist-name') event.target.setCustomValidity('') })
document.addEventListener('submit',async event=>{
  if(event.target.id!=='auth-form')return
  event.preventDefault();const form=event.target,fields=new FormData(form),guest=structuredClone(library),submit=form.querySelector('[type=submit]');submit.disabled=true;$('#auth-error').textContent=''
  try{await accountSession.authenticate(form.dataset.mode,{email:fields.get('email').trim(),password:fields.get('password'),...(form.dataset.mode==='register'?{username:fields.get('username').trim()}:{})});if(fields.get('importGuest'))accountSession.enqueue({type:'import-library',library:guest});$('#app-dialog').close();go('/library');toast('Твоя коллекция теперь в аккаунте')}
  catch(error){if($('#auth-error'))$('#auth-error').textContent=error.message}
  finally{submit.disabled=false}
})
document.addEventListener('keydown', event => {
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); $('#search-input').focus(); $('#search-input').select() }
  if (event.key === 'Escape') { const menuOpen = !$('#context-menu').hidden; closeMenu(); if (!$('#app-dialog').open && !menuOpen) { if (state.route === '/now') go(state.contentRoute || '/home'); else if (state.queueOpen) { state.queueOpen = false; renderQueue(); renderPlayer() } } }
  const tab = document.activeElement?.closest('[role="tab"][data-action="now-tab"]')
  if (tab && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
    event.preventDefault(); const tabs = [...tab.parentElement.querySelectorAll('[role="tab"]')]; const index = tabs.indexOf(tab)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
    state.nowTab = tabs[next].dataset.id; updateNowPanel(); tabs[next].focus()
  }
  if (event.code === 'Space' && !typing && !$('#app-dialog').open && $('#context-menu').hidden && !document.activeElement?.closest('button,a')) { event.preventDefault(); player.toggle() }
  if (!$('#context-menu').hidden && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
    event.preventDefault(); const buttons = [...$('#context-menu').querySelectorAll('button')]; const selected = buttons.indexOf(document.activeElement); buttons[(selected + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length].focus()
  }
})
$('#app-dialog').addEventListener('click', event => { if (event.target === $('#app-dialog')) { const rect = event.target.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) event.target.close() } })
window.addEventListener('hashchange', () => { renderRoute(); if (innerWidth < 761) { state.queueOpen = false; renderQueue() } })
window.addEventListener('resize', closeMenu)
document.addEventListener('error',event=>{if(event.target?.tagName==='IMG'&&!event.target.dataset.fallbackApplied){event.target.dataset.fallbackApplied='true';event.target.src='./assets/covers/catalog.svg'}},true)
document.addEventListener('wheel',event=>{if(event.target.closest('.lyrics-lines'))lastManualLyricsScroll=Date.now()},{passive:true})
document.addEventListener('touchstart',event=>{if(event.target.closest('.lyrics-lines'))lastManualLyricsScroll=Date.now()},{passive:true})
let lastQueueSave=0,queueOwner='guest'
function queueCatalog(ids){const chosen=ids.map(getTrack).filter(Boolean),artistIds=[...new Set(chosen.flatMap(track=>track.artistIds))],releaseIds=[...new Set(chosen.map(track=>track.releaseId).filter(Boolean))];return{tracks:chosen,artists:artistIds.map(getArtist).filter(Boolean),releases:releaseIds.map(getRelease).filter(Boolean)}}
function saveQueue(){try{const start=Math.max(0,player.queue.index-30),ids=player.queue.items.slice(start,start+200);localStorage.setItem(`musicstream:v2:queue:${queueOwner}`,JSON.stringify({ids,index:player.queue.index-start,position:player.state.position,repeat:player.queue.repeat,shuffle:player.queue.shuffle,catalog:queueCatalog(ids)}))}catch{}}
async function restoreQueue(){try{const owner=queueOwner,raw=JSON.parse(localStorage.getItem(`musicstream:v2:queue:${owner}`));if(!raw||!Array.isArray(raw.ids)||!raw.ids.every(id=>typeof id==='string'))return;mergeCatalog(raw.catalog||{});if(apiClient&&navigator.onLine!==false)try{mergeCatalog(await apiClient.hydrate(raw.ids.slice(0,200)))}catch{}if(owner!==queueOwner)return;const ids=raw.ids.filter(id=>getTrack(id));if(!ids.length)return;const currentId=raw.ids[raw.index],found=ids.indexOf(currentId),index=Math.max(0,found);player.queue.replace(ids,index);player.queue.repeat=['off','one','all'].includes(raw.repeat)?raw.repeat:'off';player.queue.shuffle=!!raw.shuffle;await player.loadCurrent({position:found<0?0:Number(raw.position)||0,autoplay:false})}catch{}}
window.addEventListener('pagehide',()=>{saveQueue();player.pause()})
player.addEventListener('time',()=>{if(Date.now()-lastQueueSave>5000){lastQueueSave=Date.now();saveQueue()}})
downloads.addEventListener('change',()=>{for(const item of downloads.items)if(item.catalog)mergeCatalog(item.catalog);if(state.route==='/downloads')renderRoute({preserveScroll:true})})
if(accountSession){
  accountSession.addEventListener('change',()=>{mergeCatalog(accountSession.bundle);library=accountSession.user?accountSession.library:guestLibrary();const owner=accountSession.user?.id||'guest';if(owner!==queueOwner){saveQueue();player.pause();player.queue.replace([]);player.state.status='idle';queueOwner=owner;player.offlineOwnerId=owner;downloads.refresh();state.historyItems=null;restoreQueue()}renderSidebar();renderPlayer();renderRoute({preserveScroll:true})})
  await accountSession.restore();if(accountSession.user){mergeCatalog(accountSession.bundle);library=accountSession.library}
}
queueOwner=accountSession?.user?.id||'guest';player.offlineOwnerId=queueOwner;await downloads.refresh();await restoreQueue()
if('serviceWorker'in navigator)navigator.serviceWorker.register('./sw.js').catch(()=>{})
renderSidebar(); renderPlayer(); renderRoute()
if (connectionError) toast(connectionError)

// Read-only diagnostic snapshot used for prototype verification.
Object.defineProperty(window, 'musicstreamDemo', { value: Object.freeze({ snapshot: () => ({ trackId: player.queue.currentId, status: player.state.status, position: player.state.position, heardSeconds: player.state.listenedSeconds, provider: player.preferredProvider, resourceProvider:player.resource?.providerId, resourceKind:player.resource?.kind||'audio', queue: [...player.queue.items], queueIndex: player.queue.index, library: structuredClone(library) }) }) })
