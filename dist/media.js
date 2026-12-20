let youtubeReady
function youtubeApi(){
  if(globalThis.YT?.Player)return Promise.resolve(globalThis.YT)
  if(youtubeReady)return youtubeReady
  youtubeReady=new Promise((resolve,reject)=>{
    const previous=globalThis.onYouTubeIframeAPIReady
    globalThis.onYouTubeIframeAPIReady=()=>{previous?.();clearTimeout(timer);resolve(globalThis.YT)}
    const script=document.createElement('script');script.src='https://www.youtube.com/iframe_api';script.async=true;script.referrerPolicy='strict-origin-when-cross-origin'
    script.onerror=()=>{clearTimeout(timer);youtubeReady=null;reject(new Error('Не удалось загрузить видеоплеер. Проверь соединение.'))}
    const timer=setTimeout(()=>{youtubeReady=null;reject(new Error('YouTube не ответил вовремя. Попробуй ещё раз.'))},15000);document.head.append(script)
  })
  return youtubeReady
}
export class UnifiedMedia extends EventTarget{
  constructor(){
    super();this.native=new Audio();this.native.preload='metadata';this.mode='audio';this.resource=null;this.epoch=0;this._volume=.65;this._ytTime=0;this._ytDuration=0;this._ytPaused=true;this._ytEnded=false
    for(const type of ['timeupdate','loadedmetadata','playing','pause','waiting','ended','error'])this.native.addEventListener(type,()=>{if(this.mode==='audio')this.dispatchEvent(new Event(type))})
    globalThis.addEventListener('resize',()=>this.layoutDock())
  }
  get preload(){return this.native.preload}set preload(value){this.native.preload=value}
  get currentTime(){return this.mode==='audio'?this.native.currentTime:this._ytTime}
  set currentTime(value){if(this.mode==='audio')this.native.currentTime=value;else{this._ytTime=value;this.youtube?.seekTo(value,true)}}
  get duration(){return this.mode==='audio'?this.native.duration:this._ytDuration}
  get paused(){return this.mode==='audio'?this.native.paused:this._ytPaused}
  get ended(){return this.mode==='audio'?this.native.ended:this._ytEnded}
  get volume(){return this._volume}set volume(value){this._volume=Math.min(1,Math.max(0,value));this.native.volume=this._volume;this.youtube?.setVolume?.(this._volume*100)}
  get src(){return this.resource?.url||this.native.getAttribute('src')||''}set src(value){this.mode='audio';this.resource={url:value};this.native.src=value}
  getAttribute(name){return name==='src'?this.src:this.native.getAttribute(name)}
  removeAttribute(name){if(name!=='src')return this.native.removeAttribute(name);this.epoch++;this.pause();this.stopClock();this.pendingPlay?.reject(new DOMException('Cancelled','AbortError'));this.pendingPlay=null;this.youtube?.destroy?.();this.youtube=null;this.resource=null;this.native.removeAttribute('src');this.mode='audio';this.hideDock()}
  load(){if(this.mode==='audio')this.native.load()}
  async attachResource(resource,signal){
    const epoch=++this.epoch;this.resource=resource;this.lastErrorMessage=null
    if(resource.kind!=='youtube-embed'){this.mode='audio';this.hideDock();this.native.src=resource.url;return}
    this.mode='youtube';this.native.pause();this._ytTime=0;this._ytDuration=0;this._ytPaused=true;this._ytEnded=false
    const YT=await youtubeApi();if(signal?.aborted||epoch!==this.epoch)throw new DOMException('Cancelled','AbortError')
    this.ensureDock();this.dock.hidden=false;document.documentElement.dataset.videoPlayback='true';this.layoutDock()
    await new Promise((resolve,reject)=>{
      let settled=false
      const finish=error=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);error?reject(error):resolve()}
      const abort=()=>{if(epoch===this.epoch){this.youtube?.destroy?.();this.youtube=null;this.resource=null;this.hideDock()}finish(new DOMException('Cancelled','AbortError'))}
      const timer=setTimeout(()=>finish(new Error('Видеоплеер не ответил вовремя. Попробуй ещё раз.')),15000)
      signal?.addEventListener('abort',abort,{once:true})
      this.dock.querySelector('.media-video').innerHTML='<div id="musicstream-youtube-player"></div>'
      this.youtube=new YT.Player('musicstream-youtube-player',{width:'100%',height:'100%',videoId:resource.videoId,playerVars:{playsinline:1,origin:location.origin,enablejsapi:1,rel:0},events:{
        onReady:event=>{if(epoch!==this.epoch)return;this.youtube=event.target;this.youtube.setVolume(this.volume*100);this.updateYoutubeDuration();finish()},
        onStateChange:event=>{if(epoch!==this.epoch)return;this.updateYoutubeDuration();if(event.data===1){this._ytPaused=false;this._ytEnded=false;this.pendingPlay?.resolve();this.pendingPlay=null;this.startClock();this.dispatchEvent(new Event('playing'))}else if(event.data===2){this._ytPaused=true;this.stopClock();this.dispatchEvent(new Event('pause'))}else if(event.data===3)this.dispatchEvent(new Event('waiting'));else if(event.data===0){this._ytPaused=true;this._ytEnded=true;this.stopClock();this.dispatchEvent(new Event('ended'))}},
        onAutoplayBlocked:()=>{if(epoch!==this.epoch)return;this._ytPaused=true;this.pendingPlay?.reject(new DOMException('Нажми воспроизведение, чтобы начать.','NotAllowedError'));this.pendingPlay=null;this.dispatchEvent(new Event('pause'))},
        onError:event=>{if(epoch!==this.epoch)return;this.lastErrorMessage=[101,150].includes(event.data)?'Эту запись нельзя воспроизвести во встроенном плеере. Выбери другую версию.':event.data===100?'Эта запись удалена или недоступна.':event.data===153?'YouTube не смог подтвердить страницу плеера. Открой MusicStream в обычном браузере.':'Не удалось воспроизвести видео. Попробуй другую запись.';const error=new Error(this.lastErrorMessage);finish(error);this.pendingPlay?.reject(error);this.pendingPlay=null;this._ytPaused=true;this.stopClock();this.dispatchEvent(new Event('error'))},
      }})
    })
  }
  updateYoutubeDuration(){const duration=this.youtube?.getDuration?.()||0;if(duration>0&&duration!==this._ytDuration){this._ytDuration=duration;this.dispatchEvent(new Event('loadedmetadata'))}}
  startClock(){this.stopClock();this.timer=setInterval(()=>{if(this.mode!=='youtube'||this._ytPaused)return;this._ytTime=this.youtube?.getCurrentTime?.()||0;this.updateYoutubeDuration();this.dispatchEvent(new Event('timeupdate'))},250)}
  stopClock(){clearInterval(this.timer);this.timer=null}
  async play(){
    if(this.mode==='audio')return this.native.play()
    if(!this.youtube)throw new Error('Видеоплеер ещё не готов. Попробуй ещё раз.')
    this.dock.hidden=false;document.documentElement.dataset.videoPlayback='true';this.layoutDock();this._ytPaused=false;this._ytEnded=false
    return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{if(this.pendingPlay?.timer===timer){this.pendingPlay=null;this._ytPaused=true;reject(new DOMException('Нажми воспроизведение, чтобы начать.','NotAllowedError'))}},8000);this.pendingPlay={timer,resolve:()=>{clearTimeout(timer);resolve()},reject:error=>{clearTimeout(timer);reject(error)}};this.youtube.playVideo()})
  }
  pause(){if(this.mode==='audio')return this.native.pause();this._ytPaused=true;this.youtube?.pauseVideo?.();this.stopClock();this.pendingPlay?.reject(new DOMException('Cancelled','AbortError'));this.pendingPlay=null;this.dispatchEvent(new Event('pause'))}
  ensureDock(){if(this.dock)return;const dock=document.createElement('section');dock.className='media-dock';dock.setAttribute('aria-label','Видеоверсия YouTube');dock.innerHTML='<div class="media-dock-heading"><span>YouTube · видеоверсия</span><button type="button" aria-label="Скрыть видео и поставить на паузу">×</button></div><div class="media-video"></div>';dock.querySelector('button').onclick=()=>{this.pause();this.hideDock()};document.body.append(dock);this.dock=dock}
  hideDock(){if(this.dock)this.dock.hidden=true;document.documentElement.dataset.videoPlayback='false'}
  layoutDock(){if(!this.dock||this.dock.hidden)return;const artwork=document.querySelector('.listening-art'),bounds=artwork?.getBoundingClientRect();const embedded=document.documentElement.dataset.playerExpanded==='true'&&bounds?.width>=240&&bounds?.height>=240&&bounds.top>0;this.dock.classList.toggle('embedded-player',!!embedded);if(embedded){Object.assign(this.dock.style,{left:bounds.left+'px',top:bounds.top+'px',width:bounds.width+'px',height:bounds.height+'px',right:'auto',bottom:'auto'})}else for(const property of ['left','top','width','height','right','bottom'])this.dock.style.removeProperty(property)}
}
