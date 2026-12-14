import { isSameOriginRequest } from '@freebuff/auth'
import type { FreebuffUser } from '@freebuff/auth'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type {
  Block,
  BlockImage,
  Filters,
  Report,
  Search,
  SearchFields,
  Session,
} from '../shared/types'
import { emptySearchFields } from '../shared/types'
import {
  appOrigin,
  currentUser,
  isLocalPreview,
  isOwner,
  type Env,
} from './auth'
import {
  ensureSchema,
  mapBlock,
  mapImage,
  mapItem,
  mapSummary,
  parseFields,
  type BlockRow,
  type ImageRow,
  type ItemRow,
  type ReportRow,
  type SearchRow,
  type SummaryRow,
} from './db'
import { imagesFromHtml, titleFromHtml } from './page'
import { ProviderError, realProviders, type Providers } from './providers'
import {
  searchMedia,
  type MediaSearchNotes,
  type YearRange,
} from './media'
import {
  blocksFromMedia,
  blocksFromResults,
  blocksFromVision,
  buildQuery,
  filterResults,
  filterSeeds,
  inviteHtml,
  plainQuery,
  reportFromSearch,
  type BlockSeed,
} from './research'

type AppContext = {
  Bindings: Env
  Variables: { user: FreebuffUser; db: D1Database }
}
type Authenticate = (request: Request, env: Env) => Promise<FreebuffUser | null>
type ProvidersFactory = (env: Env) => Providers

const MAX = {
  text: 500,
  names: 200,
  location: 200,
  include: 200,
  exclude: 200,
  documentText: 20_000,
  note: 2000,
  heading: 300,
  snippet: 1200,
}

/** Some pages and image hosts only answer a normal browser. */
const BROWSER_HEADERS = {
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 SearchBlocks/1.0',
  accept: 'text/html,application/xhtml+xml',
}

const hostOfUrl = (value: string): string => {
  try {
    return new URL(value).hostname.replace(/^www\./, '').toLowerCase()
  } catch {
    return ''
  }
}

/** "example.com", "https://www.example.com/page" and "example.com/page" all match. */
const siteOf = (value: string): string => {
  const raw = value.trim().toLowerCase()
  if (!raw) return ''
  return hostOfUrl(/^[a-z]+:\/\//.test(raw) ? raw : `https://${raw}`).slice(0, 120)
}

const wordOf = (value: string): string => value.trim().toLowerCase().slice(0, 60)

const sameSite = (host: string, site: string): boolean =>
  Boolean(host) && (host === site || host.endsWith(`.${site}`))

const randomHex = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')

async function hashPin(pin: string, salt: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`${salt}:${pin}`),
  )
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

async function loadFilters(db: D1Database, owner: string): Promise<Filters> {
  const rows = await db
    .prepare('SELECT kind, value FROM filters WHERE owner_sub = ? ORDER BY value ASC')
    .bind(owner)
    .all<{ kind: string; value: string }>()
  return {
    sites: rows.results.filter((row) => row.kind === 'site').map((row) => row.value),
    keywords: rows.results
      .filter((row) => row.kind === 'keyword')
      .map((row) => row.value),
  }
}

/** Which extra searches the account allows. Everything is on by default. */
async function readAllowed(
  db: D1Database,
  owner: string,
): Promise<Session['allowed']> {
  const rows = await db
    .prepare('SELECT key, value FROM prefs WHERE owner_sub = ?')
    .bind(owner)
    .all<{ key: string; value: string }>()
  const off = new Set(
    rows.results.filter((row) => row.value === 'off').map((row) => row.key),
  )
  return {
    images: !off.has('images'),
    videos: !off.has('videos'),
    maps: !off.has('maps'),
    oldmaps: !off.has('oldmaps'),
  }
}

/** The year limits a person typed in the From and To fields. */
function yearsOf(fields: SearchFields): YearRange | undefined {
  const year = (value: string): number | undefined => {
    const match = /\b(1[5-9]\d{2}|20\d{2})\b/.exec(value ?? '')
    return match ? Number(match[1]) : undefined
  }
  let from = year(fields.from)
  let to = year(fields.to)
  if (from === undefined && to === undefined) return undefined
  if (from !== undefined && to !== undefined && from > to) [from, to] = [to, from]
  return { from, to }
}

const readPin = (db: D1Database, owner: string) =>
  db
    .prepare('SELECT hash, salt FROM settings_locks WHERE owner_sub = ?')
    .bind(owner)
    .first<{ hash: string; salt: string }>()

const readString = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : ''

// A field holds a full date, or a bare year for an old map search.
const readDate = (value: unknown): string =>
  typeof value === 'string' && /^(\d{4}-\d{2}-\d{2}|\d{4})$/.test(value) ? value : ''

function readFields(raw: unknown, needText: boolean): SearchFields | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const input = raw as Record<string, unknown>
  const kind = input.kind as SearchFields['kind']
  const fields: SearchFields = {
    kind: ['images', 'videos', 'maps', 'oldmaps'].includes(kind) ? kind : 'web',
    text: readString(input.text, MAX.text),
    names: readString(input.names, MAX.names),
    location: readString(input.location, MAX.location),
    include: readString(input.include, MAX.include),
    exclude: readString(input.exclude, MAX.exclude),
    from: readDate(input.from),
    to: readDate(input.to),
    count: Math.min(
      25,
      Math.max(5, Number.isInteger(input.count) ? Number(input.count) : 10),
    ),
    documentName: readString(input.documentName, 200),
    documentText: readString(input.documentText, MAX.documentText),
  }
  if (needText && !fields.text) return null
  if (fields.from && fields.to && fields.from > fields.to) return null
  return fields
}

const tooLarge = (c: Context<AppContext>) =>
  c.json({ error: 'That request is too large.' }, 413)

/**
 * Keys can come from the Settings screen of this browser. They are used for this
 * request only and never stored. Server variables stay as the fallback.
 */
function requestEnv(
  request: Request,
  env: Env,
  user: { sub: string; email?: string } | null,
): Env {
  const header = (name: string): string | undefined => {
    const value = request.headers.get(name)?.trim()
    return value ? value.slice(0, 400) : undefined
  }
  const exa = header('x-search-key')
  const vision = header('x-vision-key')
  const resend = header('x-email-key')
  const mailFrom = header('x-mail-from')
  // A signed-out visitor sees the server keys. When an owner is named, only
  // that account may use them.
  const owner = !user || !ownerGuard(env) || isOwner(user, env)
  if (owner && !exa && !vision && !resend && !mailFrom) return env
  return {
    ...env,
    EXA_API_KEY: exa || (owner ? env.EXA_API_KEY : undefined),
    GOOGLE_VISION_API_KEY: vision || (owner ? env.GOOGLE_VISION_API_KEY : undefined),
    RESEND_API_KEY: resend || (owner ? env.RESEND_API_KEY : undefined),
    MAIL_FROM: mailFrom || (owner ? env.MAIL_FROM : undefined),
  }
}

/** True when an owner allowlist turns the server keys into private keys. */
const ownerGuard = (env: Env): boolean => Boolean(env.OWNER_SUB || env.OWNER_EMAIL)

/** A clear message when the owner gate keeps a key away from this account. */
function keyError(
  c: Context<AppContext>,
  feature: 'search' | 'image' | 'email',
): Response {
  const user = c.get('user') as FreebuffUser | null
  const restricted = Boolean(c.env.OWNER_SUB || c.env.OWNER_EMAIL) && !isOwner(user, c.env)
  const app = c.json.bind(c)
  if (restricted)
    return app(
      {
        error: `The server ${feature} key belongs to the site owner. Add your own ${feature} key in Settings.`,
      },
      403,
    )
  return app(
    {
      error:
        feature === 'search'
          ? 'Web search needs a key. Add it in Settings.'
          : feature === 'image'
            ? 'Image search needs a key. Add it in Settings.'
            : 'Email needs a key. Add it in Settings.',
    },
    400,
  )
}

async function providerFailure(c: Context<AppContext>, error: unknown) {
  if (error instanceof ProviderError)
    return c.json({ error: error.message }, error.status)
  console.error('provider failure', error)
  return c.json({ error: 'Something went wrong. Please try again.' }, 500)
}

async function insertBlocks(
  db: D1Database,
  owner: string,
  searchId: string,
  seeds: BlockSeed[],
  query: string,
  now: number,
): Promise<string[]> {
  const statements: D1PreparedStatement[] = []
  const ids: string[] = []
  seeds.forEach((seed, position) => {
    const blockId = crypto.randomUUID()
    ids.push(blockId)
    statements.push(
      db
        .prepare(
          `INSERT INTO blocks (id, search_id, owner_sub, source_name, url, heading, stars, note, query, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, '', ?, ?, ?)`,
        )
        .bind(
          blockId,
          searchId,
          owner,
          seed.sourceName,
          seed.url,
          seed.heading,
          query,
          now + position,
          now + position,
        ),
    )
    seed.items.forEach((item, index) => {
      const stamp = now + position + index / 100
      statements.push(
        db
          .prepare(
            `INSERT INTO block_items (id, block_id, owner_sub, title, url, snippet, published_at, first_seen, last_seen, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'current')`,
          )
          .bind(
            crypto.randomUUID(),
            blockId,
            owner,
            item.title,
            item.url,
            item.snippet,
            item.publishedAt,
            stamp,
            stamp,
          ),
      )
    })
  })
  if (statements.length) await db.batch(statements)
  return ids
}

/** Save the photos an image search found, so the blocks show them at once. */
async function attachPhotos(
  env: Env,
  db: D1Database,
  owner: string,
  seeds: BlockSeed[],
  ids: string[],
): Promise<Set<string>> {
  const saved = new Set<string>()
  if (!env.FILES) return saved
  const files = env.FILES

  async function keep(
    blockId: string,
    seed: BlockSeed,
    url: string,
  ): Promise<boolean> {
    try {
      const response = await fetch(url, {
        // Some hosts, Wikimedia among them, refuse a request with no browser name.
        headers: {
          'user-agent': BROWSER_HEADERS['user-agent'],
          accept: 'image/avif,image/webp,image/png,image/*;q=0.8',
        },
        signal: AbortSignal.timeout(9000),
      })
      if (!response.ok) return false
      const type = (response.headers.get('content-type') ?? '')
        .split(';')[0]!
        .trim()
        .toLowerCase()
      if (!type.startsWith('image/')) return false
      if (Number(response.headers.get('content-length') ?? '0') > 6_000_000)
        return false
      const bytes = await response.arrayBuffer()
      if (bytes.byteLength > 6_000_000) return false
      const imageId = crypto.randomUUID()
      await files.put(`block-image/${imageId}`, bytes, {
        httpMetadata: { contentType: type },
      })
      await db.batch([
        db
          .prepare(
            `INSERT INTO block_images (id, block_id, owner_sub, source_url, source_name, alt, content_type, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            imageId,
            blockId,
            owner,
            seed.url,
            seed.sourceName,
            seed.heading.slice(0, 200),
            type,
            Date.now(),
          ),
        db
          .prepare('UPDATE blocks SET image_id = ? WHERE id = ? AND owner_sub = ?')
          .bind(imageId, blockId, owner),
      ])
      saved.add(blockId)
      return true
    } catch {
      return false
    }
  }

  await Promise.allSettled(
    seeds.slice(0, 12).map(async (seed, index) => {
      const blockId = ids[index]
      if (!blockId) return
      const copies = [seed.imageUrl, ...(seed.fallbackUrls ?? [])].filter(
        (url): url is string => Boolean(url),
      )
      for (const url of copies) {
        if (await keep(blockId, seed, url)) return
      }
      // Last try: a photo from the result's own page.
      try {
        const response = await fetch(seed.url, {
          headers: BROWSER_HEADERS,
          signal: AbortSignal.timeout(8000),
        })
        if (!response.ok) return
        const html = (await response.text()).slice(0, 300_000)
        for (const image of imagesFromHtml(html, response.url || seed.url, 3)) {
          if (await keep(blockId, seed, image.url)) return
        }
      } catch {
        // No page photo either.
      }
    }),
  )
  return saved
}

async function loadSearch(
  db: D1Database,
  owner: string,
  id: string,
): Promise<Search | null> {
  const row = await db
    .prepare('SELECT * FROM searches WHERE id = ? AND owner_sub = ?')
    .bind(id, owner)
    .first<SearchRow>()
  if (!row) return null
  const blocks = await db
    .prepare(
      'SELECT * FROM blocks WHERE search_id = ? AND owner_sub = ? ORDER BY created_at ASC, id ASC',
    )
    .bind(id, owner)
    .all<BlockRow>()
  const items = await db
    .prepare(
      `SELECT block_items.* FROM block_items
       JOIN blocks ON blocks.id = block_items.block_id
       WHERE blocks.search_id = ? AND block_items.owner_sub = ?
       ORDER BY block_items.first_seen ASC, block_items.id ASC`,
    )
    .bind(id, owner)
    .all<ItemRow>()
  const images = await db
    .prepare(
      `SELECT block_images.* FROM block_images
       JOIN blocks ON blocks.id = block_images.block_id
       WHERE blocks.search_id = ? AND block_images.owner_sub = ?`,
    )
    .bind(id, owner)
    .all<ImageRow>()
  const imageByBlock = new Map(
    images.results.map((row) => [row.block_id, mapImage(row)]),
  )
  return {
    id: row.id,
    name: row.name,
    fields: parseFields(row.fields),
    imageUrl: row.image_upload_id ? `/api/uploads/${row.image_upload_id}` : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    blocks: blocks.results.map((block) =>
      mapBlock(
        block,
        items.results
          .filter((item) => item.block_id === block.id)
          .map(mapItem),
        imageByBlock.get(block.id) ?? null,
      ),
    ),
  }
}

async function loadBlock(
  db: D1Database,
  owner: string,
  id: string,
): Promise<Block | null> {
  const row = await db
    .prepare('SELECT * FROM blocks WHERE id = ? AND owner_sub = ?')
    .bind(id, owner)
    .first<BlockRow>()
  if (!row) return null
  const items = await db
    .prepare(
      'SELECT * FROM block_items WHERE block_id = ? AND owner_sub = ? ORDER BY first_seen ASC, id ASC',
    )
    .bind(id, owner)
    .all<ItemRow>()
  const image = await db
    .prepare(
      'SELECT * FROM block_images WHERE block_id = ? AND owner_sub = ? ORDER BY created_at DESC LIMIT 1',
    )
    .bind(id, owner)
    .first<ImageRow>()
  return mapBlock(
    row,
    items.results.map(mapItem),
    image ? mapImage(image) : null,
  )
}

export function createApp(
  authenticate: Authenticate = currentUser,
  providersFor: ProvidersFactory = realProviders,
) {
  const app = new Hono<AppContext>()

  app.get('/api/health', (c) => c.json({ ok: true }))
  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store')
    await next()
  })
  app.use('/api/*', async (c, next) => {
    if (c.req.path === '/api/session' || c.req.path === '/api/health')
      return next()
    const user = await authenticate(c.req.raw, c.env)
    if (!user) return c.json({ error: 'Sign in required.' }, 401)
    if (!['GET', 'HEAD'].includes(c.req.method)) {
      const origin = appOrigin(c.req.raw, c.env)
      if (!origin || !isSameOriginRequest(c.req.raw, origin))
        return c.json({ error: 'Cross-origin request refused.' }, 403)
    }
    if (!c.env.DB)
      return c.json(
        { error: 'This app is still being set up. Please try again later.' },
        503,
      )
    await ensureSchema(c.env.DB)
    c.set('user', user)
    c.set('db', c.env.DB)
    await next()
  })

  app.get('/api/session', async (c) => {
    const user = await authenticate(c.req.raw, c.env)
    const keyed = requestEnv(c.req.raw, c.env, user)
    let settingsLocked = false
    let allowed: Session['allowed'] = {
      images: true,
      videos: true,
      maps: true,
      oldmaps: true,
    }
    if (user && c.env.DB) {
      try {
        settingsLocked = Boolean(await readPin(c.env.DB, user.sub))
        allowed = await readAllowed(c.env.DB, user.sub)
      } catch {
        settingsLocked = false
      }
    }
    const session: Session = {
      user,
      owner: isOwner(user, c.env),
      settingsLocked,
      allowed,
      mode: isLocalPreview(c.req.raw, c.env)
        ? 'local'
        : c.env.FREEBUFF_CLIENT_ID && c.env.APP_ORIGIN
          ? 'freebuff'
          : 'setup',
      database: Boolean(c.env.DB),
      keys: {
        search: Boolean(keyed.EXA_API_KEY),
        image: Boolean(keyed.GOOGLE_VISION_API_KEY),
        email: Boolean(keyed.RESEND_API_KEY),
      },
    }
    return c.json(session)
  })

  app.use('/api/searches', bodyLimit({ maxSize: 512 * 1024, onError: tooLarge }))
  app.use(
    '/api/searches/*',
    bodyLimit({ maxSize: 512 * 1024, onError: tooLarge }),
  )
  app.use('/api/images', bodyLimit({ maxSize: 9 * 1024 * 1024, onError: tooLarge }))
  app.use(
    '/api/reports/*',
    bodyLimit({ maxSize: 128 * 1024, onError: tooLarge }),
  )
  app.use('/api/reports', bodyLimit({ maxSize: 128 * 1024, onError: tooLarge }))
  app.use('/api/invite', bodyLimit({ maxSize: 8 * 1024, onError: tooLarge }))
  app.use('/api/filters', bodyLimit({ maxSize: 8 * 1024, onError: tooLarge }))
  app.use('/api/settings/*', bodyLimit({ maxSize: 8 * 1024, onError: tooLarge }))

  app.get('/api/searches', async (c) => {
    const rows = await c
      .get('db')
      .prepare(
        `SELECT searches.id, searches.name, searches.created_at,
          (SELECT COUNT(*) FROM blocks WHERE blocks.search_id = searches.id) AS block_count,
          (SELECT COUNT(*) FROM blocks WHERE blocks.search_id = searches.id AND blocks.stars > 0) AS rated_count
         FROM searches WHERE owner_sub = ?
         ORDER BY created_at DESC, id DESC LIMIT 50`,
      )
      .bind(c.get('user').sub)
      .all<SummaryRow>()
    return c.json({ searches: rows.results.map(mapSummary) })
  })

  app.get('/api/searches/:id', async (c) => {
    const search = await loadSearch(
      c.get('db'),
      c.get('user').sub,
      c.req.param('id'),
    )
    return search
      ? c.json({ search })
      : c.json({ error: 'Search not found.' }, 404)
  })

  app.post('/api/searches', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      fields?: unknown
    } | null
    const fields = readFields(body?.fields, true)
    if (!fields)
      return c.json(
        { error: 'Add a search text of up to 500 characters and check the dates.' },
        400,
      )
    const kind = fields.kind ?? 'web'
    if (kind !== 'web' && c.env.DB) {
      const allowed = await readAllowed(c.env.DB, c.get('user').sub)
      if (!allowed[kind])
        return c.json({ error: `The ${kind} search is turned off in Settings.` }, 403)
    }
    const keyed = requestEnv(c.req.raw, c.env, c.get('user'))
    // Photos, films and places come from free sources, so they need no key.
    if (kind === 'web' && !keyed.EXA_API_KEY && ownerGuard(c.env))
      return keyError(c, 'search')
    const providers = providersFor(keyed)
    const query = kind === 'web' ? buildQuery(fields) : plainQuery(fields)
    if (!query) return c.json({ error: 'Add a search text first.' }, 400)
    // A free source that is slow or refuses must not stop the answer.
    const notes: MediaSearchNotes = { missing: [] }
    let seeds: BlockSeed[]
    try {
      if (kind === 'web') {
        const results = await providers.search(query, {
          count: fields.count,
          from: fields.from,
          to: fields.to,
        })
        seeds = blocksFromResults(filterResults(results, fields))
      } else {
        // Ask for more photos than needed: some results have lost their file.
        const wanted = kind === 'images' ? Math.min(20, fields.count * 2) : fields.count
        // Old maps can keep only the plates from a chosen year range.
        const years = kind === 'oldmaps' ? yearsOf(fields) : undefined
        seeds = filterSeeds(
          blocksFromMedia(await searchMedia(kind, query, wanted, years, notes)),
          fields,
        )
      }
    } catch (error) {
      return providerFailure(c, error)
    }
    const now = Date.now()
    const id = crypto.randomUUID()
    const owner = c.get('user').sub
    const db = c.get('db')
    // Leave out the sites and words this account blocked in Settings.
    const filters = await loadFilters(db, owner)
    if (filters.sites.length || filters.keywords.length) {
      seeds = seeds.filter((seed) => {
        const host = hostOfUrl(seed.url)
        if (filters.sites.some((site) => sameSite(host, site))) return false
        const text =
          `${seed.heading}\n${seed.items
            .map((item) => `${item.title} ${item.snippet}`)
            .join('\n')}`.toLowerCase()
        return !filters.keywords.some((word) => text.includes(word))
      })
    }
    await db
      .prepare(
        `INSERT INTO searches (id, owner_sub, name, fields, image_upload_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?)`,
      )
      .bind(id, owner, fields.text.slice(0, 120), JSON.stringify(fields), now, now)
      .run()
    // A photo search saves at most twelve pictures, so it keeps twelve results.
    if (kind === 'images') seeds = seeds.slice(0, 12)
    const blockIds = await insertBlocks(db, owner, id, seeds, query, now)
    let kept = seeds.length
    if (kind === 'images' || kind === 'oldmaps') {
      const saved = await attachPhotos(c.env, db, owner, seeds, blockIds)
      // Keep the asked number of blocks that have a picture, and drop the rest.
      const withPhoto = blockIds.filter((blockId) => saved.has(blockId))
      const keep = new Set(withPhoto.slice(0, fields.count))
      const drop = blockIds.filter((blockId) => !keep.has(blockId))
      if (drop.length) {
        const marks = drop.map(() => '?').join(', ')
        const images = await db
          .prepare(`SELECT id FROM block_images WHERE block_id IN (${marks})`)
          .bind(...drop)
          .all<{ id: string }>()
        if (c.env.FILES && images.results.length)
          await c.env.FILES.delete(
            images.results.map((row) => `block-image/${row.id}`),
          ).catch(() => undefined)
        await db.batch([
          db.prepare(`DELETE FROM block_images WHERE block_id IN (${marks})`).bind(...drop),
          db
            .prepare(`DELETE FROM block_items WHERE block_id IN (${marks}) AND owner_sub = ?`)
            .bind(...drop, owner),
          db
            .prepare(`DELETE FROM blocks WHERE id IN (${marks}) AND owner_sub = ?`)
            .bind(...drop, owner),
        ])
        kept = keep.size
      }
    }
    const search = await loadSearch(db, owner, id)
    const noun =
      kind === 'images'
        ? 'image'
        : kind === 'videos'
          ? 'film'
          : kind === 'maps'
            ? 'place'
            : kind === 'oldmaps'
              ? 'old map'
              : 'source'
    const plural = noun === 'place'
      ? 'places'
      : noun === 'old map'
        ? 'old maps'
        : `${noun}s`
    const notesOut: string[] = []
    const leftOut = Math.max(0, seeds.length - kept)
    if (leftOut > 0)
      notesOut.push(
        `${leftOut} ${leftOut === 1 ? noun : plural} ${leftOut === 1 ? 'was' : 'were'} left out: the picture did not load.`,
      )
    if (notes.missing.length) notesOut.push(`No answer from ${notes.missing.join(' or ')}.`)
    const tail = notesOut.length ? ` ${notesOut.join(' ')}` : ''
    const years = kind === 'oldmaps' ? yearsOf(fields) : undefined
    const span = years
      ? `${years.from ?? 'the first year'} to ${years.to ?? 'now'}`
      : ''
    return c.json(
      {
        search,
        message: kept
          ? `Found ${kept} ${kept === 1 ? noun : plural}.${tail}`
          : kind === 'web'
            ? `No results matched your text and keywords. Try wider fields.${tail}`
            : years
              ? `No ${plural} from ${span}. Try other years or words.${tail}`
              : `No ${plural} found. Try other words.${tail}`,
      },
      201,
    )
  })

  app.post('/api/images', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      fields?: unknown
      imageBase64?: unknown
      imageType?: unknown
      imageName?: unknown
    } | null
    const fields = readFields(body?.fields, false)
    if (!fields) return c.json({ error: 'Check the search fields.' }, 400)
    const raw = typeof body?.imageBase64 === 'string' ? body.imageBase64 : ''
    const base64 = raw.replace(/^data:[^;]+;base64,/, '')
    if (!base64 || !/^[A-Za-z0-9+/=\s]+$/.test(base64.slice(0, 200)))
      return c.json({ error: 'Add an image file to search with.' }, 400)
    if (base64.length > 8_000_000)
      return c.json({ error: 'Use an image of 6 MB or less.' }, 413)
    const keyed = requestEnv(c.req.raw, c.env, c.get('user'))
    if (!keyed.GOOGLE_VISION_API_KEY && ownerGuard(c.env)) return keyError(c, 'image')
    const providers = providersFor(keyed)
    let vision
    try {
      vision = await providers.imageSearch(base64)
    } catch (error) {
      return providerFailure(c, error)
    }
    const seeds = blocksFromVision(vision)
    const now = Date.now()
    const id = crypto.randomUUID()
    const owner = c.get('user').sub
    const db = c.get('db')
    let uploadId: string | null = null
    if (c.env.FILES) {
      try {
        const bytes = Uint8Array.from(atob(base64.slice(0, 8_000_000)), (char) =>
          char.charCodeAt(0),
        )
        uploadId = crypto.randomUUID()
        const type =
          typeof body?.imageType === 'string' &&
          /^image\/[a-z0-9.+-]+$/i.test(body.imageType)
            ? body.imageType
            : 'image/jpeg'
        await c.env.FILES.put(uploadId, bytes, {
          httpMetadata: { contentType: type },
        })
        await db
          .prepare(
            'INSERT INTO uploads (id, owner_sub, filename, content_type, created_at) VALUES (?, ?, ?, ?, ?)',
          )
          .bind(
            uploadId,
            owner,
            readString(body?.imageName, 200) || 'image',
            type,
            now,
          )
          .run()
      } catch (error) {
        console.error('image upload failed', error)
        uploadId = null
      }
    }
    const name = fields.text
      ? `${fields.text} (image)`.slice(0, 120)
      : `Image search ${new Date(now).toLocaleDateString('en-GB')}`
    await db
      .prepare(
        `INSERT INTO searches (id, owner_sub, name, fields, image_upload_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, owner, name, JSON.stringify(fields), uploadId, now, now)
      .run()
    await insertBlocks(db, owner, id, seeds, fields.text || name, now)
    const search = await loadSearch(db, owner, id)
    const total = seeds.length
    return c.json(
      {
        search,
        message: total
          ? `Found ${total} ${total === 1 ? 'source' : 'sources'} for this image.`
          : 'Google Vision found no pages for this image. Try another file.',
        stored: Boolean(uploadId),
      },
      201,
    )
  })

  app.patch('/api/blocks/:id', async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<
      string,
      unknown
    > | null
    if (!body || typeof body !== 'object' || Array.isArray(body))
      return c.json({ error: 'Check the block values.' }, 400)
    const sets: string[] = []
    const bindings: unknown[] = []
    if ('stars' in body) {
      if (
        !Number.isInteger(body.stars) ||
        Number(body.stars) < 0 ||
        Number(body.stars) > 5
      )
        return c.json({ error: 'Stars must be a whole number from 0 to 5.' }, 400)
      sets.push('stars = ?')
      bindings.push(body.stars)
    }
    if ('note' in body) {
      if (typeof body.note !== 'string' || body.note.length > MAX.note)
        return c.json({ error: 'Notes can be up to 2000 characters.' }, 400)
      sets.push('note = ?')
      bindings.push(body.note.trim())
    }
    if ('heading' in body) {
      const heading = readString(body.heading, MAX.heading)
      if (!heading) return c.json({ error: 'A block needs a heading.' }, 400)
      sets.push('heading = ?')
      bindings.push(heading)
    }
    let snippet: string | null = null
    if ('snippet' in body) {
      if (typeof body.snippet !== 'string' || body.snippet.length > MAX.snippet)
        return c.json({ error: 'The text can be up to 1200 characters.' }, 400)
      snippet = body.snippet.trim()
    }
    if (!sets.length && snippet === null)
      return c.json({ error: 'Nothing to change.' }, 400)
    const now = Date.now()
    const db = c.get('db')
    const blockId = c.req.param('id')
    const owner = c.get('user').sub
    if (sets.length) {
      const updated = await db
        .prepare(
          `UPDATE blocks SET ${sets.join(', ')}, updated_at = ? WHERE id = ? AND owner_sub = ? RETURNING id`,
        )
        .bind(...bindings, now, blockId, owner)
        .first()
      if (!updated) return c.json({ error: 'Block not found.' }, 404)
    } else {
      const found = await db
        .prepare('SELECT id FROM blocks WHERE id = ? AND owner_sub = ?')
        .bind(blockId, owner)
        .first()
      if (!found) return c.json({ error: 'Block not found.' }, 404)
    }
    if (snippet !== null) {
      // Fix the text of the result this block came from.
      const row = await db
        .prepare('SELECT url FROM blocks WHERE id = ? AND owner_sub = ?')
        .bind(blockId, owner)
        .first<{ url: string }>()
      const item = await db
        .prepare(
          `SELECT id FROM block_items WHERE block_id = ? AND owner_sub = ?
           ORDER BY (url = ?) DESC, first_seen ASC LIMIT 1`,
        )
        .bind(blockId, owner, row?.url ?? '')
        .first<{ id: string }>()
      if (item)
        await db
          .prepare('UPDATE block_items SET snippet = ? WHERE id = ? AND owner_sub = ?')
          .bind(snippet, item.id, owner)
          .run()
    }
    const block = await loadBlock(db, owner, blockId)
    return c.json({ block })
  })

  app.delete('/api/blocks/:id', async (c) => {
    const blockId = c.req.param('id')
    const owner = c.get('user').sub
    const db = c.get('db')
    const found = await db
      .prepare('SELECT id FROM blocks WHERE id = ? AND owner_sub = ?')
      .bind(blockId, owner)
      .first()
    if (!found) return c.json({ error: 'Block not found.' }, 404)
    await db.batch([
      db
        .prepare('DELETE FROM block_items WHERE block_id = ? AND owner_sub = ?')
        .bind(blockId, owner),
      db
        .prepare('DELETE FROM blocks WHERE id = ? AND owner_sub = ?')
        .bind(blockId, owner),
    ])
    return c.json({ ok: true })
  })

  app.delete('/api/searches/:id', async (c) => {
    const searchId = c.req.param('id')
    const owner = c.get('user').sub
    const db = c.get('db')
    const found = await db
      .prepare('SELECT id FROM searches WHERE id = ? AND owner_sub = ?')
      .bind(searchId, owner)
      .first()
    if (!found) return c.json({ error: 'Search not found.' }, 404)
    await db.batch([
      db
        .prepare(
          'DELETE FROM block_items WHERE block_id IN (SELECT id FROM blocks WHERE search_id = ? AND owner_sub = ?)',
        )
        .bind(searchId, owner),
      db.prepare('DELETE FROM blocks WHERE search_id = ? AND owner_sub = ?').bind(searchId, owner),
      db.prepare('DELETE FROM searches WHERE id = ? AND owner_sub = ?').bind(searchId, owner),
    ])
    return c.json({ ok: true })
  })

  app.delete('/api/blocks/:id/items/:itemId', async (c) => {
    const removed = await c
      .get('db')
      .prepare(
        'DELETE FROM block_items WHERE id = ? AND block_id = ? AND owner_sub = ? RETURNING id',
      )
      .bind(c.req.param('itemId'), c.req.param('id'), c.get('user').sub)
      .first()
    if (!removed) return c.json({ error: 'Link not found.' }, 404)
    const block = await loadBlock(
      c.get('db'),
      c.get('user').sub,
      c.req.param('id'),
    )
    return c.json({ block })
  })

  app.get('/api/filters', async (c) =>
    c.json(await loadFilters(c.get('db'), c.get('user').sub)),
  )

  app.post('/api/filters', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      kind?: unknown
      value?: unknown
    } | null
    const kind =
      body?.kind === 'site' ? 'site' : body?.kind === 'keyword' ? 'keyword' : ''
    if (!kind) return c.json({ error: 'Use site or keyword.' }, 400)
    const value =
      kind === 'site'
        ? siteOf(String(body?.value ?? ''))
        : wordOf(String(body?.value ?? ''))
    if (!value)
      return c.json(
        { error: kind === 'site' ? 'Add a site address.' : 'Add a word.' },
        400,
      )
    if (kind === 'site' && !value.includes('.'))
      return c.json({ error: 'Add a site address like example.com.' }, 400)
    const owner = c.get('user').sub
    const db = c.get('db')
    const count = await db
      .prepare('SELECT COUNT(*) AS total FROM filters WHERE owner_sub = ?')
      .bind(owner)
      .first<{ total: number }>()
    if ((count?.total ?? 0) >= 200)
      return c.json({ error: 'The block list is full. Remove an entry first.' }, 400)
    await db
      .prepare(
        'INSERT OR IGNORE INTO filters (id, owner_sub, kind, value, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .bind(crypto.randomUUID(), owner, kind, value, Date.now())
      .run()
    return c.json(await loadFilters(db, owner))
  })

  app.delete('/api/filters', async (c) => {
    const rawKind = c.req.query('kind')
    const kind = rawKind === 'site' ? 'site' : rawKind === 'keyword' ? 'keyword' : ''
    const value = (c.req.query('value') ?? '').trim().toLowerCase().slice(0, 120)
    if (!kind || !value)
      return c.json({ error: 'Choose an entry to remove.' }, 400)
    const owner = c.get('user').sub
    const db = c.get('db')
    await db
      .prepare('DELETE FROM filters WHERE owner_sub = ? AND kind = ? AND value = ?')
      .bind(owner, kind, value)
      .run()
    return c.json(await loadFilters(db, owner))
  })

  app.post('/api/prefs', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      kind?: unknown
      allowed?: unknown
    } | null
    const kind = ['images', 'videos', 'maps', 'oldmaps'].includes(String(body?.kind))
      ? String(body?.kind)
      : ''
    if (!kind) return c.json({ error: 'Choose a search to change.' }, 400)
    const owner = c.get('user').sub
    const db = c.get('db')
    await db
      .prepare(
        `INSERT INTO prefs (owner_sub, key, value) VALUES (?, ?, ?)
         ON CONFLICT(owner_sub, key) DO UPDATE SET value = excluded.value`,
      )
      .bind(owner, kind, body?.allowed === false ? 'off' : 'on')
      .run()
    return c.json(await readAllowed(db, owner))
  })

  app.post('/api/settings/pin', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      pin?: unknown
      current?: unknown
    } | null
    const pin = readString(body?.pin, 40)
    const current = readString(body?.current, 40)
    if (pin.length < 4)
      return c.json({ error: 'Use a PIN of 4 to 40 characters.' }, 400)
    const owner = c.get('user').sub
    const db = c.get('db')
    const existing = await readPin(db, owner)
    if (existing) {
      if (!current) return c.json({ error: 'Add your current PIN.' }, 400)
      if ((await hashPin(current, existing.salt)) !== existing.hash)
        return c.json({ error: 'That PIN is not correct.' }, 403)
    }
    const salt = randomHex()
    await db
      .prepare(
        `INSERT INTO settings_locks (owner_sub, hash, salt, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(owner_sub) DO UPDATE SET hash = excluded.hash, salt = excluded.salt`,
      )
      .bind(owner, await hashPin(pin, salt), salt, Date.now())
      .run()
    return c.json({ ok: true, settingsLocked: true })
  })

  app.post('/api/settings/pin/check', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { pin?: unknown } | null
    const pin = readString(body?.pin, 40)
    const row = await readPin(c.get('db'), c.get('user').sub)
    if (!row) return c.json({ ok: true, settingsLocked: false })
    if (!pin || (await hashPin(pin, row.salt)) !== row.hash)
      return c.json({ error: 'That PIN is not correct.' }, 403)
    return c.json({ ok: true, settingsLocked: true })
  })

  app.delete('/api/settings/pin', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { pin?: unknown } | null
    const pin = readString(body?.pin, 40)
    const owner = c.get('user').sub
    const db = c.get('db')
    const row = await readPin(db, owner)
    if (row && (!pin || (await hashPin(pin, row.salt)) !== row.hash))
      return c.json({ error: 'That PIN is not correct.' }, 403)
    await db
      .prepare('DELETE FROM settings_locks WHERE owner_sub = ?')
      .bind(owner)
      .run()
    return c.json({ ok: true, settingsLocked: false })
  })

  // Photos offered by one source page, for the picker under a block.
  app.get('/api/pages/images', async (c) => {
    const raw = c.req.query('url') ?? ''
    let target: URL
    try {
      target = new URL(raw)
    } catch {
      return c.json({ error: 'That page address is not valid.' }, 400)
    }
    if (!/^https?:$/.test(target.protocol))
      return c.json({ error: 'Use an http or https page.' }, 400)
    try {
      const response = await fetch(target.toString(), {
        redirect: 'follow',
        headers: BROWSER_HEADERS,
        signal: AbortSignal.timeout(8000),
      })
      const type = response.headers.get('content-type') ?? ''
      if (!response.ok)
        return c.json(
          {
            error: `That page did not open (${response.status}). You can paste an image link instead.`,
          },
          502,
        )
      if (!type.includes('text/html'))
        return c.json(
          { error: 'That link is not a web page. You can paste an image link instead.' },
          415,
        )
      const html = (await response.text()).slice(0, 400_000)
      const pageUrl = response.url || target.toString()
      return c.json({
        pageUrl,
        title: titleFromHtml(html),
        images: imagesFromHtml(html, pageUrl),
      })
    } catch {
      return c.json(
        { error: 'That page did not answer. You can paste an image link instead.' },
        502,
      )
    }
  })

  // Keep one chosen photo with a block. The copy is saved, so the PDF keeps it.
  app.put('/api/blocks/:id/image', async (c) => {
    const owner = c.get('user').sub
    const db = c.get('db')
    const blockId = c.req.param('id')
    const block = await db
      .prepare(
        'SELECT id, url, source_name FROM blocks WHERE id = ? AND owner_sub = ?',
      )
      .bind(blockId, owner)
      .first<{ id: string; url: string; source_name: string }>()
    if (!block) return c.json({ error: 'Block not found.' }, 404)
    if (!c.env.FILES)
      return c.json({ error: 'Image storage is not set up on this site.' }, 503)
    const body = (await c.req.json().catch(() => null)) as {
      url?: unknown
      data?: unknown
      type?: unknown
      alt?: unknown
    } | null
    // A photo from the computer arrives as base64. A picked one arrives as a link.
    const inline =
      typeof body?.data === 'string'
        ? body.data.replace(/^data:[^;]+;base64,/, '').trim()
        : ''
    let bytes: ArrayBuffer | Uint8Array
    let type = ''
    if (inline) {
      if (!/^[A-Za-z0-9+/=\s]+$/.test(inline.slice(0, 200)))
        return c.json({ error: 'That image file cannot be read.' }, 400)
      if (inline.length > 8_000_000)
        return c.json({ error: 'Use an image of 6 MB or less.' }, 413)
      const binary = atob(inline)
      bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
      type = /^image\/[a-z0-9.+-]+$/i.test(String(body?.type ?? ''))
        ? String(body?.type).toLowerCase()
        : 'image/jpeg'
    } else {
      let target: URL
      try {
        target = new URL(readString(body?.url, 2000))
      } catch {
        return c.json({ error: 'That image address is not valid.' }, 400)
      }
      if (!/^https?:$/.test(target.protocol))
        return c.json({ error: 'Use an http or https image.' }, 400)
      try {
        const response = await fetch(target.toString(), {
          redirect: 'follow',
          headers: {
            ...BROWSER_HEADERS,
            accept: 'image/avif,image/webp,image/png,image/*;q=0.8',
            referer: block.url,
          },
          signal: AbortSignal.timeout(12_000),
        })
        type = (response.headers.get('content-type') ?? '')
          .split(';')[0]!
          .trim()
          .toLowerCase()
        if (!response.ok)
          return c.json(
            { error: `That image did not load (${response.status}). Try another.` },
            502,
          )
        if (!type.startsWith('image/'))
          return c.json({ error: 'That link is not an image. Try another.' }, 415)
        if (Number(response.headers.get('content-length') ?? '0') > 6_000_000)
          return c.json(
            { error: 'That image is larger than 6 MB. Pick a smaller one.' },
            413,
          )
        bytes = await response.arrayBuffer()
      } catch {
        return c.json({ error: 'That image did not answer. Try another.' }, 502)
      }
    }
    if (bytes.byteLength > 6_000_000)
      return c.json(
        { error: 'That image is larger than 6 MB. Pick a smaller one.' },
        413,
      )
    const now = Date.now()
    const id = crypto.randomUUID()
    try {
      await c.env.FILES.put(`block-image/${id}`, bytes, {
        httpMetadata: { contentType: type },
      })
    } catch (error) {
      console.error('image save failed', error)
      return c.json({ error: 'The image could not be saved. Try again.' }, 500)
    }
    const previous = await db
      .prepare('SELECT id FROM block_images WHERE block_id = ? AND owner_sub = ?')
      .bind(blockId, owner)
      .all<{ id: string }>()
    await db.batch([
      db
        .prepare(
          `INSERT INTO block_images (id, block_id, owner_sub, source_url, source_name, alt, content_type, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          id,
          blockId,
          owner,
          block.url,
          block.source_name,
          readString(body?.alt, 200),
          type,
          now,
        ),
      // A photo must not move the block in the list, so updated_at stays.
      db
        .prepare('UPDATE blocks SET image_id = ? WHERE id = ? AND owner_sub = ?')
        .bind(id, blockId, owner),
    ])
    const older = previous.results.filter((row) => row.id !== id)
    if (older.length) {
      await c.env.FILES.delete(
        older.map((row) => `block-image/${row.id}`),
      ).catch(() => undefined)
      await db
        .prepare(
          'DELETE FROM block_images WHERE block_id = ? AND owner_sub = ? AND id != ?',
        )
        .bind(blockId, owner, id)
        .run()
        .catch(() => undefined)
    }
    const updated = await loadBlock(db, owner, blockId)
    return c.json({ block: updated })
  })

  app.delete('/api/blocks/:id/image', async (c) => {
    const owner = c.get('user').sub
    const db = c.get('db')
    const blockId = c.req.param('id')
    const found = await db
      .prepare('SELECT id FROM blocks WHERE id = ? AND owner_sub = ?')
      .bind(blockId, owner)
      .first()
    if (!found) return c.json({ error: 'Block not found.' }, 404)
    const rows = await db
      .prepare('SELECT id FROM block_images WHERE block_id = ? AND owner_sub = ?')
      .bind(blockId, owner)
      .all<{ id: string }>()
    await db.batch([
      db
        .prepare('DELETE FROM block_images WHERE block_id = ? AND owner_sub = ?')
        .bind(blockId, owner),
      db
        .prepare('UPDATE blocks SET image_id = NULL WHERE id = ? AND owner_sub = ?')
        .bind(blockId, owner),
    ])
    if (c.env.FILES && rows.results.length)
      await c.env.FILES.delete(
        rows.results.map((row) => `block-image/${row.id}`),
      ).catch(() => undefined)
    const updated = await loadBlock(db, owner, blockId)
    return c.json({ block: updated })
  })

  app.get('/api/images/:id', async (c) => {
    const row = await c
      .get('db')
      .prepare(
        'SELECT content_type FROM block_images WHERE id = ? AND owner_sub = ?',
      )
      .bind(c.req.param('id'), c.get('user').sub)
      .first<{ content_type: string }>()
    if (!row || !c.env.FILES)
      return c.json({ error: 'Image not found.' }, 404)
    const object = await c.env.FILES.get(`block-image/${c.req.param('id')}`)
    if (!object) return c.json({ error: 'Image not found.' }, 404)
    return new Response(object.body, {
      headers: {
        'content-type': row.content_type,
        'cache-control': 'private, max-age=86400',
      },
    })
  })

  app.get('/api/reports', async (c) => {
    const rows = await c
      .get('db')
      .prepare(
        'SELECT id, search_id, name, snapshot, created_at FROM reports WHERE owner_sub = ? ORDER BY created_at DESC LIMIT 50',
      )
      .bind(c.get('user').sub)
      .all<ReportRow>()
    return c.json({
      reports: rows.results.map((row) => {
        let blockCount = 0
        try {
          blockCount = (JSON.parse(row.snapshot) as Report).blocks.length
        } catch {
          blockCount = 0
        }
        return {
          id: row.id,
          searchId: row.search_id,
          name: row.name,
          createdAt: row.created_at,
          blockCount,
        }
      }),
    })
  })

  app.post('/api/reports', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      searchId?: unknown
      searchIds?: unknown
      name?: unknown
    } | null
    const owner = c.get('user').sub
    const db = c.get('db')
    const now = Date.now()
    const id = crypto.randomUUID()
    const title = readString(body?.name, 160)
    const ids = Array.isArray(body?.searchIds)
      ? body.searchIds
          .filter((value): value is string => typeof value === 'string')
          .slice(0, 20)
      : []

    let report: Report
    if (ids.length) {
      // A guide joins the rated blocks of several searches into one PDF.
      if (!title) return c.json({ error: 'Add a title for the guide.' }, 400)
      const searches: Search[] = []
      for (const searchId of ids) {
        const found = await loadSearch(db, owner, searchId)
        if (found) searches.push(found)
      }
      if (!searches.length) return c.json({ error: 'Search not found.' }, 404)
      // Keep the searches in the order they were ticked, one section each.
      const seen = new Set<string>()
      const blocks: Block[] = []
      for (const search of searches) {
        const rated = search.blocks
          .filter((block) => block.stars > 0)
          .sort((a, b) => b.stars - a.stars || b.updatedAt - a.updatedAt)
        for (const block of rated) {
          if (seen.has(block.url)) continue
          seen.add(block.url)
          blocks.push({ ...block, section: search.name })
        }
      }
      blocks.splice(80)
      if (!blocks.length)
        return c.json(
          { error: 'Rate some blocks first. Only rated blocks go in a guide.' },
          400,
        )
      report = {
        id,
        searchId: searches[0]!.id,
        name: title,
        createdAt: now,
        fields: { ...emptySearchFields, text: title },
        imageUrl: null,
        blocks,
      }
    } else {
      const searchId = typeof body?.searchId === 'string' ? body.searchId : ''
      const search = await loadSearch(db, owner, searchId)
      if (!search) return c.json({ error: 'Search not found.' }, 404)
      if (!search.blocks.length)
        return c.json({ error: 'Add at least one block before you build a report.' }, 400)
      const name =
        title || search.name || `Report ${new Date(now).toLocaleDateString('en-GB')}`
      report = reportFromSearch(search, id, name, now)
    }

    await db
      .prepare(
        'INSERT INTO reports (id, search_id, owner_sub, name, snapshot, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .bind(id, report.searchId, owner, report.name, JSON.stringify(report), now)
      .run()
    return c.json({ report }, 201)
  })

  app.get('/api/reports/:id', async (c) => {
    const row = await c
      .get('db')
      .prepare('SELECT * FROM reports WHERE id = ? AND owner_sub = ?')
      .bind(c.req.param('id'), c.get('user').sub)
      .first<ReportRow>()
    if (!row) return c.json({ error: 'Report not found.' }, 404)
    try {
      return c.json({ report: JSON.parse(row.snapshot) as Report })
    } catch {
      return c.json({ error: 'This report cannot be read.' }, 500)
    }
  })

  app.delete('/api/reports/:id', async (c) => {
    const removed = await c
      .get('db')
      .prepare('DELETE FROM reports WHERE id = ? AND owner_sub = ? RETURNING id')
      .bind(c.req.param('id'), c.get('user').sub)
      .first()
    if (!removed) return c.json({ error: 'Report not found.' }, 404)
    return c.json({ ok: true })
  })

  app.post('/api/invite', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      to?: unknown
    } | null
    const to = readString(body?.to, 200)
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(to))
      return c.json({ error: 'Add an email address to send to.' }, 400)
    const origin = appOrigin(c.req.raw, c.env)
    if (!origin)
      return c.json({ error: 'The app has no public address yet.' }, 400)
    const keyed = requestEnv(c.req.raw, c.env, c.get('user'))
    if (!keyed.RESEND_API_KEY && ownerGuard(c.env)) return keyError(c, 'email')
    try {
      await providersFor(keyed).sendEmail({
        from: keyed.MAIL_FROM || 'Search Blocks <onboarding@resend.dev>',
        to,
        subject: 'Search Blocks: a research tool for your notes',
        html: inviteHtml(origin),
      })
    } catch (error) {
      return providerFailure(c, error)
    }
    return c.json({ ok: true, message: `Sent the app link to ${to}.` })
  })

  app.get('/api/uploads/:id', async (c) => {
    const db = c.get('db')
    const id = c.req.param('id')
    const row = await db
      .prepare(
        'SELECT content_type FROM uploads WHERE id = ? AND owner_sub = ?',
      )
      .bind(id, c.get('user').sub)
      .first<{ content_type: string }>()
    if (!row || !c.env.FILES)
      return c.json({ error: 'Image not found.' }, 404)
    const object = await c.env.FILES.get(id)
    if (!object) return c.json({ error: 'Image not found.' }, 404)
    return new Response(object.body, {
      headers: {
        'content-type': row.content_type,
        'cache-control': 'private, max-age=3600',
      },
    })
  })

  app.notFound((c) =>
    c.req.path === '/api' || c.req.path.startsWith('/api/')
      ? c.json({ error: 'Endpoint not found.' }, 404)
      : c.env.ASSETS.fetch(c.req.raw),
  )
  app.onError((error, c) => {
    console.error(error)
    return c.json({ error: 'Something went wrong. Please try again.' }, 500)
  })
  return app
}
