# MusicStream

A web music player with a demo catalog, playlists, listening history and offline storage. The same interface runs as a static demo, a local Fastify app or a PostgreSQL-backed service.

![MusicStream desktop player](docs/preview-1320.png)

[Mobile layout](docs/preview-390.png) · [API contract](contracts/API.md) · [Catalog types](contracts/catalog.d.ts)

## Try the demo

Use Node.js 22.13 or later. The sample catalog includes three original audio clips and works without API keys.

```sh
npm ci
npm run dev
```

Open [localhost on port 4173](http://127.0.0.1:4173). Play **Ночной маршрут**, add a track to a playlist and reload the page. This mode stores the collection in your browser.

## Run the API

| Mode | Command | Storage |
| --- | --- | --- |
| Static preview | `npm run dev` | Browser, port 4173 |
| Single local process | `npm run start:local` | Files under `backend/.data/`, port 4174 |
| Docker Compose | `docker compose -f compose.v2.yml up -d --build` | PostgreSQL on 55432, app on 4174 |

Run one API mode at a time. Docker credentials are for local development. Copy [.env.example](.env.example) to `.env` for optional provider settings. Keep API keys on the server.

## Design

- The catalog owns stable IDs. Changing the metadata or playback provider preserves saved tracks and playlist entries.
- The queue distinguishes duplicate entries. Repeat, skip and end-of-track events are tested separately.
- IndexedDB stores the downloaded file and metadata in one transaction. A service worker caches the interface.
- [SQL migrations](backend/migrations) cover the catalog, accounts, libraries and history. The [browser code](dist) is maintained directly in this repository.

External search and playback depend on the provider, region and credentials. The optional real catalog uses MusicBrainz, the YouTube API and yt-dlp. Use only sources and media you have permission to access.

## Verification

```sh
npm test
npm run test:api
npm run check
```

Set `TEST_DATABASE_URL` to a disposable PostgreSQL database to exercise migration, reconnect and concurrent write tests. Two database tests skip when it is absent.
