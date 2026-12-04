// Ported from Audiobookshelf (server/routers/ApiRouter.js getUserListeningStatsHelpers,
// server/utils/queries/userStats.js), GPL-3.0.
import fs from 'node:fs'
import type { Db } from '../db/index.js'
import { fromDbDate, parseJson } from '../db/values.js'
import { localDate, playbackSessions } from '../models/playbackSession.js'

/** /api/me/listening-stats and /api/users/:id/listening-stats. */
export function listeningStats(db: Db, userId: string) {
  const today = localDate(new Date())
  const sessions = playbackSessions.forUser(db, userId)
  const stats = {
    totalTime: 0,
    items: {} as Record<string, { id: string | null; timeListening: number; mediaMetadata: unknown }>,
    days: {} as Record<string, number>,
    dayOfWeek: {} as Record<string, number>,
    today: 0,
    recentSessions: sessions.slice(0, 10).map((s) => s.toJSON())
  }
  for (const s of sessions) {
    const t = typeof s.timeListening === 'string' ? Number(s.timeListening) : (s.timeListening as number)
    if (s.dayOfWeek) stats.dayOfWeek[s.dayOfWeek] = (stats.dayOfWeek[s.dayOfWeek] ?? 0) + t
    if (s.date && t > 0) {
      stats.days[s.date] = (stats.days[s.date] ?? 0) + t
      if (s.date === today) stats.today += t
    }
    const key = String(s.libraryItemId)
    // Upstream also copies session.lastUpdate, which sessions don't have, so the field never appears.
    if (!stats.items[key]) stats.items[key] = { id: s.libraryItemId, timeListening: t, mediaMetadata: s.mediaMetadata }
    else stats.items[key]!.timeListening += t
    stats.totalTime += t
  }
  return stats
}

interface YearSessionRow {
  timeListening: number | null
  createdAt: string
  mediaItemType: string | null
  displayTitle: string | null
  mediaMetadata: string | null
  coverPath: string | null
  itemId: string | null
}

const shuffle = <T>(a: T[]) => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j]!, a[i]!]
  }
  return a
}

/** /api/me/stats/year/:year: the "year in review" numbers. */
export function statsForYear(db: Db, userId: string, year: number) {
  const from = `${year}-01-01`
  const to = `${year + 1}-01-01`
  const sessions = shuffle(
    db
      .prepare(
        `SELECT ps.timeListening, ps.createdAt, ps.mediaItemType, ps.displayTitle, ps.mediaMetadata, b.coverPath, li.id AS itemId
         FROM playbackSessions ps
         LEFT JOIN books b ON b.id = ps.mediaItemId
         LEFT JOIN libraryItems li ON li.mediaId = b.id
         WHERE ps.userId = ? AND ps.createdAt >= ? AND ps.createdAt < ?`
      )
      .all(userId, from, to) as YearSessionRow[]
  )
  const finished = shuffle(
    db
      .prepare(
        `SELECT mp.duration, mp.finishedAt, b.id AS bookId, b.title, b.coverPath, li.id AS itemId
         FROM mediaProgresses mp
         INNER JOIN books b ON b.id = mp.mediaItemId
         INNER JOIN libraryItems li ON li.mediaId = b.id
         WHERE mp.userId = ? AND mp.mediaItemType = 'book' AND mp.finishedAt >= ? AND mp.finishedAt < ?`
      )
      .all(userId, from, to) as { duration: number | null; finishedAt: string; bookId: string; title: string | null; coverPath: string | null; itemId: string }[]
  )

  const booksWithCovers: string[] = []
  const finishedBooksWithCovers: string[] = []
  let longestAudiobookFinished: { id: string; title: string | null; duration: number; finishedAt: Date | null } | null = null
  for (const mp of finished) {
    if (mp.coverPath && !finishedBooksWithCovers.includes(mp.itemId) && finishedBooksWithCovers.length < 5 && fs.existsSync(mp.coverPath)) {
      finishedBooksWithCovers.push(mp.itemId)
    }
    if (mp.duration && (!longestAudiobookFinished?.duration || mp.duration > longestAudiobookFinished.duration)) {
      longestAudiobookFinished = { id: mp.bookId, title: mp.title, duration: Math.round(mp.duration), finishedAt: fromDbDate(mp.finishedAt) }
    }
  }

  let total = 0
  let totalBook = 0
  let totalPodcast = 0
  const byAuthor: Record<string, number> = {}
  const byGenre: Record<string, number> = {}
  const byNarrator: Record<string, number> = {}
  const byMonth: Record<number, number> = {}
  const byBook: Record<string, number> = {}
  for (const ls of sessions) {
    if (ls.coverPath && ls.itemId && !booksWithCovers.includes(ls.itemId) && !finishedBooksWithCovers.includes(ls.itemId) && booksWithCovers.length < 25 && fs.existsSync(ls.coverPath)) {
      booksWithCovers.push(ls.itemId)
    }
    const t = ls.timeListening || 0
    const month = fromDbDate(ls.createdAt)!.getMonth()
    byMonth[month] = (byMonth[month] ?? 0) + t
    total += t
    if (ls.mediaItemType === 'book') {
      totalBook += t
      if (ls.displayTitle) byBook[ls.displayTitle] = (byBook[ls.displayTitle] ?? 0) + t
      const meta = parseJson<{ authors?: { name: string }[]; narrators?: string[]; genres?: string[] } | null>(ls.mediaMetadata, null)
      for (const au of meta?.authors || []) byAuthor[au.name] = (byAuthor[au.name] ?? 0) + t
      for (const n of meta?.narrators || []) byNarrator[n] = (byNarrator[n] ?? 0) + t
      for (const g of (meta?.genres || []).filter((g) => g && !g.toLowerCase().includes('audiobook') && !g.toLowerCase().includes('audio book'))) {
        byGenre[g] = (byGenre[g] ?? 0) + t
      }
    } else totalPodcast += t
  }

  let mostListenedNarrator: { time: number; name: string } | null = null
  for (const name in byNarrator) {
    if (!mostListenedNarrator?.time || byNarrator[name]! > mostListenedNarrator.time) mostListenedNarrator = { time: Math.round(byNarrator[name]!), name }
  }
  let mostListenedMonth: { month: number; time: number } | null = null
  for (const month in byMonth) {
    if (!mostListenedMonth?.time || byMonth[month]! > mostListenedMonth.time) mostListenedMonth = { month: Number(month), time: Math.round(byMonth[month]!) }
  }
  const top = <K extends string>(map: Record<string, number>, key: K) =>
    Object.keys(map)
      .map((k) => ({ [key]: k, time: Math.round(map[k]!) }) as Record<K, string> & { time: number })
      .sort((a, b) => b.time - a.time)
      .slice(0, 3)

  return {
    totalListeningSessions: sessions.length,
    totalListeningTime: Math.round(total),
    totalBookListeningTime: Math.round(totalBook),
    totalPodcastListeningTime: Math.round(totalPodcast),
    topAuthors: top(byAuthor, 'name'),
    topGenres: top(byGenre, 'genre'),
    mostListenedNarrator,
    mostListenedMonth,
    numBooksFinished: finished.length,
    numBooksListened: Object.keys(byBook).length,
    longestAudiobookFinished,
    booksWithCovers,
    finishedBooksWithCovers
  }
}
