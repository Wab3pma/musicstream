import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {hash as bcryptHash} from 'bcryptjs'
import {buildApp} from '../src/app.js'
import {FileCatalogRepository,PostgresCatalogRepository} from '../src/repository.js'
import {hashPassword,verifyPassword,AccountRepository} from '../src/accounts.js'
import {emptyLibrary} from '../../dist/library-model.js'
async function setup(t,repository=new FileCatalogRepository()){const app=await buildApp({repository,env:{}});t.after(()=>app.close());return app}
const request=(app,url,cookie,payload,method=payload?'POST':'GET')=>app.inject({url,method,headers:cookie?{cookie}:{},...(payload?{payload}:{})})
async function register(app,suffix='one'){const response=await request(app,'/api/v2/auth/register',null,{username:`tester_${suffix}`,email:`${suffix}@test.invalid`,password:'correct horse 123'});assert.equal(response.statusCode,200);return {user:response.json().user,cookie:response.headers['set-cookie'].split(';')[0]}}
const op=(type,extra={})=>({id:randomUUID(),type,...extra})
test('passwords use salted scrypt and accept an imported bcrypt password',async()=>{
  const a=await hashPassword('password123'),b=await hashPassword('password123');assert.notEqual(a,b);assert.equal(await verifyPassword('password123',a),true);assert.equal(await verifyPassword('wrong',a),false)
  assert.equal(await verifyPassword('legacy',await bcryptHash('legacy',4)),true)
})
test('registration, login, restore and logout revoke the server session',async t=>{
  const app=await setup(t),a=await register(app)
  assert.equal((await request(app,'/api/v2/auth/me',a.cookie)).json().user.id,a.user.id)
  assert.equal((await request(app,'/api/v2/me/library',null)).statusCode,401)
  assert.equal((await request(app,'/api/v2/auth/login',null,{email:a.user.email,password:'wrong'})).statusCode,401)
  await request(app,'/api/v2/auth/logout',a.cookie,{})
  assert.equal((await request(app,'/api/v2/auth/me',a.cookie)).json().user,null)
  const login=await request(app,'/api/v2/auth/login',null,{email:a.user.email.toUpperCase(),password:'correct horse 123'});assert.equal(login.statusCode,200);assert.ok(login.headers['set-cookie'].includes('HttpOnly'))
})
test('library operations persist, are idempotent and isolate two accounts',async t=>{
  const app=await setup(t),a=await register(app,'one'),b=await register(app,'two')
  const operation=op('save-track',{trackId:'trk_midnight_1',saved:true})
  const first=await request(app,'/api/v2/me/library',a.cookie,operation,'PATCH'),second=await request(app,'/api/v2/me/library',a.cookie,operation,'PATCH')
  assert.equal(first.statusCode,200);assert.equal(first.json().revision,second.json().revision)
  assert.deepEqual((await request(app,'/api/v2/me/library',a.cookie)).json().library.savedTrackIds,['trk_midnight_1'])
  assert.deepEqual((await request(app,'/api/v2/me/library',b.cookie)).json().library.savedTrackIds,[])
})
test('private playlists remain private; public sharing and deletion work',async t=>{
  const app=await setup(t),a=await register(app,'owner'),b=await register(app,'other'),id=`pl_${randomUUID()}`
  await request(app,'/api/v2/me/library',a.cookie,op('create-playlist',{playlist:{id,name:'My collection',trackIds:['trk_focus_1'],visibility:'private'}}),'PATCH')
  assert.equal((await request(app,`/api/v2/playlists/${id}`,null)).statusCode,404)
  assert.equal((await request(app,`/api/v2/playlists/${id}`,b.cookie)).statusCode,404)
  assert.equal((await request(app,`/api/v2/playlists/${id}`,a.cookie)).statusCode,200)
  await request(app,'/api/v2/me/library',a.cookie,op('playlist-visibility',{playlistId:id,visibility:'public'}),'PATCH')
  assert.equal((await request(app,`/api/v2/playlists/${id}`,null)).json().playlist.trackIds[0],'trk_focus_1')
  await request(app,'/api/v2/me/library',b.cookie,op('delete-playlist',{playlistId:id}),'PATCH')
  assert.equal((await request(app,`/api/v2/playlists/${id}`,a.cookie)).statusCode,200)
  await request(app,'/api/v2/me/library',a.cookie,op('delete-playlist',{playlistId:id}),'PATCH')
  assert.equal((await request(app,`/api/v2/playlists/${id}`,null)).statusCode,404)
})
test('history counts actual playback; malformed operations and cross-origin writes are rejected',async t=>{
  const app=await setup(t),a=await register(app)
  assert.equal((await request(app,'/api/v2/me/library',a.cookie,op('listen',{trackId:'trk_midnight_1',eventId:'short',listenedSeconds:3}),'PATCH')).statusCode,400)
  const listen=await request(app,'/api/v2/me/library',a.cookie,op('listen',{trackId:'trk_midnight_1',eventId:'valid',listenedSeconds:15,listenedAt:0}),'PATCH')
  assert.equal(listen.json().library.history.length,1);assert.ok(listen.json().library.history[0].listenedAt>0)
  assert.equal((await app.inject({url:'/api/v2/me/library',method:'PATCH',headers:{cookie:a.cookie,origin:'https://other.invalid'},payload:op('clear-history')})).statusCode,403)
  assert.equal((await request(app,'/api/v2/me/library',a.cookie,op('create-playlist',{playlist:{id:'bad',name:'',trackIds:[]}}),'PATCH')).statusCode,400)
})
test('guest import preserves playlist order and does not duplicate on retry',async t=>{
  const app=await setup(t),a=await register(app),library={...emptyLibrary(),savedTrackIds:['trk_focus_1'],playlists:[{id:'pl_imported',name:'Imported',trackIds:['trk_focus_2','trk_midnight_1'],visibility:'private'}]}
  await request(app,'/api/v2/me/library',a.cookie,op('import-library',{library}),'PATCH')
  const again=await request(app,'/api/v2/me/library',a.cookie,op('import-library',{library}),'PATCH')
  assert.equal(again.json().library.playlists.length,1);assert.deepEqual(again.json().library.playlists[0].trackIds,library.playlists[0].trackIds)
})
test('PostgreSQL library and sessions survive reconnect; simultaneous writes retain both changes',{skip:!process.env.TEST_DATABASE_URL},async()=>{
  const repository=await new PostgresCatalogRepository(process.env.TEST_DATABASE_URL).open(),accounts=new AccountRepository(repository),suffix=randomUUID()
  const user=await accounts.createUser({username:`u_${suffix}`,email:`${suffix}@test.invalid`,passwordHash:await hashPassword('example123')})
  try{
    const token=await accounts.createSession(user.id)
    await Promise.all([accounts.mutateLibrary(user.id,op('save-track',{trackId:'trk_midnight_1',saved:true})),accounts.mutateLibrary(user.id,op('save-track',{trackId:'trk_focus_1',saved:true}))])
    const second=await new PostgresCatalogRepository(process.env.TEST_DATABASE_URL).open()
    try{const restored=new AccountRepository(second);assert.equal((await restored.userForToken(token)).id,user.id);assert.deepEqual(new Set((await restored.library(user.id)).library.savedTrackIds),new Set(['trk_midnight_1','trk_focus_1']))}finally{await second.close()}
  }finally{await repository.pool.query('DELETE FROM ms_users WHERE id=$1',[user.id]);await repository.close()}
})
