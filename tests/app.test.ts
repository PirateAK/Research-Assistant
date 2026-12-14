import { afterAll, beforeAll, expect, test } from 'bun:test'
import { Miniflare } from 'miniflare'
import { createApp } from '../src/worker/app'
import { buildQuery } from '../src/worker/research'
import { imagesFromHtml } from '../src/worker/page'
import {
  parseArchive,
  parseCommons,
  parseNominatim,
  parseOpenverse,
} from '../src/worker/media'
import { emptySearchFields } from '../src/shared/types'
import { currentUser, isOwner, type Env } from '../src/worker/auth'
import type { Providers, WebResult } from '../src/worker/providers'

const runtime = new Miniflare({
  workers: [
    {
      config: {
        name: 'test-db',
        compatibilityDate: '2026-11-11',
        manifest: {
          mainModule: 'index.js',
          modules: {
            'index.js': {
              type: 'esm',
              contents:
                'export default { fetch() { return new Response("test") } }',
            },
          },
        },
        env: { DB: { type: 'd1', name: 'search-blocks-test' } },
      },
    },
  ],
  port: 0,
})
let env: Env
beforeAll(async () => {
  const db = await runtime.getD1Database('DB')
  const files = new Map<string, Uint8Array>()
  env = {
    DB: db as unknown as D1Database,
    APP_ORIGIN: 'https://app.example.test',
    ASSETS: {
      fetch: async () => new Response('public page'),
    } as unknown as Fetcher,
    FILES: {
      put: async (key: string, value: Uint8Array) => {
        files.set(key, value)
      },
      get: async (key: string) => {
        const value = files.get(key)
        return value ? { body: value } : null
      },
    } as unknown as R2Bucket,
  }
}, 20_000)
afterAll(() => runtime.dispose())

let webResults: WebResult[] = []
const sent: { to: string; subject: string }[] = []
const providers: Providers = {
  async search() {
    return webResults
  },
  async imageSearch() {
    return {
      pages: [
        { title: 'Page one', url: 'https://a.example/one' },
        { title: 'Page two', url: 'https://b.example/two' },
      ],
      exact: ['https://img.example/one.jpg'],
      similar: [],
      labels: ['cat'],
    }
  },
  async sendEmail(message) {
    sent.push({ to: message.to, subject: message.subject })
  },
}

// This identity seam exists only in the app factory. The Worker entrypoint
// never reads these test headers and always calls the real auth SDK.
const app = createApp(
  async (request) => {
    const sub = request.headers.get('test-user')
    return sub ? { sub } : null
  },
  () => providers,
)
const call = (
  path: string,
  user?: string,
  method = 'GET',
  body?: unknown,
  origin = env.APP_ORIGIN!,
) =>
  app.request(
    `https://app.example.test${path}`,
    {
      method,
      headers: {
        ...(user ? { 'test-user': user } : {}),
        Origin: origin,
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  )

const fields = {
  text: 'harbour water quality',
  names: '',
  location: 'Auckland',
  include: '',
  exclude: '',
  from: '2024-01-01',
  to: '2024-12-31',
  count: 10,
  documentName: '',
  documentText: '',
}

type SearchBody = {
  search: {
    id: string
    name: string
    blocks: {
      id: string
      sourceName: string
      url: string
      heading: string
      stars: number
      note: string
      items: { id: string; url: string; status: string }[]
    }[]
  }
  message: string
}

test('keys sent by the Settings screen count, and server keys stay as fallback', async () => {
  const plain = (await (await call('/api/session', 'alice')).json()) as {
    keys: { search: boolean; image: boolean; email: boolean }
  }
  expect(plain.keys.search).toBe(false)
  expect(plain.keys.image).toBe(false)

  const keyed = await app.request(
    'https://app.example.test/api/session',
    {
      headers: {
        'test-user': 'alice',
        'x-search-key': 'exa-from-settings',
        'x-vision-key': 'vision-from-settings',
      },
    },
    env,
  )
  const body = (await keyed.json()) as {
    keys: { search: boolean; image: boolean; email: boolean }
  }
  expect(body.keys.search).toBe(true)
  expect(body.keys.image).toBe(true)
  expect(body.keys.email).toBe(false)
})

test('private routes refuse signed-out users and public assets stay public', async () => {
  for (const [path, method] of [
    ['/api/searches', 'GET'],
    ['/api/searches', 'POST'],
    ['/api/blocks/absent', 'PATCH'],
    ['/api/blocks/absent', 'DELETE'],
    ['/api/reports/absent', 'GET'],
  ] as const) {
    const response = await call(path, undefined, method)
    expect(response.status).toBe(401)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  }
  expect(await (await call('/')).text()).toBe('public page')
  expect((await call('/api/health')).status).toBe(200)
})

test('a web search makes one block per source, scoped to its owner', async () => {
  webResults = [
    {
      title: 'Harbour report',
      url: 'https://www.council.example/report',
      snippet: 'Water quality results for the harbour.',
      publishedAt: Date.UTC(2024, 5, 1),
    },
    {
      title: 'Community group',
      url: 'https://group.example/harbour',
      snippet: 'Volunteers test the water each month.',
      publishedAt: null,
    },
  ]
  const created = await call('/api/searches', 'alice', 'POST', { fields })
  expect(created.status).toBe(201)
  const body = (await created.json()) as SearchBody
  expect(body.search.blocks).toHaveLength(2)
  expect(body.search.blocks[0]!.sourceName).toBe('council.example')
  expect(body.search.blocks[0]!.url).toBe('https://www.council.example/report')
  expect(body.search.blocks[1]!.sourceName).toBe('group.example')
  expect(
    ((await (await call('/api/searches', 'bob')).json()) as { searches: unknown[] })
      .searches,
  ).toHaveLength(0)

  const list = (await (await call('/api/searches', 'alice')).json()) as {
    searches: { blockCount: number }[]
  }
  expect(list.searches[0]!.blockCount).toBe(2)
})

test('stars, notes and heading save; delete removes the block', async () => {
  webResults = [
    {
      title: 'Harbour report',
      url: 'https://council.example/report',
      snippet: 'Water quality results.',
      publishedAt: null,
    },
  ]
  const created = (await (
    await call('/api/searches', 'rater', 'POST', { fields })
  ).json()) as SearchBody
  const block = created.search.blocks[0]!

  const rated = await call(`/api/blocks/${block.id}`, 'rater', 'PATCH', {
    stars: 4,
    note: 'Best data so far.',
    heading: 'Council harbour data',
  })
  expect(rated.status).toBe(200)
  const updated = (await rated.json()) as {
    block: { stars: number; note: string; heading: string }
  }
  expect(updated.block).toMatchObject({
    stars: 4,
    note: 'Best data so far.',
    heading: 'Council harbour data',
  })
  expect(
    (
      await call(`/api/blocks/${block.id}`, 'other', 'PATCH', { stars: 1 })
    ).status,
  ).toBe(404)
  expect(
    (await call(`/api/blocks/${block.id}`, 'rater', 'PATCH', { stars: 9 }))
      .status,
  ).toBe(400)
  expect((await call(`/api/blocks/${block.id}`, 'rater', 'DELETE')).status).toBe(
    200,
  )
  const search = (await (
    await call(`/api/searches/${created.search.id}`, 'rater')
  ).json()) as SearchBody
  expect(search.search.blocks).toHaveLength(0)
})

test('include and ignore keywords filter the results', async () => {
  webResults = [
    {
      title: 'Harbour report',
      url: 'https://one.example/a',
      snippet: 'Clean water data.',
      publishedAt: null,
    },
    {
      title: 'Harbour advert',
      url: 'https://two.example/b',
      snippet: 'Buy a boat today.',
      publishedAt: null,
    },
  ]
  const created = (await (
    await call('/api/searches', 'filter', 'POST', {
      fields: { ...fields, text: 'harbour', include: 'water', exclude: 'boat' },
    })
  ).json()) as SearchBody
  expect(created.search.blocks).toHaveLength(1)
  expect(created.search.blocks[0]!.url).toBe('https://one.example/a')
})

test('a report holds the blocks in star order and stays private', async () => {
  webResults = [
    {
      title: 'First source',
      url: 'https://one.example/a',
      snippet: 'Data.',
      publishedAt: null,
    },
    {
      title: 'Second source',
      url: 'https://two.example/b',
      snippet: 'More data.',
      publishedAt: null,
    },
  ]
  const created = (await (
    await call('/api/searches', 'builder', 'POST', { fields })
  ).json()) as SearchBody
  const second = created.search.blocks[1]!

  await call(`/api/blocks/${second.id}`, 'builder', 'PATCH', { stars: 5 })
  const report = (await (
    await call('/api/reports', 'builder', 'POST', {
      searchId: created.search.id,
    })
  ).json()) as {
    report: {
      id: string
      blocks: { stars: number }[]
      fields: { text: string }
    }
  }
  expect(report.report.blocks.map((block) => block.stars)).toEqual([5, 0])
  expect(report.report.fields.text).toBe(fields.text)

  const loaded = (await (
    await call(`/api/reports/${report.report.id}`, 'builder')
  ).json()) as { report: { name: string } }
  expect(loaded.report.name).toContain('harbour')

  const listed = (await (await call('/api/reports', 'builder')).json()) as {
    reports: { id: string; name: string; blockCount: number }[]
  }
  expect(listed.reports).toHaveLength(1)
  expect(listed.reports[0]!.id).toBe(report.report.id)
  expect(listed.reports[0]!.blockCount).toBe(2)
  expect(
    ((await (await call('/api/reports', 'nobody')).json()) as { reports: unknown[] })
      .reports,
  ).toHaveLength(0)
  expect((await call(`/api/reports/${report.report.id}`, 'nobody')).status).toBe(404)
})

test('an invite email sends the app link to one address', async () => {
  sent.length = 0
  const ok = await call('/api/invite', 'alice', 'POST', { to: 'friend@example.com' })
  expect(ok.status).toBe(200)
  expect(sent.at(-1)).toMatchObject({ to: 'friend@example.com' })
  expect(sent.at(-1)!.subject).toContain('Search Blocks')
  expect((await call('/api/invite', 'alice', 'POST', { to: 'nope' })).status).toBe(400)
  expect(
    (await call('/api/invite', undefined, 'POST', { to: 'friend@example.com' })).status,
  ).toBe(401)
})

test('an image search makes blocks from the Vision matches and keeps the image', async () => {
  const image = Buffer.from('not really an image').toString('base64')
  const response = await call('/api/images', 'vision', 'POST', {
    fields: { ...fields, text: '' },
    imageBase64: `data:image/png;base64,${image}`,
    imageType: 'image/png',
    imageName: 'photo.png',
  })
  expect(response.status).toBe(201)
  const body = (await response.json()) as SearchBody & { stored: boolean }
  expect(body.stored).toBe(true)
  expect(body.search.blocks.length).toBe(3)
  const search = (await (
    await call(`/api/searches/${body.search.id}`, 'vision')
  ).json()) as SearchBody & { search: { imageUrl: string | null } }
  expect(search.search.imageUrl).toMatch(/^\/api\/uploads\//)
  const imageResponse = await call(search.search.imageUrl!, 'vision')
  expect(imageResponse.status).toBe(200)
  expect(imageResponse.headers.get('content-type')).toBe('image/png')
})

test('rejects foreign origins, bad fields and a missing database', async () => {
  expect(
    (
      await call(
        '/api/searches',
        'alice',
        'POST',
        { fields },
        'https://foreign.example',
      )
    ).status,
  ).toBe(403)
  expect(
    (await call('/api/searches', 'alice', 'POST', { fields: { ...fields, text: '' } })).status,
  ).toBe(400)
  expect(
    (await call('/api/searches', 'alice', 'POST', { fields: { ...fields, to: '2023-01-01' } }))
      .status,
  ).toBe(400)
  const noDb = await app.request(
    'https://app.example.test/api/searches',
    { headers: { 'test-user': 'alice' }, method: 'GET' },
    { ...env, DB: undefined },
  )
  expect(noDb.status).toBe(503)
  expect(
    await currentUser(new Request('https://app.example.test/'), {} as Env),
  ).toBeNull()
  expect(
    await currentUser(new Request('http://localhost:5000/'), {
      APP_ORIGIN: 'https://app.example.test',
    } as Env),
  ).toBeNull()
  expect(
    await currentUser(new Request('http://localhost:5000/'), {} as Env),
  ).toMatchObject({ sub: 'local-preview' })
})

test('the query names images, videos or maps', () => {
  const fields = { ...emptySearchFields, text: 'Auckland harbour' }
  expect(buildQuery(fields)).toBe('Auckland harbour')
  expect(buildQuery({ ...fields, kind: 'images' })).toBe('images of Auckland harbour')
  expect(buildQuery({ ...fields, kind: 'videos' })).toBe('videos of Auckland harbour')
  expect(buildQuery({ ...fields, kind: 'maps' })).toBe('maps of Auckland harbour')
})

test('a guide joins the rated blocks of several searches', async () => {
  webResults = [
    {
      title: 'Alaska mushrooms',
      url: 'https://fungi.example/alaska',
      snippet: 'Where mushrooms grow in Alaska.',
      publishedAt: null,
    },
  ]
  const first = (await (
    await call('/api/searches', 'guide', 'POST', {
      fields: { ...fields, text: 'Mushrooms', location: 'Alaska' },
    })
  ).json()) as SearchBody

  webResults = [
    {
      title: 'Mushroom safety',
      url: 'https://safety.example/mushrooms',
      snippet: 'How to stay safe.',
      publishedAt: null,
    },
  ]
  const second = (await (
    await call('/api/searches', 'guide', 'POST', {
      fields: { ...fields, text: 'Mushroom safety', location: 'Alaska' },
    })
  ).json()) as SearchBody

  await call(`/api/blocks/${first.search.blocks[0]!.id}`, 'guide', 'PATCH', { stars: 5 })
  await call(`/api/blocks/${second.search.blocks[0]!.id}`, 'guide', 'PATCH', { stars: 3 })

  const made = await call('/api/reports', 'guide', 'POST', {
    searchIds: [first.search.id, second.search.id],
    name: 'Mushrooms in Alaska',
  })
  expect(made.status).toBe(201)
  const guide = (await made.json()) as {
    report: {
      name: string
      fields: { text: string }
      blocks: { url: string; stars: number; section?: string }[]
    }
  }
  expect(guide.report.name).toBe('Mushrooms in Alaska')
  expect(guide.report.fields.text).toBe('Mushrooms in Alaska')
  expect(guide.report.blocks.map((block) => block.url)).toEqual([
    'https://fungi.example/alaska',
    'https://safety.example/mushrooms',
  ])
  expect(guide.report.blocks.map((block) => block.stars)).toEqual([5, 3])
  expect(guide.report.blocks.map((block) => block.section)).toEqual([
    'Mushrooms',
    'Mushroom safety',
  ])

  webResults = [
    { title: 'Unrated page', url: 'https://other.example/page', snippet: '', publishedAt: null },
  ]
  const third = (await (
    await call('/api/searches', 'guide', 'POST', {
      fields: { ...fields, text: 'Unrated search', location: 'Alaska' },
    })
  ).json()) as SearchBody
  const none = await call('/api/reports', 'guide', 'POST', {
    searchIds: [third.search.id],
    name: 'No ratings yet',
  })
  expect(none.status).toBe(400)
})

test('a search and a report can be deleted, by their owner only', async () => {
  webResults = [
    { title: 'Delete me', url: 'https://gone.example/page', snippet: '', publishedAt: null },
  ]
  const made = (await (
    await call('/api/searches', 'deleter', 'POST', { fields })
  ).json()) as SearchBody
  const madeReport = (await (
    await call('/api/reports', 'deleter', 'POST', { searchId: made.search.id })
  ).json()) as { report: { id: string } }

  expect((await call(`/api/searches/${made.search.id}`, 'bob', 'DELETE')).status).toBe(404)
  expect((await call(`/api/searches/${made.search.id}`, 'deleter', 'DELETE')).status).toBe(200)
  expect((await call(`/api/searches/${made.search.id}`, 'deleter')).status).toBe(404)
  const left = (await (await call('/api/searches', 'deleter')).json()) as { searches: unknown[] }
  expect(left.searches).toHaveLength(0)

  // A report keeps its snapshot after the search is gone.
  expect((await call(`/api/reports/${madeReport.report.id}`, 'deleter')).status).toBe(200)
  expect((await call(`/api/reports/${madeReport.report.id}`, 'bob', 'DELETE')).status).toBe(404)
  expect((await call(`/api/reports/${madeReport.report.id}`, 'deleter', 'DELETE')).status).toBe(200)
  expect((await call(`/api/reports/${madeReport.report.id}`, 'deleter')).status).toBe(404)
  const reports = (await (await call('/api/reports', 'deleter')).json()) as { reports: unknown[] }
  expect(reports.reports).toHaveLength(0)
})

test('the server keys belong to the owner account only', async () => {
  expect(
    isOwner(
      { sub: 'a', email: 'Owner@Example.test' },
      { ...env, OWNER_EMAIL: 'owner@example.test' },
    ),
  ).toBe(true)
  expect(
    isOwner(
      { sub: 'a', email: 'other@example.test' },
      { ...env, OWNER_EMAIL: 'owner@example.test' },
    ),
  ).toBe(false)
  expect(isOwner({ sub: 'sub-1' }, { ...env, OWNER_SUB: 'sub-1' })).toBe(true)
  expect(isOwner(null, { ...env, OWNER_SUB: 'sub-1' })).toBe(false)

  const restricted = { ...env, OWNER_SUB: 'owner-test', EXA_API_KEY: 'server-key' }
  const post = (user: string, extra: Record<string, string> = {}) =>
    app.request(
      'https://app.example.test/api/searches',
      {
        method: 'POST',
        headers: {
          'test-user': user,
          Origin: env.APP_ORIGIN!,
          'Content-Type': 'application/json',
          ...extra,
        },
        body: JSON.stringify({ fields }),
      },
      restricted,
    )

  webResults = [
    { title: 'Owner page', url: 'https://owner.example/page', snippet: '', publishedAt: null },
  ]
  expect((await post('owner-test')).status).toBe(201)

  const guest = await post('guest-test')
  expect(guest.status).toBe(403)
  expect(((await guest.json()) as { error: string }).error).toContain('site owner')

  const withOwnKey = await post('guest-test', { 'x-search-key': 'guest-key' })
  expect(withOwnKey.status).toBe(201)

  const readSession = async (user: string) =>
    (await (
      await app.request(
        'https://app.example.test/api/session',
        { headers: { 'test-user': user } },
        restricted,
      )
    ).json()) as { owner: boolean; keys: { search: boolean } }
  expect(await readSession('owner-test')).toMatchObject({
    owner: true,
    keys: { search: true },
  })
  expect(await readSession('guest-test')).toMatchObject({
    owner: false,
    keys: { search: false },
  })
})

test('page photos come from the share image and the img tags', () => {
  const html = `
    <meta property="og:image" content="/share.jpg">
    <img src="a.png" alt="A photo">
    <img data-src="lazy/b.jpg">
    <img src="logo.svg">
    <img src="favicon.png">
    <img src="/share.jpg">
  `
  const images = imagesFromHtml(html, 'https://site.example/post')
  expect(images.map((image) => image.url)).toEqual([
    'https://site.example/share.jpg',
    'https://site.example/a.png',
    'https://site.example/lazy/b.jpg',
  ])
  expect(images[1]!.alt).toBe('A photo')
})

test('the photo picker refuses a bad address and an unknown block', async () => {
  const page = await call('/api/pages/images?url=not-a-url', 'alice')
  expect(page.status).toBe(400)

  const block = await call('/api/blocks/missing/image', 'alice', 'PUT', {
    url: 'https://img.example/a.jpg',
  })
  expect(block.status).toBe(404)
})

test('the text of a result can be fixed from its block', async () => {
  webResults = [
    {
      title: 'Harbour page',
      url: 'https://fix.example/one',
      snippet: 'the harbour watter quality report',
      publishedAt: null,
    },
  ]
  const created = (await (
    await call('/api/searches', 'alice', 'POST', { fields })
  ).json()) as { search: { blocks: { id: string; items: { snippet: string }[] }[] } }
  const block = created.search.blocks[0]!
  expect(block.items[0]!.snippet).toContain('watter')

  const patched = await call(`/api/blocks/${block.id}`, 'alice', 'PATCH', {
    snippet: 'the harbour water quality report',
  })
  expect(patched.status).toBe(200)
  const body = (await patched.json()) as { block: { items: { snippet: string }[] } }
  expect(body.block.items[0]!.snippet).toBe('the harbour water quality report')
})

test('a photo from the computer is saved with the block', async () => {
  webResults = [
    {
      title: 'Photo page',
      url: 'https://photo.example/one',
      snippet: 'a page',
      publishedAt: null,
    },
  ]
  const created = (await (
    await call('/api/searches', 'alice', 'POST', { fields })
  ).json()) as { search: { blocks: { id: string; updatedAt: number }[] } }
  const block = created.search.blocks[0]!
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

  const saved = await call(`/api/blocks/${block.id}/image`, 'alice', 'PUT', {
    data: `data:image/png;base64,${png}`,
    type: 'image/png',
    alt: 'dot.png',
  })
  expect(saved.status).toBe(200)
  const body = (await saved.json()) as {
    block: { image: { id: string } | null; updatedAt: number }
  }
  expect(body.block.image).not.toBeNull()
  // A photo must not move the block in the list.
  expect(body.block.updatedAt).toBe(block.updatedAt)

  const served = await call(`/api/images/${body.block.image!.id}`, 'alice')
  expect(served.status).toBe(200)
  expect(served.headers.get('content-type')).toBe('image/png')
})

test('photos, films and places are read from their answers', () => {
  const photos = parseOpenverse({
    results: [
      {
        title: 'Kelp forest',
        url: 'https://img.example/kelp.jpg',
        foreign_landing_url: 'https://site.example/kelp',
        creator: 'Ana',
        license: 'by',
        source: 'flickr',
      },
    ],
  })
  expect(photos).toHaveLength(1)
  expect(photos[0]!.pageUrl).toBe('https://site.example/kelp')
  expect(photos[0]!.imageUrl).toBe('https://img.example/kelp.jpg')
  expect(photos[0]!.snippet).toContain('Licence BY')

  const films = parseArchive({
    response: {
      docs: [
        { identifier: 'film-1', title: 'Harbour film', year: '1974', description: 'A film.' },
      ],
    },
  })
  expect(films).toHaveLength(1)
  expect(films[0]!.pageUrl).toBe('https://archive.org/details/film-1')
  expect(films[0]!.snippet).toContain('1974')

  const places = parseNominatim([
    { display_name: 'Auckland, New Zealand', lat: '-36.85', lon: '174.76', type: 'city' },
  ])
  expect(places[0]!.title).toBe('Auckland, New Zealand')
  expect(places[0]!.pageUrl).toContain('mlat=-36.85')
  expect(places[0]!.snippet).toContain('OpenStreetMap')
})

test('photos fall back to Wikimedia Commons', () => {
  const photos = parseCommons({
    query: {
      pages: [
        {
          title: 'File:Tug boat at Lyttelton.jpg',
          imageinfo: [
            {
              thumburl: 'https://upload.wikimedia.org/thumb.jpg',
              url: 'https://upload.wikimedia.org/full.jpg',
              descriptionurl: 'https://commons.wikimedia.org/wiki/File:Tug_boat.jpg',
              extmetadata: {
                Artist: { value: '<a href="#">Kit</a>' },
                LicenseShortName: { value: 'CC BY 4.0' },
                ImageDescription: { value: 'A tug boat.' },
              },
            },
          ],
        },
      ],
    },
  })
  expect(photos).toHaveLength(1)
  expect(photos[0]!.imageUrl).toBe('https://upload.wikimedia.org/thumb.jpg')
  expect(photos[0]!.pageUrl).toContain('commons.wikimedia.org')
  expect(photos[0]!.title).toBe('Tug boat at Lyttelton.jpg')
  expect(photos[0]!.snippet).toContain('Kit')
  expect(photos[0]!.snippet).toContain('CC BY 4.0')
})

test('a search turned off in Settings is refused', async () => {
  expect((await call('/api/session', 'alice')).status).toBe(200)
  const off = await call('/api/prefs', 'alice', 'POST', { kind: 'images', allowed: false })
  expect(off.status).toBe(200)
  expect(((await off.json()) as { images: boolean }).images).toBe(false)

  const session = (await (await call('/api/session', 'alice')).json()) as {
    allowed: { images: boolean; videos: boolean; maps: boolean }
  }
  expect(session.allowed.images).toBe(false)
  expect(session.allowed.maps).toBe(true)

  const refused = await call('/api/searches', 'alice', 'POST', {
    fields: { ...fields, kind: 'images' },
  })
  expect(refused.status).toBe(403)
  expect(((await refused.json()) as { error: string }).error).toContain('turned off')

  const on = await call('/api/prefs', 'alice', 'POST', { kind: 'images', allowed: true })
  expect(((await on.json()) as { images: boolean }).images).toBe(true)
})

test('a busy photo search still returns photos from Wikimedia Commons', async () => {
  const realFetch = globalThis.fetch
  const asked: string[] = []
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input)
    asked.push(url)
    if (url.includes('api.openverse.org')) return new Response('busy', { status: 429 })
    if (url.includes('upload.wikimedia.org'))
      return new Response(
        Uint8Array.from(
          atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
          (char) => char.charCodeAt(0),
        ),
        { headers: { 'content-type': 'image/png' } },
      )
    if (url.includes('commons.wikimedia.org'))
      return Response.json({
        query: {
          pages: [
            {
              title: 'File:Tug boat in Lyttelton.jpg',
              imageinfo: [
                {
                  thumburl: 'https://upload.wikimedia.org/thumb.jpg',
                  url: 'https://upload.wikimedia.org/full.jpg',
                  descriptionurl:
                    'https://commons.wikimedia.org/wiki/File:Tug_boat_in_Lyttelton.jpg',
                  extmetadata: {
                    Artist: { value: 'Kit' },
                    LicenseShortName: { value: 'CC BY 4.0' },
                  },
                },
              ],
            },
          ],
        },
      })
    return new Response('not found', { status: 404 })
  }) as typeof fetch

  try {
    const response = await call('/api/searches', 'alice', 'POST', {
      fields: { ...fields, kind: 'images', text: 'tug boats' },
    })
    expect(response.status).toBe(201)
    const body = (await response.json()) as {
      search: { blocks: { sourceName: string; url: string; image: unknown }[] }
    }
    expect(asked.some((url) => url.includes('api.openverse.org'))).toBe(true)
    expect(asked.some((url) => url.includes('commons.wikimedia.org'))).toBe(true)
    expect(body.search.blocks.length).toBeGreaterThan(0)
    expect(body.search.blocks[0]!.sourceName).toBe('commons.wikimedia.org')
  } finally {
    globalThis.fetch = realFetch
  }
})

test('an old map search shows Sanborn maps with their year', async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.includes('upload.wikimedia.org/missing'))
      return new Response('gone', { status: 404 })
    if (url.includes('upload.wikimedia.org'))
      return new Response(
        Uint8Array.from(
          atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
          (char) => char.charCodeAt(0),
        ),
        { headers: { 'content-type': 'image/png' } },
      )
    if (url.includes('advancedsearch.php'))
      return Response.json({
        response: {
          docs: [
            {
              identifier: 'archive-map',
              title: '1927 Sanborn Map of Franklin, Mass.',
              description: 'A plate.',
              year: '1927',
            },
          ],
        },
      })
    if (url.includes('archive.org/metadata/archive-map'))
      return Response.json({ files: [{ name: 'plate.png', size: '900' }] })
    if (url.includes('archive.org/download/archive-map'))
      return new Response(
        Uint8Array.from(
          atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
          (char) => char.charCodeAt(0),
        ),
        { headers: { 'content-type': 'image/png' } },
      )
    if (url.includes('commons.wikimedia.org'))
      return Response.json({
        query: {
          pages: [
            {
              title: 'File:Sanborn Fire Insurance Map from Alexandria, 1902, Sheet 1.jpg',
              imageinfo: [
                {
                  thumburl: 'https://upload.wikimedia.org/sanborn.jpg',
                  descriptionurl:
                    'https://commons.wikimedia.org/wiki/File:Sanborn_Fire_Insurance_Map_from_Alexandria,_1902,_Sheet_1.jpg',
                  extmetadata: {
                    DateTimeOriginal: { value: '1902-01-01' },
                    Artist: { value: 'Unknown authorUnknown author' },
                    LicenseShortName: { value: 'Public domain' },
                  },
                },
              ],
            },
            {
              title: 'File:Sanborn Fire Insurance Map from Alexandria, 1911, Sheet 2.jpg',
              imageinfo: [
                {
                  thumburl: 'https://upload.wikimedia.org/missing.jpg',
                  descriptionurl:
                    'https://commons.wikimedia.org/wiki/File:Sanborn_Fire_Insurance_Map_from_Alexandria,_1911,_Sheet_2.jpg',
                  extmetadata: {
                    DateTimeOriginal: { value: '1911-01-01' },
                    LicenseShortName: { value: 'Public domain' },
                  },
                },
              ],
            },
          ],
        },
      })
    return new Response('not found', { status: 404 })
  }) as typeof fetch

  try {
    const response = await call('/api/searches', 'alice', 'POST', {
      fields: {
        ...fields,
        kind: 'oldmaps',
        text: 'Alexandria Virginia',
        names: '',
        location: '',
        from: '',
        to: '',
        count: 5,
      },
    })
    expect(response.status).toBe(201)
    const body = (await response.json()) as {
      message: string
      search: {
        blocks: { heading: string; sourceName: string; image: unknown }[]
      }
    }
    // Wikimedia Commons and the Internet Archive both answer.
    expect(body.search.blocks).toHaveLength(2)
    const sources = body.search.blocks.map((block) => block.sourceName).sort()
    expect(sources).toEqual(['archive.org', 'commons.wikimedia.org'])
    // The plate with no picture is left out, and the message says so.
    expect(body.message).toContain('1 old map was left out')
    // The Library of Congress refused, and the message says that too.
    expect(body.message).toContain('No answer from the Library of Congress.')
    const commons = body.search.blocks.find(
      (block) => block.sourceName === 'commons.wikimedia.org',
    )!
    expect(commons.heading).toContain('1902')
    expect(commons.image).not.toBeNull()
    expect(body.search.blocks.every((block) => block.image)).toBe(true)

    // A year range keeps only the plates made inside it.
    const ranged = await call('/api/searches', 'alice', 'POST', {
      fields: {
        ...fields,
        kind: 'oldmaps',
        text: 'Alexandria Virginia',
        names: '',
        location: '',
        from: '1950',
        to: '1960',
        count: 5,
      },
    })
    const rangedBody = (await ranged.json()) as {
      search: { blocks: unknown[] }
    }
    expect(rangedBody.search.blocks).toHaveLength(0)
  } finally {
    globalThis.fetch = realFetch
  }
})

test('blocked sites and words stay out of new searches', async () => {
  webResults = [
    { title: 'Good page', url: 'https://good.example/one', snippet: 'clean text', publishedAt: null },
    { title: 'Spam page', url: 'https://spam.example/two', snippet: 'buy now', publishedAt: null },
    { title: 'Word page', url: 'https://other.example/three', snippet: 'contains cricket', publishedAt: null },
  ]
  const added = await call('/api/filters', 'alice', 'POST', {
    kind: 'site',
    value: 'https://www.spam.example/page',
  })
  expect(added.status).toBe(200)
  const withSite = (await added.json()) as { sites: string[] }
  expect(withSite.sites).toContain('spam.example')

  await call('/api/filters', 'alice', 'POST', { kind: 'keyword', value: 'Cricket' })

  const created = (await (
    await call('/api/searches', 'alice', 'POST', { fields })
  ).json()) as { search: { blocks: { url: string }[] } }
  const urls = created.search.blocks.map((block) => block.url)
  expect(urls).toContain('https://good.example/one')
  expect(urls).not.toContain('https://spam.example/two')
  expect(urls).not.toContain('https://other.example/three')

  const list = (await (await call('/api/filters', 'alice')).json()) as {
    keywords: string[]
  }
  expect(list.keywords).toContain('cricket')
})

test('a PIN locks Settings for the account', async () => {
  const set = await call('/api/settings/pin', 'alice', 'POST', { pin: '2468' })
  expect(set.status).toBe(200)

  const session = (await (await call('/api/session', 'alice')).json()) as {
    settingsLocked: boolean
  }
  expect(session.settingsLocked).toBe(true)

  expect((await call('/api/settings/pin/check', 'alice', 'POST', { pin: '0000' })).status).toBe(403)
  expect((await call('/api/settings/pin/check', 'alice', 'POST', { pin: '2468' })).status).toBe(200)
  // A change needs the current PIN; a wrong one is refused.
  expect((await call('/api/settings/pin', 'alice', 'POST', { pin: '1111' })).status).toBe(400)
  expect(
    (await call('/api/settings/pin', 'alice', 'POST', { pin: '1111', current: '0000' }))
      .status,
  ).toBe(403)

  const removed = await call('/api/settings/pin', 'alice', 'DELETE', { pin: '2468' })
  expect(removed.status).toBe(200)
})
