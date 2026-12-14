import type { Block, Report, Search, SearchFields, SearchKind } from '../shared/types'
import type { MediaItem } from './media'
import type { VisionResult, WebResult } from './providers'

export type BlockSeed = {
  sourceName: string
  url: string
  heading: string
  /** A photo that belongs with the block, for image searches. */
  imageUrl?: string
  /** Other copies of that photo, tried in turn. */
  fallbackUrls?: string[]
  items: {
    title: string
    url: string
    snippet: string
    publishedAt: number | null
  }[]
}

function splitTerms(value: string): string[] {
  return value
    .split(/[,;\n]/)
    .map((term) => term.trim())
    .filter(Boolean)
    .slice(0, 12)
}

/** Words that turn the text into an image, video or map search. */
const kindWords: Record<Exclude<SearchKind, 'web'>, string> = {
  images: 'images of',
  videos: 'videos of',
  maps: 'maps of',
  oldmaps: 'old maps of',
}

export function buildQuery(fields: SearchFields): string {
  const kind = fields.kind ?? 'web'
  const text = fields.text.trim()
  const lead = kind === 'web' || !text ? text : `${kindWords[kind]} ${text}`
  const parts = [lead, fields.names, fields.location]
    .map((part) => part.trim())
    .filter(Boolean)
  if (fields.documentText)
    parts.push(`Document: ${fields.documentText.slice(0, 1200)}`)
  const include = splitTerms(fields.include)
  if (include.length)
    parts.push(include.map((term) => (term.includes(' ') ? `"${term}"` : term)).join(' '))
  const exclude = splitTerms(fields.exclude)
  if (exclude.length)
    parts.push(
      exclude.map((term) => (term.includes(' ') ? `-"${term}"` : `-${term}`)).join(' '),
    )
  return parts.join('\n').slice(0, 2000)
}

/** The search words only, with no words for a kind. */
export function plainQuery(fields: SearchFields): string {
  return [fields.text, fields.names, fields.location]
    .map((part) => part.trim())
    .filter(Boolean)
    .join(' ')
    .slice(0, 500)
}

/** Apply the include and ignore words to photo, film and place blocks. */
export function filterSeeds(seeds: BlockSeed[], fields: SearchFields): BlockSeed[] {
  const include = splitTerms(fields.include).map((term) => term.toLowerCase())
  const exclude = splitTerms(fields.exclude).map((term) => term.toLowerCase())
  if (!include.length && !exclude.length) return seeds
  return seeds.filter((seed) => {
    const text = `${seed.heading}\n${seed.items.map((item) => item.snippet).join(' ')}`.toLowerCase()
    if (exclude.some((term) => text.includes(term))) return false
    if (include.length && !include.some((term) => text.includes(term))) return false
    return true
  })
}

/** One block per photo, film or place. */
export function blocksFromMedia(items: MediaItem[]): BlockSeed[] {
  // One block per source page, even when two sources find the same page.
  const seen = new Set<string>()
  return items.filter((item) => {
    if (!item.pageUrl || seen.has(item.pageUrl)) return false
    seen.add(item.pageUrl)
    return true
  }).map((item) => ({
    sourceName: item.sourceName,
    url: item.pageUrl,
    heading: item.title.slice(0, 300),
    imageUrl: item.imageUrl,
    fallbackUrls: item.fallbackUrls,
    items: [
      {
        title: item.title.slice(0, 300),
        url: item.itemUrl,
        snippet: item.snippet.slice(0, 1200),
        publishedAt: null,
      },
    ],
  }))
}

export function filterResults(
  results: WebResult[],
  fields: SearchFields,
): WebResult[] {
  const include = splitTerms(fields.include).map((term) => term.toLowerCase())
  const exclude = splitTerms(fields.exclude).map((term) => term.toLowerCase())
  const seen = new Set<string>()
  const kept: WebResult[] = []
  for (const result of results) {
    if (!result.url || seen.has(result.url)) continue
    const text = `${result.title}\n${result.snippet}`.toLowerCase()
    if (exclude.some((term) => text.includes(term))) continue
    if (include.length && !include.some((term) => text.includes(term))) continue
    seen.add(result.url)
    kept.push(result)
  }
  return kept
}

function sourceOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '') || 'Source'
  } catch {
    return 'Source'
  }
}

export function blocksFromResults(results: WebResult[]): BlockSeed[] {
  return results.map((result) => ({
    sourceName: sourceOf(result.url),
    url: result.url,
    heading: (result.title || sourceOf(result.url)).slice(0, 300),
    items: [
      {
        title: (result.title || result.url).slice(0, 300),
        url: result.url,
        snippet: result.snippet.slice(0, 1200),
        publishedAt: result.publishedAt,
      },
    ],
  }))
}

export function blocksFromVision(vision: VisionResult): BlockSeed[] {
  const seeds: BlockSeed[] = []
  const label = vision.labels.slice(0, 4).join(', ')
  for (const page of vision.pages.slice(0, 25)) {
    seeds.push({
      sourceName: sourceOf(page.url),
      url: page.url,
      heading: (page.title || sourceOf(page.url)).slice(0, 300),
      items: [
        {
          title: (page.title || page.url).slice(0, 300),
          url: page.url,
          snippet: `This page shows the image.${label ? ` Labels: ${label}.` : ''}`.slice(
            0,
            1200,
          ),
          publishedAt: null,
        },
      ],
    })
  }
  const groups = [
    { heading: 'Exact image matches', urls: vision.exact },
    { heading: 'Visually similar images', urls: vision.similar },
  ]
  for (const group of groups) {
    const byHost = new Map<string, string[]>()
    for (const url of group.urls) {
      const host = sourceOf(url)
      byHost.set(host, [...(byHost.get(host) ?? []), url])
    }
    for (const [host, urls] of byHost) {
      seeds.push({
        sourceName: host,
        url: urls[0]!,
        heading: `${group.heading} on ${host}`.slice(0, 300),
        items: [...new Set(urls)].slice(0, 10).map((url) => ({
          title: `${group.heading} on ${host}`.slice(0, 300),
          url,
          snippet: '',
          publishedAt: null,
        })),
      })
    }
  }
  return seeds
}

export function reportFromSearch(
  search: Search,
  id: string,
  name: string,
  createdAt: number,
): Report {
  return {
    id,
    searchId: search.id,
    name,
    createdAt,
    fields: search.fields,
    imageUrl: search.imageUrl,
    blocks: [...search.blocks].sort(
      (a, b) =>
        b.stars - a.stars ||
        b.updatedAt - a.updatedAt ||
        a.heading.localeCompare(b.heading),
    ),
  }
}

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

export function inviteHtml(origin: string): string {
  const link = escapeHtml(origin)
  return `<!doctype html><html><body style="font-family:system-ui,sans-serif;color:#222;max-width:560px;margin:0 auto;padding:24px">
    <h1 style="font-size:22px;margin:0 0 12px">Search Blocks</h1>
    <p style="font-size:15px;line-height:1.5">Search the web, collect the useful sources into blocks, rate them, and make a PDF of your research notes.</p>
    <p style="margin:20px 0"><a href="${link}" style="background:#245c46;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">Open Search Blocks</a></p>
    <p style="font-size:13px;color:#777">${link}</p>
  </body></html>`
}
