import { ProviderError } from './providers'
import type { MediaKind } from '../shared/types'

/** One photo, film or place that a kind search returns. */
export type MediaItem = {
  title: string
  pageUrl: string
  itemUrl: string
  snippet: string
  sourceName: string
  /** The year the map or film was made, when the source says it. */
  year?: number
  imageUrl?: string
  /** Other copies of the same picture to try when the first one fails. */
  fallbackUrls?: string[]
}

type Json = unknown

const clean = (value: unknown, max = 400): string =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''

/** Take the tags and the letter codes out of a search snippet. */
const plain = (value: unknown): string =>
  clean(value, 800)
    .replace(/<[^>]*>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ') 
    .trim()

const text = (value: unknown, max = 400): string => {
  if (Array.isArray(value)) return clean(value.filter((part) => typeof part === 'string').join(' '), max)
  return clean(value, max)
}

const rows = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {}

const web = (value: string): boolean => /^https?:\/\//i.test(value)

const hostOf = (value: string): string => {
  try {
    return new URL(value).hostname.replace(/^www\./, '') || 'Source'
  } catch {
    return 'Source'
  }
}

/** Openverse: openly licensed photos and pictures, no key needed. */
export function parseOpenverse(json: Json, limit = 20): MediaItem[] {
  const items: MediaItem[] = []
  for (const raw of rows(record(json).results)) {
    const row = record(raw)
    const image = clean(row.url, 2000)
    const page = clean(row.foreign_landing_url, 2000) || image
    if (!web(image) || !web(page)) continue
    const creator = clean(row.creator, 120)
    const licence = clean(row.license, 40).toUpperCase()
    const source = clean(row.source, 80)
    const thumbnail = clean(row.thumbnail, 2000)
    items.push({
      title: clean(row.title, 300) || creator || 'Photo',
      pageUrl: page,
      itemUrl: image,
      snippet: [
        creator ? `Photo by ${creator}` : 'Openly licensed photo',
        licence ? `Licence ${licence}` : '',
        source ? `from ${source}` : '',
      ]
        .filter(Boolean)
        .join(' · '),
      sourceName: hostOf(page),
      imageUrl: image,
      // Openverse serves its own small copy, which always loads.
      fallbackUrls:
        web(thumbnail) && thumbnail !== image ? [thumbnail] : undefined,
    })
    if (items.length >= limit) break
  }
  return items
}

/** Wikimedia Commons: photos with a maker and a licence. */
export function parseCommons(json: Json, limit = 20): MediaItem[] {
  const items: MediaItem[] = []
  for (const raw of rows(record(record(json).query).pages)) {
    const page = record(raw)
    const info = rows(page.imageinfo)[0]
    const meta = record(record(info).extmetadata)
    const field = (key: string): string =>
      clean(record(meta[key]).value, 400).replace(/<[^>]*>/g, '')
    const image = clean(record(info).thumburl, 2000) || clean(record(info).url, 2000)
    const pageUrl = clean(record(info).descriptionurl, 2000)
    if (!web(image) || !web(pageUrl)) continue
    const title =
      field('ObjectName') || clean(page.title, 300).replace(/^File:/i, '') || 'Photo'
    const licence = field('LicenseShortName')
    // Some records repeat the maker name twice in a row.
    const maker = field('Artist').replace(/(.{6,})\1/, '$1')
    const yearText =
      /\b(1[6-9]\d{2}|20\d{2})\b/.exec(field('DateTimeOriginal'))?.[1] ?? ''
    const year = Number(yearText) || undefined
    items.push({
      title,
      pageUrl,
      itemUrl: image,
      snippet: [
        yearText ? `Made in ${yearText}` : '',
        maker,
        licence ? `Licence ${licence}` : '',
        'Wikimedia Commons',
      ]
        .filter(Boolean)
        .join(' · '),
      sourceName: 'commons.wikimedia.org',
      year,
      imageUrl: image,
      // If the small copy fails, the first upload is still there.
      fallbackUrls: clean(record(info).url, 2000) !== image
        ? [clean(record(info).url, 2000)]
        : undefined,
    })
    if (items.length >= limit) break
  }
  return items
}

/** A year limit for an old map search. */
export type YearRange = { from?: number; to?: number }

const yearOf = (value: string): number | undefined => {
  const match = /\b(1[5-9]\d{2}|20\d{2})\b/.exec(value)
  return match ? Number(match[1]) : undefined
}

/** True when the year is inside the chosen range, or when there is no range. */
export function yearIn(year: number | undefined, range?: YearRange): boolean {
  if (!range || (range.from === undefined && range.to === undefined)) return true
  if (!year) return false
  if (range.from !== undefined && year < range.from) return false
  if (range.to !== undefined && year > range.to) return false
  return true
}

async function searchCommons(query: string, limit: number): Promise<MediaItem[]> {
  const url = `https://commons.wikimedia.org/w/api.php?action=query&format=json&formatversion=2&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(query)}&gsrlimit=${limit}&prop=imageinfo&iiprop=url|extmetadata&iiurlwidth=1200`
  return parseCommons(
    await getJson(
      url,
      {
        accept: 'application/json',
        'user-agent': 'SearchBlocks/1.0 (student research tool)',
      },
      'photo',
    ),
    limit,
  )
}

/** Remove map words, collection phrases and commands that hide a place name. */
const OLD_MAP_FILLER: RegExp[] = [
  /\b(?:historical|historic|old|sanborn|digital|digitized|online)\s+maps?\s+collections?(?:\s+(?:of|about|on|for|in|from))?\b/gi,
  /\b(?:map|maps)\s+collections?(?:\s+(?:of|about|on|for|in|from))?\b/gi,
  /\b(?:sanborn\s+)?fire\s+insurance\s+maps?(?:\s+(?:of|about|on|for|in|from))?\b/gi,
  /\b(?:digital|digitized|online)\s+(?:(?:old|historical|historic|sanborn)\s+)?maps?(?:\s+(?:of|about|on|for|in|from))?\b/gi,
  /\b(?:historical|historic|old|sanborn)\s+maps?(?:\s+(?:of|about|on|for|in|from))?\b/gi,
  /\b(?:collections?|sets?)\s+of\s+(?:(?:old|historical|historic|sanborn)\s+)?maps?\b/gi,
  /\bcollections?\s+of\b/gi,
  /\barchives?\s+of\b/gi,
  /\bmaps?\s+(?:of|about|on|for|in|from)\b/gi,
]

const OLD_MAP_EXTRA_WORDS = new Set([
  'old',
  'historical',
  'historic',
  'sanborn',
  'map',
  'maps',
  'collection',
  'collections',
  'archive',
  'archives',
  'digital',
  'digitized',
  'online',
  'resource',
  'resources',
  'source',
  'sources',
  'information',
  'document',
  'documents',
  'record',
  'records',
  'image',
  'images',
  'photo',
  'photos',
  'picture',
  'pictures',
  'library',
  'libraries',
  'download',
  'free',
  'pdf',
  'pdfs',
])

const OLD_MAP_EDGE_WORDS = new Set([
  'a',
  'an',
  'the',
  'of',
  'for',
  'about',
  'on',
  'in',
  'at',
  'from',
  'to',
  'with',
  'by',
])

const OLD_MAP_PLACE_PREPOSITIONS = new Set(['of', 'in', 'near', 'around', 'at', 'within', 'for'])

const oldMapWordKey = (word: string): string =>
  word.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')

const oldMapText = (raw: string): string =>
  raw
    .replace(/["“”]+/g, ' ')
    .replace(/[,;:!?]+/g, ' ')
    .replace(/\.(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/** Turn a map sentence into the words a source should get. */
export function cleanOldMapQuery(raw: string): string {
  let work = oldMapText(raw)
  let last = ''
  while (work !== last) {
    last = work
    work = work.replace(
      /^(?:please\s+)?(?:find(?:\s+me)?|search(?:\s+for)?|look(?:\s+(?:for|at))?|show(?:\s+me)?|get(?:\s+me)?|give(?:\s+me)?|i(?:'m|\s+am)?\s+looking\s+for|i\s+need|i\s+want)\s+/i,
      '',
    )
  }
  for (const pattern of OLD_MAP_FILLER) work = work.replace(pattern, ' ')
  return work
    .replace(/\s+/g, ' ')
    .replace(/^(?:of|for|about|on|in|at|from|to|with|by)\s+/i, '')
    .replace(/\s+(?:of|for|about|on|in|at|from|to|with|by)$/i, '')
    .trim()
}

const trimOldMapEdges = (words: string[]): string[] => {
  let start = 0
  let end = words.length
  while (start < end && OLD_MAP_EDGE_WORDS.has(oldMapWordKey(words[start]!))) start += 1
  while (end > start && OLD_MAP_EDGE_WORDS.has(oldMapWordKey(words[end - 1]!))) end -= 1
  return words.slice(start, end)
}

/** A shorter query with extra map words removed, for a second try. */
function shortOldMapQuery(query: string): string {
  const words = trimOldMapEdges(query.split(/\s+/).filter(Boolean))
  const kept = trimOldMapEdges(
    words.filter((word) => !OLD_MAP_EXTRA_WORDS.has(oldMapWordKey(word))),
  )
  if (kept.length >= 4) {
    for (let index = kept.length - 2; index >= 1; index -= 1) {
      if (!OLD_MAP_PLACE_PREPOSITIONS.has(oldMapWordKey(kept[index]!))) continue
      const tail = trimOldMapEdges(kept.slice(index + 1))
      if (tail.length && tail.length < kept.length) return tail.join(' ')
    }
  }
  return kept.join(' ')
}

/** Queries to try for an old map search, longest useful first. */
export function oldMapQueries(raw: string): string[] {
  const cleaned = cleanOldMapQuery(raw)
  const first = cleaned || oldMapText(raw)
  if (!first) return []
  const shorter = shortOldMapQuery(cleaned)
  if (!shorter || shorter.toLowerCase() === first.toLowerCase()) return [first]
  return [first, shorter]
}

/** Old maps from Wikimedia Commons. Sanborn maps are a bonus, not a filter. */
async function searchCommonsMaps(query: string, limit: number): Promise<MediaItem[]> {
  const search = `old map ${query}`
  const url = `https://commons.wikimedia.org/w/api.php?action=query&format=json&formatversion=2&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(search)}&gsrlimit=${limit * 2}&prop=imageinfo&iiprop=url|extmetadata&iiurlwidth=1280`
  const items = parseCommons(
    await getJson(
      url,
      {
        accept: 'application/json',
        'user-agent': 'SearchBlocks/1.0 (student research tool)',
      },
      'old map',
    ),
    limit * 2,
  )
  return items.map((item) => {
    // The file name names the city, the year and the sheet.
    const name = item.pageUrl.split('/wiki/File:')[1]?.replace(/_/g, ' ') ?? ''
    const title = name || item.title
    return { ...item, title: title.replace(/\s+/g, ' ').slice(0, 300) }
  })
}

/** The biggest picture file in an Internet Archive item. */
async function archiveMapImage(id: string): Promise<string> {
  try {
    const json = await getJson(
      `https://archive.org/metadata/${encodeURIComponent(id)}`,
      { accept: 'application/json' },
      'old map',
      9000,
    )
    const files = rows(record(json).files).map(record)
    const pictures = files.filter((file) => {
      const name = clean(file.name, 300)
      return (
        /\.(jpe?g|png)$/i.test(name) &&
        !/thumb/i.test(name) &&
        Number(clean(file.size, 20)) <= 5_000_000
      )
    })
    pictures.sort((a, b) => Number(clean(b.size, 20)) - Number(clean(a.size, 20)))
    const name = clean(pictures[0]?.name, 300)
    if (!name) return ''
    return `https://archive.org/download/${encodeURIComponent(id)}/${encodeURIComponent(name)}`
  } catch {
    return ''
  }
}

/** Old maps as pictures in the Internet Archive. */
async function searchArchiveMaps(query: string, limit: number): Promise<MediaItem[]> {
  const search = `(${query}) AND mediatype:(image) AND (title:(map) OR subject:(map) OR description:(map))`
  const url = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(search)}&fl[]=identifier&fl[]=title&fl[]=description&fl[]=year&rows=${limit}&page=1&output=json`
  const items = parseArchive(
    await getJson(url, { accept: 'application/json' }, 'old map'),
    limit,
  )
  return Promise.all(
    items.map(async (item) => {
      const id = item.pageUrl.split('/details/')[1] ?? ''
      const full = id ? await archiveMapImage(id) : ''
      return {
        ...item,
        snippet: item.snippet.replace(/^\d{4} · /, ''),
        imageUrl: full || `https://archive.org/services/img/${id}`,
        fallbackUrls: full ? [`https://archive.org/services/img/${id}`] : undefined,
      }
    }),
  )
}

/** Old maps from the Library of Congress maps collection. The site sometimes refuses. */
async function searchLocMaps(query: string, limit: number): Promise<MediaItem[]> {
  const url = `https://www.loc.gov/maps/?q=${encodeURIComponent(query)}&fo=json&c=${limit}&at=results`
  return parseLoc(
    await getJson(
      url,
      {
        accept: 'application/json',
        'user-agent': 'SearchBlocks/1.0 (student research tool)',
      },
      'old map',
      SLOW_TIMEOUT,
    ),
    limit,
  )
}

/** Library of Congress maps: a title, a date and a picture. */
export function parseLoc(json: Json, limit = 20): MediaItem[] {
  const items: MediaItem[] = []
  for (const raw of rows(record(json).results)) {
    const row = record(raw)
    const id = clean(row.id, 400)
    const rawImage = Array.isArray(row.image_url) ? row.image_url[0] : row.image_url
    const image = clean(rawImage, 2000).replace(/^\/\//, 'https://')
    const page = id ? `https://www.loc.gov/item/${id.split('/').filter(Boolean).pop()}/` : ''
    if (!web(image) || !web(page)) continue
    const year = yearOf(clean(row.date, 60))
    items.push({
      title: clean(row.title, 300) || 'Old map',
      pageUrl: page,
      itemUrl: image,
      imageUrl: image,
      year,
      snippet: [
        year ? `Made in ${year}` : '',
        text(row.description, 300),
        'Library of Congress',
      ]
        .filter(Boolean)
        .join(' · '),
      sourceName: 'loc.gov',
    })
    if (items.length >= limit) break
  }
  return items
}

/** What a media search could not use, for the message to the person. */
export type MediaSearchNotes = { missing: string[] }

/** The whole old map search stops waiting after this long. */
const OLD_MAP_WAIT = 5000
/** A slow source gets less time, so the quick sources answer first. */
const SLOW_TIMEOUT = 3500

const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

type OldMapAttempt = {
  lists: (MediaItem[] | undefined)[]
  rawCount: number
  missing: string[]
}

/** Ask each free old map source once, with one shared wait limit. */
async function askOldMapSources(query: string, each: number): Promise<OldMapAttempt> {
  const sources: { name: string; ask: Promise<MediaItem[]> }[] = [
    { name: 'Wikimedia Commons', ask: searchCommonsMaps(query, each) },
    { name: 'the Internet Archive', ask: searchArchiveMaps(query, each) },
    { name: 'the Library of Congress', ask: searchLocMaps(query, each) },
  ]
  const lists: (MediaItem[] | undefined)[] = sources.map(() => undefined)
  const settled = Promise.all(
    sources.map((source, index) =>
      source.ask.then(
        (items) => {
          lists[index] = items
        },
        () => undefined,
      ),
    ),
  )
  // A source that refuses or is slow must not hold up the quick ones.
  await Promise.race([settled, later(OLD_MAP_WAIT)])

  const missing: string[] = []
  let rawCount = 0
  sources.forEach((source, index) => {
    const items = lists[index]
    if (items === undefined) {
      missing.push(source.name)
      return
    }
    rawCount += items.length
  })
  return { lists, rawCount, missing }
}

/** Old maps from every free source that answers, inside the year range. */
async function searchOldMaps(
  query: string,
  limit: number,
  years?: YearRange,
  notes?: MediaSearchNotes,
): Promise<MediaItem[]> {
  const each = Math.max(limit, 8)
  const queries = oldMapQueries(query)
  const firstQuery = queries[0] ?? query
  let attempt = await askOldMapSources(firstQuery, each)
  // Extra words can hide the place from every source. Try the shorter words once.
  if (queries.length > 1 && attempt.rawCount === 0) {
    attempt = await askOldMapSources(queries[1]!, each)
  }
  for (const name of attempt.missing) notes?.missing.push(name)

  const ready: MediaItem[][] = []
  attempt.lists.forEach((items) => {
    if (items === undefined) return
    ready.push(
      items
        .filter((item) => yearIn(item.year, years))
        .sort((a, b) => (b.year ?? 0) - (a.year ?? 0)),
    )
  })

  const seen = new Set<string>()
  const merged: MediaItem[] = []
  // Every source takes its turn, so one big source cannot hide the others.
  let more = true
  while (merged.length < limit && more) {
    more = false
    for (const list of ready) {
      while (list.length) {
        const item = list.shift()!
        if (seen.has(item.pageUrl)) continue
        seen.add(item.pageUrl)
        merged.push(item)
        more = true
        break
      }
    }
  }
  return merged.sort((a, b) => (b.year ?? 0) - (a.year ?? 0)).slice(0, limit)
}

/** Internet Archive: films and clips that are free to watch. */
export function parseArchive(json: Json, limit = 20): MediaItem[] {
  const items: MediaItem[] = []
  for (const raw of rows(record(record(json).response).docs)) {
    const row = record(raw)
    const id = clean(row.identifier, 200)
    if (!id) continue
    const page = `https://archive.org/details/${encodeURIComponent(id)}`
    const year = clean(row.year, 20)
    const title = text(row.title, 300) || 'Archive film'
    items.push({
      title,
      pageUrl: page,
      itemUrl: page,
      snippet: [year, text(row.description, 600)].filter(Boolean).join(' · '),
      sourceName: 'archive.org',
      // Some records have no year there, but the title often says it.
      year: Number(year) || yearOf(title),
    })
    if (items.length >= limit) break
  }
  return items
}

/** OpenStreetMap places by name, with a map link for each one. */
export function parseNominatim(json: Json, limit = 20): MediaItem[] {
  const items: MediaItem[] = []
  for (const raw of rows(json)) {
    const row = record(raw)
    const name = clean(row.display_name, 400)
    const lat = clean(row.lat, 30)
    const lon = clean(row.lon, 30)
    if (!name || !lat || !lon) continue
    const page = `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=15/${lat}/${lon}`
    const type = clean(row.type, 60)
    // Two parts of the address tell two places with the same name apart.
    const shortName = name
      .split(',')
      .slice(0, 2)
      .map((part) => part.trim())
      .filter(Boolean)
      .join(', ')
    items.push({
      title: shortName || name,
      pageUrl: page,
      itemUrl: page,
      snippet: [type, name, `${lat}, ${lon}`, 'Data © OpenStreetMap'].filter(Boolean).join(' · '),
      sourceName: 'openstreetmap.org',
    })
    if (items.length >= limit) break
  }
  return items
}

/** Wikipedia: a page for each article the words match. */
export function parseWiki(json: Json, limit = 10): MediaItem[] {
  const items: MediaItem[] = []
  for (const raw of rows(record(record(json).query).search)) {
    const row = record(raw)
    const title = clean(row.title, 300)
    if (!title) continue
    const page = `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`
    items.push({
      title,
      pageUrl: page,
      itemUrl: page,
      snippet: plain(row.snippet).slice(0, 600) || title,
      sourceName: 'wikipedia.org',
    })
    if (items.length >= limit) break
  }
  return items
}

/** Open Library: a book record with its author, year and page count. */
export function parseBooks(json: Json, limit = 10): MediaItem[] {
  const items: MediaItem[] = []
  for (const raw of rows(record(json).docs)) {
    const row = record(raw)
    const key = clean(row.key, 200)
    const title = clean(row.title, 300)
    if (!/^\/works\//.test(key) || !title) continue
    const authors = rows(row.author_name).filter(
      (name): name is string => typeof name === 'string',
    )
    const author = authors.slice(0, 2).map((name) => clean(name, 80)).join(', ')
    const year = Number(row.first_publish_year)
    const pages = Number(row.number_of_pages_median)
    const page = `https://openlibrary.org${key}`
    items.push({
      title,
      pageUrl: page,
      itemUrl: page,
      snippet:
        [
          author ? `By ${author}` : '',
          Number.isFinite(year) ? String(year) : '',
          Number.isFinite(pages) ? `${pages} pages` : '',
        ]
          .filter(Boolean)
          .join(' · ') || 'Book record',
      sourceName: 'openlibrary.org',
      ...(Number.isFinite(year) ? { year } : {}),
    })
    if (items.length >= limit) break
  }
  return items
}

const TIMEOUT = 9000

async function getJson(
  url: string,
  headers: Record<string, string>,
  name: string,
  timeout = TIMEOUT,
): Promise<Json> {
  let response: Response
  try {
    response = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(timeout),
    })
  } catch {
    throw new ProviderError(`The ${name} search did not answer. Try again.`)
  }
  if (!response.ok)
    throw new ProviderError(
      response.status === 429
        ? `The ${name} search is busy. Wait a minute and try again.`
        : `The ${name} search failed (${response.status}). Try again.`,
      502,
      response.status === 429,
    )
  try {
    return (await response.json()) as Json
  } catch {
    throw new ProviderError(`The ${name} search sent an answer this app cannot read.`)
  }
}

/** Talk to Wikipedia search, so a page number picks up where the last one stopped. */
async function searchWiki(query: string, limit: number, offset: number): Promise<MediaItem[]> {
  const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=${limit}&sroffset=${offset}&srsearch=${encodeURIComponent(query)}&srprop=snippet`
  // Wikimedia refuses a request without a name for the tool that asks.
  return parseWiki(
    await getJson(
      url,
      {
        accept: 'application/json',
        'user-agent': 'SearchBlocks/1.0 (student research tool)',
      },
      'article',
    ),
    limit,
  )
}

/** Talk to Open Library, so a page number picks up where the last one stopped. */
async function searchBooks(query: string, limit: number, offset: number): Promise<MediaItem[]> {
  const fields = 'key,title,author_name,first_publish_year,number_of_pages_median'
  const url = `https://openlibrary.org/search.json?q=${encodeURIComponent(query)}&limit=${limit}&offset=${offset}&fields=${fields}`
  return parseBooks(
    await getJson(
      url,
      {
        accept: 'application/json',
        // Open Library asks for a way to make contact.
        'user-agent': 'SearchBlocks/1.0 (student research tool)',
      },
      'book',
    ),
    limit,
  )
}

export async function searchMedia(
  kind: MediaKind,
  query: string,
  count: number,
  years?: YearRange,
  notes?: MediaSearchNotes,
  offset = 0,
): Promise<MediaItem[]> {
  const limit = Math.max(1, Math.min(20, count))
  const page = Math.floor(Math.max(0, offset) / limit) + 1
  if (kind === 'wiki') return searchWiki(query, limit, Math.max(0, offset))
  if (kind === 'books') return searchBooks(query, limit, Math.max(0, offset))
  if (kind === 'images') {
    const url = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(query)}&page_size=${limit}&page=${page}&mature=false`
    try {
      return parseOpenverse(
        await getJson(url, { accept: 'application/json' }, 'photo'),
        limit,
      )
    } catch (error) {
      // Openverse allows only 20 requests a minute, so a busy answer falls back.
      if (error instanceof ProviderError && error.busy)
        return searchCommons(query, limit)
      throw error
    }
  }
  if (kind === 'oldmaps') return searchOldMaps(query, limit, years, notes)
  if (kind === 'videos') {
    const search = `${query} AND mediatype:(movies)`
    const url = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(search)}&fl[]=identifier&fl[]=title&fl[]=description&fl[]=year&rows=${limit}&page=${page}&output=json`
    return parseArchive(
      await getJson(url, { accept: 'application/json' }, 'film'),
      limit,
    )
  }
  // A place search has no page two, so a second page finds nothing.
  if (offset > 0) return []
  const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=jsonv2&limit=${limit}&addressdetails=0`
  return parseNominatim(
    await getJson(
      url,
      {
        accept: 'application/json',
        // Nominatim asks for a name and a way to make contact.
        'user-agent': 'SearchBlocks/1.0 (student research tool)',
      },
      'place',
    ),
    limit,
  )
}
