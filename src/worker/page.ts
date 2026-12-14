/** A photo found on a web page, with the page address made absolute. */
export type PageImage = { url: string; alt: string }

const attr = (tag: string, names: string[]): string => {
  for (const name of names) {
    const match = new RegExp(
      `\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`,
      'i',
    ).exec(tag)
    if (match) return (match[2] ?? match[3] ?? match[4] ?? '').trim()
  }
  return ''
}

/** Names that are almost always page furniture, not a photo for a report. */
const furniture =
  /logo|favicon|sprite|avatar|placeholder|spacer|blank\.gif|s\.gif|1x1|pixel\.gif|\.svg(\?|$)/i

const absolute = (value: string, pageUrl: string): string | null => {
  if (!value || value.startsWith('data:')) return null
  try {
    const url = new URL(value, pageUrl)
    if (!/^https?:$/.test(url.protocol)) return null
    url.hash = ''
    return url.toString()
  } catch {
    return null
  }
}

/**
 * Read the photos a page offers: its share image first, then its <img> tags.
 * No HTML parser is needed for this small job.
 */
export function imagesFromHtml(
  html: string,
  pageUrl: string,
  limit = 12,
): PageImage[] {
  const found: PageImage[] = []
  const seen = new Set<string>()
  const push = (value: string, alt = '') => {
    if (found.length >= limit) return
    if (!value || furniture.test(value)) return
    const url = absolute(value, pageUrl)
    if (!url || seen.has(url)) return
    seen.add(url)
    found.push({ url, alt: alt.slice(0, 200) })
  }

  const metaKeys = new Set([
    'og:image',
    'og:image:url',
    'og:image:secure_url',
    'twitter:image',
    'twitter:image:src',
    'image',
  ])
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const key = (
      attr(tag, ['property']) ||
      attr(tag, ['name']) ||
      attr(tag, ['itemprop'])
    ).toLowerCase()
    if (metaKeys.has(key)) push(attr(tag, ['content']))
  }

  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    if (attr(tag, ['rel']).toLowerCase().includes('image_src'))
      push(attr(tag, ['href']))
  }

  for (const tag of html.match(/<img\b[^>]*>/gi) ?? []) {
    const raw = attr(tag, [
      'src',
      'data-src',
      'data-original',
      'data-lazy-src',
      'data-srcset',
      'srcset',
    ])
    // srcset holds "url width, url width"; keep the first url.
    push(raw.split(',')[0]?.trim().split(/\s+/)[0] ?? '', attr(tag, ['alt']))
  }

  return found
}

/** The page title, for the picker heading. */
export function titleFromHtml(html: string): string {
  const match = /<title[^>]*>([^<]*)<\/title>/i.exec(html)
  return (match?.[1] ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
}
