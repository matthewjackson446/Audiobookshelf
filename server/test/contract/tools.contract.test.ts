import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { absDb, dualHarness } from './dual.js'

/**
 * Tools (M4B encode and metadata embed) against the official server, on a library of their own: /toolfix in the
 * official server's container, and a copy here whose ffmpeg runs in the container (on /toolfix-mine, so the two
 * never share a file). The results are probed in the container and compared: tags, chapters, streams, and which
 * files are left where. The official server's fixtures are not touched.
 */
const enabled = !!absDb && process.env.CONTRACT_TOOLS === '1'
const container = process.env.ABS_CONTAINER || 'shelf-e2e-abs'
const dockerEnv = { ...process.env, MSYS_NO_PATHCONV: '1' }
const docker = (...args: string[]) => execFileSync('docker', args, { env: dockerEnv, encoding: 'utf8' })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const tools = path.resolve('test/contract/tools')

describe.skipIf(!enabled)('contract: tools against the official server', () => {
  const h = dualHarness({ FFPROBE_PATH: path.join(tools, 'ffprobe.mjs'), FFMPEG_PATH: path.join(tools, 'ffmpeg.mjs') })
  const { theirs, mine, both, json, alias } = h
  const libs = { theirs: '', mine: '' }
  const ids: Record<string, { theirs: string; mine: string }> = {}
  let localRoot = ''

  async function waitForScan(get: typeof theirs, libraryId: string, since: number) {
    for (let i = 0; i < 240; i++) {
      const lib = json(await get('GET', `/api/libraries/${libraryId}`))
      if (lib?.lastScan && lib.lastScan >= since) {
        const tasks = json(await get('GET', '/api/tasks'))
        if (!tasks.tasks.some((t: any) => t.data?.libraryId === libraryId && !t.isFinished)) return
      }
      await sleep(500)
    }
    throw new Error(`Scan of ${libraryId} did not finish`)
  }
  /** Waits until neither server has a task for the item. */
  async function waitForTasks(item: { theirs: string; mine: string }) {
    for (let i = 0; i < 600; i++) {
      const t = json(await theirs('GET', '/api/tasks')).tasks as any[]
      const m = json(await mine('GET', '/api/tasks')).tasks as any[]
      if (!t.some((x) => x.data?.libraryItemId === item.theirs) && !m.some((x) => x.data?.libraryItemId === item.mine)) return
      await sleep(500)
    }
    throw new Error('Tool task did not finish')
  }
  /** ffprobe's view of a file in the container (ours: copied in first), less what differs run to run. */
  function probe(side: 'theirs' | 'mine', relPath: string) {
    let remote = `/toolfix/${relPath}`
    if (side === 'mine') {
      remote = `/tmp/probe-${Math.random().toString(16).slice(2)}${path.extname(relPath)}`
      docker('cp', path.join(localRoot, relPath), `${container}:${remote}`)
    }
    const out = JSON.parse(docker('exec', container, 'ffprobe', '-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', '-show_chapters', remote))
    if (side === 'mine') docker('exec', container, 'rm', '-f', remote)
    const tags = { ...out.format.tags }
    delete tags.encoder
    return {
      format: out.format.format_name,
      duration: Math.round(Number(out.format.duration)),
      tags,
      chapters: (out.chapters ?? []).map((c: any) => ({ start: c.start_time, end: c.end_time, title: c.tags?.title })),
      streams: out.streams.map((s: any) => ({ type: s.codec_type, codec: s.codec_name, channels: s.channels, disposition: s.disposition?.attached_pic, tags: s.tags?.title }))
    }
  }
  const listTheirs = (dir: string) => docker('exec', container, 'sh', '-c', `ls -1 "/toolfix/${dir}" 2>/dev/null || true`).split('\n').filter(Boolean).sort()
  const listMine = (dir: string) => (fs.existsSync(path.join(localRoot, dir)) ? fs.readdirSync(path.join(localRoot, dir)).sort() : [])

  beforeAll(async () => {
    docker(
      'exec',
      container,
      'sh',
      '-c',
      `set -e; rm -rf /toolfix /toolfix-mine; mkdir -p "/toolfix/books/Tool Writer/Merge Me" "/toolfix/books/Tool Writer/Tag Me" "/toolfix/books/Tool Writer/Tag One"
       src="/audiobooks/Jane Writer/A Standalone Tale"
       for d in "Merge Me" "Tag Me"; do cp "$src/01.mp3" "/toolfix/books/Tool Writer/$d/01.mp3"; cp "$src/02.mp3" "/toolfix/books/Tool Writer/$d/02.mp3"; done
       cp "$src/01.mp3" "/toolfix/books/Tool Writer/Tag One/01.mp3"
       ffmpeg -loglevel error -f lavfi -i color=c=teal:s=48x48 -frames:v 1 "/toolfix/books/Tool Writer/Merge Me/cover.jpg"
       cp "/toolfix/books/Tool Writer/Merge Me/cover.jpg" "/toolfix/books/Tool Writer/Tag Me/cover.jpg"
       cp -r /toolfix /toolfix-mine`
    )
    localRoot = path.join(h.mediaRoot, 'toolfix').replace(/\\/g, '/')
    docker('cp', `${container}:/toolfix`, localRoot)
    process.env.SHIM_CONTAINER = container
    process.env.SHIM_LOCAL_ROOT = localRoot
    process.env.SHIM_REMOTE_ROOT = '/toolfix-mine'

    const body = (root: string) => ({ name: 'Tool books', folders: [{ fullPath: `${root}/books` }], mediaType: 'book' })
    const t = json(await theirs('POST', '/api/libraries', body('/toolfix')))
    const m = json(await mine('POST', '/api/libraries', body(localRoot)))
    libs.theirs = t.id
    libs.mine = m.id
    alias(t.id, m.id, 'LIBRARY_TOOLS')
    const since = Date.now() - 1000
    await theirs('POST', `/api/libraries/${t.id}/scan`)
    await mine('POST', `/api/libraries/${m.id}/scan`)
    await Promise.all([waitForScan(theirs, t.id, since), waitForScan(mine, m.id, since)])
    const url = (id: string) => `/api/libraries/${id}/items?minified=0`
    const tItems = json(await theirs('GET', url(t.id))).results as any[]
    const mItems = json(await mine('GET', url(m.id))).results as any[]
    for (const name of ['Merge Me', 'Tag Me', 'Tag One']) {
      const ti = tItems.find((i) => i.relPath === `Tool Writer/${name}`)
      const mi = mItems.find((i) => i.relPath === `Tool Writer/${name}`)
      ids[name] = { theirs: ti.id, mine: mi.id }
      alias(ti.id, mi.id, `ITEM_${name}`)
    }
    // Chapters and a series, so both get written.
    for (const [name, series] of [
      ['Merge Me', '1'],
      ['Tag Me', '2']
    ] as const) {
      await both('PATCH', [`/api/items/${ids[name]!.theirs}/media`, `/api/items/${ids[name]!.mine}/media`], {
        metadata: { series: [{ name: 'Tool Saga', sequence: series }], genres: ['Test', 'Tools'], publisher: 'Shelf; Press', description: 'Line one\nLine = two' }
      }, { shape: () => null })
    }
    const one = json(await theirs('GET', `/api/items/${ids['Tag One']!.theirs}?expanded=1`))
    const chapters = [
      { id: 0, start: 0, end: Math.floor(one.media.duration / 2), title: 'First half' },
      { id: 1, start: Math.floor(one.media.duration / 2), end: one.media.duration, title: 'Second half' }
    ]
    await both('POST', [`/api/items/${ids['Tag One']!.theirs}/chapters`, `/api/items/${ids['Tag One']!.mine}/chapters`], { chapters })
  }, 240_000)

  afterAll(async () => {
    if (libs.theirs) await theirs('DELETE', `/api/libraries/${libs.theirs}`)
    try {
      docker('exec', container, 'rm', '-rf', '/toolfix', '/toolfix-mine')
    } catch {
      /* gone */
    }
  }, 60_000)

  it('rejects what it cannot do', async () => {
    await both('POST', '/api/tools/item/nope/encode-m4b')
    await both('DELETE', '/api/tools/item/nope/encode-m4b')
    await both('POST', '/api/tools/item/nope/embed-metadata')
    await both('POST', `/api/tools/item/${h.items.podcast.id}/encode-m4b`)
    await both('POST', `/api/tools/item/${h.items.podcast.id}/embed-metadata`)
    await both('POST', `/api/tools/item/${h.items.ebook.id}/encode-m4b`)
    await both('POST', `/api/tools/item/${h.items.ebook.id}/embed-metadata`)
    await both('DELETE', [`/api/tools/item/${ids['Merge Me']!.theirs}/encode-m4b`, `/api/tools/item/${ids['Merge Me']!.mine}/encode-m4b`])
    await both('POST', '/api/tools/batch/embed-metadata', {})
    await both('POST', '/api/tools/batch/embed-metadata', { libraryItemIds: ['nope'] })
    await both('POST', '/api/tools/batch/embed-metadata', { libraryItemIds: [h.items.podcast.id] })
    await both('GET', '/api/tasks?include=queue')
    await both('GET', [`/api/items/${ids['Tag Me']!.theirs}/metadata-object`, `/api/items/${ids['Tag Me']!.mine}/metadata-object`])
  })

  it('embeds metadata in each file', async () => {
    const item = ids['Tag Me']!
    const r = await both('POST', [`/api/tools/item/${item.theirs}/embed-metadata?backup=1`, `/api/tools/item/${item.mine}/embed-metadata?backup=1`])
    expect(r.tr.status).toBe(200)
    // A second request while it runs (or is queued) is refused on both.
    const again = await both('POST', [`/api/tools/item/${item.theirs}/embed-metadata`, `/api/tools/item/${item.mine}/embed-metadata`])
    expect(again.tr.status).toBe(400)
    await waitForTasks(item)
    expect(probe('theirs', 'books/Tool Writer/Tag Me/02.mp3').tags).toMatchObject({ title: 'Tag Me', track: '2', grouping: 'Tool Saga #2' })
    for (const file of ['01.mp3', '02.mp3']) expect(probe('mine', `books/Tool Writer/Tag Me/${file}`), file).toEqual(probe('theirs', `books/Tool Writer/Tag Me/${file}`))
    expect(listMine('books/Tool Writer/Tag Me')).toEqual(listTheirs('books/Tool Writer/Tag Me'))
    // The backups stay in the item cache.
    const theirsCache = docker('exec', container, 'sh', '-c', `ls -1 /metadata/cache/items/${item.theirs}`).split('\n').filter(Boolean).sort()
    const myCache = fs.readdirSync(path.join(path.dirname(h.mediaRoot), 'metadata', 'cache', 'items', item.mine)).sort()
    expect(myCache).toEqual(theirsCache)
  }, 180_000)

  it('embeds chapters in a single-file book', async () => {
    const item = ids['Tag One']!
    const t = await theirs('POST', '/api/tools/batch/embed-metadata', { libraryItemIds: [item.theirs] })
    const m = await mine('POST', '/api/tools/batch/embed-metadata', { libraryItemIds: [item.mine] })
    expect([m.status, m.body.toString()]).toEqual([t.status, t.body.toString()])
    await waitForTasks(item)
    expect(probe('theirs', 'books/Tool Writer/Tag One/01.mp3').chapters.map((c: any) => c.title)).toEqual(['First half', 'Second half'])
    expect(probe('mine', 'books/Tool Writer/Tag One/01.mp3')).toEqual(probe('theirs', 'books/Tool Writer/Tag One/01.mp3'))
  }, 180_000)

  it('encodes an m4b', async () => {
    const item = ids['Merge Me']!
    const r = await both('POST', [`/api/tools/item/${item.theirs}/encode-m4b?bitrate=64k&channels=1`, `/api/tools/item/${item.mine}/encode-m4b?bitrate=64k&channels=1`])
    expect(r.tr.status).toBe(200)
    const again = await both('POST', [`/api/tools/item/${item.theirs}/encode-m4b`, `/api/tools/item/${item.mine}/encode-m4b`])
    expect(again.tr.status).toBe(400)
    await waitForTasks(item)
    expect(listTheirs('books/Tool Writer/Merge Me')).toEqual(['Merge Me.m4b', 'cover.jpg'])
    expect(listMine('books/Tool Writer/Merge Me')).toEqual(listTheirs('books/Tool Writer/Merge Me'))
    expect(probe('mine', 'books/Tool Writer/Merge Me/Merge Me.m4b')).toEqual(probe('theirs', 'books/Tool Writer/Merge Me/Merge Me.m4b'))
    const theirsCache = docker('exec', container, 'sh', '-c', `ls -1 /metadata/cache/items/${item.theirs}`).split('\n').filter(Boolean).sort()
    const myCache = fs.readdirSync(path.join(path.dirname(h.mediaRoot), 'metadata', 'cache', 'items', item.mine)).sort()
    expect(myCache).toEqual(theirsCache)
  }, 300_000)
})
