import {emptyLibrary,applyLibraryOperation} from './library-model.js'
export class AccountSession extends EventTarget{
  constructor(api){super();this.api=api;this.user=null;this.base=emptyLibrary();this.pending=[];this.revision=0;this.status='idle';this.requiresLogin=false;this.running=false;this.generation=0;this.bundle={};globalThis.addEventListener?.('online',()=>this.retry())}
  get library(){return this.pending.reduce((library,op)=>applyLibraryOperation(library,op),structuredClone(this.base))}
  emit(){this.dispatchEvent(new Event('change'))}
  key(userId=this.user?.id){return `musicstream:v2:account:${userId}`}
  save(){if(!this.user)return;try{localStorage.setItem(this.key(),JSON.stringify({user:this.user,base:this.base,pending:this.pending,revision:this.revision,bundle:this.bundle}));localStorage.setItem('musicstream:v2:last-account',this.user.id)}catch{}}
  loadPending(){try{const raw=JSON.parse(localStorage.getItem(this.key()));this.pending=Array.isArray(raw?.pending)?raw.pending:[]}catch{this.pending=[]}}
  async restore(){
    try{if(localStorage.getItem('musicstream:v2:logout-pending')){await this.api.request('/auth/logout',{method:'POST',body:{}});localStorage.removeItem('musicstream:v2:logout-pending')}const response=await this.api.request('/auth/me');if(response.user)await this.attach(response.user);else{this.user=null;this.status='idle';localStorage.removeItem('musicstream:v2:last-account')}}
    catch{try{const id=localStorage.getItem('musicstream:v2:last-account'),cached=JSON.parse(localStorage.getItem(this.key(id)));if(cached){this.user=cached.user;this.base=cached.base;this.pending=cached.pending||[];this.revision=cached.revision;this.bundle=cached.bundle||{};this.status='offline'}}catch{}}
    return this
  }
  async attach(user){this.generation++;this.controller?.abort();const response=await this.api.request('/me/library');this.user=user;this.loadPending();this.base=response.library;this.revision=response.revision;this.bundle=response;this.requiresLogin=false;this.status='saved';this.save();this.emit();this.flush()}
  async authenticate(mode,credentials){this.controller?.abort();const response=await this.api.request(`/auth/${mode}`,{method:'POST',body:credentials});await this.attach(response.user);return response.user}
  enqueue(operation){if(!this.user)throw new Error('Сначала войди в аккаунт.');this.pending.push({...operation,id:operation.id||crypto.randomUUID()});this.status='saving';this.save();this.emit();this.flush()}
  async flush(){
    if(this.running||!this.user||!this.pending.length||this.requiresLogin)return
    this.running=true;const generation=this.generation,userId=this.user.id
    try{
      while(this.pending.length&&this.user?.id===userId&&generation===this.generation){
        this.controller=new AbortController()
        const response=await this.api.request('/me/library',{method:'PATCH',body:this.pending[0],signal:this.controller.signal})
        if(generation!==this.generation)return
        this.base=response.library;this.revision=response.revision;this.bundle=response;this.pending.shift();this.status=this.pending.length?'saving':'saved';this.save();this.emit()
      }
    }catch(error){if(generation===this.generation){this.status='error';this.lastError=error.message;if(error.code==='UNAUTHORIZED')this.requiresLogin=true;this.save();this.emit()}}
    finally{this.running=false;if(generation!==this.generation&&this.pending.length&&!this.requiresLogin)queueMicrotask(()=>this.flush())}
  }
  async refresh(){if(!this.user)return;const response=await this.api.request('/me/library');this.base=response.library;this.revision=response.revision;this.bundle=response;this.status=this.pending.length?'saving':'saved';this.save();this.emit();this.flush()}
  retry(){if(this.requiresLogin)return;this.status=this.pending.length?'saving':'saved';this.emit();this.flush()}
  async logout(){this.generation++;this.controller?.abort();this.save();this.user=null;this.base=emptyLibrary();this.pending=[];this.bundle={};this.status='idle';this.requiresLogin=false;try{localStorage.removeItem('musicstream:v2:last-account');localStorage.setItem('musicstream:v2:logout-pending','1')}catch{}this.emit();try{await this.api.request('/auth/logout',{method:'POST',body:{}});localStorage.removeItem('musicstream:v2:logout-pending')}catch{this.lastError='Выход на этом устройстве завершён. Серверная сессия будет закрыта при подключении.'}}
}
