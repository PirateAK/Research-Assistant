import type { SearchFields, SearchKind } from './types'

/** Split a comma, semicolon or newline list into search terms. */
export function splitTerms(value: string): string[] {
  return value
    .split(/[,;\n]/)
    .map((term) => term.trim())
    .filter(Boolean)
    .slice(0, 12)
}

/** Words that turn the text into an image, video or map search. */
const kindWords: Partial<Record<Exclude<SearchKind, 'web'>, string>> = {
  images: 'images of',
  videos: 'videos of',
  maps: 'maps of',
  oldmaps: 'old maps of',
  news: 'news about',
  papers: 'research about',
  pdf: 'documents about',
  wiki: 'encyclopedia article about',
  books: 'books about',
}

/** The query a search service receives for these fields. */
export function buildQuery(fields: SearchFields): string {
  const kind = fields.kind ?? 'web'
  const text = fields.text.trim()
  const words = kind === 'web' ? '' : (kindWords[kind] ?? '')
  const lead = kind === 'web' || !text ? text : `${words} ${text}`.trim()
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
