const CACHE='musicstream-shell-v3'
const ASSETS=['/','/index.html','/styles.css','/player.css','/account.css','/media.css','/app.js','/data.js','/demo-data.js','/domain.js','/player.js','/api.js','/runtime-config.js','/library-model.js','/session.js','/media.js','/offline.js','/assets/icon.svg','/assets/covers/catalog.svg','/assets/covers/midnight.svg','/assets/covers/cities.svg','/assets/covers/focus.svg','/assets/covers/silence.svg','/assets/covers/light.svg','/assets/covers/blue.svg']
self.addEventListener('install',event=>{event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(ASSETS)).then(()=>self.skipWaiting()))})
self.addEventListener('activate',event=>{event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key.startsWith('musicstream-shell-')&&key!==CACHE).map(key=>caches.delete(key)))).then(()=>self.clients.claim()))})
self.addEventListener('fetch',event=>{
  const request=event.request,url=new URL(request.url)
  if(request.method!=='GET'||url.origin!==self.location.origin||url.pathname.startsWith('/api/'))return
  if(!ASSETS.includes(url.pathname)&&request.mode!=='navigate')return
  event.respondWith(fetch(request).then(response=>{if(response.ok){const copy=response.clone();event.waitUntil(caches.open(CACHE).then(cache=>cache.put(request,copy)))}return response}).catch(async()=>{const cached=await caches.match(request);if(cached)return cached;if(request.mode==='navigate')return caches.match('/');return Response.error()}))
})
