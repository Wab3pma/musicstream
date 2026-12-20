import { randomBytes,randomUUID,createHash,scrypt as scryptCallback,timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import {mkdir,readFile,writeFile,rename} from 'node:fs/promises'
import {dirname} from 'node:path'
import { compare as compareBcrypt } from 'bcryptjs'
import { ApiError } from './errors.js'
import { emptyLibrary,applyLibraryOperation } from '../../dist/library-model.js'
const scrypt=promisify(scryptCallback)
const tokenHash=token=>createHash('sha256').update(token).digest('hex')
export async function hashPassword(password){const salt=randomBytes(16).toString('hex');const hash=await scrypt(password,salt,64);return `scrypt:${salt}:${hash.toString('hex')}`}
export async function verifyPassword(password,stored){
  if(stored?.startsWith('$2'))return compareBcrypt(password,stored)
  const [algorithm,salt,encoded]=String(stored).split(':');if(algorithm!=='scrypt'||!salt||!encoded)return false
  const actual=await scrypt(password,salt,64),expected=Buffer.from(encoded,'hex');return actual.length===expected.length&&timingSafeEqual(actual,expected)
}
const publicUser=user=>({id:user.id,username:user.username,email:user.email,avatarUrl:user.avatar_url||null})
export class AccountRepository {
  constructor(catalog){this.catalog=catalog;this.pool=catalog.pool;this.path=!this.pool&&catalog.path?`${catalog.path}.accounts.json`:null;this.memory={users:[],sessions:new Map(),libraries:new Map(),operations:new Map(),history:new Map()};this.serial=Promise.resolve();this.writes=Promise.resolve()}
  async open(){if(this.path)try{const raw=JSON.parse(await readFile(this.path,'utf8'));this.memory={users:raw.users,sessions:new Map(raw.sessions.map(([key,value])=>[key,{...value,expiresAt:new Date(value.expiresAt)}])),libraries:new Map(raw.libraries),operations:new Map(raw.operations.map(([key,ids])=>[key,new Set(ids)])),history:new Map(raw.history||raw.libraries.map(([userId,state])=>[userId,state.library.history]))}}catch(error){if(error.code!=='ENOENT')throw error}return this}
  async persist(){if(!this.path)return;const content=JSON.stringify({...this.memory,sessions:[...this.memory.sessions],history:[...this.memory.history],libraries:[...this.memory.libraries],operations:[...this.memory.operations].map(([id,operations])=>[id,[...operations]])});const write=this.writes.then(async()=>{await mkdir(dirname(this.path),{recursive:true});const temp=`${this.path}.${randomUUID()}.tmp`;await writeFile(temp,content,{mode:0o600});await rename(temp,this.path)});this.writes=write.catch(()=>{});return write}
  async close(){await this.serial;await this.writes}
  async findUser(email){return this.pool?(await this.pool.query('SELECT * FROM ms_users WHERE lower(email)=lower($1)',[email])).rows[0]:this.memory.users.find(u=>u.email.toLowerCase()===email.toLowerCase())}
  async createUser({username,email,passwordHash,id=`usr_${randomUUID()}`,legacySource=null,legacyUserId=null}){
    const user={id,username,email:email.toLowerCase(),password_hash:passwordHash,legacy_source:legacySource,legacy_user_id:legacyUserId}
    try{
      if(this.pool){await this.pool.query('INSERT INTO ms_users(id,username,email,password_hash,legacy_source,legacy_user_id) VALUES($1,$2,$3,$4,$5,$6)',[id,username,user.email,passwordHash,legacySource,legacyUserId])}
      else{if(this.memory.users.some(u=>u.email===user.email||u.username.toLowerCase()===username.toLowerCase()))throw Object.assign(new Error(),{code:'23505'});this.memory.users.push(user);await this.persist()}
    }catch(error){if(error.code==='23505')throw new ApiError('ACCOUNT_EXISTS','Это имя или email уже используются.',409);throw error}
    return user
  }
  async updateHash(userId,hash){if(this.pool)await this.pool.query('UPDATE ms_users SET password_hash=$2 WHERE id=$1',[userId,hash]);else{this.memory.users.find(u=>u.id===userId).password_hash=hash;await this.persist()}}
  async createSession(userId){const token=randomBytes(32).toString('base64url'),hash=tokenHash(token),expiresAt=new Date(Date.now()+30*86400000);if(this.pool)await this.pool.query('INSERT INTO ms_sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)',[hash,userId,expiresAt]);else{this.memory.sessions.set(hash,{userId,expiresAt});await this.persist()}return token}
  async userForToken(token){if(!token||token.length>100)return null;const hash=tokenHash(token);if(this.pool)return (await this.pool.query('SELECT u.* FROM ms_sessions s JOIN ms_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now()',[hash])).rows[0]||null;const session=this.memory.sessions.get(hash);return session?.expiresAt>Date.now()?this.memory.users.find(u=>u.id===session.userId):null}
  async deleteSession(token){if(!token)return;if(this.pool)await this.pool.query('DELETE FROM ms_sessions WHERE token_hash=$1',[tokenHash(token)]);else{this.memory.sessions.delete(tokenHash(token));await this.persist()}}
  async library(userId){if(this.pool){await this.pool.query('INSERT INTO ms_libraries(user_id,data) VALUES($1,$2) ON CONFLICT DO NOTHING',[userId,emptyLibrary()]);const row=(await this.pool.query('SELECT data,revision FROM ms_libraries WHERE user_id=$1',[userId])).rows[0];return{library:row.data,revision:row.revision}}return structuredClone(this.memory.libraries.get(userId)||{library:emptyLibrary(),revision:0})}
  async mutateLibrary(userId,operation){
    if(!this.pool){const work=this.serial.then(async()=>{const current=await this.library(userId),seen=this.memory.operations.get(userId)||new Set();if(!seen.has(operation.id)){operation=structuredClone(operation);if(operation.type==='import-library')for(const playlist of operation.library.playlists){for(const[owner,state]of this.memory.libraries)if(owner!==userId&&state.library.playlists.some(p=>p.id===playlist.id))playlist.id=`pl_${createHash('sha256').update(userId+':'+playlist.id).digest('hex').slice(0,32)}`}if(operation.type==='create-playlist')for(const[owner,state]of this.memory.libraries)if(owner!==userId&&state.library.playlists.some(p=>p.id===operation.playlist.id))throw new ApiError('CONFLICT','Плейлист с таким идентификатором уже существует.',409);current.library=applyLibraryOperation(current.library,operation);current.revision++;seen.add(operation.id);this.memory.libraries.set(userId,current);this.memory.operations.set(userId,seen);const history=this.memory.history.get(userId)||[];if(operation.type==='clear-history')this.memory.history.set(userId,[]);else if(operation.type==='listen'||operation.type==='import-library'){const incoming=operation.type==='listen'?[{trackId:operation.trackId,eventId:operation.eventId,listenedAt:operation.listenedAt,listenedSeconds:operation.listenedSeconds}]:operation.library.history,events=[...history,...incoming],unique=new Map(events.map(event=>[event.eventId||`${event.trackId}:${event.listenedAt}`,event]));this.memory.history.set(userId,[...unique.values()])}await this.persist()}return structuredClone(current)});this.serial=work.catch(()=>{});return work}
    const client=await this.pool.connect()
    try{
      await client.query('BEGIN');await client.query('INSERT INTO ms_libraries(user_id,data) VALUES($1,$2) ON CONFLICT DO NOTHING',[userId,emptyLibrary()])
      const row=(await client.query('SELECT data,revision FROM ms_libraries WHERE user_id=$1 FOR UPDATE',[userId])).rows[0]
      const seen=await client.query('SELECT operation_id FROM ms_library_operations WHERE user_id=$1 AND operation_id=$2',[userId,operation.id])
      let library=row.data,revision=row.revision
      if(!seen.rowCount){
        if(operation.type==='import-library'){
          operation=structuredClone(operation)
          for(const playlist of operation.library.playlists){const existing=(await client.query('SELECT owner_id FROM ms_playlists WHERE id=$1',[playlist.id])).rows[0];if(existing&&existing.owner_id!==userId)playlist.id=`pl_${createHash('sha256').update(userId+':'+playlist.id).digest('hex').slice(0,32)}`}
        }
        if(operation.type==='create-playlist'){const owner=(await client.query('SELECT owner_id FROM ms_playlists WHERE id=$1',[operation.playlist.id])).rows[0];if(owner&&owner.owner_id!==userId)throw new ApiError('CONFLICT','Не удалось сохранить этот идентификатор плейлиста.',409)}
        library=applyLibraryOperation(library,operation);revision++;await client.query('UPDATE ms_libraries SET data=$2,revision=$3 WHERE user_id=$1',[userId,library,revision]);await client.query('INSERT INTO ms_library_operations(user_id,operation_id) VALUES($1,$2)',[userId,operation.id])
        if(operation.type==='listen')await client.query('INSERT INTO ms_listen_history(user_id,event_id,track_id,listened_at,listened_seconds) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',[userId,operation.eventId,operation.trackId,new Date(operation.listenedAt),operation.listenedSeconds])
        if(operation.type==='import-library')for(const event of operation.library.history)await client.query('INSERT INTO ms_listen_history(user_id,event_id,track_id,listened_at,listened_seconds,legacy) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',[userId,event.eventId||`import:${createHash('sha256').update(`${event.trackId}:${event.listenedAt}`).digest('hex')}`,event.trackId,new Date(event.listenedAt),event.listenedSeconds>=10?event.listenedSeconds:null,!!event.legacy||!(event.listenedSeconds>=10)])
        if(operation.type==='clear-history')await client.query('DELETE FROM ms_listen_history WHERE user_id=$1',[userId])
        await client.query('DELETE FROM ms_playlists WHERE owner_id=$1',[userId])
        for(const playlist of library.playlists)await client.query('INSERT INTO ms_playlists(id,owner_id,visibility,data) VALUES($1,$2,$3,$4)',[playlist.id,userId,playlist.visibility||'private',playlist])
      }
      await client.query('COMMIT');return{library,revision}
    }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
  }
  async playlist(id,userId){
    let row
    if(this.pool)row=(await this.pool.query('SELECT * FROM ms_playlists WHERE id=$1',[id])).rows[0]
    else for(const [owner,entry]of this.memory.libraries){const data=entry.library.playlists.find(p=>p.id===id);if(data){row={owner_id:owner,visibility:data.visibility,data};break}}
    if(!row||row.visibility!=='public'&&row.owner_id!==userId)throw new ApiError('NOT_FOUND','Плейлист не найден или доступен только владельцу.',404)
    return{...row.data,ownerId:row.owner_id}
  }
  async history(userId,{cursor,limit=50}={}){
    let before
    if(cursor)try{before=JSON.parse(Buffer.from(cursor,'base64url').toString());if(!Number.isFinite(before.at)||typeof before.id!=='string')throw Error()}catch{throw new ApiError('INVALID_REQUEST','Некорректная страница истории.',400)}
    if(!this.pool){const history=(this.memory.history.get(userId)||(await this.library(userId)).library.history).map(event=>({...event,eventId:event.eventId||`${event.trackId}:${event.listenedAt}`})).sort((a,b)=>b.listenedAt-a.listenedAt||(a.eventId<b.eventId?1:a.eventId>b.eventId?-1:0)).filter(event=>!before||event.listenedAt<before.at||event.listenedAt===before.at&&event.eventId<before.id),items=history.slice(0,limit),last=items.at(-1);return{items,nextCursor:history.length>limit?Buffer.from(JSON.stringify({at:last.listenedAt,id:last.eventId})).toString('base64url'):null}}
    const rows=(await this.pool.query(`SELECT event_id,track_id,listened_at,listened_seconds,legacy FROM ms_listen_history WHERE user_id=$1 ${before?'AND (listened_at,event_id)<($2::timestamptz,$3::text)':''} ORDER BY listened_at DESC,event_id DESC LIMIT ${limit+1}`,[userId,...(before?[new Date(before.at),before.id]:[])])).rows
    const items=rows.slice(0,limit).map(row=>({eventId:row.event_id,trackId:row.track_id,listenedAt:new Date(row.listened_at).getTime(),listenedSeconds:row.listened_seconds,legacy:row.legacy})),last=items.at(-1)
    return{items,nextCursor:rows.length>limit?Buffer.from(JSON.stringify({at:last.listenedAt,id:last.eventId})).toString('base64url'):null}
  }
}

export async function accountRoutes(app,{accounts,catalog,env}){
  const cookieName='musicstream_session'
  const sessionToken=request=>{const value=(request.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(cookieName+'='));return value?value.slice(cookieName.length+1):null}
  const cookie=(reply,token)=>reply.header('Set-Cookie',`${cookieName}=${token||''}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token?30*86400:0}${env.SESSION_COOKIE_SECURE==='true'?'; Secure':''}`)
  const requireUser=async request=>{const user=await accounts.userForToken(sessionToken(request));if(!user)throw new ApiError('UNAUTHORIZED','Войди в аккаунт, чтобы сохранить музыку.',401);request.account=user;return user}
  app.addHook('preHandler',async request=>{if(request.method==='GET'||request.method==='HEAD'||!request.url.startsWith('/api/v2/'))return;const origin=request.headers.origin;if(origin&&!([`${request.protocol}://${request.headers.host}`,...(env.FRONTEND_URL||'').split(',')].includes(origin)))throw new ApiError('FORBIDDEN','Запрос с этого сайта не разрешён.',403)})
  const authBody={type:'object',additionalProperties:false,required:['email','password'],properties:{email:{type:'string',format:'email',maxLength:254},password:{type:'string',minLength:1,maxLength:128},username:{type:'string',minLength:3,maxLength:50}}}
  app.post('/api/v2/auth/register',{config:{rateLimit:{max:8,timeWindow:'1 minute'}},schema:{body:{...authBody,required:['username','email','password']}}},async(request,reply)=>{
    if(request.body.password.length<8)throw new ApiError('INVALID_REQUEST','Пароль должен содержать не меньше 8 символов.',400)
    const username=request.body.username.trim();if(username.length<3)throw new ApiError('INVALID_REQUEST','Имя должно содержать не меньше 3 символов.',400)
    const user=await accounts.createUser({...request.body,username,passwordHash:await hashPassword(request.body.password)});cookie(reply,await accounts.createSession(user.id));return{user:publicUser(user)}
  })
  app.post('/api/v2/auth/login',{config:{rateLimit:{max:12,timeWindow:'1 minute'}},schema:{body:authBody}},async(request,reply)=>{
    const user=await accounts.findUser(request.body.email.trim()),valid=await verifyPassword(request.body.password,user?.password_hash||'scrypt:unmatched:00')
    if(!user||!valid)throw new ApiError('UNAUTHORIZED','Неверный email или пароль.',401)
    if(user.password_hash.startsWith('$2'))await accounts.updateHash(user.id,await hashPassword(request.body.password))
    cookie(reply,await accounts.createSession(user.id));return{user:publicUser(user)}
  })
  app.get('/api/v2/auth/me',async request=>{const user=await accounts.userForToken(sessionToken(request));return{user:user?publicUser(user):null}})
  app.post('/api/v2/auth/logout',async(request,reply)=>{await accounts.deleteSession(sessionToken(request));cookie(reply,null);return{ok:true}})
  const hydrate=async library=>{
    const ids=[...library.savedTrackIds,...library.savedReleaseIds,...library.followedArtistIds,...library.playlists.flatMap(p=>p.trackIds),...library.history.map(h=>h.trackId)],bundle={artists:[],releases:[],tracks:[]},seen=new Set()
    for(const id of [...new Set(ids)].slice(0,1500)){const kind=id.startsWith('trk_')?'tracks':id.startsWith('rel_')?'releases':'artists';if(!await catalog.repository.get(kind,id))continue;const part=await catalog.get(kind,id,{fetchFresh:false});for(const k of ['artists','releases','tracks'])for(const entity of part[k])if(!seen.has(entity.id)){seen.add(entity.id);bundle[k].push(entity)}}
    return bundle
  }
  app.get('/api/v2/me/library',async request=>{const user=await requireUser(request),state=await accounts.library(user.id);return{...state,...await hydrate(state.library)}})
  app.get('/api/v2/me/history',{schema:{querystring:{type:'object',properties:{cursor:{type:'string',maxLength:300},limit:{type:'integer',minimum:1,maximum:100,default:50}}}}},async request=>{const user=await requireUser(request),result=await accounts.history(user.id,request.query);return{...result,...await hydrate({...emptyLibrary(),history:result.items})}})
  app.patch('/api/v2/me/library',{schema:{body:{type:'object',required:['id','type'],properties:{id:{type:'string',minLength:8,maxLength:100},type:{type:'string',maxLength:40}},additionalProperties:true}}},async request=>{
    const user=await requireUser(request),op=request.body
    await validateLibraryOperation(op,catalog.repository)
    if(op.type==='listen')op.listenedAt=Date.now()
    const state=await accounts.mutateLibrary(user.id,op);return{...state,...(op.type==='import-library'?await hydrate(state.library):{})}
  })
  app.get('/api/v2/playlists/:id',async request=>{const user=await accounts.userForToken(sessionToken(request)),playlist=await accounts.playlist(request.params.id,user?.id);return{playlist,...await hydrate({...emptyLibrary(),playlists:[playlist]})}})
}

export async function validateLibraryOperation(op,repository){
  const invalid=()=>{throw new ApiError('INVALID_REQUEST','Некорректное действие с коллекцией.',400)}
  const id=value=>typeof value==='string'&&/^(trk|art|rel)_[\w-]+$/.test(value)
  const playlistId=value=>typeof value==='string'&&/^pl_[\w-]{3,100}$/.test(value)
  const name=value=>typeof value==='string'&&value.trim().length>0&&value.length<=80
  const checkEntity=async(kind,value)=>{if(!id(value)||!await repository.get(kind,value))throw new ApiError('NOT_FOUND','Запись не найдена в каталоге.',404)}
  if(op.type==='save-track'){if(typeof op.saved!=='boolean')invalid();await checkEntity('tracks',op.trackId)}
  else if(op.type==='save-release'){if(typeof op.saved!=='boolean')invalid();await checkEntity('releases',op.releaseId)}
  else if(op.type==='follow-artist'){if(typeof op.saved!=='boolean')invalid();await checkEntity('artists',op.artistId)}
  else if(op.type==='create-playlist'){if(!op.playlist||!playlistId(op.playlist.id)||!name(op.playlist.name)||!Array.isArray(op.playlist.trackIds)||op.playlist.trackIds.length>2000)invalid();if(op.playlist.visibility&&!['private','public'].includes(op.playlist.visibility))invalid();for(const value of op.playlist.trackIds)await checkEntity('tracks',value)}
  else if(['rename-playlist','delete-playlist','playlist-visibility','add-playlist-track','remove-playlist-track','reorder-playlist'].includes(op.type)){
    if(!playlistId(op.playlistId))invalid();if(op.type==='rename-playlist'&&!name(op.name))invalid();if(op.type==='playlist-visibility'&&!['private','public'].includes(op.visibility))invalid()
    if(op.type.endsWith('playlist-track'))await checkEntity('tracks',op.trackId)
    if(op.type==='reorder-playlist'&&(!Array.isArray(op.trackIds)||op.trackIds.length>2000||!op.trackIds.every(id)))invalid()
  }else if(op.type==='listen'){await checkEntity('tracks',op.trackId);if(typeof op.eventId!=='string'||op.eventId.length>100||!Number.isFinite(op.listenedSeconds)||op.listenedSeconds<10||op.listenedSeconds>86400)invalid()}
  else if(op.type==='import-library'){
    const lib=op.library;if(!lib||lib.version!==1||!['savedTrackIds','savedReleaseIds','followedArtistIds','playlists','history'].every(k=>Array.isArray(lib[k]))||lib.playlists.length>300||lib.history.length>200)invalid()
    for(const [field,kind]of [['savedTrackIds','tracks'],['savedReleaseIds','releases'],['followedArtistIds','artists']]){if(lib[field].length>2000)invalid();for(const value of lib[field])await checkEntity(kind,value)}
    for(const playlist of lib.playlists)await validateLibraryOperation({type:'create-playlist',playlist},repository)
    for(const history of lib.history){await checkEntity('tracks',history.trackId);if(!Number.isFinite(history.listenedAt))invalid()}
  }else if(op.type!=='clear-history')invalid()
}
