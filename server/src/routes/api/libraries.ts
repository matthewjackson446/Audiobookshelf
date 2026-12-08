import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../../context.js'
import { attachFeeds, feedToOldJSON, feedToOldJSONMinified } from '../../feeds/manager.js'
import { libraries, libraryFilterData, librarySettings, libraryStats, libraryToOldJSON } from '../../models/library.js'
import { itemToOldJSONMinified, loadItems, seriesToOldJSON, type SeriesRow } from '../../models/media.js'
import { isAdminOrUp } from '../../models/user.js'
import { sendStatus } from '../../http.js'
import { queryBooks } from '../../queries/books.js'
import { queryPodcasts } from '../../queries/podcasts.js'
import { collectionToOldJSONExpanded, collections, playlistToOldJSONExpanded, playlists } from '../../models/collections.js'
import { filteredSeries, libraryAuthors, libraryNarrators, libraryStatsDetail, recentEpisodes, searchLibrary } from '../../queries/browse.js'
import { personalizedShelves } from '../../queries/shelves.js'
import { collapseSubseries } from '../../queries/subseries.js'
import { decodeFilterValue } from '../../util/text.js'
import { includes, libraryMiddleware, qs, serialiseOpts } from './libraryContext.js'

/** Upstream's libraryFilters.getFilteredLibraryItems: filter groups whose value is base64 after the dot. */
const SEARCH_GROUPS = ['genres', 'tags', 'series', 'authors', 'progress', 'narrators', 'publishers', 'publishedDecades', 'missing', 'languages', 'tracks', 'ebooks']

export function parseFilter(filterBy: string | undefined): { group: string | null; value: string | null } {
  if (!filterBy) return { group: null, value: null }
  const group = SEARCH_GROUPS.find((g) => filterBy.startsWith(`${g}.`))
  return { group: group || filterBy, value: group ? decodeFilterValue(filterBy.replace(`${group}.`, '')) : null }
}

/** Read-only library routes (milestone 2). Ported from upstream's LibraryController (GPL-3.0). */
export async function libraryRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx

  app.get('/libraries', async (req) => {
    let libs = libraries.all(db)
    if (!req.user.permissions?.accessAllLibraries) {
      const accessible = req.user.permissions?.librariesAccessible || []
      libs = libs.filter((l) => accessible.includes(l.id))
    }
    const withStats = (qs(req, 'include') || '').split(',').includes('stats')
    return {
      libraries: libs.map((l) => {
        const json: Record<string, unknown> = libraryToOldJSON(db, l)
        if (withStats) json.stats = libraryStats(db, l)
        return json
      })
    }
  })

  app.get('/libraries/:id', async (req, reply) => {
    const lr = libraryMiddleware(ctx, req, reply)
    if (!lr) return reply
    if ((qs(req, 'include') || '').split(',').includes('filterdata')) {
      const filterdata = libraryFilterData(db, lr.library)
      return {
        filterdata,
        issues: filterdata.numIssues,
        numUserPlaylists: db.prepare('SELECT count(*) FROM playlists WHERE userId = ? AND libraryId = ?').pluck().get(req.user.id, lr.library.id),
        library: libraryToOldJSON(db, lr.library)
      }
    }
    return libraryToOldJSON(db, lr.library)
  })

  app.get('/libraries/:id/filterdata', async (req, reply) => {
    const lr = libraryMiddleware(ctx, req, reply)
    if (!lr) return reply
    return libraryFilterData(db, lr.library)
  })

  app.get('/libraries/:id/items', async (req, reply) => {
    const lr = libraryMiddleware(ctx, req, reply)
    if (!lr) return reply
    const include = includes(req)
    const o = serialiseOpts(ctx)
    const payload: Record<string, any> = {
      results: [],
      total: undefined,
      limit: lr.limit || 0,
      page: lr.page || 0,
      sortBy: qs(req, 'sort'),
      sortDesc: qs(req, 'desc') === '1',
      filterBy: qs(req, 'filter'),
      mediaType: lr.library.mediaType,
      minified: qs(req, 'minified') === '1',
      collapseseries: qs(req, 'collapseseries') === '1',
      include: include.join(',')
    }
    payload.offset = payload.page * payload.limit

    const filterBy: string | undefined = payload.filterBy
    const firstGroup = filterBy?.split('.').shift()
    const firstValue = firstGroup ? decodeFilterValue(filterBy!.replace(`${firstGroup}.`, '')) : null
    if (firstGroup === 'series' && firstValue !== 'no-series' && payload.collapseseries) {
      const seriesId = decodeFilterValue(filterBy!.split('.')[1] ?? '') ?? ''
      payload.results = collapseSubseries(db, payload as any, seriesId, req.user, !!librarySettings(lr.library).hideSingleBookSeries, o)
      return payload
    }

    const { group, value } = parseFilter(filterBy)
    if (lr.library.mediaType === 'book') {
      const { rows, count } = queryBooks(db, {
        libraryId: lr.library.id,
        user: req.user,
        filterGroup: group,
        filterValue: value,
        sortBy: payload.sortBy,
        sortDesc: payload.sortDesc,
        collapseSeries: payload.collapseseries,
        limit: payload.limit,
        offset: payload.offset,
        sortingIgnorePrefix: o.sortingIgnorePrefix
      })
      const items = loadItems(
        db,
        rows.map((r) => r.itemId)
      )
      payload.results = items.map((item, i) => {
        const row = rows[i]!
        const json = itemToOldJSONMinified(item, o)
        if (row.collapsedSeries) json.collapsedSeries = row.collapsedSeries
        if (row.filterSeries) json.media.metadata.series = row.filterSeries
        if (item.row.size && !json.media.size) json.media.size = item.row.size
        return json
      })
      payload.total = count
      if (include.includes('rssfeed') || group === 'feed-open') attachFeeds(db, payload.results)
      if (isAdminOrUp(req.user) && include.includes('share')) attachShares(ctx, payload.results)
    } else {
      const { rows, count } = queryPodcasts(db, {
        libraryId: lr.library.id,
        user: req.user,
        filterGroup: group,
        filterValue: value,
        sortBy: payload.sortBy,
        sortDesc: payload.sortDesc,
        limit: payload.limit,
        offset: payload.offset,
        sortingIgnorePrefix: o.sortingIgnorePrefix
      })
      const items = loadItems(
        db,
        rows.map((r) => r.itemId)
      )
      let finished: Map<string, number> | null = null
      if (include.includes('numepisodesincomplete')) {
        finished = new Map()
        const counts = db
          .prepare('SELECT podcastId, count(*) AS n FROM mediaProgresses WHERE userId = ? AND isFinished = 1 AND podcastId IS NOT NULL GROUP BY podcastId')
          .all(req.user.id) as { podcastId: string; n: number }[]
        for (const c of counts) finished.set(c.podcastId, c.n)
      }
      payload.results = items.map((item) => {
        const json = itemToOldJSONMinified(item, o)
        const p = item.media.row as { id: string; numEpisodes?: number | null }
        if (p.numEpisodes) json.media.numEpisodes = p.numEpisodes
        if (item.row.size && !json.media.size) json.media.size = item.row.size
        if (finished) {
          const incomplete = (p.numEpisodes ?? 0) - (finished.get(p.id) ?? 0)
          if (incomplete) json.numEpisodesIncomplete = incomplete
        }
        return json
      })
      payload.total = count
      if (include.includes('rssfeed') || group === 'feed-open') attachFeeds(db, payload.results)
    }
    return payload
  })

  app.get('/libraries/:id/personalized', async (req, reply) => {
    const lr = libraryMiddleware(ctx, req, reply)
    if (!lr) return reply
    const shelves = personalizedShelves(db, lr.library, req.user, lr.limit || 10, serialiseOpts(ctx))
    // Upstream attaches open feeds to the item shelves (not episode shelves) and the recent-series shelf.
    const include = includes(req)
    for (const shelf of shelves as { type: string; entities: { id: string; media?: { id: string } }[] }[]) {
      if (include.includes('rssfeed') && ['book', 'podcast', 'series'].includes(shelf.type)) attachFeeds(db, shelf.entities)
      // Admins see open shares on the book shelves upstream builds from its item filter (not continue-series or discover).
      const shareShelf = lr.library.mediaType === 'book' && shelf.type === 'book' && !['continue-series', 'discover'].includes((shelf as { id?: string }).id ?? '')
      if (shareShelf && isAdminOrUp(req.user) && include.includes('share')) attachShares(ctx, shelf.entities)
    }
    return shelves
  })

  app.get('/libraries/:id/series', async (req, reply) => {
    const lr = libraryMiddleware(ctx, req, reply)
    if (!lr) return reply
    const include = includes(req)
    const payload: Record<string, any> = {
      results: [],
      total: 0,
      limit: lr.limit || 0,
      page: lr.page || 0,
      sortBy: qs(req, 'sort'),
      sortDesc: qs(req, 'desc') === '1',
      filterBy: qs(req, 'filter'),
      minified: qs(req, 'minified') === '1',
      include: include.join(',')
    }
    const o = serialiseOpts(ctx)
    const { series, count } = filteredSeries(db, lr.library, req.user, payload.filterBy, payload.sortBy, payload.sortDesc, payload.limit, payload.page * payload.limit, o)
    payload.total = count
    payload.results = include.includes('rssfeed') ? attachFeeds(db, series as { id: string }[]) : series
    return payload
  })

  app.get('/libraries/:id/series/:seriesId', async (req, reply) => {
    const lr = libraryMiddleware(ctx, req, reply)
    if (!lr) return reply
    const { seriesId } = req.params as { seriesId: string }
    const series = db.prepare('SELECT * FROM series WHERE id = ?').get(seriesId) as SeriesRow | undefined
    if (!series || series.libraryId !== lr.library.id) return sendStatus(reply, 404)
    const o = serialiseOpts(ctx)
    const { rows } = queryBooks(db, { libraryId: series.libraryId, user: req.user, filterGroup: 'series', filterValue: series.id, sortingIgnorePrefix: o.sortingIgnorePrefix })
    if (!rows.length) return sendStatus(reply, 404)
    const json: Record<string, unknown> = seriesToOldJSON(series, o)
    if (includes(req).includes('progress')) {
      const finishedBooks = new Set(
        db.prepare('SELECT mediaItemId FROM mediaProgresses WHERE userId = ? AND isFinished = 1').pluck().all(req.user.id) as string[]
      )
      const finished = rows.filter((r) => finishedBooks.has(r.bookId))
      json.progress = {
        libraryItemIds: rows.map((r) => r.itemId),
        libraryItemIdsFinished: finished.map((r) => r.itemId),
        isFinished: finished.length >= rows.length
      }
    }
    if (includes(req).includes('rssfeed')) {
      const feed = ctx.feeds.findFeedForEntityId(series.id)
      json.rssFeed = feed ? feedToOldJSONMinified(feed) : null
    }
    return json
  })

  app.get('/libraries/:id/collections', async (req, reply) => {
    const lr = libraryMiddleware(ctx, req, reply)
    if (!lr) return reply
    const include = includes(req)
    const payload: Record<string, any> = {
      results: [],
      total: 0,
      limit: lr.limit || 0,
      page: lr.page || 0,
      sortBy: qs(req, 'sort'),
      sortDesc: qs(req, 'desc') === '1',
      filterBy: qs(req, 'filter'),
      minified: qs(req, 'minified') === '1',
      include: include.join(',')
    }
    const o = serialiseOpts(ctx)
    let list = collections
      .all(db, lr.library.id)
      .map((c) => collectionToOldJSONExpanded(db, c, req.user, o))
      .filter((c) => c)
    if (include.includes('rssfeed')) {
      for (const c of list as Record<string, any>[]) {
        const feed = ctx.feeds.findFeedForEntityId(c.id)
        // Without its episodes: upstream's include doesn't load them.
        if (feed) c.rssFeed = feedToOldJSON({ ...feed, feedEpisodes: [] })
      }
    }
    payload.total = list.length
    if (payload.limit) list = list.slice(payload.page * payload.limit, payload.page * payload.limit + payload.limit)
    payload.results = list
    return payload
  })

  app.get('/libraries/:id/playlists', async (req, reply) => {
    const lr = libraryMiddleware(ctx, req, reply)
    if (!lr) return reply
    const o = serialiseOpts(ctx)
    let list = playlists.forUser(db, req.user.id, lr.library.id).map((p) => playlistToOldJSONExpanded(db, p, o))
    const payload: Record<string, any> = { results: [], total: list.length, limit: lr.limit || 0, page: lr.page || 0 }
    if (payload.limit) list = list.slice(payload.page * payload.limit, payload.page * payload.limit + payload.limit)
    payload.results = list
    return payload
  })

  app.get('/libraries/:id/search', async (req, reply) => {
    const lr = libraryMiddleware(ctx, req, reply)
    if (!lr) return reply
    const query = (req.query as Record<string, unknown>).q
    if (!query || typeof query !== 'string') {
      return reply.code(400).type('text/html; charset=utf-8').send('Invalid request. Query param "q" must be a string')
    }
    return searchLibrary(db, lr.library, req.user, query.trim(), lr.limit || 12, serialiseOpts(ctx))
  })

  app.get('/libraries/:id/stats', async (req, reply) => {
    const lr = libraryMiddleware(ctx, req, reply)
    if (!lr) return reply
    return libraryStatsDetail(db, lr.library)
  })

  app.get('/libraries/:id/authors', async (req, reply) => {
    const lr = libraryMiddleware(ctx, req, reply)
    if (!lr) return reply
    // Upstream: paginated only when limit is set and both limit and page are numbers (page missing counts as NaN).
    const isPaginated = !!lr.limit && qs(req, 'page') !== undefined
    const payload: Record<string, any> = {
      results: [],
      total: 0,
      limit: isPaginated ? lr.limit : 0,
      page: isPaginated ? lr.page : 0,
      sortBy: qs(req, 'sort'),
      sortDesc: qs(req, 'desc') === '1',
      filterBy: qs(req, 'filter'),
      minified: qs(req, 'minified') === '1',
      include: qs(req, 'include')
    }
    const { authors, count } = libraryAuthors(db, lr.library, req.user, {
      sortBy: payload.sortBy,
      sortDesc: payload.sortDesc,
      limit: isPaginated ? lr.limit : undefined,
      page: isPaginated ? lr.page : undefined
    })
    payload.results = authors
    if (!isPaginated) return { authors }
    payload.total = count
    return payload
  })

  app.get('/libraries/:id/narrators', async (req, reply) => {
    const lr = libraryMiddleware(ctx, req, reply)
    if (!lr) return reply
    return { narrators: libraryNarrators(db, lr.library) }
  })

  app.get('/libraries/:id/recent-episodes', async (req, reply) => {
    const lr = libraryMiddleware(ctx, req, reply)
    if (!lr) return reply
    if (lr.library.mediaType !== 'podcast') return sendStatus(reply, 404)
    const payload: Record<string, any> = { episodes: [], limit: lr.limit || 0, page: lr.page || 0 }
    payload.episodes = recentEpisodes(db, lr.library, req.user, payload.limit, payload.page * payload.limit)
    return payload
  })
}

/** Sets `mediaItemShare` on each book item JSON that has an open share. */
function attachShares(ctx: Ctx, list: { media?: { id: string } }[]) {
  for (const x of list) {
    const share = x.media ? ctx.shares.findByMediaItemId(x.media.id) : null
    if (share) (x as Record<string, unknown>).mediaItemShare = share
  }
}
