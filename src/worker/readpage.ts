import type { BlockSeed } from './research'
import { documentsFromHtml, textFromHtml, titleFromHtml } from './page'

/** The most of a page this app reads, so a huge file cannot stop it. */
const MAX_BYTES = 1_500_000
const WAIT = 9000

/** Addresses that are not a public page: the app must not open them. */
const PRIVATE_HOSTS = [
  /^localhost$/i,
  /^0\.0\.0\.0$/,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^\[?::1\]?$/,
  /^\[?f[cd][0-9a-f]{2}:/i,
  /^\[?fe[89ab][0-9a-f]:/i,
  /\.local$/i,
]

/** Read a typed address, and refuse anything that is not a public web page. */
export function safeAddress(value: string): URL | null {
  const raw = value.trim()
  if (!raw) return null
  let url: URL
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  const host = url.hostname.toLowerCase()
  if (!host.includes('.') || PRIVATE_HOSTS.some((rule) => rule.test(host))) return null
  url.hash = ''
  return url
}

export type LinkedPage = {
  title: string
  text: string
  url: string
  documents: { url: string; title: string }[]
}

/** A problem the student can fix, such as a wrong or blocked address. */
export class LinkError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LinkError'
  }
}

/** Read the words of a page, and the documents it links to. */
export async function readLinkedPage(address: string): Promise<LinkedPage> {
  const url = safeAddress(address)
  if (!url)
    throw new LinkError(
      'That web address is not allowed. Use a public address that starts with https://.',
    )
  let response: Response
  try {
    response = await fetch(url.toString(), {
      headers: {
        accept: 'text/html,application/xhtml+xml',
        'user-agent': 'SearchBlocks/1.0 (student research tool)',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(WAIT),
    })
  } catch {
    throw new LinkError('The page did not answer. Check the address and try again.')
  }
  if (!response.ok)
    throw new LinkError(`The page answered ${response.status}. Check the address and try again.`)
  // A redirect may land on a page the app must not read.
  const landed = safeAddress(response.url || url.toString())
  if (!landed)
    throw new LinkError(
      'That web address is not allowed. Use a public address that starts with https://.',
    )
  const type = response.headers.get('content-type') ?? ''
  if (!/text\/html|application\/xhtml/i.test(type))
    throw new LinkError('That address is not a web page. Paste the address of a page, not a file.')
  const html = await readSome(response, MAX_BYTES)
  return {
    title: titleFromHtml(html) || landed.hostname,
    text: textFromHtml(html),
    url: landed.toString(),
    documents: documentsFromHtml(html, landed.toString()),
  }
}

/** Read no more than the limit, so one large page cannot fill the memory. */
async function readSome(response: Response, limit: number): Promise<string> {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (size < limit) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    chunks.push(value)
    size += value.byteLength
  }
  reader.cancel().catch(() => undefined)
  const all = new Uint8Array(Math.min(size, limit))
  let at = 0
  for (const chunk of chunks) {
    const part = chunk.subarray(0, Math.max(0, all.length - at))
    all.set(part, at)
    at += part.length
    if (at >= all.length) break
  }
  return new TextDecoder().decode(all)
}

const hostOf = (value: string): string => {
  try {
    return new URL(value).hostname.replace(/^www\./, '') || 'Source'
  } catch {
    return 'Source'
  }
}

/** The page, then each document it links to, as source blocks. */
export function pageSeeds(page: LinkedPage): BlockSeed[] {
  const heading = page.title.slice(0, 300)
  const words = page.text.replace(/\s+/g, ' ').trim()
  const seeds: BlockSeed[] = [
    {
      sourceName: hostOf(page.url),
      url: page.url,
      heading,
      items: [
        {
          title: heading,
          url: page.url,
          snippet: words.slice(0, 1200) || 'This page has no words the app can read.',
          publishedAt: null,
        },
      ],
    },
  ]
  for (const document of page.documents) {
    seeds.push({
      sourceName: hostOf(document.url),
      url: document.url,
      heading: document.title.slice(0, 300),
      items: [
        {
          title: document.title.slice(0, 300),
          url: document.url,
          snippet: `Document linked from ${heading}.`,
          publishedAt: null,
        },
      ],
    })
  }
  return seeds
}
