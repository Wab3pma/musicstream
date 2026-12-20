import pg from 'pg'
import {PostgresCatalogRepository} from '../src/repository.js'
import {YouTubeClient} from '../src/providers/youtube.js'
import {importLegacyDatabase} from '../src/legacy-import.js'
if(!process.env.LEGACY_DATABASE_URL||!process.env.DATABASE_URL)throw new Error('Set LEGACY_DATABASE_URL to a read-only snapshot and DATABASE_URL to v2.')
if(process.env.LEGACY_DATABASE_URL===process.env.DATABASE_URL)throw new Error('Source and target must be separate databases.')
const source=new pg.Pool({connectionString:process.env.LEGACY_DATABASE_URL,options:'-c default_transaction_read_only=on'}),target=await new PostgresCatalogRepository(process.env.DATABASE_URL).open()
try{console.log(JSON.stringify(await importLegacyDatabase(source,target,{sourceId:process.env.LEGACY_SOURCE_ID||'musicstream-v1',youtubeClient:process.env.YOUTUBE_API_KEY?new YouTubeClient({apiKey:process.env.YOUTUBE_API_KEY}):null}),null,2))}finally{await source.end();await target.close()}
