# MusicStream v2 API

Fastify обслуживает UI и API с одного origin. Ответ ошибки: `{code,message,retryable}`. Секреты провайдеров и временные исходные CDN-ссылки не публикуются в документации или логах.

| Метод и маршрут | Назначение |
| --- | --- |
| `GET /health` | Версия и тип хранилища |
| `GET /runtime-config.js` | Публичные возможности, без ключей |
| `GET /api/v2/bootstrap` | Каталог демо либо реальная подборка YouTube |
| `GET /api/v2/search?q=&type=&providerId=&cursor=` | demo-catalog, musicbrainz или youtube; тип all/tracks/releases/artists |
| `GET /api/v2/tracks/:id` | Запись и связанные метаданные |
| `GET /api/v2/releases/:id` | Конкретный релиз с позициями записей |
| `GET /api/v2/artists/:id` | Исполнитель/канал и связанные релизы |
| `POST /api/v2/catalog/hydrate` | `{ids}` до 200; только сохранённые сущности |
| `POST /api/v2/playback/resolve` | `{trackId,preferredProviderId?}` → ресурс |
| `POST /api/v2/playback/refresh` | Новый ресурс той же записи |
| `GET /api/v2/stream/:id` | Аудиопрокси yt-dlp с Range и проверкой CDN/MIME |
| `GET /api/v2/tracks/:id/download` | Аудиофайл; для iframe — DOWNLOAD_UNSUPPORTED |
| `GET /api/v2/tracks/:id/lyrics` | synced/plain/instrumental/not-found; события с timeMs |
| `GET /api/v2/radio/:id?exclude=` | Подборка собственных ID и связанные сущности |
| `POST /api/v2/auth/register` | `{username,email,password}`; пароль от 8 символов |
| `POST /api/v2/auth/login` | `{email,password}`; серверная сессия |
| `GET /api/v2/auth/me` | `{user}` или `{user:null}` |
| `POST /api/v2/auth/logout` | Отзыв сессии, удаление cookie |
| `GET /api/v2/me/library` | `{library,revision,artists,releases,tracks}` владельца |
| `PATCH /api/v2/me/library` | Одна идемпотентная операция с id |
| `GET /api/v2/me/history?cursor=&limit=` | До 100 событий, связанные сущности, nextCursor |
| `GET /api/v2/playlists/:id` | Публичный либо принадлежащий текущему пользователю плейлист; иначе 404 |

Поиск возвращает `{artists,releases,tracks,matches,nextCursor}`; matches содержит только ID результатов, остальные массивы включают связи. Чтение сущности возвращает `{entity,artists,releases,tracks}`. Собственный ID создаётся при импорте и не зависит от выбранного аудиоисточника. Ссылки `{providerId,externalId}` хранятся отдельно; слабое совпадение, другая версия или исполнитель не подменяют запись.

Ресурс воспроизведения: `{trackId,providerId,kind,url,mimeType,expiresAt,seekable,downloadable,containsVideo?}`. Для `youtube-embed` также `videoId`. `kind:audio` может содержать исходный MP4 с `containsVideo:true` и честным `video/mp4`: нативный Audio проигрывает его звук с Range, iframe не нужен. При скачивании такого источника FFmpeg выбирает только аудиодорожку; клиент получает настоящий audio/mp4 или audio/webm без видео и без старого Content-Length. Ссылка обновляется до истечения. При ошибке нативного аудио автоматический клиент однократно пробует iframe той же записи. Видеоплеер видим и использует официальный API. Разрешён только HTTPS CDN googlevideo.com, каждое перенаправление проверяется; HTML не сохраняется как аудио. Запись сначала разрешается клиентами android/web, затем стандартным профилем yt-dlp; ошибка конкретного видео не выключает весь провайдер.

Операция библиотеки: `{id,type,...}`. Типы: save-track (`trackId,saved`), save-release (`releaseId,saved`), follow-artist (`artistId,saved`), create-playlist (`playlist`), rename-playlist (`playlistId,name`), delete-playlist (`playlistId`), playlist-visibility (`playlistId,visibility`), add-playlist-track/remove-playlist-track (`playlistId,trackId`), reorder-playlist (`playlistId,trackIds`), listen (`trackId,eventId,listenedSeconds`), clear-history, import-library (`library`). Повтор с тем же id не меняет ревизию повторно. События listen требуют не меньше 10 секунд; новое время задаёт сервер. История из миграции/импорта сохраняет исходное время.

PostgreSQL: блокировка строки библиотеки и транзакция, уникальные операции, отдельные таблицы сессий и полной истории. Файловый режим: атомарные записи и сериализация в одном процессе. Сессии живут 30 дней; токены на сервере хешируются. Пароли scrypt, импорт bcrypt совместим. Cookie HttpOnly/SameSite=Lax; на HTTPS установить SESSION_COOKIE_SECURE=true. FRONTEND_URL задаётся только при действительно отдельном origin.

Три миграции выполняются под advisory lock. Старые таблицы автоматически не меняются: перенос выполняет отдельный read-only импортёр со своей контрольной записью. Отключение Docker не переносит PostgreSQL-аккаунты в файловый режим.
