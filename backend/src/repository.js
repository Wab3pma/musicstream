import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import pg from 'pg'

const kinds = ['artists', 'releases', 'tracks']
const prefix = { artists: 'art', tracks: 'trk', releases: 'rel' }
const refKey = (provider, kind, externalId) => JSON.stringify([provider, kind, externalId])
const ownId = kind => `${prefix[kind]}_${randomUUID()}`

async function mapBundle(providerId, bundle, find, save, link) {
  const mapping = new Map()
  // Allocate IDs before resolving relationships; never derive them from provider IDs.
  for (const kind of kinds) for (const raw of bundle[kind] || []) {
    const id = await find(providerId, kind, raw.id) || (providerId === 'demo-catalog' ? raw.id : ownId(kind))
    mapping.set(refKey(providerId, kind, raw.id), id)
  }
  const mappedId = async (kind, id) => mapping.get(refKey(providerId, kind, id)) || await find(providerId, kind, id) || null
  const result = { artists: [], releases: [], tracks: [], nextCursor: bundle.nextCursor ?? null }
  for (const kind of kinds) for (const raw of bundle[kind] || []) {
    const id = mapping.get(refKey(providerId, kind, raw.id))
    const previous = await find(null, kind, id)
    const entity = { ...previous, ...raw, id, externalReferences: [{ providerId, externalId: raw.id, entityType: kind === 'artists' ? 'artist' : kind === 'releases' ? 'release' : 'track', fetchedAt: new Date().toISOString() }] }
    if (raw.artistIds) entity.artistIds = (await Promise.all(raw.artistIds.map(x => mappedId('artists', x)))).filter(Boolean)
    if (raw.releaseId) entity.releaseId = await mappedId('releases', raw.releaseId)
    if (raw.trackIds) entity.trackIds = (await Promise.all(raw.trackIds.map(x => mappedId('tracks', x)))).filter(Boolean)
    if (kind === 'releases') {
      entity.type = ({ 'Альбом':'album','Сингл':'single','EP':'ep','Сборник':'compilation' })[raw.type] || raw.type || 'album'
      entity.artworkUrl = raw.artworkUrl || raw.artwork
      entity.releaseDate = raw.releaseDate || (raw.year ? String(raw.year) : undefined)
      entity.tracks = raw.tracks ? (await Promise.all(raw.tracks.map(async entry => ({ ...entry, trackId: await mappedId('tracks',entry.trackId) })))).filter(entry=>entry.trackId) : raw.complete ? (entity.trackIds || []).map((trackId,index)=>({trackId,discNumber:1,position:index+1})) : previous?.tracks || []
    }
    if (raw.releaseIds) entity.releaseIds = (await Promise.all(raw.releaseIds.map(x => mappedId('releases', x)))).filter(Boolean)
    // Search summaries must not erase a previously fetched track list or biography.
    if (!raw.complete && previous?.complete) {
      for (const field of ['trackIds', 'tracks', 'releaseIds', 'bio', 'complete']) if (previous[field] !== undefined) entity[field] = previous[field]
    }
    await save(kind, entity); result[kind].push(entity)
  }
  for (const kind of kinds) for (const raw of bundle[kind] || []) await link(providerId, kind, raw.id, mapping.get(refKey(providerId, kind, raw.id)))
  if (bundle.matches) {
    result.matches = {}
    for (const kind of kinds) result.matches[kind] = (bundle.matches[kind] || []).map(rawId => mapping.get(refKey(providerId, kind, rawId))).filter(Boolean)
  }
  return result
}

export class FileCatalogRepository {
  constructor(path = null) { this.path = path; this.state = { version: 1, entities: {}, references: {} }; this.serial = Promise.resolve() }
  async open() {
    if (this.path) try { this.state = JSON.parse(await readFile(this.path, 'utf8')); if (this.state.version !== 1) throw new Error('Unsupported catalog version') } catch (error) { if (error.code !== 'ENOENT') throw error }
    return this
  }
  async importBundle(providerId, bundle) {
    const operation = this.serial.then(async () => {
      const state = structuredClone(this.state)
      const result = await mapBundle(providerId, bundle,
        async (provider, kind, id) => provider ? state.references[refKey(provider, kind, id)] : state.entities[id],
        async (kind, entity) => { state.entities[entity.id] = entity },
        async (provider, kind, external, id) => { state.references[refKey(provider, kind, external)] = id })
      if (this.path) { await mkdir(dirname(this.path), { recursive: true }); const temp = `${this.path}.${randomUUID()}.tmp`; await writeFile(temp, JSON.stringify(state)); await rename(temp, this.path) }
      this.state = state; return result
    })
    this.serial = operation.catch(() => {}); return operation
  }
  async get(kind, id) { await this.serial; const entity = this.state.entities[id]; return entity && id.startsWith(`${prefix[kind]}_`) ? structuredClone(entity) : null }
  async close() { await this.serial }
}

export class PostgresCatalogRepository {
  constructor(connectionString) { this.pool = new pg.Pool({ connectionString, max: 6 }) }
  async open() {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN'); await client.query('SELECT pg_advisory_xact_lock(73423901)')
      await client.query('CREATE TABLE IF NOT EXISTS ms_schema_migrations (version INTEGER PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())')
      for(const [version,filename]of [[1,'001_catalog.sql'],[2,'002_accounts_library.sql'],[3,'003_history.sql']]) {
        const exists=await client.query('SELECT version FROM ms_schema_migrations WHERE version=$1',[version])
        if(!exists.rowCount){await client.query(await readFile(new URL(`../migrations/${filename}`,import.meta.url),'utf8'));await client.query('INSERT INTO ms_schema_migrations(version) VALUES($1)',[version])}
      }
      await client.query('COMMIT')
    } catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
    return this
  }
  async importBundle(providerId, bundle) {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN'); await client.query('SELECT pg_advisory_xact_lock(73423902)')
      const result = await mapBundle(providerId, bundle,
        async (provider, kind, id) => {
          const row = provider ? await client.query('SELECT entity_id FROM ms_external_references WHERE provider_id=$1 AND kind=$2 AND external_id=$3', [provider, kind, id]) : await client.query('SELECT data FROM ms_catalog_entities WHERE id=$1 AND kind=$2', [id, kind])
          return provider ? row.rows[0]?.entity_id : row.rows[0]?.data
        },
        async (kind, entity) => { await client.query('INSERT INTO ms_catalog_entities(id,kind,data) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET data=EXCLUDED.data, updated_at=now()', [entity.id, kind, entity]) },
        async (provider, kind, external, id) => { await client.query('INSERT INTO ms_external_references(provider_id,kind,external_id,entity_id) VALUES($1,$2,$3,$4) ON CONFLICT(provider_id,kind,external_id) DO NOTHING', [provider, kind, external, id]) })
      await client.query('COMMIT'); return result
    } catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
  }
  async get(kind, id) { return (await this.pool.query('SELECT data FROM ms_catalog_entities WHERE id=$1 AND kind=$2', [id, kind])).rows[0]?.data ?? null }
  async close() { await this.pool.end() }
}
