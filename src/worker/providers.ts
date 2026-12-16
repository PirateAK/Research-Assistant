import type { Env } from './auth'

export type WebResult = {
  title: string
  url: string
  snippet: string
  publishedAt: number | null
}

export type VisionResult = {
  pages: { title: string; url: string }[]
  exact: string[]
  similar: string[]
  labels: string[]
}

export type EmailMessage = {
  from: string
  to: string
  subject: string
  html: string
}

export const TAVILY_KEY_MESSAGE =
  'Refine this search needs a free Tavily key. Add it in Settings.'

export type SearchOptions = {
  count: number
  from: string
  to: string
  category?: string
  includeDomains?: string[]
  excludeDomains?: string[]
  type?: 'neural' | 'keyword'
}

export type Providers = {
  search(query: string, options: SearchOptions): Promise<WebResult[]>
  /** Optional second source: finds extra pages and respects the same filters. */
  tavilySearch(query: string, options: SearchOptions): Promise<WebResult[]>
  imageSearch(base64: string): Promise<VisionResult>
  sendEmail(message: EmailMessage): Promise<void>
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status: 502 | 503 = 502,
    /** True when the source is busy and another source may answer instead. */
    readonly busy = false,
  ) {
    super(message)
    this.name = 'ProviderError'
  }
}

const isoDate = (value: string, edge: 'start' | 'end') =>
  `${value}T${edge === 'start' ? '00:00:00.000' : '23:59:59.999'}Z`

const clean = (value: unknown, max = 400): string =>
  typeof value === 'string'
    ? value.replace(/\s+/g, ' ').trim().slice(0, max)
    : ''

const parseDate = (value: unknown): number | null => {
  if (typeof value !== 'string') return null
  const time = Date.parse(value)
  return Number.isFinite(time) ? time : null
}

function searchError(status: number): string {
  if (status === 401 || status === 403)
    return 'The search key was refused. Check EXA_API_KEY.'
  if (status === 402) return 'The search account has no credit left.'
  if (status === 429)
    return 'The search service is busy. Wait a minute and try again.'
  return 'The search service failed. Try again.'
}

function tavilyError(status: number): string {
  if (status === 401 || status === 403)
    return 'The Tavily key was refused. Check the key in Settings.'
  if (status === 402 || status === 432 || status === 433)
    return 'The Tavily free credits are used up. Wait for the monthly reset or add another key in Settings.'
  if (status === 429 || status === 434)
    return 'Tavily is busy right now. Wait a minute and try again.'
  if (status === 400 || status === 422)
    return 'Tavily refused the search. Check the search fields and key.'
  return 'Tavily could not refine the search. Try again.'
}

/** Tavily takes plain domains for allow lists and plain domains for block lists. */
function tavilyDomains(domains: string[] | undefined, mode: 'include' | 'exclude'): string[] {
  const out = new Set<string>()
  for (const domain of domains ?? []) {
    const cleanDomain = domain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
    if (!cleanDomain) continue
    if (mode === 'include') {
      // Suffix rules such as *.gov are kept by the app's own trusted-site filter.
      if (!cleanDomain.includes('.') || cleanDomain.startsWith('*.')) continue
      out.add(cleanDomain)
    } else {
      const plain = cleanDomain.replace(/^\*\./, '')
      if (plain.includes('.')) out.add(plain)
    }
  }
  return [...out]
}

function visionError(status: number): string {
  if (status === 400 || status === 401 || status === 403)
    return 'The Vision key was refused. Check GOOGLE_VISION_API_KEY and that the Vision API is enabled.'
  if (status === 429)
    return 'Image search is busy right now. Try again in a minute.'
  return 'Image search failed. Try again.'
}

function emailError(status: number): string {
  if (status === 401 || status === 403)
    return 'The email key was refused. Check RESEND_API_KEY.'
  if (status === 422)
    return 'The email service refused the address. Use a verified sending domain or your own Resend account address.'
  return 'The email was not sent. Try again.'
}

export function realProviders(env: Env): Providers {
  return {
    async search(query, options) {
      if (!env.EXA_API_KEY)
        throw new ProviderError(
          'Web search is not set up yet. Add EXA_API_KEY to the app settings.',
          503,
        )
      const body: Record<string, unknown> = {
        query,
        numResults: options.count,
        type: 'auto',
        contents: { text: { maxCharacters: 1500 } },
      }
      if (options.from) body.startPublishedDate = isoDate(options.from, 'start')
      if (options.to) body.endPublishedDate = isoDate(options.to, 'end')
      // News, papers and PDF files have their own shelf at Exa.
      if (options.category) body.category = options.category
      // A domain rule is a hard limit, so Exa never returns a page outside it.
      if (options.includeDomains?.length) body.includeDomains = options.includeDomains
      if (options.excludeDomains?.length) body.excludeDomains = options.excludeDomains
      if (options.type) body.type = options.type
      const key = env.EXA_API_KEY
      const ask = (payload: Record<string, unknown>) =>
        fetch('https://api.exa.ai/search', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': key,
          },
          body: JSON.stringify(payload),
        }).catch(() => null)
      let response = await ask(body)
      // A wildcard top level domain may be refused. The app still drops pages
      // outside the trusted sites, so ask again without the allow list.
      if (response && response.status === 400 && body.includeDomains) {
        const { includeDomains: _left, ...wider } = body
        response = await ask(wider)
      }
      if (!response) throw new ProviderError('Could not reach the search service.')
      if (!response.ok) throw new ProviderError(searchError(response.status))
      const data = (await response.json().catch(() => null)) as {
        results?: Record<string, unknown>[]
      } | null
      return (data?.results ?? []).flatMap((entry) => {
        const url = typeof entry.url === 'string' ? entry.url : ''
        if (!/^https?:\/\//.test(url)) return []
        return [
          {
            title: clean(entry.title, 300) || url,
            url,
            snippet: clean(entry.text || entry.summary, 1200),
            publishedAt: parseDate(entry.publishedDate),
          },
        ]
      })
    },

    async tavilySearch(query, options) {
      if (!env.TAVILY_API_KEY)
        throw new ProviderError(TAVILY_KEY_MESSAGE, 503)
      const body: Record<string, unknown> = {
        query: query.slice(0, 1500),
        search_depth: 'basic',
        max_results: Math.min(20, Math.max(1, options.count)),
        include_published_date: true,
      }
      if (options.from) body.start_date = options.from
      if (options.to) body.end_date = options.to
      if (options.from || options.to) body.filter_by_published_date = true
      if (options.category === 'news') body.topic = 'news'
      const includeDomains = tavilyDomains(options.includeDomains, 'include')
      if (includeDomains.length) body.include_domains = includeDomains
      const excludeDomains = tavilyDomains(options.excludeDomains, 'exclude')
      if (excludeDomains.length) body.exclude_domains = excludeDomains
      const response = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${env.TAVILY_API_KEY}`,
        },
        body: JSON.stringify(body),
      }).catch(() => null)
      if (!response) throw new ProviderError('Could not reach Tavily. Try again.')
      if (!response.ok) throw new ProviderError(tavilyError(response.status))
      const data = (await response.json().catch(() => null)) as {
        results?: Record<string, unknown>[]
      } | null
      return (data?.results ?? []).flatMap((entry) => {
        const url = typeof entry.url === 'string' ? entry.url : ''
        if (!/^https?:\/\//.test(url)) return []
        return [
          {
            title: clean(entry.title, 300) || url,
            url,
            snippet: clean(entry.content, 1200),
            publishedAt: parseDate(entry.published_date),
          },
        ]
      })
    },

    async imageSearch(base64) {
      if (!env.GOOGLE_VISION_API_KEY)
        throw new ProviderError(
          'Image search is not set up yet. Add GOOGLE_VISION_API_KEY.',
          503,
        )
      const response = await fetch(
        `https://vision.googleapis.com/v1/images:annotate?key=${encodeURIComponent(env.GOOGLE_VISION_API_KEY)}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            requests: [
              {
                image: { content: base64 },
                features: [{ type: 'WEB_DETECTION', maxResults: 25 }],
              },
            ],
          }),
        },
      ).catch(() => null)
      if (!response) throw new ProviderError('Could not reach Google Vision.')
      if (!response.ok) throw new ProviderError(visionError(response.status))
      const data = (await response.json().catch(() => null)) as {
        responses?: {
          webDetection?: {
            pagesWithMatchingImages?: { url?: string; pageTitle?: string }[]
            fullMatchingImages?: { url?: string }[]
            visuallySimilarImages?: { url?: string }[]
            bestGuessLabels?: { label?: string }[]
            webEntities?: { description?: string }[]
          }
          error?: { message?: string }
        }[]
      } | null
      const detection = data?.responses?.[0]?.webDetection
      if (!detection)
        throw new ProviderError(
          'Google Vision did not answer with image matches. Check the image and the API setup.',
        )
      const urls = (value?: { url?: string }[]) =>
        (value ?? [])
          .map((entry) => (typeof entry.url === 'string' ? entry.url : ''))
          .filter((url) => /^https?:\/\//.test(url))
      const pages = (detection.pagesWithMatchingImages ?? []).flatMap((page) =>
        typeof page.url === 'string' && /^https?:\/\//.test(page.url)
          ? [{ title: clean(page.pageTitle, 300), url: page.url }]
          : [],
      )
      const labels = [
        ...(detection.bestGuessLabels ?? []).map((entry) => clean(entry.label)),
        ...(detection.webEntities ?? []).map((entry) => clean(entry.description)),
      ].filter(Boolean)
      return {
        pages,
        exact: urls(detection.fullMatchingImages),
        similar: urls(detection.visuallySimilarImages),
        labels: [...new Set(labels)].slice(0, 8),
      }
    },

    async sendEmail(message) {
      if (!env.RESEND_API_KEY)
        throw new ProviderError(
          'Email is not set up yet. Add RESEND_API_KEY.',
          503,
        )
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${env.RESEND_API_KEY}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          from: message.from,
          to: [message.to],
          subject: message.subject,
          html: message.html,
        }),
      }).catch(() => null)
      if (!response) throw new ProviderError('Could not reach the email service.')
      if (!response.ok) throw new ProviderError(emailError(response.status))
    },
  }
}
