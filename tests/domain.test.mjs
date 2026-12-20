import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { QueueModel, scoreCandidate, selectCandidate, newLibrary, readLibrary, addTrackToPlaylist, DemoAudioProvider } from '../dist/domain.js'
import { tracks, releases, artists, getTrack, demoCatalog } from '../dist/data.js'

test('catalog has unique canonical IDs and all references resolve', () => {
  for (const items of [tracks, releases, artists]) assert.equal(new Set(items.map(x => x.id)).size, items.length)
  for (const track of tracks) {
    assert.ok(releases.some(r => r.id === track.releaseId && r.trackIds.includes(track.id)))
    for (const id of track.artistIds) assert.ok(artists.some(a => a.id === id))
    assert.ok(existsSync(fileURLToPath(new URL(`../dist/assets/audio/demo-${track.demoAudio}.wav`, import.meta.url))))
  }
})
test('a live candidate cannot replace the studio recording, even with a claimed ID', () => {
  assert.equal(scoreCandidate({ id: 'trk_a', version: 'studio' }, { canonicalTrackId: 'trk_a', version: 'live' }), 0)
})
test('foreign canonical IDs are rejected', () => {
  assert.equal(selectCandidate({ id: 'trk_a', version: 'studio' }, [{ canonicalTrackId: 'trk_b', version: 'studio' }]), null)
})
test('matching respects artist, title, and recording duration', () => {
  const track = { id: 'trk_a', version: 'studio', title: 'Форма тишины', artist: 'Линия', durationMs: 200000 }
  assert.ok(scoreCandidate(track, { ...track, title: 'ФОРМА — ТИШИНЫ', durationMs: 201000 }) > .85)
  assert.equal(scoreCandidate(track, { ...track, durationMs: 220000 }), 0)
  assert.equal(scoreCandidate(track, { ...track, artist: 'Другой исполнитель' }), 0)
})
test('switching audio providers retains canonical ID and saved playlist membership', async () => {
  const library = newLibrary(); const track = getTrack(library.savedTrackIds[0]); const before = structuredClone(library)
  for (const id of ['demo-primary', 'demo-alternate']) {
    const provider = new DemoAudioProvider(id)
    const candidates = await provider.findCandidates(track)
    const candidate = selectCandidate(track, candidates, id)
    const resource = await provider.resolve(candidate)
    assert.equal(resource.trackId, track.id); assert.equal(resource.providerId, id)
  }
  assert.deepEqual(library, before)
})
test('audio resolution is abortable and unavailability has no fabricated match', async () => {
  const provider = new DemoAudioProvider(); const controller = new AbortController(); controller.abort()
  await assert.rejects(provider.findCandidates(tracks[0], { signal: controller.signal }), { name: 'AbortError' })
  assert.deepEqual(await provider.findCandidates(getTrack('trk_blue_4')), [])
})
test('next insertion preserves current track and upcoming order', () => {
  const q = new QueueModel(); q.replace(['a', 'b', 'c'], 1); q.insertNext('d')
  assert.deepEqual(q.items, ['a', 'b', 'd', 'c']); assert.equal(q.currentId, 'b')
})
test('reordering around duplicate entries preserves the active queue occurrence', () => {
  const q = new QueueModel(); q.replace(['same', 'b', 'same', 'c'], 2)
  q.move(0, 3); assert.equal(q.index, 1); assert.equal(q.currentId, 'same')
  q.move(3, 0); assert.equal(q.index, 2); assert.equal(q.currentId, 'same')
  q.move(2, 1); assert.equal(q.index, 1); assert.equal(q.currentId, 'same')
})
test('queue removal and exhaustion preserve valid indices', () => {
  const q = new QueueModel(); q.replace(['a', 'b', 'c'], 1); q.remove(0)
  assert.equal(q.currentId, 'b'); q.remove(0); assert.equal(q.currentId, 'c')
  assert.equal(q.advance(), false); q.remove(0); assert.equal(q.currentId, null); assert.equal(q.index, -1)
})
test('repeat-one only repeats on natural end; shuffle does not choose the current entry', () => {
  const q = new QueueModel(); q.replace(['a', 'b', 'c']); q.repeat = 'one'
  assert.equal(q.advance({ natural: true }), true); assert.equal(q.index, 0)
  q.advance(); assert.equal(q.index, 1); q.shuffle = true; q.advance({ random: () => 0 }); assert.notEqual(q.index, 1)
})
test('playlist additions are idempotent and store only the canonical ID', () => {
  const library = newLibrary(); const id = library.playlists[0].id
  assert.equal(addTrackToPlaylist(library, id, 'trk_focus_1'), true)
  assert.equal(addTrackToPlaylist(library, id, 'trk_focus_1'), false)
  assert.equal(library.playlists[0].trackIds.filter(x => x === 'trk_focus_1').length, 1)
})
test('damaged persisted data is sanitized and unknown tracks are dropped', () => {
  const library = readLibrary({ version: 1, savedTrackIds: ['trk_midnight_1', null, 'unknown'], playlists: [{ id: 'pl_a', name: 'a', trackIds: ['trk_midnight_1', 'unknown'] }, null], history: [null, { trackId: 'unknown', listenedAt: 10 }] }, new Set(tracks.map(t => t.id)))
  assert.deepEqual(library.savedTrackIds, ['trk_midnight_1']); assert.equal(library.playlists.length, 1); assert.deepEqual(library.history, [])
})
test('metadata search finds albums and artists independently of an audio provider', async () => {
  const results = await demoCatalog.search('NOVA')
  assert.ok(results.tracks.length); assert.equal(results.releases[0].id, 'rel_midnight'); assert.equal(results.artists[0].id, 'art_nova')
})
