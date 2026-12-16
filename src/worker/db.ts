import type {
  Block,
  BlockImage,
  BlockItem,
  ItemStatus,
  SearchFields,
  SearchSummary,
} from '../shared/types'
import { emptySearchFields } from '../shared/types'

const schema = [
  `CREATE TABLE IF NOT EXISTS searches (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    name TEXT NOT NULL,
    fields TEXT NOT NULL,
    image_upload_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS searches_owner ON searches(owner_sub, created_at DESC, id DESC)`,
  `CREATE TABLE IF NOT EXISTS blocks (
    id TEXT PRIMARY KEY,
    search_id TEXT NOT NULL,
    owner_sub TEXT NOT NULL,
    source_name TEXT NOT NULL,
    url TEXT NOT NULL,
    heading TEXT NOT NULL,
    stars INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    query TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS blocks_search ON blocks(search_id, created_at ASC, id ASC)`,
  `CREATE TABLE IF NOT EXISTS block_items (
    id TEXT PRIMARY KEY,
    block_id TEXT NOT NULL,
    owner_sub TEXT NOT NULL,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    snippet TEXT NOT NULL DEFAULT '',
    published_at INTEGER,
    first_seen INTEGER NOT NULL,
    last_seen INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'current'
  )`,
  `CREATE INDEX IF NOT EXISTS items_block ON block_items(block_id, first_seen ASC, id ASC)`,
  `CREATE TABLE IF NOT EXISTS reports (
    id TEXT PRIMARY KEY,
    search_id TEXT NOT NULL,
    owner_sub TEXT NOT NULL,
    name TEXT NOT NULL,
    snapshot TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS reports_owner ON reports(owner_sub, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS templates (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    name TEXT NOT NULL,
    purpose TEXT NOT NULL DEFAULT '',
    style TEXT NOT NULL DEFAULT 'plain',
    spec TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS templates_owner ON templates(owner_sub, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS report_versions (
    id TEXT PRIMARY KEY,
    report_id TEXT NOT NULL,
    owner_sub TEXT NOT NULL,
    document TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS versions_report ON report_versions(report_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS report_shares (
    token TEXT PRIMARY KEY,
    report_id TEXT NOT NULL,
    owner_sub TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS uploads (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    filename TEXT NOT NULL,
    content_type TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS block_images (
    id TEXT PRIMARY KEY,
    block_id TEXT NOT NULL,
    owner_sub TEXT NOT NULL,
    source_url TEXT NOT NULL,
    source_name TEXT NOT NULL,
    alt TEXT NOT NULL DEFAULT '',
    content_type TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS images_block ON block_images(block_id)`,
  `CREATE TABLE IF NOT EXISTS filters (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    kind TEXT NOT NULL,
    value TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS filters_unique ON filters(owner_sub, kind, value)`,
  `CREATE TABLE IF NOT EXISTS prefs (
    owner_sub TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (owner_sub, key)
  )`,
  `CREATE TABLE IF NOT EXISTS settings_locks (
    owner_sub TEXT PRIMARY KEY,
    hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
]

// Tables made before a column existed need the column added once.
const migrations = [
  `ALTER TABLE blocks ADD COLUMN image_id TEXT`,
  `ALTER TABLE reports ADD COLUMN template_id TEXT`,
  `ALTER TABLE reports ADD COLUMN document TEXT`,
  `ALTER TABLE reports ADD COLUMN updated_at INTEGER`,
]

const ready = new WeakMap<D1Database, Promise<void>>()
export function ensureSchema(db: D1Database): Promise<void> {
  let pending = ready.get(db)
  if (!pending) {
    pending = db
      .batch(schema.map((sql) => db.prepare(sql)))
      .then(async () => {
        for (const sql of migrations) {
          // A failed ALTER only means the column is already there.
          await db.prepare(sql).run().catch(() => undefined)
        }
      })
      .catch((error) => {
        ready.delete(db)
        throw error
      })
    ready.set(db, pending)
  }
  return pending
}

export type SearchRow = {
  id: string
  owner_sub: string
  name: string
  fields: string
  image_upload_id: string | null
  created_at: number
  updated_at: number
}

export type BlockRow = {
  id: string
  search_id: string
  owner_sub: string
  source_name: string
  url: string
  heading: string
  stars: number
  note: string
  query: string
  image_id?: string | null
  created_at: number
  updated_at: number
}

export type ItemRow = {
  id: string
  block_id: string
  owner_sub: string
  title: string
  url: string
  snippet: string
  published_at: number | null
  first_seen: number
  last_seen: number
  status: string
}

export type ReportRow = {
  id: string
  search_id: string
  owner_sub: string
  name: string
  snapshot: string
  template_id?: string | null
  document?: string | null
  created_at: number
  updated_at?: number | null
}

export type TemplateRow = {
  id: string
  owner_sub: string
  name: string
  purpose: string
  style: string
  spec: string
  created_at: number
  updated_at: number
}

export type SummaryRow = {
  id: string
  name: string
  created_at: number
  block_count: number
  rated_count: number
}

export type ImageRow = {
  id: string
  block_id: string
  owner_sub: string
  source_url: string
  source_name: string
  alt: string
  content_type: string
  created_at: number
}

export const mapItem = (row: ItemRow): BlockItem => ({
  id: row.id,
  title: row.title,
  url: row.url,
  snippet: row.snippet,
  publishedAt: row.published_at,
  status: (['current', 'new', 'not_found'].includes(row.status)
    ? row.status
    : 'current') as ItemStatus,
})

export const mapImage = (row: ImageRow): BlockImage => ({
  id: row.id,
  sourceName: row.source_name,
  sourceUrl: row.source_url,
  alt: row.alt,
})

export const mapBlock = (
  row: BlockRow,
  items: BlockItem[],
  image: BlockImage | null = null,
): Block => ({
  id: row.id,
  sourceName: row.source_name,
  url: row.url,
  heading: row.heading,
  stars: row.stars,
  note: row.note,
  query: row.query,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  image,
  items,
})

export const mapSummary = (row: SummaryRow): SearchSummary => ({
  id: row.id,
  name: row.name,
  createdAt: row.created_at,
  blockCount: row.block_count,
  ratedCount: row.rated_count,
})

export function parseFields(raw: string): SearchFields {
  try {
    const value = JSON.parse(raw) as Partial<SearchFields>
    return {
      ...emptySearchFields,
      ...Object.fromEntries(
        Object.entries(value).filter(
          ([key, entry]) =>
            key in emptySearchFields &&
            typeof entry === typeof emptySearchFields[
              key as keyof SearchFields
            ],
        ),
      ),
    } as SearchFields
  } catch {
    return { ...emptySearchFields }
  }
}
