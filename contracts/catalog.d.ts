/** MusicStream v2 catalog, playback and account contracts. See API.md for routes. */
export type TrackId = `trk_${string}`;
export type ArtistId = `art_${string}`;
export type ReleaseId = `rel_${string}`;
export type ProviderId = string;
export type RecordingVersion = 'studio' | 'live' | 'remix' | 'instrumental' | 'acoustic';
export interface ExternalReference {
  providerId: ProviderId;
  externalId: string;
  entityType: 'track' | 'artist' | 'release';
  fetchedAt: string;
}
export interface Artist {
  id: ArtistId;
  name: string;
  imageUrl?: string;
  biography?: string;
  externalReferences: ExternalReference[];
}
export interface Track {
  id: TrackId;
  title: string;
  artistIds: ArtistId[];
  durationMs: number;
  version: RecordingVersion;
  explicit: boolean;
  isrc?: string;
  externalReferences: ExternalReference[];
}
export interface Release {
  id: ReleaseId;
  title: string;
  artistIds: ArtistId[];
  type: 'album' | 'single' | 'ep' | 'compilation' | 'video';
  releaseDate?: string;
  artworkUrl?: string;
  tracks: { trackId: TrackId; discNumber: number; position: number }[];
  externalReferences: ExternalReference[];
}
export interface SearchResults {
  tracks: Track[];
  releases: Release[];
  artists: Artist[];
  nextCursor: string | null;
  matches?: { tracks: TrackId[]; releases: ReleaseId[]; artists: ArtistId[] };
}
export interface MetadataProvider {
  readonly id: ProviderId;
  search(query: string, options: { type?: 'all' | 'tracks' | 'releases' | 'artists'; cursor?: string; signal?: AbortSignal }): Promise<SearchResults>;
  getTrack(externalId: string, options?: { signal?: AbortSignal }): Promise<Track | null>;
  getRelease(externalId: string, options?: { signal?: AbortSignal }): Promise<Release | null>;
  getArtist(externalId: string, options?: { signal?: AbortSignal }): Promise<Artist | null>;
}
export interface PlaybackContext {
  signal?: AbortSignal;
  countryCode?: string;
  preferredProviderId?: ProviderId;
  supportedMimeTypes?: string[];
}
export interface AudioCandidate {
  providerId: ProviderId;
  externalId: string;
  canonicalTrackId?: TrackId;
  title: string;
  artist: string;
  durationMs: number;
  version: RecordingVersion;
  confidence?: number;
}
export interface PlaybackResource {
  kind?: 'audio' | 'youtube-embed';
  videoId?: string;
  trackId: TrackId;
  providerId: ProviderId;
  url: string;
  mimeType: string;
  codec?: string;
  expiresAt: number;
  seekable: boolean;
  downloadable?: boolean;
  /** Original progressive media may include video; native Audio plays its sound. Downloads demux it. */
  containsVideo?: boolean;
}
export interface AudioProvider {
  readonly id: ProviderId;
  readonly capabilities: { seek: boolean; download: boolean; refresh: boolean };
  findCandidates(track: Track, context: PlaybackContext): Promise<AudioCandidate[]>;
  resolve(candidate: AudioCandidate, context: PlaybackContext): Promise<PlaybackResource>;
}
export type PlaybackStatus = 'idle' | 'resolving' | 'loading' | 'playing' | 'paused' | 'ended' | 'error';
export interface Playlist {
  id: string;
  ownerId: string;
  name: string;
  visibility: 'private' | 'public';
  trackIds: TrackId[];
  createdAt: number;
}
export interface ListenEvent {
  sessionId: string;
  trackId: TrackId;
  providerId: ProviderId;
  event: 'started' | 'paused' | 'resumed' | 'progress' | 'seeked' | 'ended' | 'skipped' | 'failed';
  positionMs: number;
  listenedMs: number;
  timestamp: string;
}
export interface ApiError {
  code: 'NOT_FOUND' | 'NO_MATCH' | 'SOURCE_UNAVAILABLE' | 'SOURCE_AUTH_REQUIRED' | 'DOWNLOAD_UNSUPPORTED' | 'ACCOUNT_EXISTS' | 'CONFLICT' | 'RESOURCE_EXPIRED' | 'CATALOG_UNAVAILABLE' | 'INVALID_REQUEST' | 'INTERNAL_ERROR' | 'CANCELLED' | 'UNAUTHORIZED' | 'FORBIDDEN' | 'RATE_LIMITED';
  message: string;
  retryable: boolean;
}
export interface AccountUser {id:string;username:string;email:string;avatarUrl:string|null}
export interface LibraryHistoryItem {eventId:string;trackId:TrackId;listenedAt:number;listenedSeconds:number|null;legacy?:boolean}
export interface Library {version:1;savedTrackIds:TrackId[];savedReleaseIds:ReleaseId[];followedArtistIds:ArtistId[];playlists:Playlist[];history:LibraryHistoryItem[]}
export interface LibraryState {library:Library;revision:number}
export interface Lyrics {status:'synced'|'plain'|'instrumental'|'not-found';events:{timeMs:number;text:string}[];plainLyrics?:string|null;source?:string|null}
