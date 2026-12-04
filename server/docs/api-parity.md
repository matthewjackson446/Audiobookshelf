# API parity checklist

Every route the official server (v2.38.0) registers, generated from its routers. Tick a route when Shelf Server
serves it with the same request and response shape, and a test covers it. Routes marked (contract) are also
compared against a live official server by `npm run test:contract`.

## Outside /api
- [x] `POST /login` (contract)
- [x] `POST /logout`
- [x] `POST /auth/refresh`
- [ ] `GET /auth/openid`
- [ ] `GET /auth/openid/callback`
- [ ] `GET /auth/openid/mobile-redirect`
- [ ] `GET /auth/openid/config`
- [x] `POST /init`
- [x] `GET /status` (contract)
- [x] `GET /ping`
- [x] `GET /healthcheck`
- [ ] `GET /hls/:stream/:file`
- [ ] `GET /feed/:slug`
- [ ] `GET /feed/:slug/cover*`
- [ ] `GET /feed/:slug/item/:episodeId/*`
- [ ] `GET /public/share/:slug`
- [ ] `GET /public/share/:slug/track/:index`
- [ ] `GET /public/share/:slug/cover`
- [ ] `GET /public/share/:slug/download`
- [ ] `PATCH /public/share/:slug/progress`
- [ ] `GET /public/session/:id/track/:index`
- [x] socket.io in: `auth`, `ping`, `message_all_users` (plus `init`, `auth_failed`, `pong`, `user_online`, `user_offline` out)
- [ ] socket.io in: `cancel_scan`, `search_covers`, `cancel_cover_search`, `set_log_listener`, `remove_log_listener`; every other server event out

## /api/api-keys
- [x] `GET /api/api-keys`
- [x] `POST /api/api-keys`
- [x] `PATCH /api/api-keys/:id`
- [x] `DELETE /api/api-keys/:id`

## /api/auth-settings
- [ ] `GET /api/auth-settings`
- [ ] `PATCH /api/auth-settings`

## /api/authorize
- [x] `POST /api/authorize` (contract)

## /api/authors
- [ ] `GET /api/authors/:id`
- [ ] `PATCH /api/authors/:id`
- [ ] `DELETE /api/authors/:id`
- [ ] `POST /api/authors/:id/match`
- [ ] `GET /api/authors/:id/image`
- [ ] `POST /api/authors/:id/image`
- [ ] `DELETE /api/authors/:id/image`

## /api/backups
- [ ] `GET /api/backups`
- [ ] `POST /api/backups`
- [ ] `DELETE /api/backups/:id`
- [ ] `GET /api/backups/:id/download`
- [ ] `GET /api/backups/:id/apply`
- [ ] `POST /api/backups/upload`
- [ ] `PATCH /api/backups/path`

## /api/cache
- [ ] `POST /api/cache/purge`
- [ ] `POST /api/cache/items/purge`

## /api/collections
- [ ] `POST /api/collections`
- [ ] `GET /api/collections`
- [ ] `GET /api/collections/:id`
- [ ] `PATCH /api/collections/:id`
- [ ] `DELETE /api/collections/:id`
- [ ] `POST /api/collections/:id/book`
- [ ] `DELETE /api/collections/:id/book/:bookId`
- [ ] `POST /api/collections/:id/batch/add`
- [ ] `POST /api/collections/:id/batch/remove`

## /api/custom-metadata-providers
- [ ] `GET /api/custom-metadata-providers`
- [ ] `POST /api/custom-metadata-providers`
- [ ] `DELETE /api/custom-metadata-providers/:id`

## /api/emails
- [ ] `GET /api/emails/settings`
- [ ] `PATCH /api/emails/settings`
- [ ] `POST /api/emails/test`
- [ ] `POST /api/emails/ereader-devices`
- [ ] `POST /api/emails/send-ebook-to-device`

## /api/feeds
- [ ] `GET /api/feeds`
- [ ] `POST /api/feeds/item/:itemId/open`
- [ ] `POST /api/feeds/collection/:collectionId/open`
- [ ] `POST /api/feeds/series/:seriesId/open`
- [ ] `POST /api/feeds/:id/close`

## /api/filesystem
- [ ] `GET /api/filesystem`
- [ ] `POST /api/filesystem/pathexists`

## /api/genres
- [ ] `GET /api/genres`
- [ ] `POST /api/genres/rename`
- [ ] `DELETE /api/genres/:genre`

## /api/items
- [ ] `POST /api/items/batch/delete`
- [ ] `POST /api/items/batch/update`
- [ ] `POST /api/items/batch/get`
- [ ] `POST /api/items/batch/quickmatch`
- [ ] `POST /api/items/batch/scan`
- [ ] `GET /api/items/:id`
- [ ] `DELETE /api/items/:id`
- [ ] `GET /api/items/:id/download`
- [ ] `PATCH /api/items/:id/media`
- [ ] `GET /api/items/:id/cover`
- [ ] `POST /api/items/:id/cover`
- [ ] `PATCH /api/items/:id/cover`
- [ ] `DELETE /api/items/:id/cover`
- [ ] `POST /api/items/:id/match`
- [ ] `POST /api/items/:id/play`
- [ ] `POST /api/items/:id/play/:episodeId`
- [ ] `PATCH /api/items/:id/tracks`
- [ ] `POST /api/items/:id/scan`
- [ ] `GET /api/items/:id/metadata-object`
- [ ] `POST /api/items/:id/chapters`
- [ ] `GET /api/items/:id/ffprobe/:fileid`
- [ ] `GET /api/items/:id/file/:fileid`
- [ ] `DELETE /api/items/:id/file/:fileid`
- [ ] `GET /api/items/:id/file/:fileid/download`
- [ ] `GET /api/items/:id/ebook/:fileid?`
- [ ] `PATCH /api/items/:id/ebook/:fileid/status`

## /api/libraries
- [ ] `POST /api/libraries`
- [ ] `GET /api/libraries`
- [ ] `GET /api/libraries/:id`
- [ ] `PATCH /api/libraries/:id`
- [ ] `DELETE /api/libraries/:id`
- [ ] `GET /api/libraries/:id/items`
- [ ] `DELETE /api/libraries/:id/issues`
- [ ] `GET /api/libraries/:id/episode-downloads`
- [ ] `GET /api/libraries/:id/series`
- [ ] `GET /api/libraries/:id/series/:seriesId`
- [ ] `GET /api/libraries/:id/collections`
- [ ] `GET /api/libraries/:id/playlists`
- [ ] `GET /api/libraries/:id/personalized`
- [ ] `GET /api/libraries/:id/filterdata`
- [ ] `GET /api/libraries/:id/search`
- [ ] `GET /api/libraries/:id/stats`
- [ ] `GET /api/libraries/:id/authors`
- [ ] `GET /api/libraries/:id/narrators`
- [ ] `PATCH /api/libraries/:id/narrators/:narratorId`
- [ ] `DELETE /api/libraries/:id/narrators/:narratorId`
- [ ] `GET /api/libraries/:id/matchall`
- [ ] `POST /api/libraries/:id/scan`
- [ ] `GET /api/libraries/:id/recent-episodes`
- [ ] `GET /api/libraries/:id/opml`
- [ ] `POST /api/libraries/order`
- [ ] `POST /api/libraries/:id/remove-metadata`
- [ ] `GET /api/libraries/:id/podcast-titles`
- [ ] `GET /api/libraries/:id/download`

## /api/logger-data
- [ ] `GET /api/logger-data`

## /api/me
- [x] `GET /api/me`
- [ ] `GET /api/me/sessions`
- [ ] `DELETE /api/me/sessions/:id`
- [ ] `GET /api/me/progress`
- [ ] `GET /api/me/bookmarks`
- [ ] `GET /api/me/bookmarks/:libraryItemId`
- [ ] `GET /api/me/listening-sessions`
- [ ] `GET /api/me/item/listening-sessions/:libraryItemId/:episodeId?`
- [ ] `GET /api/me/listening-stats`
- [ ] `GET /api/me/progress/:id/remove-from-continue-listening`
- [ ] `GET /api/me/progress/:id/:episodeId?`
- [ ] `PATCH /api/me/progress/batch/update`
- [ ] `PATCH /api/me/progress/:libraryItemId/:episodeId?`
- [ ] `DELETE /api/me/progress/:id`
- [ ] `POST /api/me/item/:id/bookmark`
- [ ] `PATCH /api/me/item/:id/bookmark`
- [ ] `DELETE /api/me/item/:id/bookmark/:time`
- [ ] `PATCH /api/me/password`
- [ ] `GET /api/me/items-in-progress`
- [ ] `GET /api/me/series/:id/remove-from-continue-listening`
- [ ] `GET /api/me/series/:id/readd-to-continue-listening`
- [ ] `GET /api/me/stats/year/:year`
- [ ] `POST /api/me/ereader-devices`

## /api/notificationdata
- [ ] `GET /api/notificationdata`

## /api/notifications
- [ ] `GET /api/notifications`
- [ ] `PATCH /api/notifications`
- [ ] `GET /api/notifications/test`
- [ ] `POST /api/notifications`
- [ ] `DELETE /api/notifications/:id`
- [ ] `PATCH /api/notifications/:id`
- [ ] `GET /api/notifications/:id/test`

## /api/playlists
- [ ] `POST /api/playlists`
- [ ] `GET /api/playlists`
- [ ] `GET /api/playlists/:id`
- [ ] `PATCH /api/playlists/:id`
- [ ] `DELETE /api/playlists/:id`
- [ ] `POST /api/playlists/:id/item`
- [ ] `DELETE /api/playlists/:id/item/:libraryItemId/:episodeId?`
- [ ] `POST /api/playlists/:id/batch/add`
- [ ] `POST /api/playlists/:id/batch/remove`
- [ ] `POST /api/playlists/collection/:collectionId`

## /api/podcasts
- [ ] `POST /api/podcasts`
- [ ] `POST /api/podcasts/feed`
- [ ] `POST /api/podcasts/opml/parse`
- [ ] `POST /api/podcasts/opml/create`
- [ ] `GET /api/podcasts/:id/checknew`
- [ ] `GET /api/podcasts/:id/downloads`
- [ ] `GET /api/podcasts/:id/clear-queue`
- [ ] `GET /api/podcasts/:id/search-episode`
- [ ] `POST /api/podcasts/:id/download-episodes`
- [ ] `POST /api/podcasts/:id/match-episodes`
- [ ] `GET /api/podcasts/:id/episode/:episodeId`
- [ ] `PATCH /api/podcasts/:id/episode/:episodeId`
- [ ] `DELETE /api/podcasts/:id/episode/:episodeId`

## /api/search
- [ ] `GET /api/search/covers`
- [ ] `GET /api/search/books`
- [ ] `GET /api/search/podcast`
- [ ] `GET /api/search/authors`
- [ ] `GET /api/search/chapters`
- [ ] `GET /api/search/providers`

## /api/series
- [ ] `GET /api/series/:id`
- [ ] `PATCH /api/series/:id`

## /api/session
- [ ] `POST /api/session/local`
- [ ] `POST /api/session/local-all`
- [ ] `GET /api/session/:id`
- [ ] `POST /api/session/:id/sync`
- [ ] `POST /api/session/:id/close`

## /api/sessions
- [ ] `GET /api/sessions`
- [ ] `DELETE /api/sessions/:id`
- [ ] `GET /api/sessions/open`
- [ ] `POST /api/sessions/batch/delete`

## /api/settings
- [ ] `PATCH /api/settings`

## /api/share
- [ ] `POST /api/share/mediaitem`
- [ ] `DELETE /api/share/mediaitem/:id`

## /api/sorting-prefixes
- [ ] `PATCH /api/sorting-prefixes`

## /api/stats
- [ ] `GET /api/stats/year/:year`
- [ ] `GET /api/stats/server`

## /api/tags
- [ ] `GET /api/tags`
- [ ] `POST /api/tags/rename`
- [ ] `DELETE /api/tags/:tag`

## /api/tasks
- [ ] `GET /api/tasks`

## /api/tools
- [ ] `POST /api/tools/item/:id/encode-m4b`
- [ ] `DELETE /api/tools/item/:id/encode-m4b`
- [ ] `POST /api/tools/item/:id/embed-metadata`
- [ ] `POST /api/tools/batch/embed-metadata`

## /api/upload
- [ ] `POST /api/upload`

## /api/users
- [ ] `POST /api/users`
- [ ] `GET /api/users`
- [ ] `GET /api/users/online`
- [ ] `GET /api/users/:id`
- [ ] `PATCH /api/users/:id`
- [ ] `DELETE /api/users/:id`
- [ ] `PATCH /api/users/:id/openid-unlink`
- [ ] `GET /api/users/:id/listening-sessions`
- [ ] `GET /api/users/:id/listening-stats`

## /api/validate-cron
- [ ] `POST /api/validate-cron`

## /api/watcher
- [ ] `POST /api/watcher/update`
