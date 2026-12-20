export class OfflineStore{
  constructor(){this.database=null;this.opening=null}
  async open(){
    if(this.database)return this.database
    if(!globalThis.indexedDB)throw new Error('Браузер не поддерживает сохранение музыки.')
    if(this.opening)return this.opening
    this.opening=new Promise((resolve,reject)=>{const request=indexedDB.open('musicstream-v2-offline',1);request.onupgradeneeded=()=>{const db=request.result;db.createObjectStore('metadata',{keyPath:'id'});db.createObjectStore('files',{keyPath:'id'})};request.onsuccess=()=>{this.database=request.result;this.database.onversionchange=()=>{this.database.close();this.database=null;this.opening=null};resolve(this.database)};request.onerror=()=>{this.opening=null;reject(new Error('Браузер не дал сохранить музыку на устройство.'))}})
    return this.opening
  }
  id(trackId,ownerId='guest'){return`${ownerId}:${trackId}`}
  async list(ownerId){if(!globalThis.indexedDB)return[];const db=await this.open();return new Promise((resolve,reject)=>{const tx=db.transaction('metadata','readonly'),request=tx.objectStore('metadata').getAll();request.onsuccess=()=>resolve(request.result.filter(item=>ownerId===undefined||item.ownerId===ownerId).sort((a,b)=>b.downloadedAt-a.downloadedAt));request.onerror=()=>reject(request.error)})}
  async put(metadata,blob){const db=await this.open();return new Promise((resolve,reject)=>{const tx=db.transaction(['metadata','files'],'readwrite');tx.objectStore('metadata').put(metadata);tx.objectStore('files').put({id:metadata.id,blob});tx.oncomplete=()=>resolve();tx.onerror=()=>reject(new Error(tx.error?.name==='QuotaExceededError'?'На устройстве не хватает места.':'Не удалось сохранить файл.'));tx.onabort=()=>reject(new Error('Сохранение не было завершено.'))})}
  async remove(trackId,ownerId){const db=await this.open();return new Promise((resolve,reject)=>{const tx=db.transaction(['metadata','files'],'readwrite'),id=this.id(trackId,ownerId);tx.objectStore('metadata').delete(id);tx.objectStore('files').delete(id);tx.oncomplete=resolve;tx.onabort=tx.onerror=()=>reject(new Error('Не удалось удалить загрузку.'))})}
  async resource(trackId,ownerId){if(!globalThis.indexedDB)return null;const db=await this.open();return new Promise((resolve,reject)=>{const tx=db.transaction('files','readonly'),request=tx.objectStore('files').get(this.id(trackId,ownerId));request.onsuccess=()=>{const blob=request.result?.blob;resolve(blob?{trackId,providerId:'offline',kind:'audio',url:URL.createObjectURL(blob),mimeType:blob.type,expiresAt:Number.MAX_SAFE_INTEGER,seekable:true,downloadable:true}:null)};request.onerror=()=>reject(request.error)})}
}
export const offlineStore=new OfflineStore()
export class DownloadManager extends EventTarget{
  constructor(api,snapshot,owner=()=> 'guest'){super();this.api=api;this.snapshot=snapshot;this.owner=owner;this.items=[];this.jobs=new Map()}
  emit(){this.dispatchEvent(new Event('change'))}
  async refresh(){const owner=this.owner();try{const items=await offlineStore.list(owner);if(owner===this.owner())this.items=items}catch{if(owner===this.owner())this.items=[]}this.emit();return this.items}
  async download(track){
    const ownerId=this.owner(),id=offlineStore.id(track.id,ownerId);if(this.jobs.get(id)?.status==='loading')return'loading';if(this.items.some(item=>item.id===id))return'exists'
    const controller=new AbortController(),job={id,trackId:track.id,status:'loading',received:0,total:0,controller};this.jobs.set(id,job);this.emit()
    let watchdog
    const touch=()=>{clearTimeout(watchdog);watchdog=setTimeout(()=>controller.abort(new DOMException('Загрузка остановилась. Проверь соединение и попробуй ещё раз.','TimeoutError')),20000)}
    touch()
    try{
      const url=this.api?`${this.api.baseUrl}/tracks/${track.id}/download`:`./assets/audio/demo-${track.demoAudio}.wav`,response=await fetch(url,{credentials:'include',signal:controller.signal})
      if(!response.ok){let data;try{data=await response.json()}catch{}throw new Error(data?.message||'Не удалось загрузить запись.')}
      const mime=response.headers.get('content-type')?.split(';')[0]||'';if(!mime.startsWith('audio/'))throw new Error('Источник вернул неподходящий формат.')
      job.total=Number(response.headers.get('content-length'))||0;const reader=response.body.getReader(),chunks=[]
      while(true){const{done,value}=await reader.read();if(done)break;touch();job.received+=value.byteLength;if(job.received>128*1024*1024){await reader.cancel();throw new Error('Этот файл слишком большой для сохранения.')}chunks.push(value);this.emit()}
      const blob=new Blob(chunks,{type:mime});if(!blob.size)throw new Error('Источник вернул пустой файл.')
      const metadata={id,ownerId,trackId:track.id,downloadedAt:Date.now(),size:blob.size,mimeType:mime,catalog:this.snapshot(track)}
      await offlineStore.put(metadata,blob);job.status='done';this.jobs.delete(id);await this.refresh();return'saved'
    }catch(error){if(controller.signal.reason?.name==='TimeoutError')error=controller.signal.reason;if(error.name==='AbortError')this.jobs.delete(id);else{job.status='error';job.error=error.message}this.emit();if(error.name!=='AbortError')throw error;return'cancelled'}finally{clearTimeout(watchdog)}
  }
  cancel(trackId){this.jobs.get(offlineStore.id(trackId,this.owner()))?.controller.abort()}
  async remove(trackId){await offlineStore.remove(trackId,this.owner());await this.refresh()}
}
