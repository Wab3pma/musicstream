import { artists, releases, tracks, demoCatalog } from '../../../dist/demo-data.js'

export class DemoMetadataProvider {
  id = 'demo-catalog'
  async search(q, options) { const result = await demoCatalog.search(q, options); return { artists, releases, tracks, matches: Object.fromEntries(['artists','releases','tracks'].map(k => [k, result[k].map(e => e.id)])) } }
  async get(kind, id) { return { artists, releases, tracks } }
}
export class DemoServerAudioProvider {
  constructor(id = 'demo-primary') { this.id = id; this.capabilities = { seek: true, download: false, refresh: true } }
  async findCandidates(track) {
    if (!track.available || !track.externalReferences?.some(ref => ref.providerId === 'demo-catalog')) return []
    return [{ providerId: this.id, externalId: String(track.demoAudio), canonicalTrackId: track.id, version: track.version, durationMs: track.durationMs }]
  }
  async resolve(candidate) { return { trackId: candidate.canonicalTrackId, providerId: this.id, url: `/api/v2/audio/demo-${candidate.externalId}.wav`, mimeType: 'audio/wav', codec: 'pcm_s16le', expiresAt: Date.now() + 60000, seekable: true,downloadable:true } }
}
