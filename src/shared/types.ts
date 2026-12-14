export type Session = {
  user: { sub: string; name?: string; email?: string } | null
  mode: 'local' | 'freebuff' | 'setup'
  /** True when this account may use the server keys. */
  owner: boolean
  /** True when a PIN protects this account's Settings. */
  settingsLocked: boolean
  /** Which extra searches this account allows. */
  allowed: { images: boolean; videos: boolean; maps: boolean; oldmaps: boolean }
  database: boolean
  keys: { search: boolean; image: boolean; email: boolean }
}

export type SearchKind = 'web' | 'images' | 'videos' | 'maps' | 'oldmaps'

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
}

export type Report = {
  id: string
  searchId: string
  name: string
  createdAt: number
  fields: SearchFields
  imageUrl: string | null
  blocks: Block[]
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
  count: 10,
  documentName: '',
  documentText: '',
}
