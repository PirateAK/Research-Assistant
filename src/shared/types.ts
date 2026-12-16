export type Session = {
  user: { sub: string; name?: string; email?: string } | null
  mode: 'local' | 'freebuff' | 'guest' | 'setup'
  /** True when this account may use the server keys. */
  owner: boolean
  /** True when a PIN protects this account's Settings. */
  settingsLocked: boolean
  /** Which extra searches this account allows. */
  allowed: Record<Exclude<SearchKind, 'web'>, boolean>
  database: boolean
  keys: { search: boolean; tavily: boolean; image: boolean; email: boolean }
}

export type SearchKind =
  | 'web'
  | 'images'
  | 'videos'
  | 'maps'
  | 'oldmaps'
  | 'news'
  | 'papers'
  | 'pdf'
  | 'wiki'
  | 'books'

/** Searches that the Exa service answers, with an optional category. */
export type ExaKind = 'web' | 'news' | 'papers' | 'pdf'

/** Searches that a free media source answers. */
export type MediaKind = Exclude<SearchKind, ExaKind>

/** Which websites a web-type search may use. */
export type SiteScope = 'all' | 'trusted' | 'nowiki'

/** How Exa looks: for the meaning, or for the exact words. */
export type MatchMode = 'meaning' | 'words'

/** A pasted web address: narrow a search to a site, or read the page itself. */
export type LinkMode = 'off' | 'site' | 'page'

/** Sites and words this account does not want in its results. */
export type Filters = {
  sites: string[]
  keywords: string[]
}

export type SearchFields = {
  kind: SearchKind
  text: string
  names: string
  location: string
  include: string
  exclude: string
  from: string
  to: string
  sites: SiteScope
  match: MatchMode
  link: string
  linkMode: LinkMode
  count: number
  documentName: string
  documentText: string
}

export type ItemStatus = 'current' | 'new' | 'not_found'

export type BlockItem = {
  id: string
  title: string
  url: string
  snippet: string
  publishedAt: number | null
  status: ItemStatus
}

/** A photo kept with a block, with the page it came from. */
export type BlockImage = {
  id: string
  sourceName: string
  sourceUrl: string
  alt: string
}

export type Block = {
  id: string
  /** The search this block came from, in a guide. */
  section?: string
  sourceName: string
  url: string
  heading: string
  stars: number
  note: string
  query: string
  createdAt: number
  updatedAt: number
  image: BlockImage | null
  items: BlockItem[]
}

export type Search = {
  id: string
  name: string
  fields: SearchFields
  imageUrl: string | null
  createdAt: number
  updatedAt: number
  blocks: Block[]
}

export type SearchSummary = {
  id: string
  name: string
  createdAt: number
  blockCount: number
  ratedCount: number
}

export type ReportSummary = {
  id: string
  searchId: string
  name: string
  createdAt: number
  blockCount: number
  /** The report template, when the student writes in fields. */
  templateId?: string | null
  templateName?: string
  words?: number
  sections?: number
  started?: number
  /** True when the student has saved their own notes with this report. */
  hasNotes?: boolean
}

export type Report = {
  id: string
  searchId: string
  name: string
  createdAt: number
  updatedAt?: number
  fields: SearchFields
  imageUrl: string | null
  blocks: Block[]
  /** Set when the student writes in template fields. */
  templateId?: string
  templateName?: string
  document?: import('./document').ReportDocument
  /** The student's own notes about this report. They do not print. */
  notes?: string
}

export const emptySearchFields: SearchFields = {
  kind: 'web',
  text: '',
  names: '',
  location: '',
  include: '',
  exclude: '',
  from: '',
  to: '',
  sites: 'all',
  match: 'meaning',
  link: '',
  linkMode: 'off',
  count: 10,
  documentName: '',
  documentText: '',
}
